const SCREEN_SAVER_LEVEL = "screen-saver";
const POPUP_MENU_LEVEL = "pop-up-menu";
const COLOR_TRANSPARENT = "#00000000";

import { BrowserWindow, desktopCapturer, screen, shell } from "electron";
import * as config from "../core/config";

class WindowManager {
  private readonly delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  windows: Map<string, any> = new Map();
  activeWindow: string = "main";
  isInteractive: boolean = true;
  isVisible: boolean = false;
  currentDisplay: any = null;
  screenWatcher: any = null;
  desktopWatcher: any = null;
  lastActiveSpace: any = null;
  screenCaptureAvailabilityWatcher: any = null;
  isScreenBeingShared: boolean = false;
  wasVisibleBeforeSharing: boolean = false;
  screenCaptureStatus: { available: any; lastError: any; lastCheckedAt: any; } = {
    available: null,
    lastError: null,
    lastCheckedAt: null,
  };
  isCheckingScreenCaptureStatus: boolean = false;
  isInitialized: boolean = false;
  isInitializing: boolean = false;
  isRecording: boolean = false;
  lastEnforceTime: number = 0;
  enforceDebounceMs: number = 1000;
  focusLocked: boolean = false;
  bindWindows: boolean = true;
  windowGap: number = 10;
  boundWindowsPosition: { x: number; y: number; } = { x: 0, y: 0 };
  windowConfigs: Record<string, any> = {};
  _cursorCssNone: string = "";
  _cursorCssDefault: string = "";
  _warnedNoContentProtection: boolean = false;
  constructor () {
    this.windows = new Map();
    this.activeWindow = "main";
    this.isInteractive = true; // main toolbar always interactive; overlays go stealth separately
    this.isVisible = false;
    this.currentDisplay = null;
    this.screenWatcher = null;
    this.desktopWatcher = null;
    this.lastActiveSpace = null;
    this.screenCaptureAvailabilityWatcher = null;
    this.isScreenBeingShared = false;
    this.wasVisibleBeforeSharing = false;
    this.screenCaptureStatus = {
      available: null,
      lastError: null,
      lastCheckedAt: null,
    };
    this.isCheckingScreenCaptureStatus = false;
    this.isInitialized = false;
    this.isInitializing = false;
    this.isRecording = false;

    // Add debouncing to prevent excessive operations
    this.lastEnforceTime = 0;
    this.enforceDebounceMs = 1000; // Only enforce once per second
    this.focusLocked = false; // Prevent focus loops

    // Window binding properties
    this.bindWindows = true; // Enable window binding by default
    this.windowGap = 10; // Small gap between windows
    this.boundWindowsPosition = { x: 0, y: 0 }; // Track position of bound windows

    this.windowConfigs = {
      main: {
        width: 380,
        height: 35,
        useContentSize: true,
        file: "index.html",
        title: "Stealth Screen",
      },
      chat: {
        width: 840,
        height: 700,
        file: "chat.html",
        title: "Chat",
      },
      llmResponse: {
        width: 840,
        height: 480,
        file: "llm-response.html",
        title: "AI Response",
        alwaysOnTop: true,
      },
      settings: {
        width: 400,
        height: 380,
        file: "settings.html",
        title: "Settings",
        frame: false,
        titleBarStyle: "hidden",
        transparent: true,
        skipTaskbar: true,
        resizable: false,
        minimizable: false,
        maximizable: false,
        closable: false,
        alwaysOnTop: true,
        visibleOnAllWorkspaces: true,
        fullscreenable: false,
      },
      onboarding: {
        width: 560,
        height: 680,
        file: "onboarding.html",
        title: "Welcome to Stealth Screen",
        frame: false,
        titleBarStyle: "hidden",
        transparent: true,
        skipTaskbar: true,
        resizable: false,
        minimizable: false,
        maximizable: false,
        closable: true,
        alwaysOnTop: true,
        visibleOnAllWorkspaces: true,
        fullscreenable: false,
      },
    };

    this.init();
  }

  init() {
    // ... existing initialization code ...
  }

  async initializeWindows(options: { showMainWindow?: boolean; } = {}) {
    const { showMainWindow = true } = options;
    if (this.isInitialized || this.isInitializing) {
      return;
    }

    this.isInitializing = true;

    try {
      // Pass autoShow so the main window doesn't flash visible during
      // first-run onboarding before the user has configured API keys.
      await this.createMainWindow({ autoShow: showMainWindow });
      await this.createLLMResponseWindow();

      this.setupWindowEventHandlers();
      this.setupScreenTracking();
      this.setupScreenCaptureAvailabilityWatcher();

      // Keep main toolbar interactive (buttons, drag).
      // Apply stealth (cursor:none + click-through) only to overlay windows.
      this.applyStealthToOverlays();

      if (showMainWindow) {
        await this.showMainWindow();
      }

      this.isInitialized = true;
      this.isInitializing = false;
    } catch (error) {
      this.isInitializing = false;
      throw error;
    }
  }

  async showMainWindow() {
    const mainWindow = this.windows.get("main");
    if (!mainWindow) return;

    // Immediate always-on-top enforcement for main window
    if (process.platform === "darwin") {
      try {
        mainWindow.setAlwaysOnTop(true, SCREEN_SAVER_LEVEL as any, 2);
      } catch (error) {
        console.error("Error setting always-on-top for main window:", error);
        mainWindow.setAlwaysOnTop(true, "floating", 2);
      }
    } else {
      mainWindow.setAlwaysOnTop(true);
    }

    // Wait for app to fully initialize and detect current desktop
    await this.delay(100);
    this.showOnCurrentDesktop(mainWindow);

    // Additional enforcement after showing
    await this.delay(200);
    if (!mainWindow.isDestroyed()) {
      if (process.platform === "darwin") {
        try {
          mainWindow.setAlwaysOnTop(true, SCREEN_SAVER_LEVEL, 2);
        } catch (error) {
          console.error("Error setting always-on-top for main window:", error);
          mainWindow.setAlwaysOnTop(true, "floating", 2);
        }
      } else {
        mainWindow.setAlwaysOnTop(true);
      }
    }

    this.isVisible = true;
    // Notify renderer to refresh speech availability
    mainWindow.webContents.send("main-window-shown", {});
  }

