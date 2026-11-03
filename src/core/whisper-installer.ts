/**
 * Whisper detection and install helpers.
 *
 * Used by the onboarding wizard to:
 *   - Probe whether the Whisper CLI is on PATH (or in a project-local venv)
 *   - Run a real install into a project-local venv (no sudo, no PEP 668)
 *   - Stream live progress so the wizard can paint install output
 *
 * Why a venv on every platform:
 *   - Windows: avoids needing admin rights to install into system Python
 *   - Linux (PEP 668): pip refuses to install into externally-managed
 *     environments on Ubuntu 23.04+, Debian 12+, Fedora 38+, etc.
 *   - macOS: keeps system Python untouched; respects Homebrew isolation
 *
 * All shell calls are timeouts-bounded and stream stdout/stderr live
 * via the optional `onProgress` callback so the UI can show real-time
 * install output instead of a frozen spinner.
 */

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const PROBE_TIMEOUT_MS = 30000;
const INSTALL_TIMEOUT_MS = 300000;

interface ExecResult {
  ok: boolean;
  code: number | null;
  signal?: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  error?: string;
  timeout?: boolean;
}

interface ExecOptions {
  timeout?: number;
  onProgress?: (line: string) => void;
}

interface DetectResult {
  found: boolean;
  command: string | null;
  version: string | null;
  source: string;
}

interface InstallResult {
  ok: boolean;
  command: string | null;
  message: string;
  logs: string;
  ffmpegDetected?: boolean;
}

interface DownloadResult {
  ok: boolean;
  message: string;
  path?: string;
}

interface ProbeResult {
  ok: boolean;
  version?: string | null;
}

/** Per-platform install hint for the optional ffmpeg dependency. */
const FFMPEG_MISSING_HINT: Record<string, string> = {
  win32:
    "ffmpeg not found — optional for Stealth Screen (we always pass WAV audio to Whisper). Install later with `winget install ffmpeg` only if you need other formats.",
  darwin:
    "ffmpeg not found — optional for Stealth Screen (we always pass WAV audio to Whisper). Install later with `brew install ffmpeg` only if you need other formats.",
  default:
    "ffmpeg not found — optional for Stealth Screen (we always pass WAV audio to Whisper). Install later with `sudo apt install ffmpeg` only if you need other formats.",
};

interface FfmpegResult {
  found: boolean;
  path: string | null;
}

interface WhisperInstallerOptions {
  cwd?: string;
  dataDir?: string;
  platform?: string;
  runExec?: (cmd: string, args: string[], options?: ExecOptions) => Promise<ExecResult>;
}

/**
 * Run a command, streaming stdout/stderr lines to `onProgress` as they
 * arrive. Resolves with the full result once the process exits.
 */
/** Forward a progress line to the caller's callback, guarding against throws. */
function forwardProgress(onProgress: ((line: string) => void) | undefined, line: string): void {
  if (typeof onProgress === "function" && line) {
    try {
      onProgress(line);
    } catch (error) {
      console.error("Error:", error); /* logged */
    }
  }
}

