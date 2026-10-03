import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/**
 * First-run detection and onboarding helper.
 */
interface FirstRunOptions {
  cwd?: string;
  envPath?: string;
  sentinelPath?: string;
}

class FirstRunManager {
  cwd: string;
  envPath: string;
  sentinelPath: string;

  constructor(options: FirstRunOptions = {}) {
    this.cwd = options.cwd || process.cwd();
    this.envPath = options.envPath || path.join(this.cwd, ".env");
    this.sentinelPath =
      options.sentinelPath || path.join(this.cwd, ".stealth-screen-firstrun-completed");
  }

  needsOnboarding(): boolean {
    if (!fs.existsSync(this.sentinelPath)) return true;
    if (!fs.existsSync(this.envPath)) return true;
    const content = this._readEnv();
    const gemini = (content.GEMINI_API_KEY || "").trim();
    return !gemini || gemini === "your_gemini_api_key_here";
  }

  ensureEnv(): { created: boolean; path: string; error?: string } {
    if (fs.existsSync(this.envPath)) {
      return { created: false, path: this.envPath };
    }
    const template = this._readTemplate();
    const dir = path.dirname(this.envPath);
    try {
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(this.envPath, template, "utf8");
      try {
        fs.chmodSync(this.envPath, 0o600);
      } catch (error) {
        console.error("Error:", error); /* best effort */
      }
      return { created: true, path: this.envPath };
    } catch (error) {
      return { created: false, path: this.envPath, error: (error as Error).message };
    }
  }

  markCompleted(): void {
    try {
      fs.writeFileSync(this.sentinelPath, new Date().toISOString(), "utf8");
    } catch (error) {
      console.error("Error:", error); /* sentinel */
    }
  }

  getStatus(): {
    envExists: boolean;
    sentinelExists: boolean;
    geminiConfigured: boolean;
    azureConfigured: boolean;
    whisperConfigured: boolean;
    needsOnboarding: boolean;
  } {
    const env = this._readEnv();
    const gemini = (env.GEMINI_API_KEY || "").trim();
    return {
      envExists: fs.existsSync(this.envPath),
      sentinelExists: fs.existsSync(this.sentinelPath),
      geminiConfigured: !!gemini && gemini !== "your_gemini_api_key_here",
      azureConfigured:
        !!(env.AZURE_SPEECH_KEY || "").trim() && !!(env.AZURE_SPEECH_REGION || "").trim(),
      whisperConfigured: !!(env.WHISPER_COMMAND || "").trim(),
      needsOnboarding: this.needsOnboarding(),
    };
  }

  _readEnv(): Record<string, string> {
    try {
      const content = fs.readFileSync(this.envPath, "utf8");
      const result: Record<string, string> = {};
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith("#")) continue;
        const eq = line.indexOf("=");
        if (eq === -1) continue;
        const key = line.slice(0, eq).trim();
        let value = line.slice(eq + 1).trim();
        if (value.startsWith('"') || value.startsWith("'")) {
          const quote = value[0];
          const closeIdx = value.indexOf(quote, 1);
          if (closeIdx !== -1) value = value.slice(1, closeIdx);
        } else {
          const hashIdx = value.indexOf(" #");
          if (hashIdx !== -1) value = value.slice(0, hashIdx).trim();
        }
        result[key] = value;
      }
      return result;
    } catch (error) {
      console.error("[FirstRun] could not read .env:", error);
      return {};
    }
  }

  _readTemplate(): string {
    const candidates = [
      path.join(this.cwd, "env.example"),
      path.join(__dirname, "..", "..", "env.example"),
    ];
    for (const candidate of candidates) {
      try {
        return fs.readFileSync(candidate, "utf8");
      } catch (error) {
        console.error("Error:", error); /* try next */
      }
    }
    return [
      "# Stealth Screen configuration",
      "GEMINI_API_KEY=your_gemini_api_key_here",
      "SPEECH_PROVIDER=whisper",
      "WHISPER_COMMAND=whisper",
      "WHISPER_MODEL=small",
      "WHISPER_LANGUAGE=auto",
      "WHISPER_DEVICE=auto",
      "WHISPER_PYTHON=",
      "WHISPER_CAPTURE_MODE=vad",
      "WHISPER_RESPONSE_TARGET=both",
      "WHISPER_MANUAL_MAX_MS=90000",
      "WHISPER_GPU_IDLE_MS=60000",
      "WHISPER_SEGMENT_MS=4000",
      "",
    ].join(os.EOL);
  }
}

export default FirstRunManager;
export { FirstRunManager };
