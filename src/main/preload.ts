/* eslint-disable no-console */
import { contextBridge, ipcRenderer } from "electron";

// Expose protected methods that allow the renderer process to use
// the ipcRenderer without exposing the entire object
contextBridge.exposeInMainWorld("electronAPI", {
  // Screenshot and OCR
  takeScreenshot: () => ipcRenderer.invoke("take-screenshot"),
  takeScreenshotDSA: () => ipcRenderer.invoke("take-screenshot-dsa"),
  takeScreenshotWithLang: (lang: string) => ipcRenderer.invoke("take-screenshot-with-lang", lang),
  takeScreenshotDSAWithLang: (lang: string) =>
    ipcRenderer.invoke("take-screenshot-dsa-with-lang", lang),

  // Speech recognition
  startSpeechRecognition: () => ipcRenderer.invoke("start-speech-recognition"),
  stopSpeechRecognition: () => ipcRenderer.invoke("stop-speech-recognition"),
  sendAudioChunk: (buffer: ArrayBuffer) => ipcRenderer.send("audio-chunk", { buffer }),
  getSpeechAvailability: () => ipcRenderer.invoke("get-speech-availability"),

  // Window management
  showAllWindows: () => ipcRenderer.invoke("show-all-windows"),
  hideAllWindows: () => ipcRenderer.invoke("hide-all-windows"),
  enableWindowInteraction: () => ipcRenderer.invoke("enable-window-interaction"),
  disableWindowInteraction: () => ipcRenderer.invoke("disable-window-interaction"),
  switchToChat: () => ipcRenderer.invoke("switch-to-chat"),
  switchToSkills: () => ipcRenderer.invoke("switch-to-skills"),
  resizeWindow: (width: number, height: number) =>
    ipcRenderer.invoke("resize-window", { width, height }),
  moveWindow: (deltaX: number, deltaY: number) =>
    ipcRenderer.invoke("move-window", { deltaX, deltaY }),
  getWindowStats: () => ipcRenderer.invoke("get-window-stats"),

  // Capture-stealth verification
  runStealthCheck: () => ipcRenderer.invoke("run-stealth-check"),
  getStealthStatus: () => ipcRenderer.invoke("get-stealth-status"),

  // Session memory
  getSessionHistory: () => ipcRenderer.invoke("get-session-history"),
  getLLMSessionHistory: () => ipcRenderer.invoke("get-llm-session-history"),
  clearSessionMemory: () => ipcRenderer.invoke("clear-session-memory"),
  formatSessionHistory: () => ipcRenderer.invoke("format-session-history"),
  sendChatMessage: (text: string) => ipcRenderer.invoke("send-chat-message", text),
  getSkillPrompt: (skillName: string) => ipcRenderer.invoke("get-skill-prompt", skillName),

  // Gemini LLM configuration
  setGeminiApiKey: (apiKey: string) => ipcRenderer.invoke("set-gemini-api-key", apiKey),
  getGeminiStatus: () => ipcRenderer.invoke("get-gemini-status"),
  testGeminiConnection: () => ipcRenderer.invoke("test-gemini-connection"),

  // Settings
  showSettings: () => ipcRenderer.invoke("show-settings"),
  hideSettings: () => ipcRenderer.invoke("hide-settings"),
  getSettings: () => ipcRenderer.invoke("get-settings"),
  saveSettings: (settings: Record<string, unknown>) =>
    ipcRenderer.invoke("save-settings", settings),

  // First-run onboarding
  getFirstRunStatus: () => ipcRenderer.invoke("get-first-run-status"),
  completeFirstRun: () => ipcRenderer.invoke("complete-first-run"),
  openExternal: (url: string) => ipcRenderer.invoke("open-external", url),
  closeOnboarding: () => ipcRenderer.invoke("close-onboarding"),
  detectWhisper: () => ipcRenderer.invoke("detect-whisper"),
  installWhisper: () => ipcRenderer.invoke("install-whisper"),
  downloadWhisperModel: (modelName: string) =>
    ipcRenderer.invoke("download-whisper-model", modelName),
  onInstallProgress: (callback: (line: string) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, line: string) => {
      try {
        callback(line);
      } catch (_error) {
        /* ignore */
      }
    };
    ipcRenderer.on("install-progress", wrapped);
    return () => ipcRenderer.removeListener("install-progress", wrapped);
  },
  updateAppIcon: (iconKey: string) => ipcRenderer.invoke("update-app-icon", iconKey),
  updateActiveSkill: (skill: string) => ipcRenderer.invoke("update-active-skill", skill),
  restartAppForStealth: () => ipcRenderer.invoke("restart-app-for-stealth"),
  closeWindow: () => ipcRenderer.invoke("close-window"),
  notifyMainWindowReady: () => {
    try {
      ipcRenderer.send("main-window-ready");
    } catch (_error) {
      /* notify failed */
    }
  },
  quit: () => {
    try {
      ipcRenderer.send("quit-app");
    } catch (_error) {
      /* quit failed */
    }
  },

  // LLM window specific methods
  expandLlmWindow: (contentMetrics: { width: number; height: number }) =>
    ipcRenderer.invoke("expand-llm-window", contentMetrics),
  resizeLlmWindowForContent: (contentMetrics: { width: number; height: number }) =>
    ipcRenderer.invoke("resize-llm-window-for-content", contentMetrics),

  // Clipboard helper for reliable copy actions
  copyToClipboard: async (text: unknown) => {
    try {
      return ipcRenderer.invoke("copy-to-clipboard", String(text ?? ""));
    } catch (_error) {
      return false;
    }
  },

  // Scroll LLM response window
  scrollLlmWindow: (direction: string, amount: number) =>
    ipcRenderer.invoke("scroll-llm-window", { direction, amount }),
  onScrollContent: (callback: (...args: unknown[]) => void) =>
    ipcRenderer.on("scroll-content", callback),

  // Display management
  listDisplays: () => ipcRenderer.invoke("list-displays"),
  captureArea: (options: {
    x: number;
    y: number;
    width: number;
    height: number;
    displayId?: number;
  }) => ipcRenderer.invoke("capture-area", options),

  // Event listeners
  onTranscriptionReceived: (callback: (...args: unknown[]) => void) =>
    ipcRenderer.on("transcription-received", callback),
  onInterimTranscription: (callback: (...args: unknown[]) => void) =>
    ipcRenderer.on("interim-transcription", callback),
  onSpeechStatus: (callback: (...args: unknown[]) => void) =>
    ipcRenderer.on("speech-status", callback),
  onSpeechError: (callback: (...args: unknown[]) => void) =>
    ipcRenderer.on("speech-error", callback),
  onSpeechAvailability: (callback: (...args: unknown[]) => void) =>
    ipcRenderer.on("speech-availability", callback),
  onSessionEvent: (callback: (...args: unknown[]) => void) =>
    ipcRenderer.on("session-event", callback),
  onSessionCleared: (callback: (...args: unknown[]) => void) =>
    ipcRenderer.on("session-cleared", callback),
  onOcrCompleted: (callback: (...args: unknown[]) => void) =>
    ipcRenderer.on("ocr-completed", callback),
  onOcrError: (callback: (...args: unknown[]) => void) => ipcRenderer.on("ocr-error", callback),
  onLlmResponse: (callback: (...args: unknown[]) => void) =>
    ipcRenderer.on("llm-response", callback),
  onLlmError: (callback: (...args: unknown[]) => void) => ipcRenderer.on("llm-error", callback),
  onTranscriptionLlmResponse: (callback: (...args: unknown[]) => void) =>
    ipcRenderer.on("transcription-llm-response", callback),
  onTranscriptionLlmResponseStart: (callback: (...args: unknown[]) => void) =>
    ipcRenderer.on("transcription-llm-response-start", callback),
  onTranscriptionLlmResponseChunk: (callback: (...args: unknown[]) => void) =>
    ipcRenderer.on("transcription-llm-response-chunk", callback),
  onOpenGeminiConfig: (callback: (...args: unknown[]) => void) =>
    ipcRenderer.on("open-gemini-config", callback),
  onDisplayLlmResponse: (callback: (...args: unknown[]) => void) =>
    ipcRenderer.on("display-llm-response", callback),
  onShowLoading: (callback: (...args: unknown[]) => void) =>
    ipcRenderer.on("show-loading", callback),
  onSkillChanged: (callback: (...args: unknown[]) => void) =>
    ipcRenderer.on("skill-changed", callback),
  onInteractionModeChanged: (callback: (...args: unknown[]) => void) =>
    ipcRenderer.on("interaction-mode-changed", callback),
  onRecordingStarted: (callback: (...args: unknown[]) => void) =>
    ipcRenderer.on("recording-started", callback),
  onRecordingStopped: (callback: (...args: unknown[]) => void) =>
    ipcRenderer.on("recording-stopped", callback),
  onCodingLanguageChanged: (callback: (...args: unknown[]) => void) =>
    ipcRenderer.on("coding-language-changed", callback),
  onMainWindowShown: (callback: (...args: unknown[]) => void) =>
    ipcRenderer.on("main-window-shown", callback),

  // Generic receive method
  receive: (channel: string, callback: (...args: unknown[]) => void) =>
    ipcRenderer.on(channel, callback),

  // Remove listeners
  removeAllListeners: (channel: string) => ipcRenderer.removeAllListeners(channel),
});

contextBridge.exposeInMainWorld("api", {
  send: (channel: string, data?: unknown) => {
    const validChannels = [
      "close-settings",
      "quit-app",
      "save-settings",
      "toggle-recording",
      "toggle-interaction-mode",
      "update-skill",
      "window-loaded",
    ];

    if (validChannels.includes(channel)) {
      ipcRenderer.send(channel, data);
    } else {
      console.warn("Invalid IPC channel:", channel);
    }
  },
  receive: (channel: string, func: (...args: unknown[]) => void) => {
    const validChannels = [
      "load-settings",
      "recording-state-changed",
      "interaction-mode-changed",
      "skill-updated",
      "update-skill",
      "recording-started",
      "recording-stopped",
    ];
    if (validChannels.includes(channel)) {
      ipcRenderer.on(channel, (_event: Electron.IpcRendererEvent, ...args: unknown[]) =>
        func(...args),
      );
    }
  },
});