function runExec(
  cmd: string,
  args: string[],
  { timeout = PROBE_TIMEOUT_MS, onProgress }: ExecOptions = {},
): Promise<ExecResult> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: ExecResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    let child;
    try {
      child = spawn(cmd, args, {
        windowsHide: true,
        env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUNBUFFERED: "1" },
      });
    } catch (error) {
      finish({
        ok: false,
        error: (error as Error).message,
        stderr: (error as Error).message,
        stdout: "",
        code: null,
      });
      return;
    }

    let stdoutBuf = "";
    let stderrBuf = "";

    const handleChunk = (buf: { data: string; chunk: string }, isErr: boolean) => {
      buf.data += buf.chunk;
      const lines = buf.data.split(/\r?\n/);
      buf.data = lines.pop() ?? "";
      for (const line of lines) {
        if (line.length === 0) continue;
        if (isErr) stderrBuf += (stderrBuf ? "\n" : "") + line;
        else stdoutBuf += (stdoutBuf ? "\n" : "") + line;
        forwardProgress(onProgress, line);
      }
    };

    const outBuf = { data: "", chunk: "" };
    const errBuf = { data: "", chunk: "" };
    child.stdout.on("data", (chunk: Buffer) => {
      outBuf.chunk = chunk.toString("utf8");
      handleChunk(outBuf, false);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      errBuf.chunk = chunk.toString("utf8");
      handleChunk(errBuf, true);
    });

    const killTimer = setTimeout(() => {
      forwardProgress(onProgress, `! Command timed out after ${timeout}ms — killing`);
      try {
        child.kill("SIGKILL");
      } catch (error) {
        console.error("Error:", error); /* logged */
      }
      finish({
        ok: false,
        timeout: true,
        stdout: stdoutBuf,
        stderr: (stderrBuf + (stderrBuf ? "\n" : "") + "Timed out").trim(),
        error: `Timeout after ${timeout}ms: ${cmd} ${args.join(" ")}`,
        code: null,
      });
    }, timeout);

    child.on("error", (err: Error & { code?: string }) => {
      clearTimeout(killTimer);
      forwardProgress(onProgress, `! Spawn error: ${err.message}`);
      finish({
        ok: false,
        stdout: stdoutBuf,
        stderr: stderrBuf || err.message,
        error: err.message,
        code: err.code ? parseInt(err.code, 10) : null,
      });
    });

    child.on("close", (code: number | null, signal: NodeJS.Signals | null) => {
      clearTimeout(killTimer);
      if (outBuf.data) {
        stdoutBuf += (stdoutBuf ? "\n" : "") + outBuf.data;
        forwardProgress(onProgress, outBuf.data);
      }
      if (errBuf.data) {
        stderrBuf += (stderrBuf ? "\n" : "") + errBuf.data;
        forwardProgress(onProgress, errBuf.data);
      }

      if (code === 0) {
        finish({ ok: true, code, stdout: stdoutBuf, stderr: stderrBuf });
      } else {
        finish({
          ok: false,
          code,
          signal,
          stdout: stdoutBuf,
          stderr: stderrBuf,
          error: `Exited with code ${code}${signal ? " (signal " + signal + ")" : ""}`,
        });
      }
    });
  });
}

class WhisperInstaller {
  private cwd: string;
  private dataDir: string;
  private platform: string;
  private runExecFn: (cmd: string, args: string[], options?: ExecOptions) => Promise<ExecResult>;

  constructor(options: WhisperInstallerOptions = {}) {
    this.cwd = options.cwd || process.cwd();
    this.dataDir = options.dataDir || this.cwd;
    this.platform = options.platform || process.platform;
    this.runExecFn = options.runExec || runExec;
  }

  get venvPath(): string {
    return path.join(this.dataDir, ".venv-whisper");
  }

  get modelDir(): string {
    return path.join(this.dataDir, ".whisper-models");
  }

  get venvPaths(): { dir: string; python: string; pip: string; whisper: string } {
    const bin = this.platform === "win32" ? "Scripts" : "bin";
    const ext = this.platform === "win32" ? ".exe" : "";
    const dir = path.join(this.venvPath, bin);
    return {
      dir,
      python: path.join(dir, `python${ext}`),
      pip: path.join(dir, `pip${ext}`),
      whisper: path.join(dir, `whisper${ext}`),
    };
  }

  async detect(): Promise<DetectResult> {
    const fromEnv = (process.env.WHISPER_COMMAND || "").trim();
    if (fromEnv) {
      const parsed = this._parseCommandString(fromEnv);
      if (parsed && parsed.length > 0) {
        const probe = await this._probe(parsed);
        if (probe.ok) {
          return {
            found: true,
            command: fromEnv,
            version: probe.version || null,
            source: "env",
          };
        }
      }
    }

    const candidates = this._candidateCommands();
    for (const candidate of candidates) {
      const probe = await this._probe(candidate);
      if (probe.ok) {
        const joined = candidate.join(" ");
        return {
          found: true,
          command:
            joined.includes(" ") && !joined.startsWith('"')
              ? `"${candidate[0]}" ${candidate.slice(1).join(" ")}`
              : joined,
          version: probe.version || null,
          source: "probe",
        };
      }
    }

    return { found: false, command: null, version: null, source: "none" };
  }

