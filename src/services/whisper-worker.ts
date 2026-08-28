/**
 * Persistent Whisper Worker Service — communicates with Python worker process.
 * TypeScript rewrite with proper type annotations.
 */

import fs from 'node:fs';
import readline from 'node:readline';
import { spawn, ChildProcess } from 'node:child_process';

interface TranscribeOptions {
  model?: string;
  language?: string;
  modelDir?: string | null;
  device?: string;
  onProgress?: (ratio: number) => void;
}

interface WarmupOptions {
  model?: string;
  modelDir?: string | null;
  device?: string;
}

interface ConfigureOptions {
  pythonPath?: string;
  scriptPath?: string;
  idleUnloadMs?: number;
}

interface WorkerRequest {
  action: string;
  audio_path?: string;
  model?: string;
  language?: string;
  model_dir?: string | null;
  device?: string;
  id?: number;
}

interface WorkerResponse {
  id: number;
  ok: boolean;
  event?: string;
  ratio?: number;
  error?: string;
  traceback?: string;
  [key: string]: unknown;
}

interface PendingRequest {
  resolve: (value: WorkerResponse) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface WorkerInfo {
  pid: number;
  torch: string;
  cuda_available: boolean;
  torch_cuda: string | null;
  gpu: string | null;
}

export default class WhisperWorkerService {
  private pending: Map<number, PendingRequest> = new Map();
  private sequence = 0;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private idleUnloadMs = 60000;
  private readyInfo: WorkerInfo | null = null;
  private closing = false;
  private _readyPromise: Promise<void> | null = null;
  private _readyResolve: (() => void) | null = null;
  private _progressListeners: Map<number, (ratio: number) => void> = new Map();
  private process: ChildProcess | null = null;
  private pythonPath: string | null = null;
  private scriptPath: string | null = null;

  static get NOT_CONFIGURED_MSG(): string {
    return 'Persistent Whisper worker is not configured';
  }

  configure({ pythonPath, scriptPath, idleUnloadMs = 60000 }: ConfigureOptions): void {
    const changed = this.pythonPath !== pythonPath || this.scriptPath !== scriptPath;
    this.pythonPath = pythonPath || null;
    this.scriptPath = scriptPath || null;
    this.idleUnloadMs = idleUnloadMs;
    if (changed) {
      this.close();
    }
  }

  isConfigured(): boolean {
    return Boolean(
      this.pythonPath &&
      this.scriptPath &&
      fs.existsSync(this.pythonPath) &&
      fs.existsSync(this.scriptPath)
    );
  }

  async transcribe(audioPath: string, options: TranscribeOptions = {}): Promise<WorkerResponse> {
    if (!this.isConfigured()) {
      throw new Error(WhisperWorkerService.NOT_CONFIGURED_MSG);
    }
    this._clearIdleTimer();
    const result = await this._request(
      {
        action: 'transcribe',
        audio_path: audioPath,
        model: options.model || 'small',
        language: options.language || 'auto',
        model_dir: options.modelDir || null,
        device: options.device || 'auto'
      },
      180000,
      options.onProgress
    );
    this._scheduleIdleUnload();
    return result;
  }

  async warmup(options: WarmupOptions = {}): Promise<WorkerResponse> {
    if (!this.isConfigured()) {
      throw new Error(WhisperWorkerService.NOT_CONFIGURED_MSG);
    }
    this._clearIdleTimer();
    return this._request({
      action: 'warmup',
      model: options.model || 'small',
      model_dir: options.modelDir || null,
      device: options.device || 'auto'
    });
  }

  async detectLanguage(audioPath: string, options: WarmupOptions = {}): Promise<WorkerResponse> {
    if (!this.isConfigured()) {
      throw new Error(WhisperWorkerService.NOT_CONFIGURED_MSG);
    }
    this._clearIdleTimer();
    const result = await this._request({
      action: 'detect',
      audio_path: audioPath,
      model: options.model || 'small',
      model_dir: options.modelDir || null,
      device: options.device || 'auto'
    });
    this._scheduleIdleUnload();
    return result;
  }

  releaseWhenIdle(): void {
    if (this.process) {
      this._scheduleIdleUnload();
    }
  }

  getWorkerInfo(): WorkerInfo | null {
    return this.readyInfo ? { ...this.readyInfo } : null;
  }

  private _ensureProcess(): void {
    if (this.process && !this.process.killed) {
      return;
    }

    this.readyInfo = null;
    this.closing = false;

    this._readyPromise = new Promise((resolve) => {
      this._readyResolve = resolve;
    });

    const child = spawn(this.pythonPath!, ['-u', this.scriptPath!], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    });
    this.process = child;

    const lines = readline.createInterface({ input: child.stdout! });
    lines.on('line', (line) => this._handleLine(line));

