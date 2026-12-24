import type { AppSettings, LlmProviderId, WhisperModelSpec } from './types';

export interface FeatureReadiness {
  ready: boolean;
  shortReason: string;
  message: string;
  needsSettings: boolean;
}

const PROVIDER_LABELS: Record<LlmProviderId, string> = {
  gemini: 'Gemini',
  groq: 'Groq',
  openrouter: 'OpenRouter',
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  deepseek: 'DeepSeek',
  xai: 'xAI',
  nvidia: 'NVIDIA',
  mistral: 'Mistral',
  ollama: 'Ollama',
  custom: 'Custom',
};

const READY_STATUS: FeatureReadiness = {
  ready: true,
  shortReason: '',
  message: '',
  needsSettings: false,
};

function needsSettings(shortReason: string, message: string): FeatureReadiness {
  return {
    ready: false,
    shortReason,
    message,
    needsSettings: true,
  };
}

function checkLocalWhisperReadiness(
  settings: AppSettings,
  whisperModels: WhisperModelSpec[]
): FeatureReadiness {
  if (whisperModels.length === 0) return READY_STATUS;
  const spec = whisperModels.find((model) => model.id === settings.whisperModel);
  return spec?.installed
    ? READY_STATUS
    : needsSettings(
        'Voice model not downloaded',
        `Voice model (${settings.whisperModel}) not downloaded. Open Settings -> Audio & Whisper to download it.`
      );
}

function checkApiKeyReadiness(
  apiKeysConfigured: Record<string, boolean>,
  provider: string,
  shortReason: string,
  message: string
): FeatureReadiness {
  return apiKeysConfigured[provider] ? READY_STATUS : needsSettings(shortReason, message);
}

function checkAzureSpeechReadiness(apiKeysConfigured: Record<string, boolean>): FeatureReadiness {
  const keyReadiness = checkApiKeyReadiness(
    apiKeysConfigured,
    'azure_speech',
    'Azure Speech key not set',
    'Azure Speech key not set. Add it in Settings -> Audio & Whisper.'
  );
  if (!keyReadiness.ready) return keyReadiness;
  return checkApiKeyReadiness(
    apiKeysConfigured,
    'azure_region',
    'Azure Region not set',
    'Azure Speech region not set (e.g. eastus). Add it in Settings -> Audio & Whisper.'
  );
}

/** Checks whether the active speech-to-text engine has its local model or API key ready. */
export function checkVoiceReadiness(
  settings: AppSettings,
  apiKeysConfigured: Record<string, boolean>,
  whisperModels: WhisperModelSpec[]
): FeatureReadiness {
  switch (settings.sttEngine) {
    case 'local_whisper':
      return checkLocalWhisperReadiness(settings, whisperModels);
    case 'groq_whisper':
      return checkApiKeyReadiness(
        apiKeysConfigured,
        'groq',
        'Groq API key not set',
        'Groq API key not set for Voice. Add it in Settings -> AI Models or switch to Offline Voice.'
      );
    case 'deepgram':
      return checkApiKeyReadiness(
        apiKeysConfigured,
        'deepgram',
        'Deepgram API key not set',
        'Deepgram API key not set. Add it in Settings -> Audio & Whisper.'
      );
    case 'azure_rest':
      return checkAzureSpeechReadiness(apiKeysConfigured);
    case 'gemini_live':
      return checkApiKeyReadiness(
        apiKeysConfigured,
        'gemini',
        'Gemini API key not set',
        'Gemini Live uses your Gemini API key. Add it in Settings -> AI Models or switch to Offline Voice.'
      );
  }
}

const AI_KEY_PROVIDERS: LlmProviderId[] = [
  'gemini',
  'groq',
  'openrouter',
  'openai',
  'anthropic',
  'deepseek',
  'xai',
  'nvidia',
  'mistral',
];

/** Checks whether ANY AI provider key is configured or Ollama/custom endpoint is active. */
export function checkAiReadiness(
  settings: AppSettings,
  apiKeysConfigured: Record<string, boolean>
): FeatureReadiness {
  if (AI_KEY_PROVIDERS.some((p) => Boolean(apiKeysConfigured[p]))) {
    return READY_STATUS;
  }

  const enabled = settings.routes.filter((r) => r.enabled);
  const candidates = enabled.length > 0 ? enabled : settings.routes;
  if (candidates.length === 0) {
    return {
      ready: false,
      shortReason: 'No AI provider enabled',
      message: 'No AI provider enabled. Set one in Settings -> AI Models.',
      needsSettings: true,
    };
  }

  const hasLocalRoute = enabled.some((route) => {
    if (route.provider === 'ollama') return true;
    if (route.provider === 'custom') {
      const base = route.baseUrl?.trim() ?? '';
      return base.length > 0 && base !== 'https://api.example.com/v1';
    }
    return false;
  });

  if (hasLocalRoute) return READY_STATUS;

  const primary = PROVIDER_LABELS[candidates[0].provider] ?? candidates[0].provider;
  return {
    ready: false,
    shortReason: `${primary} API key not set`,
    message: `AI API key not set (${primary}). Open Settings -> AI Models to add a key or enable Ollama.`,
    needsSettings: true,
  };
}

/** Returns true when an error message refers to missing Settings credentials or models. */
export function errorNeedsSettingsAction(err: string): boolean {
  const lower = err.toLowerCase();
  return (
    lower.includes('settings') ||
    lower.includes('api key') ||
    lower.includes('not downloaded') ||
    lower.includes('not set') ||
    lower.includes('all ai routes failed') ||
    lower.includes('401') ||
    lower.includes('403')
  );
}
