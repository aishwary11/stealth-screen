import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

/**
 * First-run detection and onboarding helper.
 */
interface FirstRunOptions {
  cwd?: string;
  envPath?: string;
  sentinelPath?: string;
}

function createFirstRunManager(options: FirstRunOptions = {}) {
  const cwd = options.cwd || process.cwd();
  const envPath = options.envPath || path.join(cwd, '.env');
  const sentinelPath = options.sentinelPath || path.join(cwd, '.stealth-screen-firstrun-completed');

  function needsOnboarding() {
  if (!fs.existsSync(sentinelPath)) return true;
  if (!fs.existsSync(envPath)) return true;
  const content = _readEnv();
  const gemini = (content.GEMINI_API_KEY || '').trim();
  return !gemini || gemini === 'your_gemini_api_key_here';
    }

  function ensureEnv() {
  if (fs.existsSync(envPath)) {
    return { created: false, path: envPath };
  }
  const template = _readTemplate();
  const dir = path.dirname(envPath);
  try {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(envPath, template, 'utf8');
    try { fs.chmodSync(envPath, 0o600); } catch (error) { console.error("Error:", error); /* best effort */ }
    return { created: true, path: envPath };
  } catch (error) {
    return { created: false, path: envPath, error: (error as Error).message };
  }
    }

  function markCompleted() {
  try { fs.writeFileSync(sentinelPath, new Date().toISOString(), 'utf8'); }
  catch (error) { console.error("Error:", error); /* sentinel */ }
    }

  function getStatus() {
  const env = _readEnv();
  const gemini = (env.GEMINI_API_KEY || '').trim();
  return {
    envExists: fs.existsSync(envPath),
    sentinelExists: fs.existsSync(sentinelPath),
    geminiConfigured: !!gemini && gemini !== 'your_gemini_api_key_here',
    azureConfigured: !!(env.AZURE_SPEECH_KEY || '').trim() && !!(env.AZURE_SPEECH_REGION || '').trim(),
    whisperConfigured: !!(env.WHISPER_COMMAND || '').trim(),
    needsOnboarding: needsOnboarding()
  };
    }

  function _readEnv(): Record<string, string> {
  try {
    const content = fs.readFileSync(envPath, 'utf8');
    const result: Record<string, string> = {};
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq === -1) continue;
      const key = line.slice(0, eq).trim();
      let value = line.slice(eq + 1).trim();
      if (value.startsWith('"') || value.startsWith("'")) {
        const quote = value[0];
        const closeIdx = value.indexOf(quote, 1);
        if (closeIdx !== -1) value = value.slice(1, closeIdx);
      } else {
        const hashIdx = value.indexOf(' #');
        if (hashIdx !== -1) value = value.slice(0, hashIdx).trim();
      }
      result[key] = value;
    }
    return result;
  } catch (error) {
    return {};
  }
    }

  function _readTemplate() {
  const candidates = [
    path.join(cwd, 'env.example'),
    path.join(__dirname, '..', '..', 'env.example'),
  ];
  for (const candidate of candidates) {
    try { return fs.readFileSync(candidate, 'utf8'); } catch (error) { console.error("Error:", error); /* try next */ }
  }
  return [
    '# Stealth Screen configuration',
    'GEMINI_API_KEY=your_gemini_api_key_here',
    'SPEECH_PROVIDER=whisper',
    'WHISPER_COMMAND=whisper',
    'WHISPER_MODEL=small',
    'WHISPER_LANGUAGE=auto',
    'WHISPER_DEVICE=auto',
    'WHISPER_PYTHON=',
    'WHISPER_CAPTURE_MODE=vad',
    'WHISPER_RESPONSE_TARGET=both',
    'WHISPER_MANUAL_MAX_MS=90000',
    'WHISPER_GPU_IDLE_MS=60000',
    'WHISPER_SEGMENT_MS=4000',
    ''
  ].join(os.EOL);
    }

  return { needsOnboarding, ensureEnv, markCompleted, getStatus, _readEnv, _readTemplate };
}

export default createFirstRunManager;

