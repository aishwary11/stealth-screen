// @ts-nocheck
import "dotenv/config";

import { app, BrowserWindow, clipboard, globalShortcut, ipcMain, session, shell } from "electron";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CAPTURE_STEALTH, describeCapabilities } from "../core/stealth-capabilities";

// IPC channel name constants — eliminates sonarjs/no-duplicate-string
const IPC_SPEECH_AVAILABILITY = "speech-availability";
const IPC_TRANSCRIPTION_RECEIVED = "transcription-received";
const IPC_SKILL_UPDATED = "skill-updated";

function resolveEnvPath() {
  try {
    const userDataEnv = path.join(app.getPath("userData"), ".env");
    const projectEnv = path.join(process.cwd(), ".env");
    if (!fs.existsSync(userDataEnv) && fs.existsSync(projectEnv)) {
      return projectEnv;
    }
    return userDataEnv;
  } catch (error) {
    // On packaged macOS builds, app.getPath() may throw
    console.error("Could not resolve the userData .env path:", error);
    return path.join(process.cwd(), ".env");
  }
}
const ENV_PATH = resolveEnvPath();
if (process.platform === "linux") {
  // On Linux, disable GPU entirely since screen capture stealth isn't needed
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch("disable-gpu");
  app.commandLine.appendSwitch("disable-gpu-compositing");
  app.commandLine.appendSwitch("disable-software-rasterizer");
  app.commandLine.appendSwitch("disable-gpu-sandbox");
  app.commandLine.appendSwitch("in-process-gpu");
}

// Keep Chromium network noise out of the terminal; app-level logs still go through Winston.
app.commandLine.appendSwitch("log-level", "3");
app.commandLine.appendSwitch("disable-background-networking");
app.commandLine.appendSwitch("disable-component-update");
app.commandLine.appendSwitch("disable-domain-reliability");
app.commandLine.appendSwitch("no-pings");
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
app.commandLine.appendSwitch("disable-speech-synthesis");
app.commandLine.appendSwitch("mute-audio");

import { decideCertificateVerdict } from "../core/cert-policy";
import * as config from "../core/config";
import { FirstRunManager } from "../core/first-run";
import { runStealthCheck } from "../core/stealth";

process.on("uncaughtException", (err) => {
  console.error("[FATAL] uncaughtException:", err);
});
process.on("unhandledRejection", (reason) => {
  console.error("[FATAL] unhandledRejection:", reason);
});

// Services
// Screen capture (image-based)
import captureService from "../services/capture";
import llmService from "../services/llm";
import speechService from "../services/speech";

import * as llmOrchestrator from "../services/llm-orchestrator";
import * as settingsManager from "./settings-manager";
import * as skillNavigator from "./skill-navigator";
import * as stealthManager from "./stealth-manager";
import * as voiceRouter from "./voice-router";

// Managers
import { WhisperInstaller } from "../core/whisper-installer";
import sessionManager from "./session-manager";
import windowManager from "./window-manager";

// Portable builds: dotenv/config loads from process.cwd() which may not
// contain the .env file. Reload env vars from the resolved ENV_PATH so
// the LLM and speech services find their API keys at module-init time.
try {
  const dotenv = require("dotenv");
  dotenv.config({ path: ENV_PATH });
} catch (_error) {
  /* ENV_PATH may not exist yet */
}
// Reinitialize LLM client now that env vars are loaded from the correct path
llmService.initializeClient();

class ApplicationController {
  isReady = false;
  starting = false;
  activeSkill: string = "capture";
  ocrInFlight = false;
  codingLanguage: string = config.get("app.defaultCodingLanguage");
  speechAvailable = false;
  _utteranceBuffer = "";
  _utteranceTimer: ReturnType<typeof setTimeout> | null = null;
  _utteranceDispatchInFlight = false;
  _utteranceCoalesceMs = 800;
  firstRunManager: any = null as any;
  _whisperInstaller: any = null as any;
  isFirstRun = false;
  _lastStealthCheck: any = null;

  constructor() {
    this.isReady = false;

    // Rotation must survive restarts: when the key cursor advances,
    // rewrite GEMINI_API_KEY rotated-to-front in the .env this app loads.
    config.setKeyRotationListener((service, reordered) => {
      if (service !== "GEMINI") return;
      process.env.GEMINI_API_KEY = reordered;
      this.persistEnvUpdates({ GEMINI_API_KEY: reordered });
    });
    this.starting = false;
    this.activeSkill = "capture";
    // Default to the configured language so the app opens with the expected language
    this.codingLanguage = config.get("app.defaultCodingLanguage");
    this.speechAvailable = false;

    // Utterance coalescing: VAD emits a transcript per natural pause, but a
    // single spoken question can still arrive as a few fragments (mid-thought
    // pauses). We buffer fragments and debounce so one question yields one LLM
    // call instead of several slow, half-answered ones.
    this._utteranceBuffer = "";
    this._utteranceTimer = null;
    this._utteranceDispatchInFlight = false;
    this._utteranceCoalesceMs = 800;

    // First-run onboarding: detects missing .env / API key and triggers
    // a settings-window prompt on first launch so users don't have to
    // dig through docs to figure out they need a Gemini API key.
    this.firstRunManager = new FirstRunManager({
      // .env and the sentinel both live in userData so they survive cwd
      // changes and read-only install dirs (the app may be launched from
      // any directory). ENV_PATH is the same file dotenv loaded at startup
      // and that persistEnvUpdates() writes to.
      envPath: ENV_PATH,
      sentinelPath: path.join(app.getPath("userData"), ".stealth-screen-firstrun-completed"),
    });
    // Lazily-initialised in getWhisperInstaller() so tests can mock
    // the constructor without polluting main-process startup.
    this._whisperInstaller = null;
    this.isFirstRun = false;

    this.setupStealth();
    this.setupEventHandlers();
  }

  setupStealth() {
    stealthManager.setupStealth(config, app);
  }

