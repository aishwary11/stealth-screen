import path from "node:path";

let config: Record<string, any>;

function loadConfiguration(): void {
  config = {
    app: {
      name: "Stealth Screen",
      processTitle: "Stealth Screen",
      defaultCodingLanguage: "javascript",
    },

    window: {
      minWidth: 300,
      minHeight: 400,
      maxWidth: 1200,
      maxHeight: 900,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        preload: path.join(__dirname, "../main/preload.js"),
      },
    },

    llm: {
      gemini: {
        // Free-tier Flash models only, ordered by MEASURED time-to-first-token
        // on this account (gemini-3.6-flash ~1.2s stable, 3.1-flash-lite
        // ~0.7s, while the newest gemini-3.8-flash returned no first token in
        // 1 of 2 probes). Distinct ids, so a rate-limited primary never
        // re-spends an attempt on the same model the way a `-latest` alias
        // would. gemini-3.8-flash stays in the chain as the last resort.
        model: "gemini-3.6-flash",
        idleTimeoutMs: 60000,
        // Time-to-first-token deadline for a streamed answer. A model that has
        // not started producing text by now is treated as unresponsive and the
        // ladder moves to the next model immediately, instead of sitting out
        // the much longer idle timeout first.
        firstTokenTimeoutMs: 12000,
        // Whole-response budget for one non-streaming attempt (SDK or raw
        // HTTPS), which only settles once the answer is complete.
        responseTimeoutMs: 60000,
        // Connection-test budget per leg. The probe only asks for a short
        // reply, so waiting the full response budget on a dead model would
        // make Settings look hung.
        probeTimeoutMs: 20000,
        // Model health memory. An unresponsive model is skipped for this long,
        // so a later request never re-pays the dead leg's deadline.
        modelCooldownMs: 180000,
        // 503 / "high demand" clears on its own, so it gets a shorter skip.
        capacityCooldownMs: 60000,
        // A key that produced a stall stays parked for this long (in memory
        // only — a stall is not proof the key itself is dead).
        keyStallParkMs: 300000,
        fallbackModels: ["gemini-3.1-flash-lite", "gemini-3.8-flash"],
        maxRetries: 1,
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
        // Voice-activity-detection driven segmentation. Instead of cutting
        // audio on a blind timer (which splits sentences mid-word), we flush
        // a segment when the speaker pauses.
        vadEnabled: true,
        // Trailing silence (ms) that ends an utterance and triggers a flush.
        silenceHangoverMs: 700,
        // Minimum accumulated speech (ms) before a pause counts as an utterance.
        minUtteranceMs: 350,
        // Hard cap (ms): force-flush a long monologue even without a pause.
        maxUtteranceMs: 15000,
        // Pre-roll (ms) of audio kept before speech onset so the first syllable is not clipped.
        preRollMs: 300,
        // Absolute RMS energy floor (normalized 0..1).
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

/** Parse a pipe-separated *_API_KEY env var into trimmed, non-empty keys. */
function getApiKeys(service: string): string[] {
  const raw = process.env[service.toUpperCase() + "_API_KEY"];
  return raw
    ? raw
        .split("|")
        .map((k) => k.trim())
        .filter(Boolean)
    : [];
}

export function getApiKey(service: string): string | undefined {
  return getApiKeys(service)[0];
}

let _currentKeyIndex = 0;

export function getApiKeyForRequest(service: string): string | undefined {
  const keys = getApiKeys(service);
  if (keys.length === 0) return undefined;
  return keys[_currentKeyIndex % keys.length];
}

// Hook the host app installs so rotation state survives restarts:
// the current cursor is written to .env as a rotated-to-front key list.
let _onKeyRotated: ((service: string, reordered: string) => void) | null = null;

export function setKeyRotationListener(fn: (service: string, reordered: string) => void): void {
  _onKeyRotated = fn;
}

export function rotateApiKey(service: string): string | undefined {
  const keys = getApiKeys(service);
  if (keys.length <= 1) return keys[0];
  _currentKeyIndex = (_currentKeyIndex + 1) % keys.length;
  process.stderr.write(
    "[Config] Rotated to API key #" +
      (_currentKeyIndex + 1) +
      " of " +
      keys.length +
      String.fromCodePoint(10),
  );
  // Park the exhausted key at the back: the env var itself is rewritten
  // rotated-to-front, so a restart resumes on the healthy key and a
  // healthy key is never retried first while a quota window is open.
  const reordered = [...keys.slice(_currentKeyIndex), ...keys.slice(0, _currentKeyIndex)].join("|");
  try {
    _onKeyRotated?.(service, reordered);
  } catch {
    /* persistence hook must never break rotation */
  }
  return keys[_currentKeyIndex];
}

// In-memory-only rotation for transient capacity blips (503/high demand):
// probe the next attempt on a fresh key without rewriting the persisted
// .env cursor — a 503 is not a per-key quota signal, so the parked-key
// ordering on disk must not churn on every blip.
export function rotateApiKeyInMemory(service: string): string | undefined {
  const keys = getApiKeys(service);
  if (keys.length <= 1) return keys[0];
  _currentKeyIndex = (_currentKeyIndex + 1) % keys.length;
  process.stderr.write(
    "[Config] Rotated to API key #" +
      (_currentKeyIndex + 1) +
      " of " +
      keys.length +
      " (in-memory)" +
      String.fromCodePoint(10),
  );
  return keys[_currentKeyIndex];
}

export function getApiKeyCount(service: string): number {
  return getApiKeys(service).length;
}

export function isFeatureEnabled(feature: string): boolean {
  return get("features." + feature) !== false;
}

// The class this replaced populated `config` in its constructor, so the tree
// existed as soon as the module was first required. Keep that timing.
loadConfiguration();
