import type { CodingLanguageMeta, LlmProviderId, SkillMeta } from './types';

export const CODING_LANGUAGES: readonly CodingLanguageMeta[] = [
  { id: 'cpp', label: 'C++', shortLabel: 'C++', shikiLang: 'cpp' },
  { id: 'python', label: 'Python', shortLabel: 'Py', shikiLang: 'python' },
  { id: 'java', label: 'Java', shortLabel: 'Java', shikiLang: 'java' },
  { id: 'javascript', label: 'JavaScript', shortLabel: 'JS', shikiLang: 'javascript' },
  { id: 'typescript', label: 'TypeScript', shortLabel: 'TS', shikiLang: 'typescript' },
  { id: 'c', label: 'C', shortLabel: 'C', shikiLang: 'c' },
  { id: 'go', label: 'Go', shortLabel: 'Go', shikiLang: 'go' },
  { id: 'rust', label: 'Rust', shortLabel: 'Rust', shikiLang: 'rust' },
  { id: 'csharp', label: 'C#', shortLabel: 'C#', shikiLang: 'csharp' },
  { id: 'kotlin', label: 'Kotlin', shortLabel: 'Kt', shikiLang: 'kotlin' },
  { id: 'swift', label: 'Swift', shortLabel: 'Swift', shikiLang: 'swift' },
  { id: 'php', label: 'PHP', shortLabel: 'PHP', shikiLang: 'php' },
  { id: 'ruby', label: 'Ruby', shortLabel: 'Rb', shikiLang: 'ruby' },
  { id: 'bash', label: 'Bash', shortLabel: 'Sh', shikiLang: 'bash' },
  { id: 'sql', label: 'SQL', shortLabel: 'SQL', shikiLang: 'sql' },
  { id: 'html', label: 'HTML / CSS', shortLabel: 'Web', shikiLang: 'html' },
  { id: 'scala', label: 'Scala', shortLabel: 'Scala', shikiLang: 'scala' },
  { id: 'dart', label: 'Dart', shortLabel: 'Dart', shikiLang: 'dart' },
  { id: 'r', label: 'R', shortLabel: 'R', shikiLang: 'r' },
  { id: 'lua', label: 'Lua', shortLabel: 'Lua', shikiLang: 'lua' },
  { id: 'perl', label: 'Perl', shortLabel: 'Perl', shikiLang: 'perl' },
  { id: 'haskell', label: 'Haskell', shortLabel: 'HS', shikiLang: 'haskell' },
  { id: 'elixir', label: 'Elixir', shortLabel: 'Ex', shikiLang: 'elixir' },
  { id: 'erlang', label: 'Erlang', shortLabel: 'Erlang', shikiLang: 'erlang' },
  { id: 'clojure', label: 'Clojure', shortLabel: 'CLJ', shikiLang: 'clojure' },
  { id: 'fsharp', label: 'F#', shortLabel: 'F#', shikiLang: 'fsharp' },
  { id: 'vbnet', label: 'VB.NET', shortLabel: 'VB', shikiLang: 'vb' },
  { id: 'objectivec', label: 'Objective-C', shortLabel: 'ObjC', shikiLang: 'objective-c' },
  { id: 'assembly', label: 'Assembly', shortLabel: 'Asm', shikiLang: 'asm' },
  { id: 'powershell', label: 'PowerShell', shortLabel: 'PS', shikiLang: 'powershell' },
  { id: 'julia', label: 'Julia', shortLabel: 'Julia', shikiLang: 'julia' },
  { id: 'zig', label: 'Zig', shortLabel: 'Zig', shikiLang: 'zig' },
  { id: 'nim', label: 'Nim', shortLabel: 'Nim', shikiLang: 'nim' },
  { id: 'ocaml', label: 'OCaml', shortLabel: 'OCaml', shikiLang: 'ocaml' },
  { id: 'groovy', label: 'Groovy', shortLabel: 'Groovy', shikiLang: 'groovy' },
  { id: 'matlab', label: 'MATLAB', shortLabel: 'MATLAB', shikiLang: 'matlab' },
  { id: 'solidity', label: 'Solidity', shortLabel: 'Sol', shikiLang: 'solidity' },
  { id: 'pseudocode', label: 'Pseudo Code', shortLabel: 'Pseudo', shikiLang: 'text' },
];

