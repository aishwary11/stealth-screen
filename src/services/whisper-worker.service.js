const fs = require('node:fs');
const readline = require('node:readline');
const { spawn } = require('node:child_process');
const logger = require('../core/logger').createServiceLogger('WHISPER-WORKER');

class WhisperWorkerService {
  constructor() {
    this.pending = new Map();
    this.sequence = 0;
    this.idleTimer = null;
    this.idleUnloadMs = 60000;
    /** Populated once the Python side emits its 'ready' event. */
    this.readyInfo = null;
    this.closing = false;
    /**
     * Promise that resolves when the worker process emits 'ready'.
     * Requests are held until this resolves so we don't write to stdin
     * before the Python process has finished importing torch/CUDA.
     * @type {Promise<void> | null}
     */
    this._readyPromise = null;
    this._readyResolve = null;
    /** Registered progress listeners: Map<id, (ratio) => void> */
    this._progressListeners = new Map();
  }

  configure({ pythonPath, scriptPath, idleUnloadMs = 60000 }) {
    const changed = this.pythonPath !== pythonPath || this.scriptPath !== scriptPath;
    this.pythonPath = pythonPath;
    this.scriptPath = scriptPath;
    this.idleUnloadMs = idleUnloadMs;
    if (changed) {
      this.close();
    }
  }

  isConfigured() {
    return Boolean(
      this.pythonPath &&
      this.scriptPath &&
      fs.existsSync(this.pythonPath) &&
      fs.existsSync(this.scriptPath)
    );
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  static get NOT_CONFIGURED_MSG() {
    return 'Persistent Whisper worker is not configured';
  }

  async transcribe(audioPath, options = {}) {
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
      options.onProgress   // optional (ratio: number) => void callback
    );
    this._scheduleIdleUnload();
    return result;
  }