  /** Steps 1-3 of the install: find Python and prove it is new enough. */
  async _preparePython(
    onProgress?: (line: string) => void,
  ): Promise<{ python: string; version: string } | InstallResult> {
    forwardProgress(onProgress, "→ Detecting Python on the system…");
    const python = this._detectPython();
    if (!python) {
      const msg =
        this.platform === "win32"
          ? 'Python 3.10+ not found. Install from python.org and make sure "Add Python to PATH" is checked.'
          : "python3 not found. Install with your package manager (e.g. `sudo apt install python3 python3-venv`).";
      forwardProgress(onProgress, `! ${msg}`);
      return { ok: false, command: null, message: msg, logs: msg };
    }
    forwardProgress(onProgress, `✓ Found Python: ${python}`);

    const version = await this._getPythonVersion(python);
    if (!version) {
      forwardProgress(onProgress, "! Could not determine Python version");
      return { ok: false, command: null, message: "Could not determine Python version", logs: "" };
    }
    forwardProgress(onProgress, `→ Python version: ${version}`);
    if (!this._isPythonVersionOk(version)) {
      const msg = `Python ${version} is too old. openai-whisper requires Python 3.9 or newer. Please upgrade Python and retry.`;
      forwardProgress(onProgress, `! ${msg}`);
      return { ok: false, command: null, message: msg, logs: msg };
    }
    forwardProgress(onProgress, "✓ Python version OK");
    return { python, version };
  }

  /** Create the project venv when missing; null means the venv is usable. */
  async _ensureVenv(
    python: string,
    onProgress?: (line: string) => void,
  ): Promise<InstallResult | null> {
    const vp = this.venvPaths;
    if (!fs.existsSync(vp.python)) {
      const preflight = await this.runExecFn(python, ["-c", "import ensurepip, venv"], {
        timeout: 15000,
      });
      if (!preflight.ok) {
        const msg =
          this.platform === "linux"
            ? "Python is missing the venv module. Install it with `sudo apt install python3-venv` (or your distro's equivalent) and retry."
            : "Python is missing the venv/ensurepip module. Reinstall Python (python.org) with the standard library included and retry.";
        forwardProgress(onProgress, `! ${msg}`);
        return { ok: false, command: null, message: msg, logs: preflight.stderr || msg };
      }

      forwardProgress(onProgress, `→ Creating venv at ${this.venvPath}…`);
      const venvResult = await this.runExecFn(python, ["-m", "venv", this.venvPath], {
        timeout: 60000,
        onProgress: (line) => forwardProgress(onProgress, line),
      });
      if (!venvResult.ok) {
        const msg = `Failed to create venv: ${venvResult.stderr || venvResult.error}`;
        forwardProgress(onProgress, `! ${msg}`);
        return {
          ok: false,
          command: null,
          message: msg,
          logs: venvResult.stdout + "\n" + venvResult.stderr,
        };
      }
      forwardProgress(onProgress, "✓ Venv created");
    } else {
      forwardProgress(onProgress, `✓ Venv already exists at ${this.venvPath}`);
    }

    if (!fs.existsSync(vp.python)) {
      const msg = `Venv created but ${vp.python} is missing. Try deleting ${this.venvPath} and retrying.`;
      forwardProgress(onProgress, `! ${msg}`);
      return { ok: false, command: null, message: msg, logs: msg };
    }
    return null;
  }

  /** Install the openai-whisper package into the venv. */
  async _installWhisperPackage(
    onProgress?: (line: string) => void,
  ): Promise<{ stdout: string } | InstallResult> {
    const vp = this.venvPaths;
    forwardProgress(
      onProgress,
      `→ Installing openai-whisper into venv (this can take a few minutes)…`,
    );
    const pipResult = await this.runExecFn(
      vp.python,
      ["-m", "pip", "install", "--upgrade", "openai-whisper"],
      {
        timeout: INSTALL_TIMEOUT_MS,
        onProgress: (line) => forwardProgress(onProgress, line),
      },
    );
    if (!pipResult.ok) {
      const msg = `pip install failed: ${pipResult.stderr || pipResult.error}`;
      forwardProgress(onProgress, `! ${msg}`);
      return {
        ok: false,
        command: null,
        message: msg,
        logs: pipResult.stdout + "\n" + pipResult.stderr,
      };
    }
    forwardProgress(onProgress, "✓ openai-whisper installed");
    return { stdout: pipResult.stdout };
  }

