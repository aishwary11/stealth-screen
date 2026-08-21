/**
 * OpenCluely — Global TypeScript declarations
 *
 * Covers the IPC bridge exposed via contextBridge in preload.js,
 * app settings, and shared data shapes used across renderer windows.
 */

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export type SpeechProvider = 'azure' | 'whisper';

export type WhisperCaptureMode = 'vad' | 'manual';

export type WhisperResponseTarget = 'both' | 'chat' | 'overlay';

export type WhisperDevice = 'auto' | 'cpu' | 'cuda';

export type CodingLanguage = 'cpp' | 'c' | 'python' | 'java' | 'javascript' | 'go';

export interface AppSettings {
  /** Gemini API key */
  geminiKey?: string;
  /** Active speech provider */
  speechProvider?: SpeechProvider;
  /** Azure Speech key */
  azureKey?: string;
  /** Azure region, e.g. "eastus" */
  azureRegion?: string;
  /** Whisper CLI command */
  whisperCommand?: string;
  /** Whisper model name */
  whisperModel?: string;
  /** Whisper language code or "auto" */
  whisperLanguage?: string;
  /** Compute device for Whisper */
  whisperDevice?: WhisperDevice;
  /** VAD or manual capture */
  whisperCaptureMode?: WhisperCaptureMode;
  /** Where voice answers are routed */
  whisperResponseTarget?: WhisperResponseTarget;
  /** Chunk size in ms for Whisper transcription */
  whisperSegmentMs?: string;
  /** Selected coding language */
  codingLanguage?: CodingLanguage;
  /** Active DSA skill */
  activeSkill?: string;
  /** Selected tray/dock icon key */
  selectedIcon?: string;
  /** App icon alias */
  appIcon?: string;
  /** Gap between bound windows in pixels */
  windowGap?: string;
}

// ---------------------------------------------------------------------------
// IPC event payloads
// ---------------------------------------------------------------------------

export interface TranscriptionData {
  text: string;
}

export interface SpeechStatusData {
  status: string;
  available?: boolean;
}

export interface SpeechErrorData {
  error: string;
}

export interface SpeechAvailabilityData {
  available: boolean;
}

export interface LlmResponseData {
  response?: string;
  content?: string;
  skill?: string;
  metadata?: Record<string, unknown>;
}

export interface DisplayLlmResponseData {
  response?: string;
  content?: string;
  skill?: string;
  layout?: 'split' | 'full';
}

export interface SkillChangedData {
  skill: string;
}

export interface CodingLanguageChangedData {
  language: CodingLanguage;
}

export interface InteractionModeChangedData {
  interactive: boolean;
}

export interface ContentMetrics {
  lineCount: number;
  hasLongLines: boolean;
  codeBlocks: number;
  hasCode: boolean;
  isLongContent: boolean;
  hasMultipleCodeBlocks: boolean;
  complexity: 'low' | 'medium' | 'high';
}

export interface WindowStats {
  isInteractive: boolean;
  isHidden?: boolean;
}

export interface GeminiStatus {
  hasApiKey: boolean;
  model: string;
}

// ---------------------------------------------------------------------------
// electronAPI — exposed via contextBridge in preload.js
// ---------------------------------------------------------------------------

export interface ElectronAPI {
  // Screenshot
  takeScreenshot: () => Promise<void>;

  // Speech recognition
  startSpeechRecognition: () => Promise<void>;
  stopSpeechRecognition: () => Promise<void>;
  sendAudioChunk: (buffer: ArrayBuffer) => void;
  getSpeechAvailability: () => Promise<boolean>;

  // Window management
  showAllWindows: () => Promise<void>;
  hideAllWindows: () => Promise<void>;
  enableWindowInteraction: () => Promise<void>;
  disableWindowInteraction: () => Promise<void>;
  switchToChat: () => Promise<void>;
  switchToSkills: () => Promise<void>;
  resizeWindow: (width: number, height: number) => Promise<void>;
  moveWindow: (deltaX: number, deltaY: number) => Promise<void>;
  getWindowStats: () => Promise<WindowStats>;
  closeWindow: () => Promise<void>;

  // Session memory
  getSessionHistory: () => Promise<unknown[]>;
  getLLMSessionHistory: () => Promise<unknown[]>;
  clearSessionMemory: () => Promise<void>;
  formatSessionHistory: () => Promise<string>;
  sendChatMessage: (text: string) => Promise<void>;
  getSkillPrompt: (skillName: string) => Promise<string | null>;

  // Gemini
  setGeminiApiKey: (apiKey: string) => Promise<{ success: boolean; error?: string }>;
  getGeminiStatus: () => Promise<GeminiStatus>;
  testGeminiConnection: () => Promise<{ success: boolean; error?: string }>;

  // Settings
  showSettings: () => Promise<void>;
  hideSettings: () => Promise<void>;
  getSettings: () => Promise<AppSettings>;
  saveSettings: (settings: Partial<AppSettings>) => Promise<void>;