  async createMainWindow(options: { autoShow?: boolean; } = {}) {
    const { autoShow = true } = options;
    if (this.windows.has("main")) {
      return this.windows.get("main");
    }
    const window = await this.createWindow("main", false); // Don't show during creation
    this.windows.set("main", window);
    if (process.platform === "darwin") {
      try {
        window.setAlwaysOnTop(true, SCREEN_SAVER_LEVEL, 2);
      } catch (error) {
        console.error("Error setting always-on-top for main window:", error);
        window.setAlwaysOnTop(true, "floating", 2);
      }
    } else {
      window.setAlwaysOnTop(true);
    }

    // Only auto-show when explicitly allowed (e.g. not during first-run
    // onboarding). The single entry point for showing the overlay is
    // `showMainWindow()` — callers control timing via the flag below.
    if (autoShow) {
      // Wait for app to fully initialize and detect current desktop
      setTimeout(() => {
        this.showOnCurrentDesktop(window);
        // Additional enforcement after showing
        setTimeout(() => {
          if (!window.isDestroyed()) {
            if (process.platform === "darwin") {
              try {
                window.setAlwaysOnTop(true, SCREEN_SAVER_LEVEL, 2);
              } catch (error) {
                console.error("Error setting always-on-top for main window:", error);
                window.setAlwaysOnTop(true, "floating", 2);
              }
            } else {
              window.setAlwaysOnTop(true);
            }
          }
        }, 200);
      }, 100);
    }

    return window;
  }

  async createChatWindow() {
    if (this.windows.has("chat")) {
      return this.windows.get("chat");
    }
    const window = await this.createWindow("chat");
    this.windows.set("chat", window);
    window.hide();
    return window;
  }

  async createLLMResponseWindow() {
    if (this.windows.has("llmResponse")) {
      return this.windows.get("llmResponse");
    }
    const window = await this.createWindow("llmResponse");
    this.windows.set("llmResponse", window);

    window.hide();
    return window;
  }

  async createSettingsWindow() {
    if (this.windows.has("settings")) {
      return this.windows.get("settings");
    }
    const window = await this.createWindow("settings");
    this.windows.set("settings", window);
    window.hide();
    return window;
  }

  /**
   * Lazily create a window on first access. Returns the cached window
   * if it already exists and hasn't been destroyed.
   */
  async getOrCreateWindow(type: string): Promise<any> {
    const existing = this.windows.get(type);
    if (existing && !existing.isDestroyed()) {
      return existing;
    }
    const creatorMap: Record<string, () => Promise<any>> = {
      chat: () => this.createChatWindow(),
      llmResponse: () => this.createLLMResponseWindow(),
      settings: () => this.createSettingsWindow(),
    };
    const creator = creatorMap[type];
    if (!creator) return null;
    return creator();
  }

