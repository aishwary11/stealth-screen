import { contextBridge, ipcRenderer } from "electron";
/* eslint-disable no-console */

// Expose protected methods that allow the renderer process to use
// the ipcRenderer without exposing the entire object
const RECEIVE_CHANNELS = [
  "load-settings",
  "settings-window-shown",
  "recording-state-changed",
  "interaction-mode-changed",
  "skill-updated",
  "update-skill",
  "recording-started",
  "recording-stopped",
];

const onReceiveChannel = (channel: string, func: (...args: unknown[]) => void) => {
  if (RECEIVE_CHANNELS.includes(channel)) {
    ipcRenderer.on(channel, (_event: Electron.IpcRendererEvent, ...args: unknown[]) =>
      func(...args),
    );
  }
};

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
  enableWindowInteraction: () => ipcRenderer.invoke("enable-window-interaction"),
  disableWindowInteraction: () => ipcRenderer.invoke("disable-window-interaction"),
  switchToChat: () => ipcRenderer.invoke("switch-to-chat"),
  resizeWindow: (width: number, height: number) =>
    ipcRenderer.invoke("resize-window", { width, height }),
  moveWindow: (deltaX: number, deltaY: number) =>
    ipcRenderer.invoke("move-window", { deltaX, deltaY }),
  getWindowStats: () => ipcRenderer.invoke("get-window-stats"),

  // Capture-stealth verification
  runStealthCheck: () => ipcRenderer.invoke("run-stealth-check"),
  getStealthStatus: () => ipcRenderer.invoke("get-stealth-status"),

  // Session memory
  clearSessionMemory: () => ipcRenderer.invoke("clear-session-memory"),
  sendChatMessage: (text: string) => ipcRenderer.invoke("send-chat-message", text),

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

  // Event listeners — channel-fixed so each method can only listen to its
  // own IPC channel. Callers receive (event, ...args) like ipcRenderer.on.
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
  onSessionCleared: (callback: (...args: unknown[]) => void) =>
    ipcRenderer.on("session-cleared", callback),
  onLlmResponse: (callback: (...args: unknown[]) => void) =>
    ipcRenderer.on("llm-response", callback),
  onLlmError: (callback: (...args: unknown[]) => void) => ipcRenderer.on("llm-error", callback),
  onTranscriptionLlmResponse: (callback: (...args: unknown[]) => void) =>
    ipcRenderer.on("transcription-llm-response", callback),
  onTranscriptionLlmResponseStart: (callback: (...args: unknown[]) => void) =>
    ipcRenderer.on("transcription-llm-response-start", callback),
  onTranscriptionLlmResponseChunk: (callback: (...args: unknown[]) => void) =>
    ipcRenderer.on("transcription-llm-response-chunk", callback),
  onDisplayLlmResponse: (callback: (...args: unknown[]) => void) =>
    ipcRenderer.on("display-llm-response", callback),
  onShowLoading: (callback: (...args: unknown[]) => void) =>
    ipcRenderer.on("show-loading", callback),
  onScrollContent: (callback: (...args: unknown[]) => void) =>
    ipcRenderer.on("scroll-content", callback),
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
  onStealthVerdict: (callback: (...args: unknown[]) => void) =>
    ipcRenderer.on("stealth-verdict", callback),
  removeAllListeners: (channel: string) => ipcRenderer.removeAllListeners(channel),

  receive: onReceiveChannel,
});

// Narrow legacy bridge: channel-guarded send/receive used by settings and
// the main-window renderer (close-settings, quit-app, save-settings, ...).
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
  receive: onReceiveChannel,
});