  // Onboarding
  getFirstRunStatus: () => Promise<boolean>;
  completeFirstRun: () => Promise<void>;
  openExternal: (url: string) => Promise<void>;
  closeOnboarding: () => Promise<void>;
  detectWhisper: () => Promise<boolean>;
  installWhisper: () => Promise<void>;
  downloadWhisperModel: (modelName: string) => Promise<void>;
  onInstallProgress: (callback: (line: string) => void) => () => void;

  // App icon & skill
  updateAppIcon: (iconKey: string) => Promise<void>;
  updateActiveSkill: (skill: string) => Promise<void>;
  restartAppForStealth: () => Promise<void>;

  // Clipboard
  copyToClipboard: (text: string) => Promise<boolean>;

  // Display / area capture
  listDisplays: () => Promise<unknown[]>;
  captureArea: (options: unknown) => Promise<unknown>;

  // LLM window
  expandLlmWindow: (contentMetrics: ContentMetrics) => Promise<void>;
  resizeLlmWindowForContent: (contentMetrics: ContentMetrics) => Promise<void>;

  // Quit
  quit: () => void;

  // Notify main window ready
  notifyMainWindowReady: () => void;

  // Event listeners — receive
  onTranscriptionReceived: (callback: (event: unknown, data: TranscriptionData) => void) => void;
  onInterimTranscription: (callback: (event: unknown, data: TranscriptionData) => void) => void;
  onSpeechStatus: (callback: (event: unknown, data: SpeechStatusData) => void) => void;
  onSpeechError: (callback: (event: unknown, data: SpeechErrorData) => void) => void;
  onSpeechAvailability: (callback: (event: unknown, data: SpeechAvailabilityData) => void) => void;
  onSessionEvent: (callback: (event: unknown, data: unknown) => void) => void;
  onSessionCleared: (callback: (event: unknown) => void) => void;
  onOcrCompleted: (callback: (event: unknown, data: unknown) => void) => void;
  onOcrError: (callback: (event: unknown, data: unknown) => void) => void;
  onLlmResponse: (callback: (event: unknown, data: LlmResponseData) => void) => void;
  onLlmError: (callback: (event: unknown, data: { error: string }) => void) => void;
  onTranscriptionLlmResponse: (callback: (event: unknown, data: LlmResponseData) => void) => void;
  onTranscriptionLlmResponseStart: (callback: (event: unknown, data: unknown) => void) => void;
  onTranscriptionLlmResponseChunk: (callback: (event: unknown, data: { chunk: string }) => void) => void;
  onOpenGeminiConfig: (callback: (event: unknown) => void) => void;
  onDisplayLlmResponse: (callback: (event: unknown, data: DisplayLlmResponseData) => void) => void;
  onShowLoading: (callback: (event: unknown) => void) => void;
  onSkillChanged: (callback: (event: unknown, data: SkillChangedData) => void) => void;
  onInteractionModeChanged: (callback: (event: unknown, interactive: boolean) => void) => void;
  onRecordingStarted: (callback: (event: unknown) => void) => void;
  onRecordingStopped: (callback: (event: unknown) => void) => void;
  onCodingLanguageChanged: (callback: (event: unknown, data: CodingLanguageChangedData) => void) => void;
  onMainWindowShown: (callback: (event: unknown) => void) => void;

  // Generic receive / cleanup
  receive: (channel: string, callback: (...args: unknown[]) => void) => void;
  removeAllListeners: (channel: string) => void;
}

// ---------------------------------------------------------------------------
// api — legacy simplified bridge exposed in preload.js
// ---------------------------------------------------------------------------

type ApiSendChannel =
  | 'close-settings'
  | 'quit-app'
  | 'save-settings'
  | 'toggle-recording'
  | 'toggle-interaction-mode'
  | 'update-skill'
  | 'window-loaded';

type ApiReceiveChannel =
  | 'load-settings'
  | 'recording-state-changed'
  | 'interaction-mode-changed'
  | 'skill-updated'
  | 'update-skill'
  | 'recording-started'
  | 'recording-stopped';

export interface LegacyAPI {
  send: (channel: ApiSendChannel, data?: unknown) => void;
  receive: (channel: ApiReceiveChannel, func: (...args: unknown[]) => void) => void;
}

// ---------------------------------------------------------------------------
// Augment Window with the exposed APIs
// ---------------------------------------------------------------------------

declare global {
  interface Window {
    electronAPI: ElectronAPI;
    api: LegacyAPI;
    /** Exposed for debugging from DevTools */
    mainWindowUI?: unknown;
    /** KaTeX / math renderer injected by mathrender.js */
    renderMathInElement?: (el: HTMLElement) => void;
    /** PrismJS */
    Prism?: {
      highlightAll: () => void;
      highlightElement: (el: Element) => void;
      languages: Record<string, unknown>;
      highlight: (code: string, grammar: unknown, language: string) => string;
    };
    /** bundled markdown.js */
    markdown?: {
      toHTML: (text: string) => string;
    };
    /** marked (if loaded) */
    marked?: {
      parse: (text: string) => string;
      setOptions: (options: Record<string, unknown>) => void;
    };
    /** debug helper on llm-response window */
    debugLLMWindow?: () => void;
  }
}

export {};
