import os from "node:os";
import path from "node:path";

const env = process.env.NODE_ENV || "development";
const appDataDir = path.join(os.homedir(), ".Stealth Screen");

let config: Record<string, any>;

function loadConfiguration(): void {
  config = {
    app: {
      name: "Stealth Screen",
      version: "1.0.0",
      processTitle: "Stealth Screen",
      dataDir: appDataDir,
      isDevelopment: env === "development",
      isProduction: env === "production",
    },

    window: {
      defaultWidth: 400,
      defaultHeight: 600,
      minWidth: 300,
      minHeight: 400,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        enableRemoteModule: false,
        preload: path.join(__dirname, "../main/preload.js"),
      },
    },

    ocr: {
      language: "eng",
      tempDir: os.tmpdir(),
      cleanupDelay: 5000,
    },

    llm: {
      gemini: {
        model: "gemini-3.8-flash",
        fallbackModels: ["gemini-3.7-flash", "gemini-2.5-flash"],
        maxRetries: 1,
        timeout: 30000,
        fallbackEnabled: true,
        enableFallbackMethod: true,
        generation: {
          temperature: 0.7,
          topK: 16,
          topP: 0.9,
          maxOutputTokens: 2048,
          thinkingConfig: { thinkingBudget: 0 },
        },
      },
    },

    speech: {
      provider: "azure",
      azure: {
        language: "en-US",
        enableDictation: true,
        enableAudioLogging: false,
        outputFormat: "detailed",
      },
      whisper: {
        model: "small",
        language: "auto",
        // segmentMs is the legacy fixed-window size and now acts as the
        // hard upper bound for a single utterance when VAD is enabled.
        segmentMs: 4000,
        // Voice-activity-detection driven segmentation. Instead of cutting
        // audio on a blind timer (which splits sentences mid-word), we flush
        // a segment when the speaker pauses. This makes transcription align
        // with natural utterance boundaries.
        vadEnabled: true,
        // Trailing silence (ms) that ends an utterance and triggers a flush.
        silenceHangoverMs: 700,
        // Minimum accumulated speech (ms) before a pause counts as an
        // utterance — guards against coughs/clicks producing empty flushes.
        minUtteranceMs: 350,
        // Hard cap (ms): force-flush a long monologue even without a pause.
        maxUtteranceMs: 15000,
        // Pre-roll (ms) of audio kept before speech onset so the first
        // syllable isn't clipped when we start capturing.
        preRollMs: 300,
        // Absolute RMS energy floor (normalized 0..1). Energy below this is
        // always treated as silence regardless of the adaptive noise floor.
        vadEnergyFloor: 0.008,
      },
    },

    session: {
      maxMemorySize: 1000,
      compressionThreshold: 500,
      clearOnRestart: false,
    },

    stealth: {
      hideFromDock: true,
      noAttachConsole: true,
      disguiseProcess: true,
    },
  };
}

export function get(keyPath: string): any {
  return keyPath.split(".").reduce<any>((obj, key) => obj?.[key], config);
}
export function set(keyPath: string, value: unknown): void {
  const keys = keyPath.split(".");
  const lastKey = keys.pop() as string;
  const target = keys.reduce<any>((obj, key) => (obj[key] = obj[key] || {}), config);
  target[lastKey] = value;
}

export function getApiKey(service: string): string | undefined {
  const envKey = service.toUpperCase() + "_API_KEY";
  const raw = process.env[envKey];
  if (!raw) return undefined;
  const key = raw
    .split("|")
    .map(function (k) {
      return k.trim();
    })
    .find(Boolean);
  return key || raw;
}

let _currentKeyIndex = 0;

export function getApiKeyForRequest(service: string): string | undefined {
  const envKey = service.toUpperCase() + "_API_KEY";
  const raw = process.env[envKey];
  if (!raw) return undefined;
  const keys = raw
    .split("|")
    .map(function (k) {
      return k.trim();
    })
    .filter(Boolean);
  if (keys.length === 0) return undefined;
  return keys[_currentKeyIndex % keys.length];
}

export function rotateApiKey(service: string): string | undefined {
  const envKey = service.toUpperCase() + "_API_KEY";
  const raw = process.env[envKey];
  if (!raw) return undefined;
  const keys = raw
    .split("|")
    .map(function (k) {
      return k.trim();
    })
    .filter(Boolean);
  if (keys.length <= 1) return keys[0];
  _currentKeyIndex = (_currentKeyIndex + 1) % keys.length;
  process.stderr.write(
    "[Config] Rotated to API key #" +
      (_currentKeyIndex + 1) +
      " of " +
      keys.length +
      String.fromCodePoint(10),
  );
  return keys[_currentKeyIndex];
}

export function getApiKeyCount(service: string): number {
  const envKey = service.toUpperCase() + "_API_KEY";
  const raw = process.env[envKey];
  if (!raw) return 0;
  return raw
    .split("|")
    .map(function (k) {
      return k.trim();
    })
    .filter(Boolean).length;
}

export function isFeatureEnabled(feature: string): boolean {
  return get(`features.${feature}`) !== false;
}

// The class this replaced populated `config` in its constructor, so the tree
// existed as soon as the module was first required. Keep that timing.
loadConfiguration();
