/**
 * Stealth Screen — Global TypeScript declarations
 *
 * Covers the IPC bridge exposed via contextBridge in preload.ts, app settings,
 * and the payload shapes shared between the main process and the renderers.
 *
 * This file is deliberately an AMBIENT script, not a module: it has no
 * top-level `import` or `export`. That matters because the renderer entry
 * points (src/renderer/ .ts) are loaded by plain
 * `<script src>` tags. A single top-level import would make those files ES
 * modules, and tsc would emit `require`/`exports` calls that throw in a
 * browser context. Keeping the shared contract global means renderer code can
 * use these types with no imports at all.
 *
 * Types that only the main process needs stay in the module that owns them.
 */

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

type SpeechProvider = 'azure' | 'whisper';

type WhisperCaptureMode = 'vad' | 'manual';

type WhisperResponseTarget = 'both' | 'chat' | 'overlay';

type WhisperDevice = 'auto' | 'cpu' | 'cuda';

type CodingLanguage =
  | 'cpp'
  | 'c'
  | 'csharp'
  | 'python'
  | 'java'
  | 'javascript'
  | 'typescript'
  | 'go'
  | 'rust'
  | 'ruby'
  | 'php'
  | 'swift'
  | 'kotlin'
  | 'scala'
  | 'r'
  | 'dart'
  | 'sql'
  | 'perl'
  | 'lua';

interface AppSettings {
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
  /** Whisper model download timing chosen during onboarding ('now' | 'later') */
  whisperModelDownload?: string;
  /** App icon alias */
  appIcon?: string;
  /** Gap between bound windows in pixels */
  windowGap?: string;
}

// ---------------------------------------------------------------------------
// Capture stealth — surfaced to the UI so the operator knows what holds
// ---------------------------------------------------------------------------

/** How well the OS can hide a window from screen capture. */
type CaptureStealthLevel = 'full' | 'degraded' | 'none';

interface StealthCapabilities {
  contentProtection: boolean;
  taskbarSuppression: boolean;
  dockSuppression: boolean;
  captureStealth: CaptureStealthLevel;
  windowsBuild: number | null;
  /** Plain-language explanation when the guarantee is not `full`. */
  reason: string | null;
}

/** Outcome of a self-capture check. Anything but `protected` is not a pass. */
type CaptureVerdict =
  | 'protected'
  | 'degraded'
  | 'unprotected'
  | 'uncertain'
  | 'unknown';

interface CaptureVerdictReport {
  verdict: CaptureVerdict;
  reason: string | null;
}

// ---------------------------------------------------------------------------
// IPC event payloads
// ---------------------------------------------------------------------------

interface TranscriptionData {
  text: string;
}

interface SpeechStatusData {
  status: string;
  available?: boolean;
}

interface SpeechErrorData {
  error: string;
}

interface SpeechAvailabilityData {
  available: boolean;
}

interface LlmResponseData {
  response?: string;
  content?: string;
  skill?: string;
  metadata?: Record<string, unknown>;
}

interface DisplayLlmResponseData {
  response?: string;
  content?: string;
  skill?: string;
  layout?: 'split' | 'full';
}

interface SkillChangedData {
  skill: string;
}

interface CodingLanguageChangedData {
  language: CodingLanguage;
}

interface InteractionModeChangedData {
  interactive: boolean;
}

interface ContentMetrics {
  lineCount: number;
  hasLongLines: boolean;
  codeBlocks: number;
  hasCode: boolean;
  isLongContent: boolean;
  hasMultipleCodeBlocks: boolean;
  complexity: 'low' | 'medium' | 'high';
}

interface StealthCheckStats {
  windowType: string;
  differingRatio: number;
  shownNearBlackRatio: number;
  hiddenNearBlackRatio: number;
  comparedPixels: number;
}

interface StealthCheckResult {
  verdict: 'protected' | 'degraded' | 'unprotected' | 'uncertain' | 'unknown';
  reason: string | null;
  worstWindow: string | null;
  windows: StealthCheckStats[];
}

interface WindowStats {
  isInteractive: boolean;
  isHidden?: boolean;
}

interface GeminiStatus {
  hasApiKey: boolean;
  model: string;
}

// ---------------------------------------------------------------------------
// electronAPI — exposed via contextBridge in preload.ts
// ---------------------------------------------------------------------------

interface ElectronAPI {
  // Screenshot
  takeScreenshot: () => Promise<void>;
  takeScreenshotWithLang: (lang: string) => Promise<void>;
  takeScreenshotDSAWithLang: (lang: string) => Promise<void>;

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

  // Capture-stealth verification
  runStealthCheck: () => Promise<StealthCheckResult>;
  getStealthStatus: () => Promise<StealthCheckResult>;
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
  getFirstRunStatus: () => Promise<{ needsOnboarding: boolean; geminiConfigured: boolean }>;
  completeFirstRun: () => Promise<void>;
  openExternal: (url: string) => Promise<void>;
  closeOnboarding: () => Promise<void>;
  detectWhisper: () => Promise<{
    found: boolean;
    command: string | null;
    version: string | null;
    error?: string;
  }>;
  installWhisper: () => Promise<{
    ok: boolean;
    command: string | null;
    message: string;
    logs: string;
  }>;
  downloadWhisperModel: (modelName: string) => Promise<{
    ok: boolean;
    message: string;
    path: string | null;
  }>;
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
  receive: (channel: string, callback: (...args: any[]) => void) => void;
  removeAllListeners: (channel: string) => void;
}

// ---------------------------------------------------------------------------
// api — legacy simplified bridge exposed in preload.ts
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

interface LegacyAPI {
  send: (channel: ApiSendChannel, data?: unknown) => void;
  receive: (channel: ApiReceiveChannel, func: (...args: any[]) => void) => void;
}

// ---------------------------------------------------------------------------
// Window — augmented with the exposed APIs and the globals loaded by <script>
// ---------------------------------------------------------------------------

interface Window {
  electronAPI: ElectronAPI;
  api: LegacyAPI;
  /** Exposed for debugging from DevTools */
  mainWindowUI?: unknown;
  /** KaTeX / math renderer injected by mathrender.ts */
  renderMathInElement?: (el: HTMLElement) => void;
  /** PrismJS */
  Prism?: {
    highlightAll: () => void;
    highlightElement: (el: Element) => void;
    languages: Record<string, unknown>;
    highlight: (code: string, grammar: unknown, language: string) => string;
  };
  /** bundled markdown.ts */
  markdown?: {
    toHTML: (text: string) => string;
  };
  /** marked (if loaded) */
  marked?: {
    parse: (text: string) => string;
    setOptions: (options: Record<string, unknown>) => void;
  };
  /** debug helper on the llm-response window */
  debugLLMWindow?: () => void;
}
