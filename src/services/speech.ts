// @ts-nocheck

import * as config from '../core/config';
const EVT_RECORDING_STOPPED = 'recording-stopped';
// Enhanced polyfills for Azure Speech SDK in Node.js environment
// Minimal ReadableStream stub for Node environments that lack the Web Streams
// API (Node < 18 or Electron builds without the flag). The Blob/File shims
// below call it only to satisfy structural type checks; real stream data is
// never consumed in the main-process speech service.
if (typeof ReadableStream === 'undefined') {
  global.ReadableStream = function ReadableStream() {
    return {
      locked: false,
      cancel() { return Promise.resolve(); },
      getReader() { return { read: () => Promise.resolve({ done: true, value: undefined }), releaseLock: () => { } }; }
    };
  };
}

if (typeof window === 'undefined') {
  global.window = {
    navigator: {
      userAgent: 'Node.js',
      platform: 'node',
      mediaDevices: {
        getUserMedia: () => Promise.resolve({
          getAudioTracks: () => [],
          getTracks: () => [],
          stop: () => { }
        }),
        getSupportedConstraints: () => ({
          audio: true,
          video: false,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          sampleRate: true,
          sampleSize: true,
          channelCount: true
        }),
        enumerateDevices: () => Promise.resolve([
          {
            deviceId: 'default',
            kind: 'audioinput',
            label: 'Default - Microphone',
            groupId: 'default'
          }
        ])
      }
    },
    document: {
      createElement: (tagName) => {
        const element = {
          addEventListener: () => { },
          removeEventListener: () => { },
          setAttribute: () => { },
          getAttribute: () => null,
          style: {},
          tagName: tagName.toUpperCase(),
          nodeType: 1,
          nodeName: tagName.toUpperCase(),
          appendChild: () => { },
          removeChild: () => { },
          insertBefore: () => { },
          cloneNode: () => element,
          hasAttribute: () => false,
          removeAttribute: () => { },
          click: () => { },
          focus: () => { },
          blur: () => { }
        };

        if (tagName.toLowerCase() === 'audio') {
          Object.assign(element, {
            play: () => Promise.resolve(),
            pause: () => { },
            load: () => { },
            canPlayType: () => 'probably',
            volume: 1,
            muted: false,
            paused: true,
            ended: false,
            currentTime: 0,
            duration: 0,
            playbackRate: 1,
            defaultPlaybackRate: 1,
            readyState: 4,
            networkState: 1,
            autoplay: false,
            loop: false,
            controls: false,
            crossOrigin: null,
            preload: 'metadata',
            src: '',
            currentSrc: ''
          });
        }

        return element;
      },
      getElementById: () => null,
      getElementsByTagName: () => [],
      getElementsByClassName: () => [],
      querySelector: () => null,
      querySelectorAll: () => [],
      body: {
        appendChild: () => { },
        removeChild: () => { },
        insertBefore: () => { },
        style: {}
      },
      head: {
        appendChild: () => { },
        removeChild: () => { },
        insertBefore: () => { },
        style: {}
      }
    },
    location: {
      href: 'file:///',
      protocol: 'file:',
      host: '',
      hostname: '',
      port: '',
      pathname: '/',
      search: '',
      hash: '',
      origin: 'file://'
    },
    addEventListener: () => { },
    removeEventListener: () => { },
    setTimeout: global.setTimeout,
    clearTimeout: global.clearTimeout,
    setInterval: global.setInterval,
    clearInterval: global.clearInterval,
    requestAnimationFrame: (callback) => global.setTimeout(callback, 16),
    cancelAnimationFrame: global.clearTimeout,
    console: global.console || {
      log: () => { },
      error: () => { },
      warn: () => { },
      info: () => { },
      debug: () => { }
    },

    AudioContext: function AudioContext() {
      return {
        listener: { setPosition: () => { }, setOrientation: () => { } },
        destination: { connect: () => { }, disconnect: () => { }, channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers' },
        currentTime: 0
      };
    },
    webkitAudioContext: function webkitAudioContext() {
      return {
        listener: { setPosition: () => { }, setOrientation: () => { } },
        destination: { connect: () => { }, disconnect: () => { }, channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers' },
        currentTime: 0
      };
    },

    URL: function URL(url) {
      const href = url;
      return { href, protocol: 'https:', host: 'localhost', hostname: 'localhost', port: '', pathname: '/', search: '', hash: '', origin: 'https://localhost', toString() { return href; } };
    },
    Blob: function Blob(parts = [], options = {}) {
      return {
        size: 0, type: options.type || '', parts: parts,
        slice() { return Blob(); }, stream() { return new ReadableStream(); },
        text() { return Promise.resolve(''); }, arrayBuffer() { return Promise.resolve(new ArrayBuffer(0)); }
      };
    },
    File: function File(parts, name, options = {}) {
      return {
        name: name, size: 0, type: options.type || '', lastModified: Date.now(), parts: parts,
        slice() { return File([], this.name); }, stream() { return new ReadableStream(); },
        text() { return Promise.resolve(''); }, arrayBuffer() { return Promise.resolve(new ArrayBuffer(0)); }
      };
    }
  };
  global.document = global.window.document;
  try { global.navigator = global.window.navigator; } catch { /* getter-only in modern Electron */ }
  global.AudioContext = global.window.AudioContext;
  global.webkitAudioContext = global.window.webkitAudioContext;
  try { global.URL = global.window.URL; } catch { /* getter-only */ }
  try { global.Blob = global.window.Blob; } catch { /* getter-only */ }
  try { global.File = global.window.File; } catch { /* getter-only */ }

  if (!global.performance) {
    global.performance = {
      now: () => Date.now(),
      mark: () => { },
      measure: () => { },
      clearMarks: () => { },
      clearMeasures: () => { },
      getEntriesByName: () => [],
      getEntriesByType: () => []
    };
  }

  if (!global.crypto) {
    global.crypto = {
      getRandomValues: (arr) => {
        for (let i = 0; i < arr.length; i++) {
          arr[i] = Math.floor(Math.random() * 256);
        }
        return arr;
      }
    };
  }
}

import { spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import WhisperWorkerService from './whisper-worker';

// ---------------------------------------------------------------------------
// Module-level constants (eliminates sonarjs/no-duplicate-string)
// ---------------------------------------------------------------------------
const MSG_RECORDING_STOPPED = 'Recording stopped';
const MSG_NOT_INITIALIZED = 'Speech service not initialized';
const PROVIDER_WHISPER = 'whisper';
const PROVIDER_AZURE = 'azure';

let sdk = null;
try {
  sdk = require('microsoft-cognitiveservices-speech-sdk');
} catch { /* Error: */ }

let recorder = null;
try {
  recorder = require('node-record-lpcm16');
} catch { /* Error: */ }

function createSpeechService(options: any = {}) {
  let recognizer = null;
  let isRecording = false;
  let audioConfig = null;
  let speechConfig = null;
  let sessionStartTime = null;
  let retryCount = 0;
  let maxRetries = 3;
  let pushStream = null;
  let recording = null;
  let available = false;
  let provider = "disabled";
  let runtimeSettings = {};
  let isProcessingAudio = false;
  let manualStopRequested = false;
  let pendingFinal = false;
  let pendingFlush = false;
  let segmentBuffers = [];
  let segmentBytes = 0;
  let segmentTimer = null;
  let transcriptionInFlight = false;
  let whisperCommand = null;
  let whisperWorker = null;
  let audioProgram = null;
  let useRendererCapture = false;
  let vadSpeaking = false;
  let vadSpeechMs = 0;
  let vadSilenceMs = 0;
  let vadNoiseFloor = 0;
  let vadNoiseInit = 0;
  let vadPreRoll = 0;
  let vadPreRollMs = 0;
  let vadLastChunkAt = 0;
  let _audioDataLogged = false;
  let recognizer = null;
  let isRecording = false;
  let audioConfig = null;
  let speechConfig = null;
  let sessionStartTime = null;
  let retryCount = 0;
  const maxRetries = 3;
  let pushStream = null;
  let recording = null;
  let available = false;
  let provider = 'disabled';
  let runtimeSettings = {};
  let segmentBuffers = [];
  let segmentBytes = 0;
  let segmentTimer = null;
  let transcriptionInFlight = false;
  let pendingFlush = false;
  let pendingFinal = false;
  let audioProgram = null;
  let whisperCommand = null;
  let whisperWorker = new WhisperWorkerService();
  let isProcessingAudio = false;
  let manualStopRequested = false;

  function _resetVadState() {
  vadSpeaking = false;        // currently inside an utterance
  vadSpeechMs = 0;            // accumulated voiced audio in this segment
  vadSilenceMs = 0;           // trailing silence since last voiced chunk
  vadNoiseFloor = 0;          // adaptive EMA of background energy
  vadNoiseInit = false;       // has the noise floor been seeded
  vadPreRoll = [];            // ring of recent pre-speech chunks
  vadPreRollMs = 0;           // duration held in the pre-roll ring
  vadLastChunkAt = 0;         // timestamp of the last ingested chunk
    }

  function _chunkRmsEnergy(buffer) {
  const sampleCount = Math.floor(buffer.length / 2);
  if (sampleCount === 0) {
    return 0;
  }
  let sumSquares = 0;
  for (let i = 0; i < sampleCount; i++) {
    const sample = buffer.readInt16LE(i * 2) / 32768;
    sumSquares += sample * sample;
  }
  return Math.sqrt(sumSquares / sampleCount);
    }

  function _endUtteranceFlush() {
  vadSpeaking = false;
  vadSpeechMs = 0;
  vadSilenceMs = 0;
  vadPreRoll = [];
  vadPreRollMs = 0;
  _flushWhisperSegment({ final: false }).catch((error) => {
  
  });
    }

  function _chunkDurationMs(buffer) {
  // 16kHz mono 16-bit => 2 bytes/sample => 32 bytes/ms.
  return buffer.length / 32;
    }

  function isAvailable() {
  if (provider === PROVIDER_AZURE) {
    return !!speechConfig && !!available;
  }
  
  if (provider === PROVIDER_WHISPER) {
    return !!whisperCommand && !!available;
  }
  
  return false;
    }

  function updateSettings(settings = {}) {

  function _getUserDataModelDir() {
  try {
  
    return path.join(app.getPath('userData'), '.whisper-models');
  } catch (error) {
    return '';
  }
    }

  function _getSetting(key) {
  const value = runtimeSettings[key];
  return value === '' ? null : value;
    }

  function _getManualCaptureMaxMs() {
  const parsed = Number(process.env.WHISPER_MANUAL_MAX_MS || 90000);
  return Number.isFinite(parsed) ? Math.max(5000, parsed) : 90000;
    }

  function _getWhisperDevice() {
  return String(process.env.WHISPER_DEVICE || 'auto').trim().toLowerCase();
    }

  function _getWhisperWorkerScriptPath() {
  const sourcePath = path.resolve(__dirname, '..', '..', 'scripts', 'whisper_worker.py');
  return sourcePath.includes('app.asar')
    ? sourcePath.replace('app.asar', 'app.asar.unpacked')
    : sourcePath;
    }

  function _getUserDataWhisperCandidate() {
  try {
  
    const userData = app.getPath('userData');
    const binDir = process.platform === 'win32' ? 'Scripts' : 'bin';
    const ext = process.platform === 'win32' ? '.exe' : '';
    const python = path.join(userData, '.venv-whisper', binDir, `python${ext}`);
    if (fs.existsSync(python)) {
      return { command: python, baseArgs: ['-m', 'whisper'] };
    }
  } catch (error) {
    // electron may not be available in unit tests
  }
  return null;
    }

  function _probeWhisperModuleFast(candidate) {
  const mIdx = candidate.baseArgs.indexOf('-m');
  if (mIdx === -1 || candidate.baseArgs[mIdx + 1] !== PROVIDER_WHISPER) {
    return null; // not a `-m whisper` form (e.g. a whisper binary)
  }
  const pyArgs = candidate.baseArgs.slice(0, mIdx);
  const script = 'import importlib.util,sys; sys.exit(0 if importlib.util.find_spec("whisper") else 1)';
  try {
    // No shell: an absolute .exe runs directly. shell:true on Windows does
    // NOT quote args, so a spaced path like
    //   C:\Users\CANDAN SINGH\...\python.exe
    // would be split at the space and the probe would wrongly fail —
    // hiding the mic for any user whose profile name contains a space.
    const probe = spawnSync(candidate.command, [...pyArgs, '-c', script], {
      encoding: 'utf8',
      timeout: 8000,
      windowsHide: true,
    });
    if (!probe.error && probe.status === 0) {
      return candidate;
    }
  } catch (error) {
    return null;
  }
  return null;
    }

  function _parseCommand(rawCommand) {
  // Respect double-quoted segments so Windows userData paths like
  // "C:\Users\CANDAN SINGH\...\python.exe" survive intact.
  const trimmed = String(rawCommand || '').trim();
  if (!trimmed) {
    return null;
  }
  const parts = trimmed.match(/(?:[^\s"]+|"[^"]*")+/g) || [trimmed];
  const normalized = parts.map((p) => p.replace(/^"|"$/g, '')).filter(Boolean);
  if (normalized.length === 0) {
    return null;
  }
  
  return {
    command: normalized[0],
    baseArgs: normalized.slice(1)
  };
    }

  function _audioProgramExists(bin) {
  try {
    const r = spawnSync(
      process.platform === 'win32' ? 'where' : 'which',
      [bin],
      { windowsHide: true, timeout: 4000 }
    );
    return r.status === 0;
  } catch (error) {
    return false;
  }
    }

  function _isHallucinatedTranscript(text) {
  const normalized = text.toLowerCase().replace(/[\s.,!?¡¿"'`]+/g, ' ').trim();
  if (!normalized) {
    return true;
  }
  const HALLUCINATIONS = new Set([
    'thank you',
    'thank you for watching',
    'thanks for watching',
    'thank you so much for watching',
    'please subscribe',
    'like and subscribe',
    'you',
    'bye',
    'bye bye',
    'okay',
    'ok',
    'so',
    'the end',
    'subtitles by the amara org community'
  ]);
  return HALLUCINATIONS.has(normalized);
    }

  function _createWavBuffer(rawPcmBuffer: Buffer) {
  const header = Buffer.alloc(44);
  const sampleRate = 16000;
  const channels = 1;
  const bitsPerSample = 16;
  const byteRate = sampleRate * channels * (bitsPerSample / 8);
  const blockAlign = channels * (bitsPerSample / 8);
  
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + rawPcmBuffer.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(rawPcmBuffer.length, 40);
  
  return Buffer.concat([header, rawPcmBuffer]);
    }

  function _removeTempDir(tempDir: string) {
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch { /* Error: */ }
    }

  function _cleanup() {
  if (segmentTimer) {
    clearInterval(segmentTimer);
    segmentTimer = null;
  }
  
  if (recognizer) {
    try {
      recognizer.close();
    } catch { /* Error: */ }
    recognizer = null;
  }
  
  if (audioConfig) {
    try {
      if (typeof audioConfig.close === 'function') {
        audioConfig.close();
      }
    } catch { /* Error: */ }
    audioConfig = null;
  }
  
  if (recording) {
    try {
      recording.stop();
    } catch { /* Error: */ }
    recording = null;
  }
  
  if (pushStream) {
    try {
      if (typeof pushStream.close === 'function') {
        pushStream.close();
      }
    } catch { /* Error: */ }
    pushStream = null;
  }
  
  segmentBuffers = [];
  segmentBytes = 0;
  transcriptionInFlight = false;
  pendingFlush = false;
  pendingFinal = false;
  _resetVadState();
  _audioDataLogged = false;
  useRendererCapture = false;
    }

  function _initializeAzureClient() {
  try {
    if (!sdk) {
      throw new Error('Azure Speech SDK dependency is not installed');
    }
  
    if (!recorder || typeof recorder.record !== 'function') {
      throw new Error('Local microphone recorder dependency is not installed');
    }
  
    const subscriptionKey = _getSetting('azureKey') || process.env.AZURE_SPEECH_KEY;
    const region = _getSetting('azureRegion') || process.env.AZURE_SPEECH_REGION;
  
    if (!subscriptionKey || !region) {
      const reason = 'Azure Speech credentials not found. Speech recognition disabled.';
      emit('status', reason);
      return;
    }
  
    speechConfig = sdk.SpeechConfig.fromSubscription(subscriptionKey, region);
  
    const azureConfig = config.get('speech.azure') || {};
    speechConfig.speechRecognitionLanguage = azureConfig.language || 'en-US';
    speechConfig.outputFormat = sdk.OutputFormat.Detailed;
    speechConfig.setProperty(sdk.PropertyId.SpeechServiceConnection_InitialSilenceTimeoutMs, '5000');
    speechConfig.setProperty(sdk.PropertyId.SpeechServiceConnection_EndSilenceTimeoutMs, '2000');
    speechConfig.setProperty(sdk.PropertyId.Speech_SegmentationSilenceTimeoutMs, '2000');
  
    if (azureConfig.enableDictation) {
      speechConfig.enableDictation();
    }
  
    if (azureConfig.enableAudioLogging) {
      speechConfig.enableAudioLogging();
    }
  
    available = true;
  
    emit('status', 'Azure Speech Services ready');
  } catch (error) {
  
    available = false;
    emit('status', 'Azure speech unavailable');
  }
    }

  function _getConfiguredProvider() {
  let provider = String(_getSetting('speechProvider') || process.env.SPEECH_PROVIDER || '').trim().toLowerCase();
  
  if (provider === PROVIDER_AZURE || provider === PROVIDER_WHISPER) {
    return provider;
  }
  
  const hasAzure = !!((_getSetting('azureKey') || process.env.AZURE_SPEECH_KEY) &&
    (_getSetting('azureRegion') || process.env.AZURE_SPEECH_REGION));
  
  if (hasAzure) {
    return 'azure';
  }
  
  return 'whisper';
    }

  function _getWhisperModel() {
  return _getSetting('whisperModel') || process.env.WHISPER_MODEL || config.get('speech.whisper.model') || 'small';
    }

  function _getWhisperModelDir() {
  const configured = _getSetting('whisperModelDir') || process.env.WHISPER_MODEL_DIR || '';
  // Honor an absolute configured dir. Empty or relative values (the old
  // `.whisper-models` default resolved against an unstable cwd) are replaced
  // with the stable userData location the installer downloads weights into,
  // so --model_dir and download_root always agree.
  if (configured && path.isAbsolute(configured)) {
    return configured;
  }
  return _getUserDataModelDir() || configured;
    }

  function _getWhisperLanguage() {
  return _getSetting('whisperLanguage') || process.env.WHISPER_LANGUAGE || config.get('speech.whisper.language') || 'auto';
    }

  function _getWhisperSegmentMs() {
  const rawValue = _getSetting('whisperSegmentMs') || process.env.WHISPER_SEGMENT_MS || config.get('speech.whisper.segmentMs') || 4000;
  const parsed = Number(rawValue);
  return Number.isFinite(parsed) ? Math.max(2000, parsed) : 4000;
    }

  function _vadNumber(settingKey, envKey, configPath, fallback, min) {
  const raw = _getSetting(settingKey) || process.env[envKey] || config.get(configPath) || fallback;
  const parsed = Number(raw);
  const value = Number.isFinite(parsed) ? parsed : fallback;
  return typeof min === 'number' ? Math.max(min, value) : value;
    }

  function _isVadEnabled() {
  const override = _getSetting('whisperVadEnabled');
  if (override === false || override === 'false') return false;
  if (override === true || override === 'true') return true;
  if (process.env.WHISPER_VAD_ENABLED === 'false') return false;
  const configured = config.get('speech.whisper.vadEnabled');
  return configured !== false;
    }

  function _getWhisperCaptureMode() {
  const configured = String(
    _getSetting('whisperCaptureMode') || process.env.WHISPER_CAPTURE_MODE || ''
  ).trim().toLowerCase();
  if (configured === 'manual' || configured === 'vad') {
    return configured;
  }
  
  // Backward compatibility for existing local configurations.
  if (process.env.WHISPER_MANUAL_CAPTURE !== undefined) {
    return process.env.WHISPER_MANUAL_CAPTURE === 'false' ? 'vad' : 'manual';
  }
  return 'vad';
    }

  function _getWhisperPythonPath() {
  const configuredPython = String(process.env.WHISPER_PYTHON || '').trim();
  if (configuredPython) {
    const resolvedPython = path.isAbsolute(configuredPython)
      ? path.normalize(configuredPython)
      : path.resolve(configuredPython);
    if (fs.existsSync(resolvedPython)) {
      return resolvedPython;
    }
  }
  
  const userDataCandidate = _getUserDataWhisperCandidate();
  if (userDataCandidate && fs.existsSync(userDataCandidate.command)) {
    return userDataCandidate.command;
  }
  
  if (!whisperCommand) {
    return null;
  }
  
  const command = path.normalize(whisperCommand.command);
  const moduleIndex = whisperCommand.baseArgs.indexOf('-m');
  if (
    moduleIndex !== -1 &&
    whisperCommand.baseArgs[moduleIndex + 1] === PROVIDER_WHISPER &&
    fs.existsSync(command)
  ) {
    return command;
  }
  
  const pythonName = process.platform === 'win32' ? 'python.exe' : 'python';
  const siblingPython = path.join(path.dirname(command), pythonName);
  return fs.existsSync(siblingPython) ? siblingPython : null;
    }

  function _probeWhisperCandidate(candidate) {
  const cmd = candidate.command;
  const args = [...candidate.baseArgs, '--help'];
  
  // Fast path: skip spawnSync if the file clearly doesn't exist
  if (path.isAbsolute(cmd) || cmd.includes(path.sep) || cmd.includes('/')) {
    try {
      const normalized = path.normalize(cmd);
      if (!fs.existsSync(normalized)) {
  
        return null;
      }
    } catch (error) {
      // fs.existsSync can throw on invalid paths; treat as missing
      return null;
    }
  }
  
  // Cheap torch-free check first so the mic appears on the first run.
  const fast = _probeWhisperModuleFast(candidate);
  if (fast) {
  
    return fast;
  }
  
  let probe;
  try {
    probe = spawnSync(cmd, args, {
      encoding: 'utf8',
      // First `import whisper` (torch/numba) can be slow on a cold cache.
      timeout: 30000,
      windowsHide: true,
      // No shell — see _probeWhisperModuleFast: shell:true on Windows splits
      // spaced paths (e.g. "C:\Users\CANDAN SINGH\...") and breaks the probe.
    });
  } catch (error) {
  
    return null;
  }
  
  const output = `${probe.stdout || ''}\n${probe.stderr || ''}`;
  const noModule = output.includes('No module named whisper');
  const isHelpOutput = output.includes('usage:') || output.includes('whisper') || output.includes('options');
  
  if (!probe.error && probe.status === 0 && !noModule) {
    return candidate;
  }
  
  // Some whisper builds exit with non-zero on --help but still print usage
  if (!probe.error && !noModule && isHelpOutput) {
  
    return candidate;
  }
  return null;
    }

  function _expandConfiguredWhisperCandidates(rawCommand) {
  const parsed = _parseCommand(rawCommand);
  if (!parsed) {
    return [];
  }
  
  const candidates = [];
  // Normalize forward slashes to platform separator before trying anything
  const normalizedCmd = path.normalize(parsed.command);
  
  candidates.push({
    command: normalizedCmd,
    baseArgs: parsed.baseArgs,
    source: 'configured (normalized)'
  });
  
  const resolvedPath = path.resolve(normalizedCmd);
  if (resolvedPath !== normalizedCmd) {
    candidates.push({
      command: resolvedPath,
      baseArgs: parsed.baseArgs,
      source: 'configured (resolved)'
    });
  }
  
  if (process.platform === 'win32') {
    const base = normalizedCmd;
    // Try .exe / .cmd / .bat variants when extension is missing
    if (!/\.(exe|cmd|bat)$/i.test(base)) {
      candidates.push({ command: `${base}.exe`, baseArgs: parsed.baseArgs, source: 'configured (.exe)' });
      candidates.push({ command: `${base}.cmd`, baseArgs: parsed.baseArgs, source: 'configured (.cmd)' });
      if (resolvedPath !== base) {
        candidates.push({ command: `${resolvedPath}.exe`, baseArgs: parsed.baseArgs, source: 'configured (resolved .exe)' });
      }
    }
    // Some Windows venvs create whisper-script.py alongside whisper.exe
    const scriptPath = base + '-script.py';
    candidates.push({ command: 'python', baseArgs: [scriptPath, ...parsed.baseArgs], source: 'configured (script.py)' });
    // Try using the venv's own python with -m whisper
    const venvPython = path.join(path.dirname(base), 'python.exe');
    if (fs.existsSync(venvPython)) {
      candidates.push({ command: venvPython, baseArgs: ['-m', 'whisper', ...parsed.baseArgs], source: 'configured (venv python -m whisper)' });
    }
  } else {
    // On Unix, try the directory's python3 with -m whisper if the configured path looks like a venv entry point
    const venvPython3 = path.join(path.dirname(normalizedCmd), 'python3');
    if (fs.existsSync(venvPython3)) {
      candidates.push({ command: venvPython3, baseArgs: ['-m', 'whisper', ...parsed.baseArgs], source: 'configured (venv python3 -m whisper)' });
    }
    const venvPython = path.join(path.dirname(normalizedCmd), 'python');
    if (fs.existsSync(venvPython)) {
      candidates.push({ command: venvPython, baseArgs: ['-m', 'whisper', ...parsed.baseArgs], source: 'configured (venv python -m whisper)' });
    }
  }
  
  return candidates;
    }

  function _finalizeStop(statusMessage) {
  _cleanup();
  emit(EVT_RECORDING_STOPPED);
  emit('status', statusMessage);
    }

  function shutdown() {
  isRecording = false;
  isProcessingAudio = false;
  _cleanup();
  whisperWorker.close();
    }

  function _getSilenceHangoverMs() {
  return _vadNumber('whisperSilenceHangoverMs', 'WHISPER_SILENCE_HANGOVER_MS', 'speech.whisper.silenceHangoverMs', 700, 200);
    }

  function _getMinUtteranceMs() {
  return _vadNumber('whisperMinUtteranceMs', 'WHISPER_MIN_UTTERANCE_MS', 'speech.whisper.minUtteranceMs', 350, 100);
    }

  function _getMaxUtteranceMs() {
  return _vadNumber('whisperMaxUtteranceMs', 'WHISPER_MAX_UTTERANCE_MS', 'speech.whisper.maxUtteranceMs', 15000, 2000);
    }

  function _getPreRollMs() {
  return _vadNumber('whisperPreRollMs', 'WHISPER_PRE_ROLL_MS', 'speech.whisper.preRollMs', 300, 0);
    }

  function _getVadEnergyFloor() {
  return _vadNumber('whisperVadEnergyFloor', 'WHISPER_VAD_ENERGY_FLOOR', 'speech.whisper.vadEnergyFloor', 0.008, 0.0005);
    }

  function getStatus() {
  const workerInfo = whisperWorker.getWorkerInfo();
  return {
    provider: provider,
    isRecording: isRecording,
    isProcessingAudio: isProcessingAudio,
    isInitialized: provider === PROVIDER_AZURE ? !!speechConfig : !!whisperCommand,
    sessionDuration: sessionStartTime ? Date.now() - sessionStartTime : 0,
    retryCount: retryCount,
    workerInfo: workerInfo
      ? {
        pid: workerInfo.pid,
        torch: workerInfo.torch,
        cudaAvailable: workerInfo.cuda_available,
        torchCuda: workerInfo.torch_cuda,
        gpu: workerInfo.gpu
      }
      : null,
    effectiveSettings: {
      speechProvider: provider,
      azureKey: _getSetting('azureKey') || '',
      azureRegion: _getSetting('azureRegion') || process.env.AZURE_SPEECH_REGION || '',
      whisperCommand: _getSetting('whisperCommand') || process.env.WHISPER_COMMAND || '',
      whisperModelDir: _getWhisperModelDir(),
      whisperModel: _getWhisperModel(),
      whisperLanguage: _getWhisperLanguage(),
      whisperCaptureMode: _getWhisperCaptureMode(),
      whisperDevice: _getWhisperDevice(),
      whisperSegmentMs: String(_getWhisperSegmentMs())
    },
    config: {
      azure: config.get('speech.azure') || {},
      whisper: config.get('speech.whisper') || {},
      selectedProvider: provider
    }
  };
    }

  function isManualCaptureMode() {
  return provider === PROVIDER_WHISPER && _getWhisperCaptureMode() === 'manual';
    }

  function _configureWhisperWorker() {
  const pythonPath = _getWhisperPythonPath();
  const scriptPath = _getWhisperWorkerScriptPath();
  const idleUnloadMs = Math.max(10000, Number(process.env.WHISPER_GPU_IDLE_MS || 60000));
  whisperWorker.configure({ pythonPath, scriptPath, idleUnloadMs });
    }

  function _resolveWhisperCommand() {
  const configured = _getSetting('whisperCommand') || process.env.WHISPER_COMMAND;
  const candidates = [];
  
  if (configured) {
    candidates.push(..._expandConfiguredWhisperCandidates(configured));
  }
  
  // Persistent app venv (highest priority after explicit config)
  const userDataVenv = _getUserDataWhisperCandidate();
  if (userDataVenv) {
    candidates.push({ ...userDataVenv, source: 'app userData venv' });
  }
  
  // Platform-aware fallback candidates (higher priority = tried first)
  candidates.push({ command: 'whisper', baseArgs: [], source: 'system PATH' });
  if (process.platform === 'win32') {
    candidates.push({ command: 'whisper.exe', baseArgs: [], source: 'system PATH (exe)' }, { command: 'py', baseArgs: ['-3', '-m', 'whisper'], source: 'py launcher' });
  }
  candidates.push({ command: 'python3', baseArgs: ['-m', 'whisper'], source: 'python3 module' }, { command: 'python', baseArgs: ['-m', 'whisper'], source: 'python module' });
  
  for (const candidate of candidates) {
    if (!candidate?.command) {
      continue;
    }
  
    const resolved = _probeWhisperCandidate(candidate);
    if (resolved) {
  
      return resolved;
    }
  }
  
  
  return null;
    }

  function stopRecording() {
  if (!isRecording) {
    return;
  }
  
  isRecording = false;
  if (provider === PROVIDER_AZURE && recognizer) {
    try {
      recognizer.stopContinuousRecognitionAsync(
        () => {
          _finalizeStop(MSG_RECORDING_STOPPED);
        },
        (_error) => {
          _finalizeStop(MSG_RECORDING_STOPPED);
        }
      );
    } catch (error) {
  
      _finalizeStop(MSG_RECORDING_STOPPED);
    }
    return;
  }
  
  if (provider === PROVIDER_WHISPER) {
    isProcessingAudio = true;
    emit(EVT_RECORDING_STOPPED);
    emit('status', 'Processing local speech…');
    _finalizeWhisperStop({ captureAlreadyStopped: true });
    return;
  }
  
  _finalizeStop(MSG_RECORDING_STOPPED);
    }

  function _startSegmentWatchdog() {
  if (segmentTimer) {
    clearInterval(segmentTimer);
  }
  segmentTimer = setInterval(() => {
    if (!isRecording || provider !== PROVIDER_WHISPER) {
      return;
    }
  
    // VAD disabled (fallback): preserve the legacy fixed-window behaviour by
    // flushing once the accumulated audio reaches the configured segment size.
    if (!_isVadEnabled()) {
      if (segmentBytes && vadSpeechMs >= _getWhisperSegmentMs()) {
        _endUtteranceFlush();
      }
      return;
    }
  
    // If we're mid-utterance and no audio has arrived recently, the mic may
    // have stalled — flush what we captured rather than holding it forever.
    const sinceLastChunk = vadLastChunkAt ? Date.now() - vadLastChunkAt : 0;
    const stalled = vadSpeaking && sinceLastChunk > 1500;
    const tooLong = vadSpeaking && vadSpeechMs >= _getMaxUtteranceMs();
    if (stalled || tooLong) {
      _endUtteranceFlush();
    }
  }, 500);
    }

  function _isManualCaptureMode() {
  return _getWhisperCaptureMode() === 'manual';
    }

  function _initializeWhisperClient() {
  try {
    whisperCommand = _resolveWhisperCommand();
    if (!whisperCommand) {
      const reason = 'Local Whisper unavailable. Install the Whisper CLI or set WHISPER_COMMAND.';
  
      emit('status', reason);
      return;
    }
  
    available = true;
    _configureWhisperWorker();
    emit('status', 'Local Whisper ready');
  } catch (error) {
  
    available = false;
    emit('status', 'Local Whisper unavailable');
  }
    }

  function _ingestWhisperAudio(buffer) {
  if (!buffer || !buffer.length) {
    return;
  }
  
  if (_isManualCaptureMode()) {
    segmentBuffers.push(buffer);
    segmentBytes += buffer.length;
    vadLastChunkAt = Date.now();
  
    const capturedMs = segmentBytes / 32;
    if (!manualStopRequested && capturedMs >= _getManualCaptureMaxMs()) {
      manualStopRequested = true;
      emit('status', 'Maximum recording duration reached; processing audio');
      setImmediate(() => stopRecording());
    }
    return;
  }
  
  if (!_isVadEnabled()) {
    // Legacy behaviour: the watchdog/max-utterance cap drives flushing.
    segmentBuffers.push(buffer);
    segmentBytes += buffer.length;
    vadSpeaking = true;
    vadSpeechMs += _chunkDurationMs(buffer);
    vadLastChunkAt = Date.now();
    return;
  }
  
  vadLastChunkAt = Date.now();
  const chunkMs = _chunkDurationMs(buffer);
  const energy = _chunkRmsEnergy(buffer);
  
  const floor = _getVadEnergyFloor();
  // Seed / adapt the background noise floor while not actively speaking so
  // the threshold tracks the room rather than a hard-coded constant. Seed
  // conservatively: if the very first chunk is already loud (the user started
  // talking immediately), clamp to the configured floor so a high seed can't
  // push the enter-threshold out of reach and stall VAD for the whole session.
  if (!vadNoiseInit) {
    vadNoiseFloor = Math.min(energy, floor);
    vadNoiseInit = true;
  }
  // Hysteresis: it takes more energy to *start* an utterance than to keep
  // one going, so a brief dip mid-sentence doesn't end it prematurely.
  const enterThreshold = Math.max(floor, vadNoiseFloor * 2.5);
  const exitThreshold = Math.max(floor * 0.7, vadNoiseFloor * 1.6);
  const isVoiced = vadSpeaking ? energy >= exitThreshold : energy >= enterThreshold;
  
  if (!vadSpeaking) {
    if (isVoiced) {
      // Speech onset: prepend the pre-roll so the first syllable survives.
      vadSpeaking = true;
      vadSpeechMs = 0;
      vadSilenceMs = 0;
      for (const pre of vadPreRoll) {
        segmentBuffers.push(pre);
        segmentBytes += pre.length;
      }
      vadPreRoll = [];
      vadPreRollMs = 0;
      segmentBuffers.push(buffer);
      segmentBytes += buffer.length;
      vadSpeechMs += chunkMs;
    } else {
      // Background: adapt the noise floor and keep a short pre-roll ring.
      vadNoiseFloor = vadNoiseFloor * 0.95 + energy * 0.05;
      vadPreRoll.push(buffer);
      vadPreRollMs += chunkMs;
      const preRollLimit = _getPreRollMs();
      while (vadPreRollMs > preRollLimit && vadPreRoll.length > 1) {
        const dropped = vadPreRoll.shift();
        vadPreRollMs -= _chunkDurationMs(dropped);
      }
    }
    return;
  }
  
  // Already speaking: keep capturing (including trailing silence so word
  // endings aren't clipped) and watch for a pause that ends the utterance.
  segmentBuffers.push(buffer);
  segmentBytes += buffer.length;
  if (isVoiced) {
    vadSpeechMs += chunkMs;
    vadSilenceMs = 0;
  } else {
    vadSilenceMs += chunkMs;
  }
  
  const pausedLongEnough = vadSilenceMs >= _getSilenceHangoverMs();
  const haveRealSpeech = vadSpeechMs >= _getMinUtteranceMs();
  const tooLong = vadSpeechMs >= _getMaxUtteranceMs();
  
  if ((pausedLongEnough && haveRealSpeech) || tooLong) {
    _endUtteranceFlush();
  } else if (pausedLongEnough && !haveRealSpeech) {
    // Just noise (cough/click) with no real speech — discard, don't waste a
    // Whisper spawn or risk a hallucinated transcript.
    segmentBuffers = [];
    segmentBytes = 0;
    vadSpeaking = false;
    vadSpeechMs = 0;
    vadSilenceMs = 0;
  }
    }

  function initializeClient() {
  _cleanup();
  provider = 'disabled';
  available = false;
  speechConfig = null;
  whisperCommand = null;
  
  let provider = _getConfiguredProvider();
  provider = provider;
  
  if (provider === PROVIDER_AZURE) {
    _initializeAzureClient();
    return;
  }
  
  if (provider === PROVIDER_WHISPER) {
    _initializeWhisperClient();
    return;
  }
  
  const reason = 'Speech recognition disabled. Configure Azure or local Whisper.';
  
  emit('status', reason);
    }

  function handleAudioChunkFromRenderer(chunk) {
  if (!isRecording || provider !== PROVIDER_WHISPER || !useRendererCapture) {
    return;
  }
  if (!chunk || !chunk.length) {
    return;
  }
  const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
  _ingestWhisperAudio(buffer);
    }

  function _handleAudioChunk(chunk) {
  if (!chunk || !chunk.length || !isRecording) {
    return;
  }
  
  if (provider === PROVIDER_AZURE && pushStream) {
    try {
      pushStream.write(chunk);
    } catch { /* Error: */ }
    return;
  }
  
  if (provider === PROVIDER_WHISPER) {
    _ingestWhisperAudio(Buffer.from(chunk));
  }
    }

  function _startMicrophoneCaptureWithFallback(candidates) {
  let available = candidates.filter((c) => _audioProgramExists(c.bin));
  
  if (available.length === 0) {
    const hint = process.platform === 'darwin'
      ? 'Install one with `brew install sox`.'
      : process.platform === 'linux'
        ? 'Install one with `sudo apt install alsa-utils` (arecord) or `sudo apt install sox`.'
        : 'No supported microphone capture tool was found.';
    isRecording = false;
    emit('error', `Microphone capture needs sox or arecord, but none was found. ${hint}`);
    return;
  }
  
  const queue = [...available];
  
  const tryNextProgram = () => {
    const candidate = queue.shift();
    if (!candidate) {
      isRecording = false;
      emit('error', 'Could not start microphone capture with any available audio program');
      return;
    }
  
    const program = candidate.bin;
    try {
      recording = recorder.record({
        sampleRate: 16000,
        sampleRateHertz: 16000,
        channels: 1,
        threshold: 0,
        verbose: false,
        recorder: candidate.recorder,
        silence: '10.0s'
      });
  
      const stream = recording.stream();
      audioProgram = program;
  
      // Guard the spawned child process directly. A spawn failure (e.g. the
      // binary disappeared between our probe and the spawn, or a permission
      // error) emits `error` on the child, which node-record-lpcm16 leaves
      // unhandled — fatal without this listener.
      const child = recording.process;
      if (child && typeof child.on === 'function') {
        child.on("error", (_error) => {
  
          if (recording) {
            try { recording.stop(); } catch { /* already stopped */ }
            recording = null;
          }
          if (isRecording) tryNextProgram();
        });
      }
  
      stream.on("error", (_error) => {
  
        if (recording) {
          try {
            recording.stop();
          } catch { /* Error: */ }
          recording = null;
        }
  
        if (isRecording) {
          tryNextProgram();
        }
      });
  
      stream.on('data', (chunk) => {
        _handleAudioChunk(chunk);
      });
    } catch (error) {
  
      tryNextProgram();
    }
  };
  
  tryNextProgram();
    }

  function _startMicrophoneCapture() {
  if (!recorder || typeof recorder.record !== 'function') {
    emit('error', 'Local microphone capture dependency is missing. Run npm install to restore speech recording support.');
    return;
  }
  
  // node-record-lpcm16 only ships two recorder modules: `sox` and `arecord`.
  // `recorder` is the option it actually reads (the old `recordProgram` name
  // was silently ignored, so every attempt fell back to sox). Each entry maps
  // the recorder module to the binary we must verify is on PATH.
  //   - macOS: sox (via Homebrew)
  //   - Linux: arecord (ALSA, usually preinstalled) then sox
  const candidates = process.platform === 'darwin'
    ? [{ recorder: 'sox', bin: 'sox' }]
    : [{ recorder: 'arecord', bin: 'arecord' }, { recorder: 'sox', bin: 'sox' }];
  _startMicrophoneCaptureWithFallback(candidates);
    }

  function _startAzureRecording() {
  if (!speechConfig) {
    throw new Error('Azure Speech client not initialized');
  }
  
  isRecording = true;
  emit('recording-started');
  emit('status', 'Azure recording started');
  _cleanup();
  
  try {
    pushStream = sdk.AudioInputStream.createPushStream();
    audioConfig = sdk.AudioConfig.fromStreamInput(pushStream);
    _startMicrophoneCapture();
    recognizer = new sdk.SpeechRecognizer(speechConfig, audioConfig);
  } catch (error) {
  
    emit('error', `Audio configuration failed: ${error.message}`);
    isRecording = false;
    return;
  }
  
  recognizer.recognizing = (s, e) => {
    try {
      if (e.result.reason === sdk.ResultReason.RecognizingSpeech) {
        emit('interim-transcription', e.result.text);
      }
    } catch { /* Error: */ }
  };
  
  recognizer.recognized = (s, e) => {
    try {
      if (e.result.reason === sdk.ResultReason.RecognizedSpeech && e.result.text && e.result.text.trim()) {
        emit('transcription', e.result.text);
      }
    } catch { /* Error: */ }
  };
  
  recognizer.canceled = (s, e) => {
  
  
    if (e.reason === sdk.CancellationReason.Error) {
      const details = e.errorDetails || '';
      if (details.includes('1006')) {
        emit('error', 'Network connection failed. Please check your internet connection.');
      } else if (details.includes('InvalidServiceCredentials')) {
        emit('error', 'Invalid Azure Speech credentials. Please check AZURE_SPEECH_KEY and AZURE_SPEECH_REGION.');
      } else if (details.includes('Forbidden')) {
        emit('error', 'Access denied. Please check your Azure Speech service subscription and region.');
      } else if (details.includes('AudioInputMicrophone_InitializationFailure')) {
        emit('error', 'Microphone initialization failed. Please check microphone permissions and availability.');
      } else {
        emit('error', `Recognition error: ${details}`);
      }
    }
  
    stopRecording();
  };
  
  recognizer.sessionStarted = (_s, _e) => {
  
  };
  
  recognizer.sessionStopped = () => {
    stopRecording();
  };
  
  const startTimeout = setTimeout(() => {
  
    emit('error', 'Speech recognition start timeout. Please try again.');
    stopRecording();
  }, 10000);
  
  recognizer.startContinuousRecognitionAsync(
    () => {
      clearTimeout(startTimeout);
  
    },
    (error) => {
      clearTimeout(startTimeout);
      emit('error', `Recognition startup failed: ${error}`);
      isRecording = false;
      _cleanup();
    }
  );
    }

  function _startWhisperRecording() {
  _cleanup();
  isRecording = true;
  segmentBuffers = [];
  segmentBytes = 0;
  transcriptionInFlight = false;
  pendingFlush = false;
  pendingFinal = false;
  manualStopRequested = false;
  _resetVadState();
  emit('recording-started');
  emit('status', 'Local Whisper recording started');
  
  if (whisperWorker.isConfigured()) {
    whisperWorker.warmup({
      model: _getWhisperModel(),
      modelDir: _getWhisperModelDir(),
      device: _getWhisperDevice()
    }).then((_result) => {
  
    }).catch((error) => {
  
    });
  }
  
  // Capture microphone audio in the renderer via the Web Audio API on Windows
  // and macOS. Windows lacks the Unix sox/rec/arecord tools node-record-lpcm16
  // needs; macOS would otherwise require a Homebrew `sox` install (not bundled)
  // and a child-process mic that the system TCC prompt can't attribute. The
  // renderer path uses getUserMedia, which macOS prompts for cleanly via the
  // app's NSMicrophoneUsageDescription. Linux keeps the native recorder path.
  useRendererCapture = process.platform === 'win32' || process.platform === 'darwin';
  if (useRendererCapture) {
    emit('status', 'Waiting for microphone audio…');
    // The renderer starts sending chunks once it receives the recording-started event.
    if (!_isManualCaptureMode()) {
      _startSegmentWatchdog();
    }
    return;
  }
  
  _startMicrophoneCapture();
  if (!_isManualCaptureMode()) {
    _startSegmentWatchdog();
  }
  
    }

  function startRecording() {
  try {
    if (!available) {
      const errorMsg = `Speech provider "${provider}" is not available`;
  
      emit('error', errorMsg);
      return;
    }
  
    if (isRecording) {
  
      return;
    }
  
    if (isProcessingAudio) {
      emit('status', 'Please wait for the current transcription to finish');
      return;
    }
  
    sessionStartTime = Date.now();
    retryCount = 0;
  
    if (provider === PROVIDER_AZURE) {
      _startAzureRecording();
      return;
    }
  
    if (provider === PROVIDER_WHISPER) {
      _startWhisperRecording();
      return;
    }
  
    throw new Error(`Unsupported speech provider: ${provider}`);
  } catch (error) {
  
    emit('error', `Speech recognition failed to start: ${error.message}`);
    isRecording = false;
  }
    }














  async function _finalizeWhisperStop({ captureAlreadyStopped = false } = {}) {
  if (segmentTimer) {
    clearInterval(segmentTimer);
    segmentTimer = null;
  }
  
  if (recording) {
    try {
      recording.stop();
    } catch { /* Error: */ }
    recording = null;
  }
  
  try {
    await _flushWhisperSegment({ final: true });
  } catch (error) {
  
    emit('error', `Whisper transcription failed: ${error.message}`);
  } finally {
    _cleanup();
    isProcessingAudio = false;
    whisperWorker.releaseWhenIdle();
    if (!captureAlreadyStopped) {
      emit(EVT_RECORDING_STOPPED);
    }
    emit('status', MSG_RECORDING_STOPPED);
  }
    }



  async function recognizeFromFile(audioFilePath) {
  if (provider === PROVIDER_AZURE) {
    if (!speechConfig) {
      throw new Error(MSG_NOT_INITIALIZED);
    }
  
    if (!fs.existsSync(audioFilePath)) {
      throw new Error(`Audio file not found: ${audioFilePath}`);
    }
  
    let audioConfig = sdk.AudioConfig.fromWavFileInput(audioFilePath);
    let recognizer = new sdk.SpeechRecognizer(speechConfig, audioConfig);
  
    return await new Promise((resolve, reject) => {
      recognizer.recognizeOnceAsync(
        (result) => {
          resolve(result.reason === sdk.ResultReason.RecognizedSpeech ? result.text : '');
          recognizer.close();
          audioConfig.close();
        },
        (error) => {
          reject(new Error(`File recognition error: ${error}`));
          recognizer.close();
          audioConfig.close();
        }
      );
    });
  }
  
  if (provider === PROVIDER_WHISPER) {
    return _transcribeWhisperFile(audioFilePath);
  }
  
  throw new Error(MSG_NOT_INITIALIZED);
    }

  async function testConnection() {
  if (provider === PROVIDER_AZURE) {
    if (!speechConfig) {
      throw new Error(MSG_NOT_INITIALIZED);
    }
  
    try {
      let audioConfig = sdk.AudioConfig.fromDefaultMicrophoneInput();
      let recognizer = new sdk.SpeechRecognizer(speechConfig, audioConfig);
      recognizer.close();
      audioConfig.close();
      return { success: true, message: 'Azure connection test successful' };
    } catch (error) {
      return { success: false, message: error.message };
    }
  }
  
  if (provider === PROVIDER_WHISPER) {
    // --- persistent worker probe (preferred path) -------------------------
    if (whisperWorker.isConfigured()) {
      try {
        await whisperWorker.warmup({
          model: _getWhisperModel(),
          modelDir: _getWhisperModelDir(),
          device: _getWhisperDevice()
        });
        const info = whisperWorker.getWorkerInfo();
        const gpu = info && info.gpu ? ` (GPU: ${info.gpu})` : '';
        return {
          success: true,
          message: `Persistent Whisper worker ready${gpu}`,
          workerInfo: info
        };
      } catch { /* Error: */ }
    }
  
    // --- CLI fallback probe -----------------------------------------------
    if (!whisperCommand) {
      return { success: false, message: 'Local Whisper CLI not found' };
    }
    // Actually probe the executable to confirm it works
    const probe = spawnSync(
      whisperCommand.command,
      [...whisperCommand.baseArgs, '--help'],
      { encoding: 'utf8', timeout: 10000 }
    );
    if (probe.error || probe.status !== 0) {
      const err = probe.error ? probe.error.message : `exit code ${probe.status}`;
      return {
        success: false,
        message: `Local Whisper CLI detected but probe failed: ${err}`
      };
    }
    return {
      success: true,
      message: `Local Whisper CLI works: ${whisperCommand.command}`
    };
  }
  
  return { success: false, message: MSG_NOT_INITIALIZED };
    }





  const speechKeys = ['speechProvider', 'azureKey', 'azureRegion', 'whisperCommand', 'whisperModelDir', 'whisperModel', 'whisperLanguage', 'whisperCaptureMode', 'whisperDevice', 'whisperSegmentMs'];
  let changed = false;
  
  for (const key of speechKeys) {
    if (Object.hasOwn(settings, key)) {
      runtimeSettings[key] = settings[key];
      changed = true;
    }
  }
  
  if (changed) {
    initializeClient();
  }
  
  return getStatus();
    }
































  async function _flushWhisperSegment({ final }) {
  if (transcriptionInFlight) {
    // A flush was requested while a transcription is still running. Record
    // that we owe a follow-up flush for ANY request (not just a final one),
    // otherwise an utterance that ended mid-transcription stays stranded in
    // the buffer until the next utterance ends or the session stops. Track
    // final-ness separately so a queued stop still finalises correctly.
    pendingFlush = true;
    if (final) {
      pendingFinal = true;
    }
    return;
  }
  
  if (!segmentBytes) {
    return;
  }
  
  const audioBuffer = Buffer.concat(segmentBuffers, segmentBytes);
  segmentBuffers = [];
  segmentBytes = 0;
  
  transcriptionInFlight = true;
  
  try {
    const transcript = await _transcribeWhisperBuffer(audioBuffer);
    const clean = transcript ? transcript.trim() : '';
    if (clean && !_isHallucinatedTranscript(clean)) {
      emit('transcription', clean);
    } else if (clean) {
  
    }
  } finally {
    transcriptionInFlight = false;
  
    if (pendingFlush) {
      pendingFlush = false;
      const runFinal = pendingFinal;
      pendingFinal = false;
      await _flushWhisperSegment({ final: runFinal });
    }
  }
    }


  async function _transcribeWhisperBuffer(audioBuffer: Buffer) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stealth-screen-whisper-'));
  const audioFilePath = path.join(tempDir, 'segment.wav');
  
  try {
    fs.writeFileSync(audioFilePath, _createWavBuffer(audioBuffer));
    return await _transcribeWhisperFile(audioFilePath);
  } finally {
    _removeTempDir(tempDir);
  }
    }

  async function _transcribeWhisperFile(audioFilePath: string) {
  if (!whisperCommand) {
    throw new Error('Local Whisper CLI not configured');
  }
  
  if (whisperWorker.isConfigured()) {
  
    try {
      const result = await whisperWorker.transcribe(audioFilePath, {
        model: _getWhisperModel(),
        language: _getWhisperLanguage(),
        modelDir: _getWhisperModelDir(),
        device: _getWhisperDevice()
      });
      return result.text || '';
    } catch { /* Error: */ }
  }
  
  const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stealth-screen-whisper-out-'));
  const args = [
    ...whisperCommand.baseArgs,
    audioFilePath,
    '--model', _getWhisperModel(),
    '--task', 'transcribe',
    '--output_format', 'txt',
    '--output_dir', outputDir,
    '--verbose', 'False',
    '--fp16', 'False'
  ];
  
  const language = _getWhisperLanguage();
  if (language && language !== 'auto' && language !== 'detect') {
    args.push('--language', language);
  }
  
  if (_getWhisperModelDir()) {
    args.push('--model_dir', _getWhisperModelDir());
  }
  
  try {
    await new Promise((resolve, reject) => {
      const child = spawn(whisperCommand.command, args, {
        stdio: ['ignore', 'pipe', 'pipe']
      });
  
      let stderr = '';
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString();
      });
  
      child.on("error", (_error) => {
        reject(_error);
      });
  
      child.on('close', (code) => {
        if (code === 0) {
          resolve('');
          return;
        }
  
        reject(new Error(stderr.trim() || `Whisper exited with code ${code}`));
      });
    });
  
    const transcriptPath = path.join(outputDir, `${path.parse(audioFilePath).name}.txt`);
    if (!fs.existsSync(transcriptPath)) {
      return '';
    }
  
    return fs.readFileSync(transcriptPath, 'utf8').trim();
  } finally {
    _removeTempDir(outputDir);
  }
    }



  return { initializeClient, _initializeAzureClient, _initializeWhisperClient, startRecording, _startAzureRecording, _startWhisperRecording, _resetVadState, _startSegmentWatchdog, handleAudioChunkFromRenderer, _chunkRmsEnergy, _ingestWhisperAudio, _endUtteranceFlush, _chunkDurationMs, stopRecording, _finalizeWhisperStop, _finalizeStop, _cleanup, recognizeFromFile, testConnection, getStatus, isAvailable, isManualCaptureMode, shutdown, updateSettings, _getConfiguredProvider, _getWhisperModel, _getWhisperModelDir, _getUserDataModelDir, _getWhisperLanguage, _getWhisperSegmentMs, _vadNumber, _isVadEnabled, _getSilenceHangoverMs, _getMinUtteranceMs, _getMaxUtteranceMs, _getPreRollMs, _getVadEnergyFloor, _getSetting, _isManualCaptureMode, _getWhisperCaptureMode, _getManualCaptureMaxMs, _getWhisperDevice, _getWhisperPythonPath, _getWhisperWorkerScriptPath, _configureWhisperWorker, _getUserDataWhisperCandidate, _resolveWhisperCommand, _probeWhisperModuleFast, _probeWhisperCandidate, _expandConfiguredWhisperCandidates, _parseCommand, _startMicrophoneCapture, _audioProgramExists, _startMicrophoneCaptureWithFallback, _handleAudioChunk, _flushWhisperSegment, _isHallucinatedTranscript, _transcribeWhisperBuffer, _transcribeWhisperFile, _createWavBuffer, _removeTempDir };
}

export default createSpeechService;



// ── Functional API ──
export function createSpeechService() {
  const instance = new SpeechService();
  return {
    on: (...args: Parameters<SpeechService['on']>) => instance.on(...args),
    emit: (...args: Parameters<SpeechService['emit']>) => instance.emit(...args),
    initializeClient: () => instance.initializeClient(),
    startRecording: () => instance.startRecording(),
    stopRecording: () => instance.stopRecording(),
    getStatus: () => instance.getStatus(),
    isAvailable: () => instance.isAvailable(),
    shutdown: () => instance.shutdown(),
    handleAudioChunkFromRenderer: (...args: Parameters<SpeechService['handleAudioChunkFromRenderer']>) => instance.handleAudioChunkFromRenderer(...args),
    isManualCaptureMode: () => instance.isManualCaptureMode(),
  };
}