  /** Prove the CLI we just installed actually answers. */
  async _verifyWhisperCli(
    onProgress?: (line: string) => void,
  ): Promise<{ version: string | null } | InstallResult> {
    const vp = this.venvPaths;
    forwardProgress(onProgress, `→ Verifying whisper CLI at ${vp.whisper}…`);
    if (!fs.existsSync(vp.whisper)) {
      const msg = `Install reported success but ${vp.whisper} was not created. Check your pip output above.`;
      forwardProgress(onProgress, `! ${msg}`);
      return { ok: false, command: null, message: msg, logs: msg };
    }

    const verify = await this._probe([vp.whisper]);
    if (!verify.ok) {
      const msg = `whisper binary exists but doesn't respond to --help. It may be corrupted.`;
      forwardProgress(onProgress, `! ${msg}`);
      return { ok: false, command: null, message: msg, logs: msg };
    }
    return { version: verify.version || null };
  }

  /** ffmpeg is optional; report its presence either way. */
  async _reportFfmpeg(onProgress?: (line: string) => void): Promise<boolean> {
    const ffmpeg = await this._probeFfmpeg();
    if (ffmpeg.found) {
      forwardProgress(onProgress, `✓ ffmpeg detected (${ffmpeg.path})`);
      return true;
    }
    forwardProgress(
      onProgress,
      `! ${FFMPEG_MISSING_HINT[this.platform] || FFMPEG_MISSING_HINT.default}`,
    );
    return false;
  }

  async install({
    onProgress,
  }: { onProgress?: (line: string) => void } = {}): Promise<InstallResult> {
    const prep = await this._preparePython(onProgress);
    if ("ok" in prep) return prep;

    const venvFailure = await this._ensureVenv(prep.python, onProgress);
    if (venvFailure) return venvFailure;

    const pip = await this._installWhisperPackage(onProgress);
    if ("ok" in pip) return pip;

    const verify = await this._verifyWhisperCli(onProgress);
    if ("ok" in verify) return verify;

    const ffmpegDetected = await this._reportFfmpeg(onProgress);

    const vp = this.venvPaths;
    const pythonPath = vp.python.includes(" ") ? `"${vp.python}"` : vp.python;
    const commandStr = `${pythonPath} -m whisper`;
    const version = verify.version || "?";
    forwardProgress(onProgress, `✓ Whisper CLI ready: ${commandStr} (v${version})`);

    return {
      ok: true,
      command: commandStr,
      message: `Installed Whisper v${version} into ${this.venvPath}`,
      logs: pip.stdout,
      ffmpegDetected,
    };
  }

  async _probeFfmpeg(): Promise<FfmpegResult> {
    try {
      const r = spawnSync(this.platform === "win32" ? "where" : "which", ["ffmpeg"], {
        windowsHide: true,
      });
      if (r.status === 0) {
        const ffmpegPath = (r.stdout || "").toString().split(/\r?\n/)[0].trim();
        return { found: true, path: ffmpegPath };
      }
    } catch (error) {
      console.error("Error:", error); /* logged */
    }
    return { found: false, path: null };
  }

  _candidateCommands(): string[][] {
    const vp = this.venvPaths;
    const out: string[][] = [[vp.whisper], [vp.python, "-m", "whisper"]];

    if (this.platform === "win32") {
      out.push(["whisper"], ["whisper.exe"], ["py", "-m", "whisper"], ["python", "-m", "whisper"]);
    } else if (this.platform === "darwin") {
      out.push(
        ["/opt/homebrew/bin/whisper"],
        ["/usr/local/bin/whisper"],
        ["whisper"],
        ["python3", "-m", "whisper"],
      );
    } else {
      out.push(
        ["whisper"],
        ["/usr/local/bin/whisper"],
        ["/usr/bin/whisper"],
        ["python3", "-m", "whisper"],
      );
    }
    return out;
  }

