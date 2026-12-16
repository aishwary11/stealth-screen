import { BrowserWindow, screen, shell } from "electron";
import {
  delay,
  setAlwaysOnTopSafe,
  raiseAlwaysOnTop,
  enforceAlwaysOnTop as enforceAOT,
  SCREEN_SAVER_LEVEL,
  POPUP_MENU_LEVEL,
  COLOR_TRANSPARENT,
} from "../utils";
import * as config from "../core/config";

// macOS-only chrome fragments. Keeping the platform checks here means the
// per-window option objects stay declaration-only, with no nested branches.
const macAlwaysOnTopLevel = () =>
  process.platform === "darwin" ? { level: "floating" } : ({} as { level?: string });
const macWindowLevel = () => (process.platform === "darwin" ? "floating" : undefined);
const macPanelChrome = () =>
  process.platform === "darwin"
    ? { type: "panel", acceptFirstMouse: true, disableAutoHideCursor: true }
    : {};
const macInsetChrome = (extra: Record<string, unknown> = {}) =>
  process.platform === "darwin"
    ? {
        titleBarStyle: "hiddenInset",
        trafficLightPosition: { x: -100, y: -100 },
        acceptFirstMouse: true,
        ...extra,
      }
    : {};

class WindowManager {
  private readonly delay = delay;
  windows: Map<string, any> = new Map();
  activeWindow: string = "main";
  isInteractive: boolean = true;
  isVisible: boolean = false;
  currentDisplay: any = null;
  screenWatcher: any = null;
  desktopWatcher: any = null;
  lastActiveSpace: any = null;
  isScreenBeingShared: boolean = false;
  screenCaptureStatus: { available: any; lastError: any; lastCheckedAt: any } = {
    available: null,
    lastError: null,
    lastCheckedAt: null,
  };
  isInitialized: boolean = false;
  isInitializing: boolean = false;
  isRecording: boolean = false;
  lastEnforceTime: number = 0;
  enforceDebounceMs: number = 1000;
  focusLocked: boolean = false;
  bindWindows: boolean = true;
  windowGap: number = 10;
  boundWindowsPosition: { x: number; y: number } = { x: 0, y: 0 };
  windowConfigs: Record<string, any> = {};
  _cursorCssNone: string = "";
  _cursorCssDefault: string = "";
  _warnedNoContentProtection: boolean = false;
  _enforcementTimer: ReturnType<typeof setInterval> | null = null;
  constructor() {
    this.windows = new Map();
    this.activeWindow = "main";
    this.isInteractive = true; // main toolbar always interactive; overlays go stealth separately
    this.isVisible = false;
    this.currentDisplay = null;
    this.screenWatcher = null;
    this.desktopWatcher = null;
    this.lastActiveSpace = null;
    this.isScreenBeingShared = false;
    this.screenCaptureStatus = {
      available: null,
      lastError: null,
      lastCheckedAt: null,
    };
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
        title: config.get("app.name"),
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
        // setSize() height then maps 1:1 to the renderer's content height,
        // which is what makes content-driven auto-fit exact.
        useContentSize: true,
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

  async initializeWindows(options: { showMainWindow?: boolean } = {}) {
    const { showMainWindow = true } = options;
    if (this.isInitialized || this.isInitializing) {
      return;
    }

    this.isInitializing = true;

    try {
      // Never auto-show during creation: `showMainWindow()` below is the
      // single show path, so the overlay can't flash twice at boot or
      // appear before first-run onboarding has finished.
      await this.createMainWindow();
      await this.createLLMResponseWindow();

      this.setupWindowEventHandlers();
      this.setupScreenTracking();

      // Keep main toolbar interactive (buttons, drag).
      // Apply stealth (cursor:none + click-through) only to overlay windows.
      this.applyStealthToOverlays();

      // One shared timer keeps always-on-top + capture exclusion asserted.
      this._startEnforcementHeartbeat();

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

  /**
   * Enforce always-on-top at the most aggressive level the current platform
   * supports, falling back to a still-strong level if the OS rejects it.
   */
  setAlwaysOnTopEffective(window: Electron.BrowserWindow) {
    if (process.platform === "darwin") {
      try {
        window.setAlwaysOnTop(true, SCREEN_SAVER_LEVEL as any, 2);
      } catch (error) {
        console.error("Error setting always-on-top for main window:", error);
        window.setAlwaysOnTop(true, "floating", 2);
      }
    } else {
      raiseAlwaysOnTop(window);
    }
  }

  async showMainWindow() {
    const mainWindow = this.windows.get("main");
    if (!mainWindow) return;

    // Immediate always-on-top enforcement for main window
    this.setAlwaysOnTopEffective(mainWindow);

    // macOS resolves the active space asynchronously, so give it a beat
    // before asking the window to appear. Other platforms show right away.
    if (process.platform === "darwin") await this.delay(100);
    this.showOnCurrentDesktop(mainWindow);

    this.isVisible = true;
    // Notify renderer to refresh speech availability
    mainWindow.webContents.send("main-window-shown", {});
  }

  async createMainWindow() {
    if (this.windows.has("main")) {
      return this.windows.get("main");
    }
    const window = await this.createWindow("main", false); // Don't show during creation
    this.windows.set("main", window);
    this.setAlwaysOnTopEffective(window);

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

  async createWindow(type: string, showOnCreate = false) {
    const windowConfig = (this.windowConfigs as any)[type];
    const browserWindowOptions = this._buildWindowOptions(type, windowConfig);

    const window = new BrowserWindow(
      browserWindowOptions as unknown as Electron.BrowserWindowConstructorOptions,
    );
    await this._finishWindowSetup(window, type, windowConfig, showOnCreate);
    return window;
  }

  /**
   * Assemble the Electron constructor options for a window type: the shared
   * base options plus the per-type chrome and Windows-specific tweaks.
   */
  _buildWindowOptions(type: string, windowConfig: any) {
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
      ...macAlwaysOnTopLevel(),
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
        level: macWindowLevel(),
        // Additional macOS flags for better always-on-top behavior
        ...macPanelChrome(),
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
        level: macWindowLevel(),
        ...macPanelChrome(),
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
        ...macInsetChrome({ disableAutoHideCursor: true }),
        level: macWindowLevel(),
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
        ...macInsetChrome(),
        level: macWindowLevel(),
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
        ...macInsetChrome(),
        level: macWindowLevel(),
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
        level: macWindowLevel(),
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

    return browserWindowOptions;
  }

  /** Post-construction wiring shared by every window type. */
  async _finishWindowSetup(
    window: Electron.BrowserWindow,
    type: string,
    windowConfig: any,
    showOnCreate: boolean,
  ) {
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
    await this._applyStealthInteraction(window, type);

    // Horizontal-only resize behavior for main overlay window
    if (type === "main") {
      this._wireMainWindowResize(window, windowConfig);
    }

    // Show window on current desktop if requested
    if (showOnCreate) {
      this.showOnCurrentDesktop(window);
    }
  }

  /**
   * The toolbar stays interactive; overlay windows start click-through with a
   * hidden cursor so the pointer stays relative to the app underneath.
   */
  async _applyStealthInteraction(window: any, type: string) {
    if (type === "main" || !this._isOverlayType(type)) {
      window.setIgnoreMouseEvents(false);
      return;
    }
    window.setIgnoreMouseEvents(true);
    try {
      await window.webContents.insertCSS(this._cursorCssNone);
    } catch (error) {
      console.error("Error:", error); /* logged */
    }
  }

  /**
   * Main toolbar resizes horizontally only. Height is managed dynamically, so
   * every user resize clamps the width and keeps the current content height.
   */
  _wireMainWindowResize(window: any, windowConfig: any) {
    try {
      // Small practical minimum width so it can collapse to roughly one icon width
      if (typeof window.setMinimumSize === "function") {
        // Set a conservative minimum width; height will be adjusted via IPC as needed
        window.setMinimumSize(60, windowConfig.height);
      }

      window.on("will-resize", (event: any, newBounds: any) =>
        this._clampMainWindowWidth(window, event, newBounds),
      );

      // When resized (by user or programmatically), keep bound windows aligned at top
      window.on("resize", () => {
        if (this.bindWindows) {
          this.positionBoundWindows();
        }
      });
    } catch (_error) {
      /* ignore — the window is being torn down */
    }
  }

  /** Clamp a main-window resize to the allowed width range, preserving height. */
  _clampMainWindowWidth(window: any, event: any, newBounds: any) {
    try {
      const [, currentContentHeight] = window.getContentSize();
      event.preventDefault();
      window.setContentSize(this._mainWidth(newBounds.width), Math.max(1, currentContentHeight));
    } catch (error) {
      console.error("Error resizing window by content size:", error);
      try {
        const [, currentWindowHeight] = window.getSize();
        event.preventDefault();
        window.setSize(this._mainWidth(newBounds.width), Math.max(1, currentWindowHeight));
      } catch (fallbackError) {
        console.error("Error resizing window during fallback:", fallbackError);
      }
    }
  }

  /** Desired width for a main-window resize, clamped to the configured range. */
  _mainWidth(width: any) {
    const minW = 60;
    const maxW = this.windowConfigs.main.width;
    return Math.max(minW, Math.min(maxW, Math.round(width || minW)));
  }

  async applyStealthMeasures(window: Electron.BrowserWindow) {
    // Enforce the platform's most effective always-on-top level
    await this._enforceInitialAotLevel(window);

    // Ensure window appears on all workspaces/desktops initially
    window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

    // Hide from taskbar to maintain stealth
    window.setSkipTaskbar(true);

    // Hide cursor when in stealth mode; restore in interactive mode
    await this._injectStealthCursor(window);

    this._enableContentProtection(window);

    // More aggressive event listeners to maintain always-on-top behavior
    const enforceAlwaysOnTop = async () => {
      if (!window.isDestroyed()) {
        try {
          if (process.platform === "darwin") {
            // Try multiple levels on macOS
            window.setAlwaysOnTop(true, "floating", 1);
            await this.delay(50);
            if (!window.isDestroyed()) window.setAlwaysOnTop(true, SCREEN_SAVER_LEVEL, 1);
          } else {
            raiseAlwaysOnTop(window);
          }
        } catch (error) {
          console.error("Error setting always-on-top level:", error);
        }
      }
    };

    // Event-based enforcement. macOS can drop an always-on-top level shortly
    // after a window event, so re-assert a few times as the OS settles. Other
    // platforms keep the flag once set — one immediate re-assert per event.
    const reassertAlwaysOnTop = async (intervals: number[]) => {
      for (const ms of intervals) {
        await this.delay(ms);
        enforceAlwaysOnTop();
      }
    };

    const ENFORCE_INTERVALS: Record<string, number[]> = {
      blur: [50, 200, 500],
      show: [50, 200],
      focus: [50],
      restore: [50],
    };
    for (const [eventName, intervals] of Object.entries(ENFORCE_INTERVALS)) {
      (window as any).on(eventName, () => {
        if (process.platform === "darwin") reassertAlwaysOnTop(intervals);
        else enforceAlwaysOnTop();
      });
    }

    // Periodic enforcement runs on ONE shared timer (see _enforceAllWindows);
    // per-window work here is limited to event-driven re-assertions, which
    // macOS needs (levels can drop after window events) and other platforms
    // keep as a cheap one-shot.
  }

  /**
   * One shared heartbeat for all windows: re-asserts always-on-top and
   * capture exclusion. macOS silently drops always-on-top levels, so it gets
   * a tight 3s loop; Windows/Linux honour the flags and only need a slow
   * sanity net. Event-driven re-assertions above handle transitions.
   */
  _startEnforcementHeartbeat() {
    if (this._enforcementTimer) {
      return; // already running
    }
    // Windows/Linux: a fullscreen or topmost app can take the top of the
    // topmost band at any moment, so re-raise every 2 s (a real z-order
    // transition, see raiseAlwaysOnTop) to return above it within a moment.
    // macOS levels drop after events too, so it keeps its 3 s loop.
    const heartbeatMs = process.platform === "darwin" ? 3000 : 2000;
    // Capture exclusion only needs the slow sanity net (30 s) on win32/linux;
    // macOS keeps re-asserting it every tick as before.
    const repairEvery = process.platform === "darwin" ? 1 : 15;
    let tick = 0;
    this._enforcementTimer = setInterval(() => {
      tick += 1;
      const repairProtection = tick % repairEvery === 0;
      let alive = 0;
      this.windows.forEach((window) => {
        if (window.isDestroyed()) return;
        alive += 1;
        try {
          if (process.platform === "darwin") {
            window.setAlwaysOnTop(true, "floating", 1);
          } else {
            raiseAlwaysOnTop(window);
          }
          // Cheap insurance: re-assert capture exclusion in case anything
          // (graphics driver reset, third-party tool) cleared the flag.
          if (repairProtection) this._repairContentProtection(window);
        } catch (error) {
          console.error("Error in enforcement heartbeat:", error);
        }
      });
      // Self-retire when the last window dies (app teardown).
      if (alive === 0 && this._enforcementTimer) {
        clearInterval(this._enforcementTimer);
        this._enforcementTimer = null;
      }
    }, heartbeatMs);
  }

  /** Stop the shared enforcement heartbeat (used by destroyAllWindows). */
  _stopEnforcementHeartbeat() {
    if (this._enforcementTimer) {
      clearInterval(this._enforcementTimer);
      this._enforcementTimer = null;
    }
  }

  /** macOS: take the strongest level the OS accepts, then settle it. */
  async _enforceMacAotLevel(window: Electron.BrowserWindow) {
    // Try the most aggressive levels first
    const levels = [
      SCREEN_SAVER_LEVEL, // Highest level
      POPUP_MENU_LEVEL, // Menu level
      "modal-panel", // Modal panel level
      "floating", // Floating level
      "normal", // Fallback to normal with alwaysOnTop
    ];
    for (const level of levels) {
      try {
        window.setAlwaysOnTop(true, level as any, 1);
        await this.delay(200);
        if (!window.isDestroyed()) await this._settleAotLevel(window);
        return;
      } catch (error) {
        console.error("Error", error);
      }
    }
    window.setAlwaysOnTop(true);
    await this.delay(200);
    if (!window.isDestroyed()) await this._settleAotLevel(window);
  }

  /** macOS can drop a freshly-set level; toggling it once makes the OS re-apply it. */
  async _settleAotLevel(window: Electron.BrowserWindow) {
    try {
      window.setAlwaysOnTop(false);
      await this.delay(50);
      if (!window.isDestroyed()) window.setAlwaysOnTop(true, "floating", 1);
    } catch (error) {
      console.error("Error", error);
    }
  }

  /** macOS cascade or plain always-on-top enforcement, whichever the platform supports. */
  async _enforceInitialAotLevel(window: Electron.BrowserWindow) {
    if (process.platform !== "darwin") {
      raiseAlwaysOnTop(window);
      return;
    }
    try {
      await this._enforceMacAotLevel(window);
    } catch (error) {
      console.error("Error setting always-on-top level:", error);
      window.setAlwaysOnTop(true);
    }
  }

  /** Hide the cursor over an overlay window while stealth is active. */
  async _injectStealthCursor(window: Electron.BrowserWindow) {
    const CURSOR_CSS_NONE = `*, *::before, *::after { cursor: none !important; }`;
    const CURSOR_CSS_DEFAULT = `*, *::before, *::after { cursor: default !important; }`;
    this._cursorCssNone = CURSOR_CSS_NONE;
    this._cursorCssDefault = CURSOR_CSS_DEFAULT;
    try {
      await window.webContents.insertCSS(this.isInteractive ? CURSOR_CSS_DEFAULT : CURSOR_CSS_NONE);
    } catch (_error) {
      /* webContents may not be ready yet */
    }

    // Re-inject after page load to guarantee the override sticks
    window.webContents.on("dom-ready", async () => {
      if (!window.isDestroyed()) {
        try {
          await window.webContents.insertCSS(
            this.isInteractive ? this._cursorCssDefault : this._cursorCssNone,
          );
        } catch (error) {
          console.error("Error:", error); /* logged */
        }
      }
    });
  }

  /** Make the window invisible to screen capture and screen shares. */
  _enableContentProtection(window: Electron.BrowserWindow) {
    try {
      window.setContentProtection(true);
      if (process.platform === "linux" && !this._warnedNoContentProtection) {
        this._warnedNoContentProtection = true;
      }
    } catch (error) {
      console.error("Error setting content protection:", error);
    }
  }

  /**
   * Re-assert capture exclusion with a forced false→true transition.
   *
   * Measured live on Windows 11: if DWM latches a bad capture path for a
   * boot, NO amount of in-session flag manipulation repairs it — the toggle
   * included; only a fresh process measures clean. What this toggle does
   * guarantee is that the OS-level SetWindowDisplayAffinity call actually
   * transitions each tick (a bare true→true re-assert may be cached away by
   * Electron), covering genuine flag clears by driver resets or third-party
   * tools. Both calls run synchronously in the same tick, so the compositor
   * never presents the unprotected intermediate state.
   */
  _repairContentProtection(window: Electron.BrowserWindow) {
    try {
      if (process.platform === "win32") {
        window.setContentProtection(false);
      }
      window.setContentProtection(true);
    } catch (error) {
      console.error("Error repairing content protection:", error);
    }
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
      llmResponse: { x: displayX + screenWidth - windowWidth - 20, y: displayY + topMargin },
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

    // Right-aligned stack: both windows hug the top-right corner so the
    // coding answer sits where the eye already is, leaving the center of
    // the screen to the app being used.
    const rightMargin = 20;
    const rightEdge = displayX + screenWidth - rightMargin;

    const adjustedMainX = Math.max(displayX, rightEdge - mainWidth);
    const adjustedLlmX = Math.max(displayX, rightEdge - llmWidth);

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

  async showOnCurrentDesktop(win: any) {
    if (!win || win.isDestroyed()) return;

    const llmWin = this.windows.get("llmResponse");
    const isLLM = llmWin && !llmWin.isDestroyed() && win.id === llmWin.id;

    win.setSkipTaskbar(true);

    const aotSafe = () => setAlwaysOnTopSafe(win);

    if (process.platform === "darwin") {
      win.hide();
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
      aotSafe();

      await this.delay(50);
      if (win.isDestroyed()) return;
      win.show();
      win.focus();
      win.setSkipTaskbar(true);
      aotSafe();

      await this.delay(100);
      if (!win.isDestroyed()) aotSafe();

      await this.delay(200);
      if (win.isDestroyed()) return;
      if (!isLLM) win.setVisibleOnAllWorkspaces(false);
      aotSafe();
    } else {
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
      win.setAlwaysOnTop(true, SCREEN_SAVER_LEVEL as any);
      win.show();
      // Exclusion is composition-deferred, and a hide/show cycle (including
      // the stealth check's own) can present a frame without it. Re-assert as
      // part of every show so the frame the window first appears in is already
      // excluded, instead of waiting for the 30s enforcement heartbeat.
      this._enableContentProtection(win);
      win.focus();
      win.setSkipTaskbar(true);

      // Post-show re-assert for Windows/Linux: the flag sticks immediately,
      // so it runs off the caller's path instead of blocking every show.
      setTimeout(() => {
        if (win.isDestroyed()) return;
        if (!isLLM) win.setVisibleOnAllWorkspaces(false);
        this._enableContentProtection(win);
        raiseAlwaysOnTop(win);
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

      window.on("show", () => {});

      window.on("hide", () => {});

      // Handle window minimize attempts
      window.on("minimize", (event: any) => {
        event.preventDefault();
      });

      window.on("restore", () => {
        // Simplified restore handling
      });
    });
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
      this.getOrCreateWindow(windowType)
        .then((win) => {
          if (win && !win.isDestroyed()) {
            this.showOnCurrentDesktop(win);
            this.activeWindow = windowType;
          }
        })
        .catch((error) => {
          console.error("Error creating window:", error);
        });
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
        } catch (error) {
          console.error("Error:", error); /* logged */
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
        } catch (error) {
          console.error("Error:", error); /* logged */
        }
      } else {
        window.setIgnoreMouseEvents(!interactive);
        try {
          window.webContents.insertCSS(cursorCss);
        } catch (error) {
          console.error("Error:", error); /* logged */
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
  async enforceAlwaysOnTopForAllWindows() {
    for (const [, window] of this.windows) {
      await enforceAOT(window, this.delay.bind(this));
    }
  }

  // Public method to manually enforce always-on-top for all windows
  async forceAlwaysOnTopForAllWindows() {
    this.enforceAlwaysOnTopForAllWindows();
  }

  // Debug method to test and verify always-on-top functionality
  async testAlwaysOnTopForAllWindows() {
    const results = {};

    for (const [type, window] of this.windows) {
      if (window.isDestroyed()) continue;
      try {
        const isAlwaysOnTop = window.isAlwaysOnTop();

        if (process.platform === "darwin") {
          window.setAlwaysOnTop(true, SCREEN_SAVER_LEVEL, 2);
          await this.delay(50);
          if (!window.isDestroyed()) {
            window.setAlwaysOnTop(true, POPUP_MENU_LEVEL, 2);
            await this.delay(50);
            if (!window.isDestroyed()) window.setAlwaysOnTop(true, "floating", 2);
          }
        } else {
          raiseAlwaysOnTop(window);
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
    }

    return results;
  }

  showLLMResponse(content: string, metadata: Record<string, unknown> = {}) {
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
      // While the model is thinking the window is just an "Analyzing" chip:
      // a compact pane reads better than a large empty panel, and the answer
      // grows the window back to full width when it arrives.
      this.resizeLLMLoadingWindow();
      llmWindow.webContents.send("show-loading");
      this.showOnCurrentDesktop(llmWindow);

      // Position bound windows when LLM loading is shown
      if (this.bindWindows) {
        this.positionBoundWindows();
      }
    }
  }

  /** Compact "Analyzing" size; the answer's auto-fit replaces it. */
  resizeLLMLoadingWindow(): void {
    const llmWindow = this.windows.get("llmResponse");
    if (!llmWindow || llmWindow.isDestroyed() || this.isScreenBeingShared) return;
    const display = this.currentDisplay || screen.getPrimaryDisplay();
    const { width: screenWidth } = display.workArea || display.workAreaSize;
    llmWindow.setSize(Math.min(420, Math.round(screenWidth * 0.4)), 120);
  }

  hideLLMResponse(): void {
    const llmWindow = this.windows.get("llmResponse");
    if (llmWindow) {
      llmWindow.hide();
    }
  }

  async showSettings() {
    if (this.isScreenBeingShared) return;

    const existing = this.windows.get("settings");
    if (existing && !existing.isDestroyed()) {
      this.showOnCurrentDesktop(existing);
      this.centerWindow(existing);
      existing.webContents.send("settings-window-shown");
      return;
    }
    // Lazy-create on first use
    try {
      const win = await this.getOrCreateWindow("settings");
      if (win && !win.isDestroyed()) {
        this.showOnCurrentDesktop(win);
        this.centerWindow(win);
        if (!win.isDestroyed()) win.webContents.send("settings-window-shown");
      }
    } catch (error) {
      console.error("Error creating settings window:", error);
    }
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
      onboardingWindow.webContents.once("did-finish-load", () => {});
    }

    this.showOnCurrentDesktop(onboardingWindow);
    this.centerWindow(onboardingWindow);
    onboardingWindow.focus();
    return onboardingWindow;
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
      // Keep the answer window pinned to the top-right edge (matches the
      // unbound position policy) instead of re-centering after a resize.
      const display = this.currentDisplay || screen.getPrimaryDisplay();
      const {
        x: displayX,
        y: displayY,
        width: screenWidth,
      } = display.workArea || display.workAreaSize;
      const [llmWidth] = llmWindow.getSize();
      llmWindow.setPosition(
        Math.max(displayX, displayX + screenWidth - llmWidth - 20),
        displayY + 20,
      );
    }
  }

  calculateOptimalWindowSize(contentMetrics: any) {
    const display = this.currentDisplay || screen.getPrimaryDisplay();
    const { width: screenWidth, height: screenHeight } = display.workArea || display.workAreaSize;

    // Fixed width - never shrink or grow based on content
    const width = Math.min(840, screenWidth * 0.85);
    let height = 480;

    if (contentMetrics && typeof contentMetrics === "object") {
      // Prefer the real rendered content height (auto-fit, grows and shrinks);
      // fall back to the line-count estimate when not provided. The renderer
      // already includes the panel and layout padding, so this is only slack.
      const contentHeight = Number(contentMetrics.contentHeight);
      const lineCount = Number(contentMetrics.lineCount) || 20;
      if (contentHeight > 0) {
        height = Math.min(Math.max(contentHeight + 4, 200), screenHeight * 0.8);
      } else {
        height = Math.min(Math.max(lineCount * 22 + 56, 240), screenHeight * 0.8);
      }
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

    this._stopEnforcementHeartbeat();

    // Clean up all watchers
    if (this.screenWatcher) {
      clearInterval(this.screenWatcher);
      this.screenWatcher = null;
    }

    if (this.desktopWatcher) {
      clearInterval(this.desktopWatcher);
      this.desktopWatcher = null;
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

    // Poll cursor → display mapping; a no-op unless the display changed.
    this.screenWatcher = setInterval(() => {
      this.trackActiveScreen();
    }, 5000);

    // SIMPLIFIED desktop tracking
    this.setupDesktopTracking();
  }

  async handleDisplayChange() {
    await this.delay(500);
    this.moveWindowsToActiveScreen();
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
            newX = displayX + displayWidth - windowWidth - 20;
            newY = displayY + topMargin;
            break;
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
          raiseAlwaysOnTop(window);
        }

        // Ensure window appears on current desktop if it's visible
        if (window.isVisible()) {
          this.showOnCurrentDesktop(window);
        }
      }
    });
  }

  setupDesktopTracking() {
    // trackDesktopChanges() is macOS-only (it feeds the space/cascade
    // logic); on other platforms this loop would be a pure no-op.
    if (process.platform !== "darwin") {
      return;
    }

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
    this.getOrCreateWindow("chat")
      .then((win) => {
        if (win && !win.isDestroyed()) {
          this.showOnCurrentDesktop(win);
        }
      })
      .catch((error) => {
        console.error("Error creating chat window:", error);
      });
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
}

export default new WindowManager();