export interface SpeechLanguageMeta {
  id: string;
  label: string;
}

/** Speech-to-text languages. `auto` lets Whisper and cloud engines detect the language. */
export const SPEECH_LANGUAGES: readonly SpeechLanguageMeta[] = [
  { id: 'auto', label: 'Auto-detect' },
  { id: 'en', label: 'English' },
  { id: 'hi', label: 'Hindi' },
  { id: 'bn', label: 'Bengali' },
  { id: 'ta', label: 'Tamil' },
  { id: 'te', label: 'Telugu' },
  { id: 'kn', label: 'Kannada' },
  { id: 'ml', label: 'Malayalam' },
  { id: 'mr', label: 'Marathi' },
  { id: 'gu', label: 'Gujarati' },
  { id: 'pa', label: 'Punjabi' },
  { id: 'ur', label: 'Urdu' },
  { id: 'es', label: 'Spanish' },
  { id: 'fr', label: 'French' },
  { id: 'de', label: 'German' },
  { id: 'it', label: 'Italian' },
  { id: 'pt', label: 'Portuguese' },
  { id: 'nl', label: 'Dutch' },
  { id: 'pl', label: 'Polish' },
  { id: 'ru', label: 'Russian' },
  { id: 'uk', label: 'Ukrainian' },
  { id: 'cs', label: 'Czech' },
  { id: 'sk', label: 'Slovak' },
  { id: 'hu', label: 'Hungarian' },
  { id: 'ro', label: 'Romanian' },
  { id: 'bg', label: 'Bulgarian' },
  { id: 'el', label: 'Greek' },
  { id: 'hr', label: 'Croatian' },
  { id: 'sr', label: 'Serbian' },
  { id: 'sl', label: 'Slovenian' },
  { id: 'lt', label: 'Lithuanian' },
  { id: 'lv', label: 'Latvian' },
  { id: 'et', label: 'Estonian' },
  { id: 'sv', label: 'Swedish' },
  { id: 'fi', label: 'Finnish' },
  { id: 'da', label: 'Danish' },
  { id: 'no', label: 'Norwegian' },
  { id: 'ca', label: 'Catalan' },
  { id: 'tr', label: 'Turkish' },
  { id: 'ar', label: 'Arabic' },
  { id: 'he', label: 'Hebrew' },
  { id: 'fa', label: 'Persian' },
  { id: 'ja', label: 'Japanese' },
  { id: 'ko', label: 'Korean' },
  { id: 'zh', label: 'Chinese' },
  { id: 'vi', label: 'Vietnamese' },
  { id: 'th', label: 'Thai' },
  { id: 'id', label: 'Indonesian' },
  { id: 'ms', label: 'Malay' },
  { id: 'tl', label: 'Filipino' },
  { id: 'sw', label: 'Swahili' },
  { id: 'af', label: 'Afrikaans' },
];

export const BUILTIN_SKILLS: readonly SkillMeta[] = [
  {
    id: 'dsa',
    name: 'DSA & Coding',
    shortLabel: 'DSA',
    description: 'Optimal algorithms, clean code, and Big-O complexity.',
    requiresCodeLanguage: true,
  },
  {
    id: 'system_design',
    name: 'System Design',
    shortLabel: 'Sys',
    description: 'Scalable architecture, bottlenecks, storage, and trade-offs.',
  },
  {
    id: 'sql',
    name: 'SQL & Data',
    shortLabel: 'SQL',
    description: 'Production queries, window functions, and schema indexing.',
  },
  {
    id: 'mcq',
    name: 'Quiz / MCQ',
    shortLabel: 'MCQ',
    description: 'Fastest accurate option selection with brief verification.',
    requiresCodeLanguage: false,
  },
  {
    id: 'behavioral',
    name: 'Behavioral (STAR)',
    shortLabel: 'STAR',
    description: 'Concise Situation-Task-Action-Result answers grounded in resume/JD.',
    requiresCodeLanguage: false,
  },
  {
    id: 'webdev',
    name: 'Web Dev & Debug',
    shortLabel: 'Web',
    description: 'Frontend/backend bugs, APIs, React/Svelte, CSS, and SQL fixes.',
    requiresCodeLanguage: true,
  },
  {
    id: 'general',
    name: 'General & Meeting',
    shortLabel: 'Gen',
    description: 'Direct answers, dictation help, and open-ended technical Q&A.',
  },
  {
    id: 'custom',
    name: 'Custom Prompt',
    shortLabel: 'Custom',
    description: 'User-authored system instruction profile.',
  },
];

