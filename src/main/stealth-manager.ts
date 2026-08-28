/**
 * Stealth Manager — handles stealth mode (app name, icon, process title).
 * TypeScript rewrite with proper type annotations.
 */

import path from 'node:path';
import fs from 'node:fs';

interface StealthConfig {
  get(key: string): unknown;
}

interface DockApi {
  setIcon(iconPath: string): void;
  setBadge(text: string): void;
  hide(): void;
  show(): void;
}

interface StealthApp {
  setName?(name: string): void;
  dock?: DockApi;
  getName?(): string;
  setAppUserModelId(id: string): void;
}

interface StealthWindow {
  isDestroyed(): boolean;
  setIcon(iconPath: string): void;
  setTitle(title: string): void;
}

interface StealthWindowManager {
  windows: Map<string, StealthWindow>;
}

interface StealthState {
  appIcon: string;
}

/**
 * Set up stealth mode on app startup.
 */
export function setupStealth(config: StealthConfig, app: StealthApp): void {
  if (config.get("stealth.disguiseProcess")) {
    process.title = config.get("app.processTitle") as string;
  }

  if (app && typeof app.setName === 'function') {
    app.setName("Terminal ");
  }
  process.title = "Terminal ";

  // Hide dock icon on macOS so the app is completely invisible
  if (process.platform === "darwin" && app.dock) {
    try {
      app.dock.hide();
    } catch (error) { console.error("Error:", error); }
  }

  if (process.platform === "darwin" && config.get("stealth.noAttachConsole")) {
    process.env.ELECTRON_NO_ATTACH_CONSOLE = "1";
    process.env.ELECTRON_NO_ASAR = "1";
  }
}

/**
 * Update the app icon and name for stealth mode.
 */
export function updateAppIcon(
  iconKey: string,
  app: StealthApp,
  windowManager: StealthWindowManager,
  state: StealthState
): { success: boolean; error?: string } {
  try {
    const iconPaths: Record<string, string> = {
      terminal: "assets/icons/terminal.png",
      activity: "assets/icons/activity.png",
      settings: "assets/icons/settings.png",
    };

    const appNames: Record<string, string> = {
      terminal: "Terminal ",
      activity: "Activity Monitor ",
      settings: "System Settings ",
    };

    const iconPath = iconPaths[iconKey];
    const appName = appNames[iconKey];

    if (!iconPath) {
      return { success: false, error: "Invalid icon key" };
    }

    const fullIconPath = path.resolve(__dirname, '../../', iconPath);

    if (!fs.existsSync(fullIconPath)) {
      return { success: false, error: "Icon file not found" };
    }

    if (process.platform === "darwin") {
      if (app.dock) {
        app.dock.setIcon(fullIconPath);
        const retryDockIcon = (): void => {
          try { app.dock?.setIcon(fullIconPath); } catch (error) { console.error("Error:", error); }
        };
        setTimeout(retryDockIcon, 100);
        setTimeout(retryDockIcon, 500);
      }
    } else {
      windowManager.windows.forEach((window) => {
        if (window && !window.isDestroyed()) {
          window.setIcon(fullIconPath);
        }
      });
    }

    updateAppName(appName, iconKey, app, windowManager);
    state.appIcon = iconKey;
    return { success: true };
  } catch (error) {
    return { success: false, error: (error as Error).message };
  }
}

/**
 * Update the app name for stealth mode.
 */
export function updateAppName(
  appName: string,
  iconKey: string,
  app: StealthApp,
  windowManager: StealthWindowManager
): void {
  try {
    process.title = appName;

    if (process.platform === "darwin") {
      app.setName?.(appName);
      if (app.dock) {
        app.dock.setBadge("");
        setTimeout(() => {
          try {
            app.dock?.setIcon(
              path.resolve(__dirname, '../../', `assets/icons/${iconKey}.png`)
            );
          } catch (error) { console.error("Error:", error); }
        }, 50);
      }
    }

    if (process.platform === "win32") {
      app.setAppUserModelId(`${appName.trim()}-${iconKey}`);
    }

    windowManager.windows.forEach((window) => {
      if (window && !window.isDestroyed()) {
        window.setTitle(appName.trim());
      }
    });

    const refreshTimes = [50, 100, 200, 500];
    refreshTimes.forEach((delay) => {
      setTimeout(() => {
        process.title = appName;
        if (process.platform === "darwin") {
          app.setName?.(appName);
          if (app.getName?.() !== appName) {
            app.setName?.(appName);
          }
        }
      }, delay);
    });
  } catch (error) { console.error("Error:", error); }
}