  async warmup(options = {}) {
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

  /**
   * Detect the spoken language in an audio file without running a full
   * transcription.  Requires the model to be loaded first (or passes
   * model options so ensure_model runs).
   *
   * @param {string} audioPath
   * @param {object} options
   * @returns {Promise<{language: string, probabilities: object}>}
   */
  async detectLanguage(audioPath, options = {}) {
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

  releaseWhenIdle() {
    if (this.process) {
      this._scheduleIdleUnload();
    }
  }

  /**
   * Return a snapshot of what the Python worker reported on startup, or
   * null if the worker has not yet been started / has not yet emitted ready.
   *
   * Shape: { pid, torch, cuda_available, torch_cuda, gpu }
   */
  getWorkerInfo() {
    return this.readyInfo ? { ...this.readyInfo } : null;
  }

  // ---------------------------------------------------------------------------
  // Process management
  // ---------------------------------------------------------------------------

  _ensureProcess() {
    if (this.process && !this.process.killed) {
      return;
    }

    this.readyInfo = null;
    this.closing = false;

    // Create a promise that downstream _request calls will await before
    // writing to stdin — this prevents a race where we send a request
    // before the Python process has finished its slow torch/CUDA imports.
    this._readyPromise = new Promise((resolve) => {
      this._readyResolve = resolve;
    });

    const child = spawn(this.pythonPath, ['-u', this.scriptPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    });
    this.process = child;

    const lines = readline.createInterface({ input: child.stdout });
    lines.on('line', (line) => this._handleLine(line));

    child.stderr.on('data', (chunk) => {
      const message = chunk.toString().trim();
      if (message) {
        logger.debug('Worker stderr', { message: message.substring(0, 1000) });
      }
    });

    child.on('error', (error) => {
      logger.error('Whisper worker process error', { error: error.message });
      // Resolve the ready gate so waiting requests fail fast rather than hang
      if (this._readyResolve) {
        this._readyResolve();
        this._readyResolve = null;
      }
      this._rejectAll(error);
    });

    child.on('close', (code) => {
      const error = new Error(`Whisper worker exited with code ${code}`);
      if (!this.closing && code !== 0) {
        logger.error(error.message);
      }
      this.process = null;
      this.readyInfo = null;
      // Resolve the ready gate so any callers still waiting don't hang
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

  _handleLine(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch (_error) {
      logger.warn('Ignoring non-JSON worker output', { line: line.substring(0, 500) });
      return;
    }

    // ---- startup event ------------------------------------------------------
    if (message.event === 'ready') {
      this.readyInfo = message;
      logger.info('Persistent Whisper worker ready', {
        pid: message.pid,
        torch: message.torch,
        cuda_available: message.cuda_available,
        torch_cuda: message.torch_cuda,
        gpu: message.gpu
      });
      // Unblock all _request calls that were awaiting the ready gate
      if (this._readyResolve) {
        this._readyResolve();
        this._readyResolve = null;
      }
      return;
    }

    // ---- progress event -----------------------------------------------------
    if (message.event === 'progress') {
      const listener = this._progressListeners.get(message.id);
      if (listener) {
        try {
          listener(message.ratio);
        } catch (_) {
          // ignore errors in caller-supplied progress callbacks
        }
      }
      return;
    }

    // ---- normal response ----------------------------------------------------
    const pending = this.pending.get(message.id);
    if (!pending) {
      return;
    }
    this.pending.delete(message.id);
    this._progressListeners.delete(message.id);
    clearTimeout(pending.timer);

    if (message.ok) {
      pending.resolve(message);
    } else {
      const error = new Error(message.error || 'Whisper worker request failed');
      error.workerTraceback = message.traceback;
      pending.reject(error);
    }
  }

  /**
   * Send a request to the Python worker and return a Promise for the response.
   *
   * @param {object}   payload       - Fields to send (action + action-specific fields).
   * @param {number}   [timeoutMs]   - How long to wait before rejecting (default 180 s).
   * @param {Function} [onProgress]  - Optional (ratio: number) => void callback for
   *                                   'progress' events emitted during transcription.
   */
  async _request(payload, timeoutMs = 180000, onProgress = null) {
    this._ensureProcess();

    // Wait for the Python worker to finish its startup (torch import, CUDA
    // init) before writing anything to stdin.  This is a no-op once ready.
    if (this._readyPromise) {
      await this._readyPromise;
    }

    // Abort early if the process died while we were waiting for ready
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

      this.process.stdin.write(`${JSON.stringify(request)}\n`, (error) => {
        if (error) {
          clearTimeout(timer);
          this.pending.delete(id);
          this._progressListeners.delete(id);
          reject(error);
        }
      });
    });
  }

  _scheduleIdleUnload() {
    this._clearIdleTimer();
    this.idleTimer = setTimeout(() => {
      if (!this.process || this.pending.size > 0) {
        return;
      }
      this._request({ action: 'unload' }, 30000)
        .then(() => logger.info('Whisper model unloaded after idle timeout'))
        .catch((error) => logger.warn('Could not unload idle Whisper model', { error: error.message }));
    }, this.idleUnloadMs);
  }

  _clearIdleTimer() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  _rejectAll(error) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    this._progressListeners.clear();
  }

  close() {
    this._clearIdleTimer();

    if (!this.process || this.process.killed) {
      this.process = null;
      this.readyInfo = null;
      this._rejectAll(new Error('Whisper worker closed'));
      return;
    }

    this.closing = true;

    // Attempt a graceful shutdown via the 'shutdown' action so Python can
    // flush any state and unload the model cleanly.
    const gracefulTimeoutMs = 5000;
    const killTimer = setTimeout(() => {
      if (this.process && !this.process.killed) {
        logger.warn('Whisper worker did not exit gracefully; force-killing');
        try {
          this.process.kill();
        } catch (_) {
          // ignore
        }
      }
    }, gracefulTimeoutMs);

    // We use _request directly (bypassing the ready gate) because we may be
    // closing before the worker has even emitted ready.
    const id = ++this.sequence;
    const request = { action: 'shutdown', id };

    // Resolve the ready gate so the write below isn't blocked forever
    if (this._readyResolve) {
      this._readyResolve();
      this._readyResolve = null;
    }

    try {
      this.process.stdin.write(`${JSON.stringify(request)}\n`, () => {
        // stdin written; the 'close' event on the child will fire once Python
        // breaks out of its loop, which clears the kill timer via process.on('close').
      });
    } catch (_) {
      // stdin may already be closed if the process died concurrently
    }

    this.process.once('close', () => {
      clearTimeout(killTimer);
    });

    // Reject any callers that are still waiting
    this._rejectAll(new Error('Whisper worker closed'));
    this.process = null;
    this.readyInfo = null;
  }
  scriptPath = null;
}

module.exports = WhisperWorkerService;