  _parseCommandString(cmdString: string): string[] | null {
    if (!cmdString) return null;
    const trimmed = String(cmdString).trim();
    if (!trimmed) return null;
    const parts = trimmed.match(/(?:[^\s"]+|"[^"]*")+/g) || [trimmed];
    return parts.map((p) => p.replace(/^"|"$/g, ""));
  }

  async _probe(candidate: string[]): Promise<ProbeResult> {
    const cmd = candidate[0];
    const args = [...candidate.slice(1), "--help"];
    const r = await this.runExecFn(cmd, args);
    if (!r.ok) return { ok: false };
    const version = this._extractVersion(r.stdout + r.stderr);
    return { ok: true, version };
  }

  _extractVersion(text: string): string | null {
    const m = text ? /whisper\s+v?(\d+\.\d+\.\d+)/i.exec(text) : null;
    return m ? m[1] : null;
  }

  _detectPython(): string | null {
    const candidates =
      this.platform === "win32" ? ["py", "python", "python3"] : ["python3", "python"];
    for (const c of candidates) {
      try {
        const which = spawnSync(this.platform === "win32" ? "where" : "which", [c], {
          windowsHide: true,
          encoding: "utf8",
        });
        if (which.status === 0) {
          const lines = (which.stdout || "")
            .toString()
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean)
            .filter((l) => !/WindowsApps/i.test(l));
          if (lines.length > 0) {
            return lines[0];
          }
          if (c === "py") return c;
        }
      } catch (error) {
        console.error("Error:", error); /* logged */
      }
    }
    return null;
  }

  async _getPythonVersion(pythonCmd: string): Promise<string | null> {
    const r = await this.runExecFn(
      pythonCmd,
      ["-c", 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}")'],
      {
        timeout: 10000,
      },
    );
    if (!r.ok) return null;
    const m = /^(\d+)\.(\d+)/.exec((r.stdout || "").trim());
    return m ? `${m[1]}.${m[2]}` : null;
  }

  _isPythonVersionOk(version: string): boolean {
    const m = /^(\d+)\.(\d+)/.exec(version || "");
    if (!m) return false;
    const major = parseInt(m[1], 10);
    const minor = parseInt(m[2], 10);
    if (major > 3) return true;
    if (major === 3 && minor >= 9) return true;
    return false;
  }

  async downloadModel(
    modelName = "small",
    { onProgress }: { onProgress?: (line: string) => void } = {},
  ): Promise<DownloadResult> {
    let pythonCmd = this._resolveWhisperPython();
    if (!pythonCmd) {
      const detectResult = await this.detect();
      if (!detectResult.found) {
        return { ok: false, message: "Whisper CLI not found. Install Whisper first." };
      }
      pythonCmd = this._pythonFromCommand(detectResult.command!);
    }

    const downloadRoot = this.modelDir;
    try {
      fs.mkdirSync(downloadRoot, { recursive: true });
    } catch (error) {
      console.error("Error:", error); /* best effort */
    }
    forwardProgress(
      onProgress,
      `→ Downloading ${modelName} weights to ${downloadRoot} (this may take a minute)…`,
    );
    const loadResult = await this.runExecFn(
      pythonCmd,
      [
        "-c",
        `import whisper; whisper.load_model(${JSON.stringify(modelName)}, download_root=${JSON.stringify(downloadRoot)}); print('model_loaded')`,
      ],
      {
        timeout: 600000,
        onProgress: (line) => forwardProgress(onProgress, line),
      },
    );

    if (!loadResult.ok) {
      return { ok: false, message: loadResult.stderr || loadResult.error || "Download failed" };
    }

    const modelPath = this._getModelPath(modelName);
    forwardProgress(onProgress, `✓ Model ${modelName} ready at ${modelPath}`);
    return { ok: true, message: `Model ${modelName} downloaded successfully`, path: modelPath };
  }

  _resolveWhisperPython(): string | null {
    const vp = this.venvPaths;
    if (fs.existsSync(vp.python)) return vp.python;

    const configured = (process.env.WHISPER_COMMAND || "").trim();
    if (configured) return this._pythonFromCommand(configured);
    return null;
  }

  _pythonFromCommand(command: string): string {
    if (!command) return this.platform === "win32" ? "python" : "python3";
    const tokens = (String(command).match(/(?:[^\s"]+|"[^"]*")+/g) || [])
      .map((p) => p.replace(/^"|"$/g, ""))
      .filter(Boolean);
    if (!tokens.length) return this.platform === "win32" ? "python" : "python3";

    // `-m` has to follow the interpreter, never be the first token
    if (tokens.slice(1).includes("-m")) return tokens[0];

    const binDir = path.dirname(tokens[0]);
    const sibling = path.join(binDir, this.platform === "win32" ? "python.exe" : "python");
    if (fs.existsSync(sibling)) return sibling;
    return this.platform === "win32" ? "python" : "python3";
  }

  _getModelPath(modelName: string): string {
    return path.join(this.modelDir, `${modelName}.pt`);
  }
}

export { WhisperInstaller };