  setupEventHandlers() {
    app.whenReady().then(() => this.onAppReady());
    app.on("window-all-closed", () => this.onWindowAllClosed());
    app.on("activate", () => this.onActivate());
    app.on("will-quit", () => this.onWillQuit());
    this.setupIPCHandlers();
    this.setupServiceEventHandlers();
  }

  handleSecondInstance() {
    const focusExistingWindows = () => {
      try {
        const mainWindow = windowManager.getWindow("main");
        if (mainWindow) {
          if (mainWindow.isMinimized?.()) {
            mainWindow.restore();
          }
          windowManager.showAllWindows();
          windowManager.showOnCurrentDesktop(mainWindow);
          mainWindow.focus();
          return;
        }
        if (this.isReady) {
          windowManager.showAllWindows();
        }
      } catch (error) {
        console.error("Failed to show main window:", error);
      }
    };
    if (app.isReady()) {
      focusExistingWindows();
    } else {
      app.whenReady().then(focusExistingWindows);
    }
  }

  async onAppReady() {
    if (this.starting || this.isReady) {
      return;
    }
    this.starting = true;
    // Force stealth mode IMMEDIATELY when app is ready
    app.setName("Terminal ");
    process.title = "Terminal ";
    this._logStealthCapabilities();
    try {
      this.setupPermissions();
      this.setupNetworkConfiguration();
      // First-run onboarding: ensure .env exists and read status once
      // so we can decide whether to defer showing the main overlay.
      const status = this._initializeFirstRun();
      await windowManager.initializeWindows({ showMainWindow: !status.needsOnboarding });
      this.setupGlobalShortcuts();
      // Initialize default stealth mode with terminal icon
      this.updateAppIcon("terminal");
      this.starting = false;
      this.isReady = true;
      await this._startFirstRunFlow(status);
      // Prove capture stealth at boot (fire and forget): the check shows
      // and hides the overlays once, measures, and caches the verdict.
      // Fine to run on first run too — the wizard sits above the overlays.
      void this.runBootStealthCheck();
      sessionManager.addEvent("Application started");
    } catch (error) {
      console.error("Startup failed:", error);
      this.starting = false;
      app.quit();
    }
  }

  /** Warn once at boot when the platform cannot hide windows from screen capture. */
  _logStealthCapabilities() {
    const caps = (0, describeCapabilities)({ platform: process.platform, release: os.release() });
    const slog = (msg) => process.stderr.write("[Stealth Screen] " + msg + String.fromCharCode(10));
    if (caps.captureStealth === CAPTURE_STEALTH.NONE) {
      slog("[Stealth] WARNING: Screen capture protection is NOT available on this platform.");
      if (caps.reason) slog("[Stealth] " + caps.reason);
    } else if (caps.captureStealth === CAPTURE_STEALTH.DEGRADED) {
      slog(
        "[Stealth] WARNING: Screen capture protection is degraded — windows will appear as black rectangles in captures.",
      );
      if (caps.reason) slog("[Stealth] " + caps.reason);
    } else {
      slog(
        "[Stealth] Screen capture protection is FULL — windows are hidden from screen captures.",
      );
    }
  }

  /** Ensure .env exists and report whether the onboarding wizard should run. */
  _initializeFirstRun() {
    try {
      this.firstRunManager.ensureEnv();
      const status = this.firstRunManager.getStatus();
      this.isFirstRun = status.needsOnboarding;
      return status;
    } catch (error) {
      console.error("First-run detection failed:", error);
      this.isFirstRun = false;
      return { needsOnboarding: false };
    }
  }