  // eslint-disable-next-line sonarjs/cognitive-complexity
  async createWindow(type: string, showOnCreate = false) {
    const windowConfig = (this.windowConfigs as any)[type];
    if (!windowConfig) {
      throw new Error(`Unknown window type: ${type}`);
    }

    // Base options
    const baseOptions = {
      width: windowConfig.width,
      height: windowConfig.height,
      webPreferences: {
        ...config.get("window.webPreferences"),
        nodeIntegration: false,
        contextIsolation: true,
        backgroundThrottling: false,
        devTools: true, // Enable DevTools for debugging
      },
      show: false, // Never show during creation, use showOnCurrentDesktop instead
      title: windowConfig.title,
      skipTaskbar: true,
      alwaysOnTop: true,
      contentProtection: true,
      visibleOnAllWorkspaces: true,
      fullscreenable: false,
      // Platform-specific always-on-top settings
      ...(process.platform === "darwin" && {
        level: "floating", // Start with floating level for macOS
      }),
    };

    // Type-specific window configurations
    let browserWindowOptions;

    if (type === "settings") {
      // Completely minimal settings window - no decorations at all
      browserWindowOptions = {
        ...baseOptions,
        frame: false,
        titleBarStyle: "hidden",
        transparent: true,
        resizable: false,
        minimizable: false,
        maximizable: false,
        closable: false,
        hasShadow: false,
        backgroundColor: COLOR_TRANSPARENT,
        level: process.platform === "darwin" ? "floating" : undefined,
        // Additional macOS flags for better always-on-top behavior
        ...(process.platform === "darwin" && {
          type: "panel",
          acceptFirstMouse: true,
          disableAutoHideCursor: true,
        }),
      };
    } else if (type === "onboarding") {
      // First-run onboarding wizard — same frameless/panel style as
      // settings, but closable (X button) and slightly larger.
      browserWindowOptions = {
        ...baseOptions,
        frame: false,
        titleBarStyle: "hidden",
        transparent: true,
        resizable: false,
        minimizable: false,
        maximizable: false,
        closable: true,
        hasShadow: true,
        backgroundColor: COLOR_TRANSPARENT,
        level: process.platform === "darwin" ? "floating" : undefined,
        ...(process.platform === "darwin" && {
          type: "panel",
          acceptFirstMouse: true,
          disableAutoHideCursor: true,
        }),
      };
    } else if (type === "main") {
      // Main window configuration - fit to content, completely frameless
      browserWindowOptions = {
        ...baseOptions,
        frame: false,
        titleBarStyle: "hidden",
        titleBarOverlay: false,
        transparent: true,
        backgroundColor: COLOR_TRANSPARENT,
        // Allow resizing so users can adjust width; we will lock height in handlers
        resizable: true,
        // Keep the original max width as cap; allow small min width so it can collapse to one icon
        minWidth: 60,
        maxWidth: this.windowConfigs.main.width,
        minimizable: false,
        maximizable: false,
        closable: false,
        hasShadow: false,
        useContentSize: windowConfig.useContentSize || false,
        thickFrame: false,
        focusable: true,
        ...(process.platform === "darwin" && {
          titleBarStyle: "hiddenInset",
          trafficLightPosition: { x: -100, y: -100 },
          acceptFirstMouse: true,
          disableAutoHideCursor: true,
        }),
        level: process.platform === "darwin" ? "floating" : undefined,
      };
    } else if (type === "llmResponse") {
      // LLM Response window - completely frameless, just content
      browserWindowOptions = {
        ...baseOptions,
        frame: false,
        titleBarStyle: "hidden",
        transparent: true,
        backgroundColor: COLOR_TRANSPARENT,
        resizable: true,
        minimizable: false,
        maximizable: false,
        closable: false,
        hasShadow: false,
        thickFrame: false,
        ...(process.platform === "darwin" && {
          titleBarStyle: "hiddenInset",
          trafficLightPosition: { x: -100, y: -100 },
          acceptFirstMouse: true,
        }),
        level: process.platform === "darwin" ? "floating" : undefined,
      };
    } else if (type === "chat") {
      // Chat window - frameless without window controls
      browserWindowOptions = {
        ...baseOptions,
        minWidth: config.get("window.minWidth"),
        minHeight: config.get("window.minHeight"),
        maxWidth: config.get("window.maxWidth"),
        maxHeight: config.get("window.maxHeight"),
        frame: false,
        titleBarStyle: "hidden",
        transparent: true,
        resizable: true,
        minimizable: false,
        maximizable: false,
        closable: false,
        hasShadow: true,
        ...(process.platform === "darwin" && {
          titleBarStyle: "hiddenInset",
          trafficLightPosition: { x: -100, y: -100 },
          acceptFirstMouse: true,
        }),
        level: process.platform === "darwin" ? "floating" : undefined,
      };
    } else {
      // Other windows (skills)
      browserWindowOptions = {
        ...baseOptions,
        minWidth: config.get("window.minWidth"),
        minHeight: config.get("window.minHeight"),
        maxWidth: config.get("window.maxWidth"),
        maxHeight: config.get("window.maxHeight"),
        frame: true,
        titleBarStyle: "default",
        transparent: false,
        resizable: true,
        minimizable: false,
        maximizable: true,
        closable: true,
        hasShadow: true,
        level: process.platform === "darwin" ? "floating" : undefined,
      };
    }

    // Windows-specific settings
    if (process.platform === "win32") {
      browserWindowOptions = {
        ...browserWindowOptions,
        parent: null,
        modal: false,
        thickFrame: false,
      };
    }

    (browserWindowOptions as any).kiosk = false;
    (browserWindowOptions as any).simpleFullscreen = false;

    const window = new BrowserWindow(
      browserWindowOptions as unknown as Electron.BrowserWindowConstructorOptions,
    );

    // Mute all audio output from every window
    window.webContents.setAudioMuted(true);

    // External links (GitHub, the website, Google AI Studio, etc.) must open in
    // the user's real browser, never inside the frameless overlay windows.
    // Deny any in-app window.open and hand http(s) URLs to the OS browser, and
    // block the current window from navigating away to an external site.
    window.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) {
        shell.openExternal(url);
      }
      return { action: "deny" };
    });
    window.webContents.on("will-navigate", (event, url) => {
      if (/^https?:\/\//i.test(url) && url !== window.webContents.getURL()) {
        event.preventDefault();
        shell.openExternal(url);
      }
    });

    // Load the HTML file
    await window.loadFile(windowConfig.file);

    // Position the window
    this.positionWindow(window, type);

    // Apply simplified stealth measures
    this.applyStealthMeasures(window);

    // Main toolbar always interactive. Overlay windows start stealth
    // (cursor:none + click-through) so cursor stays relative to underlying app.
    if (type === "main") {
      window.setIgnoreMouseEvents(false);
    } else if (this._isOverlayType(type)) {
      window.setIgnoreMouseEvents(true);
      try {
        await window.webContents.insertCSS(this._cursorCssNone);
      } catch {
        console.error("Error:"); /* logged */
      }
    } else {
      window.setIgnoreMouseEvents(false);
    }

    // Horizontal-only resize behavior for main overlay window
    if (type === "main") {
      try {
        // Small practical minimum width so it can collapse to roughly one icon width
        // Height is managed dynamically; don't lock here to allow programmatic changes
        if (typeof window.setMinimumSize === "function") {
          // Set a conservative minimum width; height will be adjusted via IPC as needed
          window.setMinimumSize(60, windowConfig.height);
        }

        window.on("will-resize", (event, newBounds) => {
          try {
            const [, currentContentHeight] = window.getContentSize();
            event.preventDefault();
            const minW = 60;
            const maxW = this.windowConfigs.main.width;
            const desiredW = Math.max(minW, Math.min(maxW, Math.round(newBounds.width || minW)));
            window.setContentSize(desiredW, Math.max(1, currentContentHeight));
          } catch (error) {
            console.debug("Falling back to window-size resizing.", error);
            try {
              const [, currentWindowHeight] = window.getSize();
              event.preventDefault();
              const minW = 60;
              const maxW = this.windowConfigs.main.width;
              const desiredW = Math.max(minW, Math.min(maxW, Math.round(newBounds.width || minW)));
              window.setSize(desiredW, Math.max(1, currentWindowHeight));
            } catch (fallbackError) {
              console.debug("Unable to resize the window during fallback.", fallbackError);
            }
          }
        });

        // When resized (by user or programmatically), keep bound windows aligned at top
        (window as any).on("resize", (_event: any) => {
          if (this.bindWindows) {
            this.positionBoundWindows();
          }
        });
      } catch {
        /* ignore */
      }
    }

    // Show window on current desktop if requested
    if (showOnCreate) {
      this.showOnCurrentDesktop(window);
    }

    return window;
  }

  async applyStealthMeasures(window: Electron.BrowserWindow) {
    // Enhanced always-on-top enforcement for all platforms
    if (process.platform === "darwin") {
      // macOS: Use native window level constants for maximum effectiveness
      try {
        // Try the most aggressive levels first
        const levels = [
          SCREEN_SAVER_LEVEL, // Highest level
          POPUP_MENU_LEVEL, // Menu level
          "modal-panel", // Modal panel level
          "floating", // Floating level
          "normal", // Fallback to normal with alwaysOnTop
        ];

        let levelSet = false;
        for (const level of levels) {
          try {
            window.setAlwaysOnTop(true, level as any, 1);
            levelSet = true;
            break;
          } catch (error) {
            console.error("Error", error);
          }
        }

        if (!levelSet) {
          window.setAlwaysOnTop(true);
        }

        setTimeout(() => {
          if (!window.isDestroyed()) {
            try {
              window.setAlwaysOnTop(false);
              setTimeout(() => {
                if (!window.isDestroyed()) {
                  window.setAlwaysOnTop(true, "floating", 1);
                }
              }, 50);
            } catch (error) {
              console.error("Error", error);
            }
          }
        }, 200);
      } catch (error) {
        console.error("Error setting always-on-top level:", error);
        window.setAlwaysOnTop(true);
      }
    } else if (process.platform === "win32") {
      window.setAlwaysOnTop(true);
      setTimeout(() => {
        if (!window.isDestroyed()) {
          window.setAlwaysOnTop(true);
        }
      }, 100);

      setTimeout(() => {
        if (!window.isDestroyed()) {
          window.setAlwaysOnTop(true);
        }
      }, 500);
    } else {
      window.setAlwaysOnTop(true);

      setTimeout(() => {
        if (!window.isDestroyed()) {
          window.setAlwaysOnTop(true);
        }
      }, 100);
    }

    // Ensure window appears on all workspaces/desktops initially
    window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

    // Hide from taskbar to maintain stealth
    window.setSkipTaskbar(true);

    // Hide cursor over overlay when in stealth mode so the cursor looks
    // "relative" to whatever app is underneath. When toggled to interactive,
    // setInteractive() swaps this to cursor:default.
    const CURSOR_CSS_NONE = `*, *::before, *::after { cursor: none !important; }`;
    const CURSOR_CSS_DEFAULT = `*, *::before, *::after { cursor: default !important; }`;
    this._cursorCssNone = CURSOR_CSS_NONE;
    this._cursorCssDefault = CURSOR_CSS_DEFAULT;
    const initialCursorCss = this.isInteractive ? CURSOR_CSS_DEFAULT : CURSOR_CSS_NONE;
    try {
      await window.webContents.insertCSS(initialCursorCss);
    } catch {
      /* webContents may not be ready yet */
    }

    // Re-inject after page load to guarantee the override sticks
    window.webContents.on("dom-ready", async () => {
      if (!window.isDestroyed()) {
        try {
          await window.webContents.insertCSS(
            this.isInteractive ? this._cursorCssDefault : this._cursorCssNone,
          );
        } catch {
          console.error("Error:"); /* logged */
        }
      }
    });

    // Make window undetectable by screen capture (if supported)
    try {
      window.setContentProtection(true);
      if (process.platform === "linux" && !this._warnedNoContentProtection) {
        this._warnedNoContentProtection = true;
      }
    } catch (error) {
      console.error("Error setting content protection:", error);
    }

    // More aggressive event listeners to maintain always-on-top behavior
    const enforceAlwaysOnTop = () => {
      if (!window.isDestroyed()) {
        try {
          if (process.platform === "darwin") {
            // Try multiple levels on macOS
            window.setAlwaysOnTop(true, "floating", 1);
            setTimeout(() => {
              if (!window.isDestroyed()) {
                window.setAlwaysOnTop(true, SCREEN_SAVER_LEVEL, 1);
              }
            }, 50);
          } else {
            window.setAlwaysOnTop(true);
          }
        } catch (error) {
          console.error("Error setting always-on-top level:", error);
        }
      }
    };

    // Event-based enforcement
    window.on("blur", async () => {
      for (const ms of [50, 200, 500]) {
        await this.delay(ms);
        enforceAlwaysOnTop();
      }
    });

    window.on("show", async () => {
      for (const ms of [50, 200]) {
        await this.delay(ms);
        enforceAlwaysOnTop();
      }
    });

    window.on("focus", async () => {
      await this.delay(50);
      enforceAlwaysOnTop();
    });

    window.on("restore", async () => {
      await this.delay(50);
      enforceAlwaysOnTop();
    });

    // Periodic enforcement every 3 seconds (more frequent)
    const periodicEnforcement = setInterval(() => {
      if (window.isDestroyed()) {
        clearInterval(periodicEnforcement);
        return;
      }
      enforceAlwaysOnTop();
    }, 3000);
  }

  positionWindow(window: any, type: string) {
    const display = this.currentDisplay || screen.getPrimaryDisplay();
    const {
      x: displayX,
      y: displayY,
      width: screenWidth,
    } = display.workArea || display.workAreaSize;

    if (this.bindWindows && (type === "main" || type === "llmResponse")) {
      // Position bound windows together
      this.positionBoundWindows();
      return;
    }

    // All windows positioned at top of screen with small margin
    const topMargin = 20;
    const [windowWidth] = window.getSize();

    const positions = {
      main: { x: displayX + 50, y: displayY + topMargin },
      chat: { x: displayX + screenWidth - windowWidth - 50, y: displayY + topMargin },
      llmResponse: { x: displayX + (screenWidth - windowWidth) / 2, y: displayY + topMargin },
      settings: { x: displayX + (screenWidth - windowWidth) / 2, y: displayY + topMargin },
    };

    const position = (positions as any)[type] || { x: displayX + 100, y: displayY + topMargin };
    window.setPosition(position.x, position.y);
  }

  // New method to position bound windows (vertical column layout) - Always at top
  positionBoundWindows() {
    const mainWindow = this.windows.get("main");
    const llmWindow = this.windows.get("llmResponse");

    if (!mainWindow || !llmWindow) return;

    const display = this.currentDisplay || screen.getPrimaryDisplay();
    const { x: displayX, y: displayY, width: screenWidth } = display.workArea;

    const [mainWidth, mainHeight] = mainWindow.getSize();
    const [llmWidth] = llmWindow.getSize();

    // Always position at the top of the screen with small margin
    const topMargin = 20;
    const startY = displayY + topMargin;

    // Use the wider window for horizontal centering
    const maxWidth = Math.max(mainWidth, llmWidth);

    // Center horizontally on the display
    const xPosition = displayX + Math.round((screenWidth - maxWidth) / 2);

    // Ensure windows don't go outside screen bounds horizontally
    const adjustedMainX = Math.max(
      displayX,
      Math.min(displayX + screenWidth - mainWidth, xPosition),
    );
    const adjustedLlmX = Math.max(displayX, Math.min(displayX + screenWidth - llmWidth, xPosition));

    // Position main window (top)
    const mainX = adjustedMainX;
    const mainY = startY;
    mainWindow.setPosition(mainX, mainY);

    // Position LLM response window below with gap
    const llmX = adjustedLlmX;
    const llmY = startY + mainHeight + this.windowGap;
    llmWindow.setPosition(llmX, llmY);

    // Update stored position (use main window position as reference)
    this.boundWindowsPosition = { x: adjustedMainX, y: startY };
  }

  // New method to move bound windows (column layout) - Maintains top positioning preference
  moveBoundWindows(deltaX: number, deltaY: number) {
    if (!this.bindWindows) return;

    const mainWindow = this.windows.get("main");
    const llmWindow = this.windows.get("llmResponse");

    if (!mainWindow || !llmWindow) return;

    const display = this.currentDisplay || screen.getPrimaryDisplay();
    const { x: displayX, y: displayY, width: screenWidth, height: screenHeight } = display.workArea;

    // Get current positions and sizes
    const [mainX, mainY] = mainWindow.getPosition();
    const [llmX] = llmWindow.getPosition();
    const [mainWidth, mainHeight] = mainWindow.getSize();
    const [llmWidth, llmHeight] = llmWindow.getSize();

    // Calculate total height for bounds checking
    const totalHeight = mainHeight + this.windowGap + llmHeight;
    const topMargin = 20;
    const minY = displayY + topMargin;

    const newMainX = Math.max(
      displayX,
      Math.min(displayX + screenWidth - mainWidth, mainX + deltaX),
    );
    const newMainY = Math.max(
      minY,
      Math.min(displayY + screenHeight - totalHeight, mainY + deltaY),
    );

    const newLlmX = Math.max(displayX, Math.min(displayX + screenWidth - llmWidth, llmX + deltaX));
    const newLlmY = newMainY + mainHeight + this.windowGap;

    // Move both windows
    mainWindow.setPosition(newMainX, newMainY);
    llmWindow.setPosition(newLlmX, newLlmY);

    // Update stored position (use main window as reference)
    this.boundWindowsPosition.x = newMainX;
    this.boundWindowsPosition.y = newMainY;
  }

  showOnCurrentDesktop(win: any) {
    console.log("[WM] showOnCurrentDesktop called, destroyed:", win?.isDestroyed?.());
    if (!win || win.isDestroyed()) return;

    const llmWin = this.windows.get("llmResponse");
    const isLLM = llmWin && !llmWin.isDestroyed() && win.id === llmWin.id;

    // Reinforce taskbar hiding — show() can reset skipTaskbar on some platforms
    win.setSkipTaskbar(true);

    if (process.platform === "darwin") {
      // macOS: prevent space switching and keep visibility stable
      win.hide();
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

      const setMacOSAlwaysOnTop = () => {
        if (win.isDestroyed()) return;
        try {
          win.setAlwaysOnTop(true, SCREEN_SAVER_LEVEL, 2);
        } catch {
          try {
            win.setAlwaysOnTop(true, POPUP_MENU_LEVEL, 2);
          } catch {
            try {
              win.setAlwaysOnTop(true, "floating", 2);
            } catch {
              win.setAlwaysOnTop(true);
            }
          }
        }
      };

      setMacOSAlwaysOnTop();

      setTimeout(() => {
        if (win.isDestroyed()) return;
        win.show();
        win.focus();
        // Reinforce taskbar/dock hiding after show()
        win.setSkipTaskbar(true);
        setMacOSAlwaysOnTop();
        setTimeout(() => {
          if (!win.isDestroyed()) setMacOSAlwaysOnTop();
        }, 100);
        // Keep LLM window visible across workspaces; others revert
        setTimeout(() => {
          if (win.isDestroyed()) return;
          if (!isLLM) {
            win.setVisibleOnAllWorkspaces(false);
          }
          setMacOSAlwaysOnTop();
        }, 300);
      }, 50);
    } else {
      // Linux/Windows
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
      win.setAlwaysOnTop(true);
      win.show();
      win.focus();
      // Reinforce taskbar hiding after show()
      win.setSkipTaskbar(true);
      setTimeout(() => {
        if (win.isDestroyed()) return;
        if (!isLLM) {
          win.setVisibleOnAllWorkspaces(false);
        }
        win.setAlwaysOnTop(true);
      }, 500);
    }
  }

  setupWindowEventHandlers() {
    this.windows.forEach((window, type) => {
      window.on("closed", () => {
        this.windows.delete(type);
      });

      window.on("focus", () => {
        this.activeWindow = type;
      });

      // SIMPLIFIED blur handler - no aggressive re-focusing
      window.on("blur", () => {
        // Only log, don't force focus back
      });

      window.on("show", () => { });

      window.on("hide", () => { });

      // Handle window minimize attempts
      window.on("minimize", (event: any) => {
        event.preventDefault();
      });

      window.on("restore", () => {
        // Simplified restore handling
      });
    });
  }

  setupScreenCaptureAvailabilityWatcher() {
    // Avoid screencast portal errors on Linux/Wayland by disabling periodic detection
    if (process.platform === "linux") {
      return;
    }

    if (this.screenCaptureAvailabilityWatcher) {
      clearInterval(this.screenCaptureAvailabilityWatcher);
    }

    // This is only a capture availability probe. desktopCapturer.getSources()
    // cannot tell whether another app is currently sharing the screen.
    this.screenCaptureAvailabilityWatcher = setInterval(async () => {
      await this.checkScreenCaptureAvailability();
    }, 5000); // Check every 5 seconds instead of 1
  }

  async checkScreenCaptureAvailability() {
    if (this.isCheckingScreenCaptureStatus) {
      return;
    }

    this.isCheckingScreenCaptureStatus = true;
    const checkedAt = new Date().toISOString();

    try {
      await desktopCapturer.getSources({
        types: ["screen", "window"],
        thumbnailSize: { width: 1, height: 1 },
      });

      this.screenCaptureStatus = {
        available: true,
        lastError: null,
        lastCheckedAt: checkedAt,
      };
    } catch (error) {
      this.screenCaptureStatus = {
        available: false,
        lastError: error.message,
        lastCheckedAt: checkedAt,
      };
    } finally {
      this.isCheckingScreenCaptureStatus = false;
    }
  }

  startScreenSharingMode() {
    if (!this.isScreenBeingShared) {
      this.isScreenBeingShared = true;
      this.wasVisibleBeforeSharing = this.isVisible;
      this.handleScreenSharingStarted();
    }
  }

  stopScreenSharingMode() {
    if (this.isScreenBeingShared) {
      this.isScreenBeingShared = false;
      this.handleScreenSharingStopped();
    }
  }

  handleScreenSharingStarted() {
    this.windows.forEach((window: any, _type: string) => {
      if (!window.isDestroyed()) {
        window.hide();
        window.setPosition(-10000, -10000);
      }
    });
  }

  handleScreenSharingStopped() {
    if (this.wasVisibleBeforeSharing) {
      this.moveWindowsToActiveScreen();
      this.showAllWindows();
    }
  }

  switchToWindow(windowType: string) {
    if (this.windows.has("chat") && this.windows.get("chat")?.isVisible()) {
      this.hideChatWindow();
      return;
    }

    if (!this.windowConfigs[windowType]) {
      return;
    }

    if (this.isScreenBeingShared) {
      return;
    }

    const targetWindow = this.windows.get(windowType);
    if (targetWindow && !targetWindow.isDestroyed()) {
      this.showOnCurrentDesktop(targetWindow);
      this.activeWindow = windowType;
    } else {
      // Lazy-create on first use (chat, settings)
      this.getOrCreateWindow(windowType).then((win) => {
        if (win && !win.isDestroyed()) {
          this.showOnCurrentDesktop(win);
          this.activeWindow = windowType;
        }
      }).catch((error) => { console.error("Error creating window:", error); });
    }
  }

  showAllWindows() {
    if (this.isScreenBeingShared) {
      return;
    }

    this.windows.forEach((window, type) => {
      if (type !== "llmResponse" && !window.isDestroyed()) {
        this.showOnCurrentDesktop(window);
      }
    });

    this.isVisible = true;
    const activeWindow = this.windows.get(this.activeWindow);
    if (activeWindow) {
      activeWindow.focus();
    }
  }

  hideAllWindows() {
    this.windows.forEach((window, type) => {
      if (type !== "llmResponse" && !window.isDestroyed()) {
        window.hide();
      }
    });

    this.isVisible = false;
  }

  toggleVisibility() {
    if (this.isScreenBeingShared) {
      return this.isVisible;
    }

    if (this.isVisible) {
      this.hideAllWindows();
    } else {
      this.showAllWindows();
    }

    return this.isVisible;
  }

  // Overlay window types that should go stealth (cursor:none, click-through)
  _isOverlayType(type: string) {
    return type === "llmResponse" || type === "chat";
  }

  // Apply stealth mode to overlay windows only — main toolbar stays interactive
  applyStealthToOverlays() {
    this.windows.forEach((window, type) => {
      if (!window.isDestroyed() && this._isOverlayType(type)) {
        window.setIgnoreMouseEvents(true);
        try {
          window.webContents.insertCSS(this._cursorCssNone);
        } catch {
          console.error("Error:"); /* logged */
        }
      }
    });
  }

  setInteractive(interactive: boolean) {
    this.isInteractive = interactive;

    const cursorCss = interactive ? this._cursorCssDefault : this._cursorCssNone;

    this.windows.forEach((window, type) => {
      if (window.isDestroyed()) return;

      if (type === "main") {
        window.setIgnoreMouseEvents(false);
        try {
          window.webContents.insertCSS(this._cursorCssDefault);
        } catch {
          console.error("Error:"); /* logged */
        }
      } else {
        window.setIgnoreMouseEvents(!interactive);
        try {
          window.webContents.insertCSS(cursorCss);
        } catch {
          console.error("Error:"); /* logged */
        }
      }
      window.webContents.send("interaction-mode-changed", interactive);
    });
  }

  toggleInteraction() {
    this.setInteractive(!this.isInteractive);

    // Ensure all windows remain always-on-top after interaction mode change
    this.enforceAlwaysOnTopForAllWindows();

    return this.isInteractive;
  }

  // New method to enforce always-on-top for all windows
  enforceAlwaysOnTopForAllWindows() {
    this.windows.forEach((window: BrowserWindow) => {
      if (!window.isDestroyed()) {
        try {
          if (process.platform === "darwin") {
            // Try multiple levels for macOS
            window.setAlwaysOnTop(true, POPUP_MENU_LEVEL, 1);

            setTimeout(() => {
              if (!window.isDestroyed()) {
                window.setAlwaysOnTop(true, "floating", 1);
              }
            }, 100);

            setTimeout(() => {
              if (!window.isDestroyed()) {
                window.setAlwaysOnTop(true, SCREEN_SAVER_LEVEL, 1);
              }
            }, 200);
          } else {
            // Windows and Linux
            window.setAlwaysOnTop(true);

            // Additional enforcement after a short delay
            setTimeout(() => {
              if (!window.isDestroyed()) {
                window.setAlwaysOnTop(true);
              }
            }, 100);
          }
        } catch (error) {
          console.error("Error occurred while setting always-on-top:", error);
          try {
            window.setAlwaysOnTop(true);
          } catch (error) {
            console.error("Error occurred while setting always-on-top:", error);
          }
        }
      }
    });
  }

  // Public method to manually enforce always-on-top for all windows
  forceAlwaysOnTopForAllWindows() {
    this.enforceAlwaysOnTopForAllWindows();
  }

  // Debug method to test and verify always-on-top functionality
  testAlwaysOnTopForAllWindows() {
    const results = {};

    this.windows.forEach((window: BrowserWindow, type: string) => {
      if (!window.isDestroyed()) {
        try {
          const isAlwaysOnTop = window.isAlwaysOnTop();

          if (process.platform === "darwin") {
            window.setAlwaysOnTop(true, SCREEN_SAVER_LEVEL, 2);
            setTimeout(() => {
              if (!window.isDestroyed()) {
                window.setAlwaysOnTop(true, POPUP_MENU_LEVEL, 2);
                setTimeout(() => {
                  if (!window.isDestroyed()) {
                    window.setAlwaysOnTop(true, "floating", 2);
                  }
                }, 50);
              }
            }, 50);
          } else {
            // For other platforms
            window.setAlwaysOnTop(true);
            setTimeout(() => {
              if (!window.isDestroyed()) {
                window.setAlwaysOnTop(true);
              }
            }, 50);
          }

          (results as any)[type] = {
            success: true,
            isAlwaysOnTop: isAlwaysOnTop,
            isVisible: window.isVisible(),
            isDestroyed: window.isDestroyed(),
          };
        } catch (error) {
          (results as any)[type] = {
            success: false,
            error: error.message,
            isDestroyed: window.isDestroyed(),
          };
        }
      } else {
        (results as any)[type] = {
          success: false,
          error: "Window is destroyed",
        };
      }
    });

    return results;
  }

  showLLMResponse(content: string, metadata: Record<string, unknown> = {}) {
    console.log("[WM] showLLMResponse called, content length:", content?.length);

    if (this.isScreenBeingShared) {
      return;
    }

    const llmWindow = this.windows.get("llmResponse");
    if (!llmWindow) {
      return;
    }

    // Ensure window is not destroyed before use
    if (llmWindow.isDestroyed()) {
      return;
    }

    llmWindow.webContents.send("display-llm-response", {
      content,
      metadata,
      timestamp: new Date().toISOString(),
    });

    this.showOnCurrentDesktop(llmWindow);

    // Position bound windows when LLM response is shown
    if (this.bindWindows) {
      this.positionBoundWindows();
    }
  }

  showLLMLoading(): void {
    if (this.isScreenBeingShared) {
      return;
    }

    const llmWindow = this.windows.get("llmResponse");
    if (llmWindow) {
      llmWindow.webContents.send("show-loading");
      this.showOnCurrentDesktop(llmWindow);

      // Position bound windows when LLM loading is shown
      if (this.bindWindows) {
        this.positionBoundWindows();
      }
    }
  }

  hideLLMResponse(): void {
    const llmWindow = this.windows.get("llmResponse");
    if (llmWindow) {
      llmWindow.hide();
    }
  }

  showSettings() {
    if (this.isScreenBeingShared) return;

    const existing = this.windows.get("settings");
    if (existing && !existing.isDestroyed()) {
      this.showOnCurrentDesktop(existing);
      this.centerWindow(existing);
      existing.webContents.send("settings-window-shown");
      return;
    }
    // Lazy-create on first use
    this.getOrCreateWindow("settings").then((win) => {
      if (win && !win.isDestroyed()) {
        this.showOnCurrentDesktop(win);
        this.centerWindow(win);
        setTimeout(() => {
          if (!win.isDestroyed()) win.webContents.send("settings-window-shown");
        }, 100);
      }
    }).catch((error) => { console.error("Error creating settings window:", error); });
  }

  hideSettings() {
    const settingsWindow = this.windows.get("settings");
    if (settingsWindow) {
      settingsWindow.hide();
    }
  }

  async showOnboarding() {
    if (this.isScreenBeingShared) return null;

    let onboardingWindow = this.windows.get("onboarding");
    if (!onboardingWindow) {
      onboardingWindow = await this.createWindow("onboarding");
      this.windows.set("onboarding", onboardingWindow);

      // Once the wizard renderer signals it's ready, send it the
      // current first-run status so it can pre-populate correctly.
      onboardingWindow.webContents.once("did-finish-load", () => { });
    }

    this.showOnCurrentDesktop(onboardingWindow);
    this.centerWindow(onboardingWindow);
    onboardingWindow.focus();
    return onboardingWindow;
  }

  hideOnboarding() {
    const onboardingWindow = this.windows.get("onboarding");
    if (onboardingWindow) {
      onboardingWindow.hide();
    }
  }

  closeOnboarding() {
    const onboardingWindow = this.windows.get("onboarding");
    if (onboardingWindow && !onboardingWindow.isDestroyed()) {
      onboardingWindow.close();
    }
    this.windows.delete("onboarding");
  }

  expandLLMWindow(contentMetrics = null) {
    const llmWindow = this.windows.get("llmResponse");
    if (!llmWindow || this.isScreenBeingShared) return;

    const optimalSize = this.calculateOptimalWindowSize(contentMetrics);

    // Ensure we have valid numbers for setSize
    const width = Math.round(Number(optimalSize.width)) || 840;
    const height = Math.round(Number(optimalSize.height)) || 480;

    llmWindow.setSize(width, height);

    if (this.bindWindows) {
      this.positionBoundWindows();
    } else {
      this.centerWindow(llmWindow);
    }
  }

  calculateOptimalWindowSize(contentMetrics: any) {
    const display = this.currentDisplay || screen.getPrimaryDisplay();
    const { width: screenWidth, height: screenHeight } = display.workArea || display.workAreaSize;

    // Fixed width - never shrink or grow based on content
    const width = Math.min(840, screenWidth * 0.85);
    let height = 480;

    if (contentMetrics && typeof contentMetrics === "object") {
      const lineCount = Number(contentMetrics.lineCount) || 20;
      height = Math.min(Math.max(lineCount * 22 + 80, 300), screenHeight * 0.8);
    }

    return {
      width: Math.round(Number(width)) || 840,
      height: Math.round(Number(height)) || 480,
    };
  }

  centerWindow(window: any) {
    const display = this.currentDisplay || screen.getPrimaryDisplay();
    const {
      x: displayX,
      y: displayY,
      width: screenWidth,
    } = display.workArea || display.workAreaSize;
    const [windowWidth] = window.getSize();

    // Center horizontally but position at top
    const topMargin = 20;
    const x = displayX + Math.round((screenWidth - windowWidth) / 2);
    const y = displayY + topMargin;

    window.setPosition(x, y);
  }

  broadcastToAllWindows(channel: string, data: unknown) {
    this.windows.forEach((window: BrowserWindow) => {
      try {
        if (!window.isDestroyed() && window.webContents && !window.webContents.isDestroyed()) {
          window.webContents.send(channel, data);
        }
      } catch (error) {
        console.error("Error broadcasting message to window:", error);
        // Window frame disposed — skip silently
      }
    });
  }

  sendToWindow(type: string, channel: string, data: unknown): void {
    const win = this.windows.get(type);
    try {
      if (win && !win.isDestroyed() && win.webContents && !win.webContents.isDestroyed()) {
        win.webContents.send(channel, data);
      }
    } catch (error) {
      console.error("Error sending message to window:", error);
    }
  }

  getWindow(type: string) {
    return this.windows.get(type);
  }

  getActiveWindow() {
    return this.windows.get(this.activeWindow);
  }

  getWindowStats() {
    const stats = {};

    this.windows.forEach((window, type) => {
      (stats as any)[type] = {
        isVisible: window.isVisible(),
        isFocused: window.isFocused(),
        position: window.getPosition(),
        size: window.getSize(),
      };
    });

    return {
      windows: stats,
      activeWindow: this.activeWindow,
      isInteractive: this.isInteractive,
      isVisible: this.isVisible,
      isScreenBeingShared: this.isScreenBeingShared,
      screenCaptureStatus: { ...this.screenCaptureStatus },
    };
  }

  destroyAllWindows() {
    this.windows.forEach((window) => {
      if (!window.isDestroyed()) {
        window.destroy();
      }
    });

    this.windows.clear();

    // Clean up all watchers
    if (this.screenWatcher) {
      clearInterval(this.screenWatcher);
      this.screenWatcher = null;
    }

    if (this.desktopWatcher) {
      clearInterval(this.desktopWatcher);
      this.desktopWatcher = null;
    }

    if (this.screenCaptureAvailabilityWatcher) {
      clearInterval(this.screenCaptureAvailabilityWatcher);
      this.screenCaptureAvailabilityWatcher = null;
    }
  }

  setupScreenTracking() {
    // Initialize with current cursor position to get the active display
    const cursorPoint = screen.getCursorScreenPoint();
    this.currentDisplay = screen.getDisplayNearestPoint(cursorPoint);

    screen.on("display-added", () => {
      this.handleDisplayChange();
    });

    screen.on("display-removed", () => {
      this.handleDisplayChange();
    });

    screen.on("display-metrics-changed", () => {
      this.handleDisplayChange();
    });

    // More frequent tracking during initialization
    this.screenWatcher = setInterval(() => {
      this.trackActiveScreen();
    }, 2000);

    // SIMPLIFIED desktop tracking
    this.setupDesktopTracking();
  }

  handleDisplayChange() {
    setTimeout(() => {
      this.moveWindowsToActiveScreen();
    }, 500);
  }

  trackActiveScreen() {
    if (this.isScreenBeingShared) return;

    const cursorPoint = screen.getCursorScreenPoint();
    const activeDisplay = screen.getDisplayNearestPoint(cursorPoint);

    if (activeDisplay.id !== this.currentDisplay?.id) {
      this.currentDisplay = activeDisplay;
      this.moveWindowsToActiveScreen();
    }
  }

  moveWindowsToActiveScreen() {
    if (!this.currentDisplay || this.isScreenBeingShared) return;

    const { x: displayX, y: displayY, width: displayWidth } = this.currentDisplay.workArea;

    // Handle bound windows specially
    if (this.bindWindows) {
      const mainWindow = this.windows.get("main");
      const llmWindow = this.windows.get("llmResponse");

      if (mainWindow && llmWindow && !mainWindow.isDestroyed() && !llmWindow.isDestroyed()) {
        // Position bound windows on the new screen and ensure they appear on current desktop
        this.positionBoundWindows();
        if (mainWindow.isVisible()) this.showOnCurrentDesktop(mainWindow);
        if (llmWindow.isVisible()) this.showOnCurrentDesktop(llmWindow);
      }
    }

    this.windows.forEach((window, type) => {
      if (window && !window.isDestroyed()) {
        // Skip main and llmResponse if they're bound (already handled above)
        if (this.bindWindows && (type === "main" || type === "llmResponse")) {
          return;
        }

        const [windowWidth] = window.getSize();

        let newX, newY;

        // All windows positioned at top of screen
        const topMargin = 20;

        switch (type) {
          case "main":
            newX = displayX + 50;
            newY = displayY + topMargin;
            break;
          case "chat":
            newX = displayX + displayWidth - windowWidth - 50;
            newY = displayY + topMargin;
            break;
          case "skills":
            newX = displayX + 50;
            newY = displayY + topMargin + 100; // Slightly lower to avoid overlap
            break;
          case "llmResponse":
          case "settings":
            newX = displayX + (displayWidth - windowWidth) / 2;
            newY = displayY + topMargin;
            break;
          default:
            newX = displayX + 100;
            newY = displayY + topMargin;
        }

        window.setPosition(Math.round(newX), Math.round(newY));

        // Ensure always-on-top is maintained after moving
        if (process.platform === "darwin") {
          window.setAlwaysOnTop(true, SCREEN_SAVER_LEVEL, 1);
        } else {
          window.setAlwaysOnTop(true);
        }

        // Ensure window appears on current desktop if it's visible
        if (window.isVisible()) {
          this.showOnCurrentDesktop(window);
        }
      }
    });
  }

  setupDesktopTracking() {
    // MUCH less aggressive desktop tracking
    this.desktopWatcher = setInterval(() => {
      this.trackDesktopChanges();
    }, 10000); // Changed from 1500ms to 10000ms (10 seconds)
  }

  trackDesktopChanges() {
    if (this.isScreenBeingShared) return;

    // Simplified tracking - just log changes
    if (process.platform === "darwin") {
      const cursorPoint = screen.getCursorScreenPoint();
      const currentSpaceSignature = `${cursorPoint.x}_${cursorPoint.y}`;
      this.lastActiveSpace = currentSpaceSignature;
    }
  }

  // Public methods for manual screen sharing control
  enableScreenSharingMode() {
    this.startScreenSharingMode();
  }

  disableScreenSharingMode() {
    this.stopScreenSharingMode();
  }

  isInScreenSharingMode() {
    return this.isScreenBeingShared;
  }

  // Window binding management methods
  setWindowBinding(enabled: boolean) {
    this.bindWindows = enabled;

    if (enabled) {
      // Position bound windows when binding is enabled
      const mainWindow = this.windows.get("main");
      const llmWindow = this.windows.get("llmResponse");

      if (mainWindow && llmWindow) {
        this.positionBoundWindows();
      }
    }
    return this.bindWindows;
  }

  toggleWindowBinding() {
    return this.setWindowBinding(!this.bindWindows);
  }

  getWindowBindingStatus() {
    return {
      enabled: this.bindWindows,
      gap: this.windowGap,
      position: this.boundWindowsPosition,
    };
  }

  setWindowGap(gap: number) {
    this.windowGap = Math.max(0, gap);

    // Re-position if currently bound
    if (this.bindWindows) {
      this.positionBoundWindows();
    }

    return this.windowGap;
  }

  showChatWindow() {
    const existing = this.windows.get("chat");
    if (existing && !existing.isDestroyed()) {
      this.showOnCurrentDesktop(existing);
      return;
    }
    // Lazy-create on first use
    this.getOrCreateWindow("chat").then((win) => {
      if (win && !win.isDestroyed()) {
        this.showOnCurrentDesktop(win);
      }
    }).catch(() => { });
  }

  hideChatWindow() {
    const chatWindow = this.windows.get("chat");
    if (chatWindow && !chatWindow.isDestroyed()) {
      chatWindow.hide();
    }
  }

  handleRecordingStarted() {
    this.isRecording = true;
    this.showChatWindow();
    // Notify all windows about recording state
    this.broadcastToAllWindows("recording-started", {});
  }

  handleRecordingStopped() {
    this.isRecording = false;
    // Notify all windows about recording state
    this.broadcastToAllWindows("recording-stopped", {});
  }

  broadcastSkillChange(skill: string) {
    this.windows.forEach((window) => {
      if (!window.isDestroyed()) {
        window.webContents.send("skill-changed", { skill });
      }
    });
  }
}

export default new WindowManager();