export interface ProviderPresetMeta {
  id: LlmProviderId;
  name: string;
  defaultModel: string;
  requiresKey: boolean;
  defaultBaseUrl?: string;
  hint: string;
}

export const PROVIDER_PRESETS: readonly ProviderPresetMeta[] = [
  {
    id: 'gemini',
    name: 'Google Gemini',
    defaultModel: 'gemini-helium',
    requiresKey: true,
    hint: 'Newest free-tier Gemini model via Google AI Studio key.',
  },
  {
    id: 'groq',
    name: 'Groq',
    defaultModel: 'qwen/qwen3.8-27b',
    requiresKey: true,
    hint: 'Newest free-plan model with sub-300ms token generation.',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    defaultModel: 'prime-intellect/intellect-4:free',
    requiresKey: true,
    hint: 'Newest free-tier model behind one OpenRouter key.',
  },
  {
    id: 'openai',
    name: 'OpenAI',
    defaultModel: 'gpt-6.3-astra',
    requiresKey: true,
    hint: 'Newest OpenAI model. Paid only (no free API tier).',
  },
  {
    id: 'anthropic',
    name: 'Anthropic Claude',
    defaultModel: 'claude-opus-5-6',
    requiresKey: true,
    hint: 'Newest Claude model. Paid only (no free API tier).',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    defaultModel: 'deepseek-flash',
    requiresKey: true,
    hint: 'Newest DeepSeek model. Paid only (no free API tier).',
  },
  {
    id: 'xai',
    name: 'xAI Grok',
    defaultModel: 'grok-4.7',
    requiresKey: true,
    hint: 'Newest Grok model. Paid only (no free API tier).',
  },
  {
    id: 'nvidia',
    name: 'NVIDIA NIM',
    defaultModel: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
    requiresKey: true,
    hint: 'Newest Nemotron model on NVIDIA NIM with free developer API access.',
  },
  {
    id: 'mistral',
    name: 'Mistral AI',
    defaultModel: 'mistral-small-latest',
    requiresKey: true,
    hint: 'Mistral AI chat models via your Mistral API key.',
  },
  {
    id: 'ollama',
    name: 'Ollama (Local)',
    defaultModel: 'qwen4:35b-a3b',
    requiresKey: false,
    defaultBaseUrl: 'http://127.0.0.1:11434',
    hint: '100% offline local inference with zero API keys. Newest Qwen4 model (large download).',
  },
  {
    id: 'custom',
    name: 'OpenAI-Compatible',
    defaultModel: 'llama-3.3-70b-instruct',
    requiresKey: false,
    defaultBaseUrl: 'http://127.0.0.1:1234/v1',
    hint: 'Meta, DeepSeek, LM Studio, or vLLM compatible endpoint.',
  },
];

export interface ShortcutMeta {
  keys: string;
  action: string;
}

export const GLOBAL_SHORTCUTS: readonly ShortcutMeta[] = [
  { keys: 'Ctrl+Shift+S', action: 'Snap full screen & solve' },
  { keys: 'Ctrl+Shift+A', action: 'Snip screen area & solve' },
  { keys: 'Alt+A', action: 'Click through overlay toggle' },
  { keys: 'Alt+R', action: 'Start / stop voice listening' },
  { keys: 'Ctrl+Shift+C', action: 'Open Answer & Chat box' },
  { keys: 'Ctrl+,', action: 'Open / close Settings' },
  { keys: 'Ctrl+Alt+Q', action: 'Clear session' },
  { keys: 'Esc', action: 'Stop auto-typing or cancel snip' },
];

export function findSkill(skillId: string): SkillMeta {
  return BUILTIN_SKILLS.find((s) => s.id === skillId) ?? BUILTIN_SKILLS[0];
}

export function findLanguage(languageId: string): CodingLanguageMeta {
  return CODING_LANGUAGES.find((l) => l.id === languageId) ?? CODING_LANGUAGES[0];
}