  /** Show the onboarding wizard on first run, otherwise mark first-run done. */
  async _startFirstRunFlow(status) {
    if (!this.isFirstRun) {
      // Already configured — mark completed so we never nag again.
      this.firstRunManager.markCompleted();
      return;
    }
    try {
      await windowManager.showOnboarding();
      windowManager.broadcastToAllWindows("first-run", status);
    } catch (error) {
      console.error("Error showing onboarding:", error);
      try {
        await windowManager.showSettings();
      } catch (settingsError) {
        console.error("Error showing settings:", settingsError);
      }
    }
  }
  /** One automatic capture-stealth verification per session, at boot. */
  async runBootStealthCheck() {
    try {
      await this.waitForOverlaysPainted();
      await this._runAndShowStealthCheck(true);
    } catch (error) {
      process.stderr.write("[Stealth] boot check failed: " + error.message + "\r\n");
    }
  }
  /**
   * Wait until the toolbar has actually painted before photographing it —
   * a fixed sleep either fires too early (measuring a half-painted window)
   * or wastes boot time. The short settle covers the compositor presenting
   * the first frame after load finishes.
   */
  async waitForOverlaysPainted() {
    const mainWindow = windowManager.getWindow("main");
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents.isLoading()) {
      await new Promise((resolve) => {
        mainWindow.webContents.once("did-finish-load", () => resolve());
      });
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  /**
   * Run the capture-stealth check, cache + log the result, and (optionally)
   * surface it on the toolbar. Bad verdicts always show as a warning; good
   * verdicts only show when explicitly requested (hotkey/manual check).
   */
  async _runAndShowStealthCheck(isBoot) {
    const r = await (0, runStealthCheck)((type) => windowManager.getWindow(type));
    this._lastStealthCheck = r;
    const line =
      `[Stealth] ${isBoot ? "boot" : "manual"} check verdict=${r.verdict}` +
      (r.worstWindow ? ` window=${r.worstWindow}` : "") +
      (r.reason ? ` — ${r.reason}` : "");
    process.stderr.write(line + "\r\n");
    const isBad = r.verdict === "unprotected" || r.verdict === "degraded";
    if (isBoot && isBad) {
      process.stderr.write(
        "[Stealth] WARNING: overlays may be visible in screen shares. Run the check in Settings.\r\n",
      );
    }
    // Show on the toolbar for: any bad verdict, or any explicit (non-boot) run.
    if (!isBoot || isBad) {
      windowManager.broadcastToAllWindows("stealth-verdict", {
        verdict: r.verdict,
        reason: r.reason,
      });
    }
    return r;
  }

  setupNetworkConfiguration() {
    // Configure session to handle network requests better
    const ses = session.defaultSession;
    // Allow HTTPS requests to Google APIs
    ses.webRequest.onBeforeSendHeaders((details, callback) => {
      if (details.url.includes("generativelanguage.googleapis.com")) {
        const platformUA =
          process.platform === "darwin"
            ? "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.6261.156 Safari/537.36"
            : "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.6261.156 Safari/537.36";
        details.requestHeaders["User-Agent"] = platformUA;
      }
      callback({ requestHeaders: details.requestHeaders });
    });
    ses.setCertificateVerifyProc((request, callback) => {
      const verdict = (0, decideCertificateVerdict)(request);
      callback(verdict.code);
    });
  }

  setupPermissions() {
    const appSession = session.defaultSession;
    const isTrustedAppContents = (webContents) => {
      if (!webContents || webContents.isDestroyed()) {
        return false;
      }
      try {
        const url = webContents.getURL();
        if (!url) return true;
        const pagePath = path.resolve((0, fileURLToPath)(webContents.getURL()));
        const appRoot = path.resolve(__dirname);
        const normalizeForComparison = (value) =>
          process.platform === "win32" ? value.toLowerCase() : value;
        const page = normalizeForComparison(pagePath);
        const root = normalizeForComparison(appRoot + path.sep);
        return page.startsWith(root);
      } catch (error) {
        console.error("Error occurred while checking trusted app contents:", error);
        return false;
      }
    };
    appSession.setPermissionCheckHandler(
      (webContents, permission, _requestingOrigin, details = {}) => {
        if (!isTrustedAppContents(webContents)) {
          return false;
        }
        if (permission === "media") {
          return !details.mediaType || details.mediaType === "audio";
        }
        return permission === "display-capture";
      },
    );
    appSession.setPermissionRequestHandler((webContents, permission, callback, details = {}) => {
      let granted = false;
      if (isTrustedAppContents(webContents)) {
        if (permission === "media") {
          const mediaTypes = Array.isArray(details.mediaTypes) ? details.mediaTypes : [];
          granted = mediaTypes.length === 0 || mediaTypes.includes("audio");
        } else {
          granted = permission === "display-capture";
        }
      }
      callback(granted);
    });
  }

  setupGlobalShortcuts() {
    const shortcuts = {
      "CommandOrControl+Shift+S": () => this.triggerScreenshotOCR(),
      "CommandOrControl+Shift+I": () => windowManager.toggleInteraction(),
      "CommandOrControl+Shift+C": () => windowManager.switchToWindow("chat"),
      "CommandOrControl+Shift+\\": () => this.clearSessionMemory(),
      "CommandOrControl+Shift+,": () => windowManager.showSettings(),
      "CommandOrControl+Shift+A": () => windowManager.toggleInteraction(),
      "CommandOrControl+Shift+R": () => this.toggleSpeechRecognition(),
      "CommandOrControl+Shift+T": () => windowManager.forceAlwaysOnTopForAllWindows(),
      // Capture-stealth verification on demand — verdict flashes on the toolbar.
      "CommandOrControl+Shift+K": () => {
        void this._runAndShowStealthCheck(false).catch((error) =>
          process.stderr.write("[Stealth] hotkey check failed: " + error.message + "\r\n"),
        );
      },
      "CommandOrControl+Shift+Alt+T": () => {
        windowManager.testAlwaysOnTopForAllWindows();
      },
      // Context-sensitive shortcuts based on interaction mode
      "CommandOrControl+Up": () => this.handleUpArrow(),
      "CommandOrControl+Down": () => this.handleDownArrow(),
      "CommandOrControl+Left": () => this.handleLeftArrow(),
      "CommandOrControl+Right": () => this.handleRightArrow(),
    };
    // Alt+A alias — tooltips across the UI advertise Alt+A for interaction mode.
    globalShortcut.register("Alt+A", () => windowManager.toggleInteraction());
    Object.entries(shortcuts).forEach(([accelerator, handler]) => {
      const ok = globalShortcut.register(accelerator, handler);
      if (!ok) console.error(`Failed to register shortcut: ${accelerator}`);
    });
  }

  setupServiceEventHandlers() {
    speechService.on("recording-started", () => {
      windowManager.handleRecordingStarted();
    });
    speechService.on("recording-stopped", () => {
      windowManager.handleRecordingStopped();
    });
    speechService.on("transcription", (text) => {
      this.handleTranscriptionFragment(text);
    });
    speechService.on("interim-transcription", (text) => {
      BrowserWindow.getAllWindows().forEach((window) => {
        window.webContents.send("interim-transcription", { text });
      });
    });
    speechService.on("status", (status) => {
      this.speechAvailable = speechService.isAvailable ? speechService.isAvailable() : false;
      BrowserWindow.getAllWindows().forEach((window) => {
        window.webContents.send("speech-status", { status, available: this.speechAvailable });
      });
      // Also broadcast availability specifically
      BrowserWindow.getAllWindows().forEach((window) => {
        window.webContents.send(IPC_SPEECH_AVAILABILITY, { available: this.speechAvailable });
      });
    });
    speechService.on("error", (error) => {
      this.speechAvailable = speechService.isAvailable ? speechService.isAvailable() : false;
      BrowserWindow.getAllWindows().forEach((window) => {
        window.webContents.send("speech-error", { error, available: this.speechAvailable });
      });
    });
  }

  setupIPCHandlers() {
    ipcMain.handle("take-screenshot", () => this.triggerScreenshotOCR());
    ipcMain.handle("take-screenshot-dsa", () => this.triggerScreenshotOCRWithSkill("dsa"));
    ipcMain.handle("take-screenshot-with-lang", (_event, lang) => {
      if (lang) this.codingLanguage = lang;
      return this.triggerScreenshotOCR();
    });
    ipcMain.handle("take-screenshot-dsa-with-lang", (_event, lang) => {
      if (lang) this.codingLanguage = lang;
      return this.triggerScreenshotOCRWithSkill("dsa");
    });
    ipcMain.handle("copy-to-clipboard", (_event, text) => {
      clipboard.writeText(String(text ?? ""));
      return true;
    });
    ipcMain.handle("get-speech-availability", () => {
      return speechService.isAvailable ? speechService.isAvailable() : false;
    });
    ipcMain.handle("start-speech-recognition", () => {
      speechService.startRecording();
      return speechService.getStatus();
    });
    ipcMain.handle("stop-speech-recognition", () => {
      speechService.stopRecording();
      return speechService.getStatus();
    });
    // Raw PCM audio captured by the renderer's Web Audio API (Windows Whisper path)
    ipcMain.on("audio-chunk", (_event, data) => {
      if (data?.buffer) {
        speechService.handleAudioChunkFromRenderer(Buffer.from(data.buffer));
      }
    });
    ipcMain.on("main-window-ready", () => {
      // Re-check availability whenever the main overlay finishes loading;
      // this covers first-run where the window was hidden during onboarding.
      this.speechAvailable = speechService.isAvailable ? speechService.isAvailable() : false;
      BrowserWindow.getAllWindows().forEach((win) => {
        if (!win.isDestroyed()) {
          win.webContents.send(IPC_SPEECH_AVAILABILITY, { available: this.speechAvailable });
        }
      });
    });
    ipcMain.handle("enable-window-interaction", () => {
      windowManager.setInteractive(true);
      return windowManager.getWindowStats();
    });
    ipcMain.handle("disable-window-interaction", () => {
      windowManager.setInteractive(false);
      return windowManager.getWindowStats();
    });
    ipcMain.handle("switch-to-chat", () => {
      windowManager.switchToWindow("chat");
      return windowManager.getWindowStats();
    });
    ipcMain.handle("switch-to-skills", () => {
      windowManager.switchToWindow("skills");
      return windowManager.getWindowStats();
    });
    ipcMain.handle("resize-window", (_event, { width, height }) => {
      const mainWindow = windowManager.getWindow("main");
      if (mainWindow) {
        // Enforce horizontal constraints: min ~one icon, max original width
        const minW = 60;
        const maxW = windowManager.windowConfigs?.main?.width || 520;
        const clampedWidth = Math.max(minW, Math.min(maxW, Math.round(width || minW)));
        try {
          // Match content size to the DOM so no extra transparent area remains
          mainWindow.setContentSize(Math.max(1, clampedWidth), Math.max(1, Math.round(height)));
        } catch (_error) {
          // Fallback in case setContentSize isn’t available on some platform
          mainWindow.setSize(Math.max(1, clampedWidth), Math.max(1, Math.round(height)));
        }
      }
      return { success: true };
    });

    ipcMain.handle("move-window", (_event, { deltaX, deltaY }) => {
      const mainWindow = windowManager.getWindow("main");
      if (mainWindow) {
        const [currentX, currentY] = mainWindow.getPosition();
        const newX = currentX + deltaX;
        const newY = currentY + deltaY;
        mainWindow.setPosition(newX, newY);
      }
      return { success: true };
    });

    ipcMain.handle("clear-session-memory", () => {
      sessionManager.clear();
      windowManager.broadcastToAllWindows("session-cleared");
      return { success: true };
    });

    ipcMain.handle("force-always-on-top", () => {
      windowManager.forceAlwaysOnTopForAllWindows();
      return { success: true };
    });

    ipcMain.handle("test-always-on-top", () => {
      return windowManager.testAlwaysOnTopForAllWindows();
    });

    ipcMain.handle("send-chat-message", async (_event, text) => {
      // Add chat message to session memory
      sessionManager.addUserInput(text, "chat");

      // Typed messages need the full skill pipeline (with history context),
      // NOT the voice "intelligent filter" pipeline. Voice keeps its filter
      // behaviour; typed chat goes through processWithLLM so it gets real
      // answers using the active skill prompt and recent conversation history.
      (async () => {
        try {
          const sessionHistory = sessionManager.getOptimizedHistory();
          await this.processWithLLM(text, sessionHistory);
        } catch (error) {
          console.error("Error:", error);
        }
      })();

      return { success: true };
    });

    ipcMain.handle("set-gemini-api-key", (_event, apiKey) => {
      llmService.updateApiKey(apiKey);
      return llmService.getStats();
    });

    ipcMain.handle("get-gemini-status", () => {
      return llmService.getStats();
    });

    // Window binding IPC handlers
    ipcMain.handle("set-window-binding", (_event, enabled) => {
      return windowManager.setWindowBinding(enabled);
    });

    ipcMain.handle("toggle-window-binding", () => {
      return windowManager.toggleWindowBinding();
    });

    ipcMain.handle("get-window-binding-status", () => {
      return windowManager.getWindowBindingStatus();
    });

    ipcMain.handle("get-window-stats", () => {
      return windowManager.getWindowStats();
    });

    ipcMain.handle("set-window-gap", (_event, gap) => {
      return windowManager.setWindowGap(gap);
    });

    ipcMain.handle("move-bound-windows", (_event, { deltaX, deltaY }) => {
      windowManager.moveBoundWindows(deltaX, deltaY);
      return windowManager.getWindowBindingStatus();
    });

    ipcMain.handle("test-gemini-connection", async () => {
      return await llmService.testConnection();
    });

    ipcMain.handle("run-gemini-diagnostics", async () => {
      try {
        const connectivity = await llmService.checkNetworkConnectivity();
        const apiTest = await llmService.testConnection();

        return {
          success: true,
          connectivity,
          apiTest,
          timestamp: new Date().toISOString(),
        };
      } catch (error) {
        return {
          success: false,
          error: error.message,
          timestamp: new Date().toISOString(),
        };
      }
    });

    // Settings handlers
    ipcMain.handle("show-settings", async () => {
      await windowManager.showSettings();

      // Send current settings once the window has finished loading
      const settingsWindow = windowManager.getWindow("settings");
      if (settingsWindow) {
        settingsWindow.webContents.send("load-settings", this.getSettings());
      }

      return { success: true };
    });

    ipcMain.handle("hide-settings", () => {
      windowManager.hideSettings();
      return { success: true };
    });

    ipcMain.handle("get-settings", () => {
      return this.getSettings();
    });

    // Capture-stealth verification: photograph the screen with the overlays
    // shown vs hidden and prove they are absent from captured frames.
    ipcMain.handle("run-stealth-check", async () => {
      try {
        return await this._runAndShowStealthCheck(false);
      } catch (error) {
        process.stderr.write("[Stealth] check failed: " + (error as Error).message + "\r\n");
        return {
          verdict: "unknown",
          reason: (error as Error).message,
          worstWindow: null,
          windows: [],
        };
      }
    });

    ipcMain.handle("get-stealth-status", () => {
      return (
        this._lastStealthCheck || {
          verdict: "unknown",
          reason: "No capture-stealth check has run yet.",
          worstWindow: null,
          windows: [],
        }
      );
    });

    // First-run onboarding status — renderer can query to know whether
    // to show the welcome banner / prompt for API-key entry.
    ipcMain.handle("get-first-run-status", () => {
      try {
        return this.firstRunManager.getStatus();
      } catch (error) {
        return { needsOnboarding: false, error: (error as Error).message };
      }
    });

    ipcMain.handle("complete-first-run", async () => {
      try {
        this.firstRunManager.markCompleted();
        this.isFirstRun = false;
        // Reinitialize speech service with the latest persisted settings
        // so the mic button reflects the provider/command set during onboarding.
        speechService.initializeClient();
        this.speechAvailable = speechService.isAvailable ? speechService.isAvailable() : false;
        // Show the main overlay window now that onboarding is done
        // and API keys are configured.
        await windowManager.showMainWindow();
        // Broadcast speech availability so the mic button appears

        BrowserWindow.getAllWindows().forEach((win) => {
          if (!win.isDestroyed()) {
            win.webContents.send(IPC_SPEECH_AVAILABILITY, { available: this.speechAvailable });
          }
        });
        return { success: true };
      } catch (error) {
        return { success: false, error: (error as Error).message };
      }
    });

    // Open a URL in the system browser (used by the GitHub star button
    // in onboarding).
    ipcMain.handle("open-external", async (_event, url) => {
      try {
        if (typeof url !== "string" || !/^https?:\/\//i.test(url)) {
          return { ok: false, error: "Invalid URL" };
        }

        await shell.openExternal(url);
        return { ok: true };
      } catch (error) {
        return { ok: false, error: (error as Error).message };
      }
    });

    // Close the onboarding wizard window.
    ipcMain.handle("close-onboarding", () => {
      try {
        windowManager.closeOnboarding();
        return { success: true };
      } catch (error) {
        return { success: false, error: (error as Error).message };
      }
    });

    // Detect an installed Whisper CLI across common locations.
    ipcMain.handle("detect-whisper", async () => {
      try {
        const installer = this.getWhisperInstaller();
        return await installer.detect();
      } catch (error) {
        return { found: false, command: null, version: null, error: (error as Error).message };
      }
    });

    // Install Whisper. Streams progress lines back via `webContents.send`
    // so the renderer can paint them as they arrive.
    ipcMain.handle("install-whisper", async (event) => {
      try {
        const installer = this.getWhisperInstaller();
        const sender = event.sender;
        return await installer.install({
          onProgress: (line: string) => {
            try {
              sender.send("install-progress", line);
            } catch (error) {
              console.error("Error:", error); /* logged */
            }
          },
        });
      } catch (error) {
        return { ok: false, command: null, message: (error as Error).message, logs: "" };
      }
    });

    // Download Whisper model. Streams progress lines back via `webContents.send`
    ipcMain.handle("download-whisper-model", async (event, modelName) => {
      try {
        const installer = this.getWhisperInstaller();
        const sender = event.sender;
        return await installer.downloadModel(modelName || "small", {
          onProgress: (line: string) => {
            try {
              sender.send("install-progress", line);
            } catch (error) {
              console.error("Error:", error); /* logged */
            }
          },
        });
      } catch (error) {
        return { ok: false, message: (error as Error).message, path: null };
      }
    });

    ipcMain.handle("save-settings", (_event, settings) => {
      return this.saveSettings(settings);
    });

    // Legacy fire-and-forget path: the settings window (and icon grid) save
    // through window.api.send("save-settings"), which cannot invoke a
    // handle. Without this listener every settings change was silently
    // dropped — only the coding-language select ever persisted.
    ipcMain.on("save-settings", (_event, settings) => {
      this.saveSettings(settings);
    });

    ipcMain.handle("update-app-icon", (_event, iconKey) => {
      return this.updateAppIcon(iconKey);
    });

    ipcMain.handle("update-active-skill", (_event, skill) => {
      this.activeSkill = skill;
      windowManager.broadcastToAllWindows("skill-changed", { skill });
      return { success: true };
    });

    ipcMain.handle("update-selected-icon", (_event, iconKey) => {
      return this.saveSettings({ selectedIcon: iconKey });
    });

    ipcMain.handle("restart-app-for-stealth", () => {
      // Force restart the app to ensure stealth name changes take effect

      app.relaunch();
      app.exit();
    });

    ipcMain.handle("close-window", (event) => {
      const webContents = event.sender;
      windowManager.windows.forEach((win, _type) => {
        if (win.webContents === webContents) {
          win.hide();
          return true;
        }
      });
      return { success: true };
    });

    ipcMain.handle("resize-llm-window-for-content", (_event, contentMetrics) => {
      // Use the same expansion logic for now, can be enhanced later
      windowManager.expandLLMWindow(contentMetrics);
      return { success: true, contentMetrics };
    });

    // Scroll the LLM response window content
    ipcMain.handle("scroll-llm-window", (_event, { direction, amount }) => {
      const llmWindow = windowManager.getWindow("llmResponse");
      if (llmWindow && !llmWindow.isDestroyed()) {
        llmWindow.webContents.send("scroll-content", { direction, amount });
        return { success: true };
      }
      return { success: false, error: "LLM window not found" };
    });

    ipcMain.handle("quit-app", (_event) => {
      try {
        // Force quit the application

        // Close all windows first
        windowManager.destroyAllWindows();

        // Unregister shortcuts
        globalShortcut.unregisterAll();

        // Force quit
        app.quit();

        // If the above doesn't work, force exit
        setTimeout(() => {
          process.exit(0);
        }, 2000);
      } catch (error) {
        console.error("Forced quit failed:", error);
        process.exit(1);
      }
    });

    // Handle close settings
    ipcMain.on("close-settings", () => {
      const settingsWindow = windowManager.getWindow("settings");
      if (settingsWindow) {
        settingsWindow.hide();
      }
    });

    // Handle save settings (synchronous)

    // Handle update skill
    ipcMain.on("update-skill", (_event, skill) => {
      this.activeSkill = skill;
      windowManager.broadcastToAllWindows(IPC_SKILL_UPDATED, { skill });
    });

    // Handle quit app (alternative method)
    ipcMain.on("quit-app", (_event) => {
      if (_event.senderFrame?.url) console.error("[quit-app] sender:", _event.senderFrame.url);
      try {
        windowManager.destroyAllWindows();
        globalShortcut.unregisterAll();
        app.quit();
        setTimeout(() => process.exit(0), 1000);
      } catch (error) {
        console.error("Forced quit failed:", error);
        process.exit(1);
      }
    });
  }

  toggleSpeechRecognition() {
    const isAvailable =
      typeof speechService.isAvailable === "function"
        ? speechService.isAvailable()
        : !!speechService.getStatus?.().isInitialized;
    if (!isAvailable) {
      try {
        windowManager.broadcastToAllWindows("speech-status", {
          status: "Speech recognition unavailable",
          available: false,
        });
        windowManager.broadcastToAllWindows(IPC_SPEECH_AVAILABILITY, { available: false });
      } catch (error) {
        console.error("Error:", error);
      }
      return;
    }
    const currentStatus = speechService.getStatus();
    if (currentStatus.isRecording) {
      try {
        speechService.stopRecording();
      } catch (error) {
        console.error("Error:", error);
      }
    } else {
      try {
        speechService.startRecording();
        windowManager.showChatWindow();
      } catch (error) {
        console.error("Error:", error);
      }
    }
  }

  clearSessionMemory() {
    try {
      sessionManager.clear();
      windowManager.broadcastToAllWindows("session-cleared");
    } catch (error) {
      console.error("Error:", error);
    }
  }

  handleUpArrow() {
    const isInteractive = windowManager.getWindowStats().isInteractive;

    if (isInteractive) {
      // Interactive mode: Navigate to previous skill
      this.navigateSkill(-1);
    } else {
      // Non-interactive mode: Move window up
      windowManager.moveBoundWindows(0, -20);
    }
  }

  handleDownArrow() {
    const isInteractive = windowManager.getWindowStats().isInteractive;

    if (isInteractive) {
      // Interactive mode: Navigate to next skill
      this.navigateSkill(1);
    } else {
      // Non-interactive mode: Move window down
      windowManager.moveBoundWindows(0, 20);
    }
  }

  handleLeftArrow() {
    const isInteractive = windowManager.getWindowStats().isInteractive;

    if (!isInteractive) {
      // Non-interactive mode: Move window left
      windowManager.moveBoundWindows(-20, 0);
    }
    // Interactive mode: Left arrow does nothing
  }

  handleRightArrow() {
    const isInteractive = windowManager.getWindowStats().isInteractive;

    if (!isInteractive) {
      // Non-interactive mode: Move window right
      windowManager.moveBoundWindows(20, 0);
    }
    // Interactive mode: Right arrow does nothing
  }

  navigateSkill(direction: number) {
    skillNavigator.navigateSkill(direction, this, sessionManager, windowManager);
  }

  /** Report a failed screenshot OCR attempt through every UI/event channel. */
  _handleOCRFailure(errMsg: string) {
    process.stderr.write(`[Screenshot] OCR failed: ${errMsg}
`);
    windowManager.showLLMResponse(`Screenshot OCR failed: ${errMsg}`);
    this.broadcastOCRError(errMsg);
    sessionManager.addConversationEvent({
      role: "system",
      content: `Screenshot OCR failed: ${errMsg}`,
      action: "ocr_error",
      metadata: { error: errMsg },
    });
  }

  async triggerScreenshotOCR() {
    if (!this.isReady || this.ocrInFlight) {
      return;
    }
    this.ocrInFlight = true;
    const deps = {
      captureService,
      llmService,
      sessionManager,
      windowManager,
      broadcast: (ch: string, data: any) => windowManager.broadcastToAllWindows(ch, data),
    };
    try {
      await llmOrchestrator.processScreenshotOCR(deps, this);
    } catch (error) {
      this._handleOCRFailure((error as Error).message || String(error));
    } finally {
      this.ocrInFlight = false;
    }
  }

  async triggerScreenshotOCRWithSkill(skillOverride: string) {
    if (!this.isReady || this.ocrInFlight) return;
    this.ocrInFlight = true;
    const prevSkill = this.activeSkill;
    this.activeSkill = skillOverride;
    const deps = {
      captureService,
      llmService,
      sessionManager,
      windowManager,
      broadcast: (ch, data) => windowManager.broadcastToAllWindows(ch, data),
    };
    try {
      await llmOrchestrator.processScreenshotOCR(deps, this);
    } catch (error) {
      this._handleOCRFailure((error as Error).message || String(error));
    } finally {
      this.activeSkill = prevSkill;
      this.ocrInFlight = false;
    }
  }

  async processWithLLM(text, sessionHistory) {
    const deps = {
      llmService,
      sessionManager,
      windowManager,
      broadcast: (ch, data) => windowManager.broadcastToAllWindows(ch, data),
    };
    try {
      await llmOrchestrator.processTextWithLLM(deps, text, sessionHistory, this);
    } catch (error) {
      windowManager.hideLLMResponse();
      sessionManager.addConversationEvent({
        role: "system",
        content: "LLM processing failed: " + error.message,
        action: "llm_error",
        metadata: { error: error.message, skill: this.activeSkill },
      });
      this.broadcastLLMError(error.message);
    }
  }

  /**
   * Buffer a transcribed fragment and (re)arm the coalesce debounce. Fragments
   * are shown in the UI immediately so speech feels live, but the LLM is only
   * asked once the speaker has actually paused — this is what stops one spoken
   * line from producing two separate, slow answers.
   */
  handleTranscriptionFragment(text) {
    const fragment = (text || "").trim();
    if (!fragment) {
      return;
    }

    // Route speech UI events according to the user's response-target setting.
    sessionManager.addUserInput(fragment, "speech");
    this.sendToVoiceResponseWindows(IPC_TRANSCRIPTION_RECEIVED, { text: fragment });

    this._utteranceBuffer = this._utteranceBuffer
      ? `${this._utteranceBuffer} ${fragment}`
      : fragment;

    if (this._utteranceTimer) {
      clearTimeout(this._utteranceTimer);
      this._utteranceTimer = null;
    }

    // Manual capture emits one complete transcript after the user presses stop,
    // so no debounce/coalescing delay is needed.
    if (speechService.isManualCaptureMode()) {
      this.dispatchCoalescedUtterance();
      return;
    }

    this._utteranceTimer = setTimeout(() => {
      this._utteranceTimer = null;
      this.dispatchCoalescedUtterance();
    }, this._utteranceCoalesceMs);
  }

  /**
   * Send the coalesced utterance to the LLM. If a previous dispatch is still
   * running, leave the buffer intact and let that dispatch's completion pick it
   * up — so we never pile up overlapping requests for the same person talking.
   */
  async dispatchCoalescedUtterance() {
    if (this._utteranceDispatchInFlight) {
      return;
    }
    const combined = this._utteranceBuffer.trim();
    if (!combined) {
      return;
    }
    this._utteranceBuffer = "";
    this._utteranceDispatchInFlight = true;

    try {
      const sessionHistory = sessionManager.getOptimizedHistory();
      await this.processTranscriptionWithLLM(combined, sessionHistory);
    } catch (error) {
      console.error("Error:", error);
    } finally {
      this._utteranceDispatchInFlight = false;
      // Anything that arrived while we were busy gets answered now.
      if (this._utteranceBuffer.trim()) {
        this.dispatchCoalescedUtterance();
      }
    }
  }

  async processTranscriptionWithLLM(text, sessionHistory) {
    const deps = {
      llmService,
      sessionManager,
      windowManager,
      speechService,
      sendToVoiceTargets: (ch, data) => this.sendToVoiceResponseWindows(ch, data),
      shouldShowOverlay: () => this.shouldShowVoiceOverlay(),
    };
    return llmOrchestrator.processTranscriptionWithLLM(
      deps,
      text,
      sessionHistory,
      this,
      deps.sendToVoiceTargets,
      deps.shouldShowOverlay,
    );
  }

  broadcastOCRError(errorMessage) {
    voiceRouter.broadcastOCRError(windowManager, errorMessage);
  }

  broadcastLLMError(errorMessage) {
    voiceRouter.broadcastLLMError(windowManager, errorMessage);
  }

  shouldShowVoiceOverlay() {
    return voiceRouter.shouldShowVoiceOverlay();
  }

  sendToVoiceResponseWindows(channel, data) {
    voiceRouter.sendToVoiceResponseWindows(windowManager, channel, data);
  }

  onWindowAllClosed() {
    if (process.platform !== "darwin") {
      app.quit();
    }
  }

  onActivate() {
    if (!this.isReady && !this.starting) {
      this.onAppReady();
    } else if (this.isReady) {
      // When app is activated, ensure windows appear on current desktop
      const mainWindow = windowManager.getWindow("main");
      if (mainWindow?.isVisible()) {
        windowManager.showOnCurrentDesktop(mainWindow);
      }

      // Also handle other visible windows
      windowManager.windows.forEach((window, _type) => {
        if (window.isVisible()) {
          windowManager.showOnCurrentDesktop(window);
        }
      });
    }
  }

  onWillQuit() {
    globalShortcut.unregisterAll();
    speechService.shutdown();
    windowManager.destroyAllWindows();
  }

  getWhisperInstaller() {
    if (!this._whisperInstaller) {
      this._whisperInstaller = new WhisperInstaller({
        cwd: process.cwd(),
        dataDir: app.getPath("userData"),
        platform: process.platform,
      });
    }
    return this._whisperInstaller;
  }

  getSettings() {
    return settingsManager.getSettings(this, windowManager, speechService);
  }

  saveSettings(settings) {
    try {
      this._applyInMemorySettings(settings);

      // ── Persist provider / API-key fields back to .env ──
      // The settings UI is now the source of truth for these values.
      // Writing to .env ensures they survive app restarts and are picked
      // up the next time the app boots.
      const envUpdates = this._collectEnvUpdates(settings);

      // Capture the previous whisper command BEFORE persisting — persistEnvUpdates
      // mutates process.env in place, so comparing afterwards would always read
      // equal and skip the speech re-init below (the exact stale-mic-after-install
      // bug the re-init guards against).
      const prevWhisperCommand = process.env.WHISPER_COMMAND || "";

      const persistedKeys = this.persistEnvUpdates(envUpdates);

      this._syncGeminiKey(settings, envUpdates);
      this._reinitSpeechIfNeeded(settings, prevWhisperCommand);

      return { success: true, persistedEnvKeys: persistedKeys };
    } catch (error) {
      return { success: false, error: error.message };
    }
  }

  /** Apply the parts of a settings payload that only live in memory. */
  _applyInMemorySettings(settings) {
    if (settings.codingLanguage) {
      this.codingLanguage = settings.codingLanguage;
      windowManager.broadcastToAllWindows("coding-language-changed", {
        language: settings.codingLanguage,
      });
    }
    if (settings.activeSkill) {
      this.activeSkill = settings.activeSkill;
      windowManager.broadcastToAllWindows(IPC_SKILL_UPDATED, { skill: settings.activeSkill });
    }
    if (settings.appIcon) {
      this.appIcon = settings.appIcon;
    }
    if (settings.selectedIcon) {
      this.appIcon = settings.selectedIcon;
      this.updateAppIcon(settings.selectedIcon);
    }
    if (settings.windowGap !== undefined) {
      const gap = Number(settings.windowGap);
      if (Number.isFinite(gap)) windowManager.setWindowGap(gap);
    }
  }

  /** Translate a settings payload into the key=value pairs written to .env. */
  _collectEnvUpdates(settings) {
    return {
      ...this._collectSpeechEnvUpdates(settings),
      ...this._collectModelEnvUpdates(settings),
    };
  }

  /** Speech provider + Whisper pipeline env keys. */
  _collectSpeechEnvUpdates(settings) {
    const envUpdates = {};
    if (["azure", "whisper"].includes(settings.speechProvider)) {
      envUpdates.SPEECH_PROVIDER = settings.speechProvider;
    }
    if (settings.azureKey !== undefined) envUpdates.AZURE_SPEECH_KEY = settings.azureKey;
    if (settings.azureRegion !== undefined) envUpdates.AZURE_SPEECH_REGION = settings.azureRegion;
    if (settings.whisperCommand !== undefined) envUpdates.WHISPER_COMMAND = settings.whisperCommand;
    if (settings.whisperModel !== undefined) envUpdates.WHISPER_MODEL = settings.whisperModel;
    if (settings.whisperLanguage !== undefined) {
      envUpdates.WHISPER_LANGUAGE = settings.whisperLanguage;
    }
    if (["auto", "cpu", "cuda"].includes(settings.whisperDevice)) {
      envUpdates.WHISPER_DEVICE = settings.whisperDevice;
    }
    if (["manual", "vad"].includes(settings.whisperCaptureMode)) {
      envUpdates.WHISPER_CAPTURE_MODE = settings.whisperCaptureMode;
    }
    if (["chat", "overlay", "both"].includes(settings.whisperResponseTarget)) {
      envUpdates.WHISPER_RESPONSE_TARGET = settings.whisperResponseTarget;
    }
    if (settings.whisperSegmentMs !== undefined) {
      envUpdates.WHISPER_SEGMENT_MS = String(settings.whisperSegmentMs);
    }
    return envUpdates;
  }

  /** Model-provider env keys. */
  _collectModelEnvUpdates(settings) {
    const envUpdates = {};
    if (settings.geminiKey !== undefined) envUpdates.GEMINI_API_KEY = settings.geminiKey;
    return envUpdates;
  }

  /**
   * The settings UI holds one key, but rotation may have advanced
   * GEMINI_API_KEY past a rate-limited one. Persisting the live value on every
   * save keeps the multi-key rotation pipe intact; a stale single key from the
   * UI can never overwrite it. A freshly saved key is used immediately, so the
   * onboarding wizard's test-connection button never hits "Service not
   * initialized" (the client was created at startup, before any key was set).
   */
  _syncGeminiKey(settings, envUpdates) {
    if (process.env.GEMINI_API_KEY) {
      this.persistEnvUpdates({ GEMINI_API_KEY: process.env.GEMINI_API_KEY });
    }
    if (settings.geminiKey === undefined || envUpdates.GEMINI_API_KEY === undefined) return;
    try {
      llmService.initializeClient();
    } catch (error) {
      console.error("Error:", error);
    }
  }

  /**
   * Reinitialize speech when the provider OR whisper command changes. The
   * command check covers the install flow, which writes a new command after
   * installing but keeps the same provider; without it the service would point
   * at a stale binary and the overlay's mic button would stay dead.
   */
  _reinitSpeechIfNeeded(settings, prevWhisperCommand) {
    const providerChanged =
      settings.speechProvider && speechService.provider !== settings.speechProvider;
    const whisperCommandChanged =
      settings.whisperCommand !== undefined &&
      prevWhisperCommand !== String(settings.whisperCommand || "");
    if (!providerChanged && !whisperCommandChanged) return;
    try {
      speechService.initializeClient();
      this.speechAvailable = speechService.isAvailable ? speechService.isAvailable() : false;
      this.broadcastSpeechAvailability();
    } catch (error) {
      console.error("Error:", error);
    }
  }

  /** Tell every open window whether speech is currently available. */
  broadcastSpeechAvailability() {
    BrowserWindow.getAllWindows().forEach((win) => {
      if (!win.isDestroyed()) {
        win.webContents.send(IPC_SPEECH_AVAILABILITY, { available: this.speechAvailable });
      }
    });
  }

  /**
   * Write key=value pairs to the project's .env file. Existing keys are
   * replaced in-place; new keys are appended. Comments and unrelated lines
   * are preserved. Uses an atomic write (temp file + rename) so a crash
   * mid-write cannot corrupt .env.
   *
   * @param {Object<string, string>} updates - keys to upsert
   * @returns {string[]} keys that were actually persisted
   */
  persistEnvUpdates(updates) {
    return settingsManager.persistEnvUpdates(ENV_PATH, updates);
  }

  updateAppIcon(iconKey) {
    return stealthManager.updateAppIcon(iconKey, app, windowManager, this);
  }

  updateAppName(appName, iconKey) {
    stealthManager.updateAppName(appName, iconKey, app, windowManager);
  }
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  const controller = new ApplicationController();
  app.on("second-instance", () => controller.handleSecondInstance());
}