    child.stderr?.on('data', (chunk) => {
      const msg = chunk.toString().trim();
      if (msg) process.stderr.write(`[WhisperWorker] ${msg}\n`);
    });

    child.on('error', (error) => {
      if (this._readyResolve) {
        this._readyResolve();
        this._readyResolve = null;
      }
      this._rejectAll(error);
    });

    child.on('close', (code) => {
      const error = new Error(`Whisper worker exited with code ${code}`);
      if (!this.closing && code !== 0) {}
      this.process = null;
      this.readyInfo = null;
      if (this._readyResolve) {
        this._readyResolve();
        this._readyResolve = null;
      }
      if (!this.closing) {
        this._rejectAll(error);
      }
      this.closing = false;
    });
  }

  private _handleLine(line: string): void {
    let message: WorkerResponse;
    try {
      message = JSON.parse(line) as WorkerResponse;
    } catch {
      return;
    }

    if (message.event === 'ready') {
      this.readyInfo = message as unknown as WorkerInfo;
      if (this._readyResolve) {
        this._readyResolve();
        this._readyResolve = null;
      }
      return;
    }

    if (message.event === 'progress') {
      const listener = this._progressListeners.get(message.id);
      if (listener) {
        try { listener(message.ratio || 0); } catch (error) { console.error("Error:", error); /* logged */ }
      }
      return;
    }

    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    this._progressListeners.delete(message.id);
    clearTimeout(pending.timer);

    if (message.ok) {
      pending.resolve(message);
    } else {
      const error = new Error(message.error || 'Whisper worker request failed');
      (error as any).workerTraceback = message.traceback;
      pending.reject(error);
    }
  }

  private async _request(
    payload: WorkerRequest,
    timeoutMs = 180000,
    onProgress: ((ratio: number) => void) | null = null
  ): Promise<WorkerResponse> {
    this._ensureProcess();

    if (this._readyPromise) {
      await this._readyPromise;
    }

    if (!this.process || this.process.killed) {
      throw new Error('Whisper worker process is not running');
    }

    const id = ++this.sequence;
    const request = { ...payload, id };

    if (typeof onProgress === 'function') {
      this._progressListeners.set(id, onProgress);
    }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this._progressListeners.delete(id);
        reject(new Error(`Whisper worker timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });

      this.process!.stdin!.write(`${JSON.stringify(request)}\n`, (error) => {
        if (error) {
          clearTimeout(timer);
          this.pending.delete(id);
          this._progressListeners.delete(id);
          reject(error);
        }
      });
    });
  }

  private _scheduleIdleUnload(): void {
    this._clearIdleTimer();
    this.idleTimer = setTimeout(() => {
      if (!this.process || this.process.killed || this.pending.size > 0) return;
      this._request({ action: 'unload' }, 30000);
    }, this.idleUnloadMs);
  }

  private _clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private _rejectAll(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    this._progressListeners.clear();
  }

  close(): void {
    this._clearIdleTimer();

    if (!this.process || this.process.killed) {
      this.process = null;
      this.readyInfo = null;
      this._rejectAll(new Error('Whisper worker closed'));
      return;
    }

    this.closing = true;

    const gracefulTimeoutMs = 5000;
    const killTimer = setTimeout(() => {
      if (this.process && !this.process.killed) {
        try { this.process.kill(); } catch (error) { console.error("Error:", error); /* logged */ }
      }
    }, gracefulTimeoutMs);

    const id = ++this.sequence;
    const request = { action: 'shutdown', id };

    if (this._readyResolve) {
      this._readyResolve();
      this._readyResolve = null;
    }

    try {
      this.process.stdin!.write(`${JSON.stringify(request)}\n`, () => {});
    } catch (error) {
      // stdin may already be closed
    }

    this.process.once('close', () => {
      clearTimeout(killTimer);
    });

    this._rejectAll(new Error('Whisper worker closed'));
    this.process = null;
    this.readyInfo = null;
  }
}

// ── Functional API ──
export function createWhisperWorker() {
  const instance = new WhisperWorkerService();
  return {
    configure: (...args: Parameters<WhisperWorkerService['configure']>) => instance.configure(...args),
    isConfigured: () => instance.isConfigured(),
    transcribe: (...args: Parameters<WhisperWorkerService['transcribe']>) => instance.transcribe(...args),
    warmup: (...args: Parameters<WhisperWorkerService['warmup']>) => instance.warmup(...args),
    detectLanguage: (...args: Parameters<WhisperWorkerService['detectLanguage']>) => instance.detectLanguage(...args),
    releaseWhenIdle: () => instance.releaseWhenIdle(),
    getWorkerInfo: () => instance.getWorkerInfo(),
    close: () => instance.close(),
  };
}

