/* eslint-disable no-console */
// eslint-disable-next-line sonarjs/no-duplicate-string
const SKILL_DATA_SCIENCE = 'data-science';
// eslint-disable-next-line sonarjs/no-duplicate-string
const SKILL_SYSTEM_DESIGN = 'system-design';
const SKILL_PROGRAMMING = 'programming';
const SKILL_DEVOPS = 'devops';
const SKILL_BEHAVIORAL = 'behavioral';
const SKILL_SALES = 'sales';
const SKILL_PRESENTATION = 'presentation';

import fs from 'node:fs';
import path from 'node:path';

interface ProgrammingLanguageMeta {
  label: string;
  fenceTag: string;
}

interface LanguageMetaResult {
  key: string;
  label: string;
  fenceTag: string;
}

interface GeminiRequestConfig {
  model: string;
  contents: Array<{ role: string; parts: Array<{ text: string }> }>;
  systemInstruction: { parts: Array<{ text: string }> } | null;
  generationConfig: {
    temperature: number;
    maxOutputTokens: number;
  };
  isUsingModelMemory?: boolean;
  skillUsed?: string;
  programmingLanguage?: string | null;
}

interface RequestComponents {
  skillName: string;
  userMessage: string;
  skillPrompt: string | null;
  shouldUseModelMemory: boolean;
  isFirstTime: boolean;
  modelMemory: string | null;
  messageContent: string;
  programmingLanguage?: string | null;
  requiresProgrammingLanguage: boolean;
}

interface MemoryEntry {
  timestamp: string;
  skillUsed: string;
  promptSentAsMemory: boolean;
  userMessage: string;
  aiResponse: string | null;
  action: string;
  programmingLanguage?: string | null;
}

interface StoredMemoryEvent {
  skillUsed: string;
  promptSentAsMemory: boolean;
  [key: string]: unknown;
}

interface ProcessResult {
  requestReady: boolean;
  geminiRequest?: GeminiRequestConfig;
  components?: RequestComponents;
  needsMemoryUpdate?: boolean;
  programmingLanguage?: string | null;
  error?: string;
}

interface SessionStats {
  totalPrompts: number;
  skillsUsedInSession: number;
  availableSkills: string[];
  skillsUsed: string[];
  skillsRequiringProgrammingLanguage: string[];
}

const PROGRAMMING_LANGUAGE_META: Record<string, ProgrammingLanguageMeta> = Object.freeze({
  cpp: { label: 'C++', fenceTag: 'cpp' },
  c: { label: 'C', fenceTag: 'c' },
  csharp: { label: 'C#', fenceTag: 'csharp' },
  'c#': { label: 'C#', fenceTag: 'csharp' },
  dotnet: { label: 'C#', fenceTag: 'csharp' },
  python: { label: 'Python', fenceTag: 'python' },
  py: { label: 'Python', fenceTag: 'python' },
  java: { label: 'Java', fenceTag: 'java' },
  javascript: { label: 'JavaScript', fenceTag: 'javascript' },
  js: { label: 'JavaScript', fenceTag: 'javascript' },
  typescript: { label: 'TypeScript', fenceTag: 'typescript' },
  ts: { label: 'TypeScript', fenceTag: 'typescript' },
  go: { label: 'Go', fenceTag: 'go' },
  golang: { label: 'Go', fenceTag: 'go' },
  rust: { label: 'Rust', fenceTag: 'rust' },
  rs: { label: 'Rust', fenceTag: 'rust' },
  ruby: { label: 'Ruby', fenceTag: 'ruby' },
  rb: { label: 'Ruby', fenceTag: 'ruby' },
  php: { label: 'PHP', fenceTag: 'php' },
  swift: { label: 'Swift', fenceTag: 'swift' },
  kotlin: { label: 'Kotlin', fenceTag: 'kotlin' },
  kt: { label: 'Kotlin', fenceTag: 'kotlin' },
  scala: { label: 'Scala', fenceTag: 'scala' },
  r: { label: 'R', fenceTag: 'r' },
  dart: { label: 'Dart', fenceTag: 'dart' },
  sql: { label: 'SQL', fenceTag: 'sql' },
  matlab: { label: 'MATLAB', fenceTag: 'matlab' },
  perl: { label: 'Perl', fenceTag: 'perl' },
  lua: { label: 'Lua', fenceTag: 'lua' }
});

const normalizeProgrammingLanguage = (programmingLanguage = ''): string | null => {
  const rawValue = String(programmingLanguage || '').trim();
  if (!rawValue) {
    return null;
  }

  const normalized = rawValue.toLowerCase();
  if (PROGRAMMING_LANGUAGE_META[normalized]) {
    return normalized;
  }

  const aliases: Record<string, string> = {
    nodejs: 'javascript',
    node: 'javascript',
    tscript: 'typescript',
    'type-script': 'typescript',
    '.net': 'csharp',
    'c-sharp': 'csharp',
    dotnet: 'csharp',
    golang: 'go',
    rubyrails: 'ruby',
    rails: 'ruby',
    'objective-c': 'cpp',
    objc: 'cpp',
    tsx: 'typescript',
    jsx: 'javascript'
  };

  return aliases[normalized] || normalized;
};

const getProgrammingLanguageMeta = (programmingLanguage = ''): LanguageMetaResult => {
  const normalized = normalizeProgrammingLanguage(programmingLanguage);

  if (!normalized) {
    return { key: 'text', label: 'Text', fenceTag: 'text' };
  }

  if (PROGRAMMING_LANGUAGE_META[normalized]) {
    return {
      key: normalized,
      label: PROGRAMMING_LANGUAGE_META[normalized].label,
      fenceTag: PROGRAMMING_LANGUAGE_META[normalized].fenceTag
    };
  }

  const fallbackLabel = normalized.charAt(0).toUpperCase() + normalized.slice(1);
  return { key: normalized, label: fallbackLabel, fenceTag: normalized || 'text' };
};

// Module-level state
let prompts: Map<string, string> = new Map();
let promptsLoaded = false;
let skillPromptSent: Set<string> = new Set();
const skillsRequiringProgrammingLanguage: string[] = ['dsa', 'programming', 'capture'];

// ── Functions ──

export function loadPrompts(): void {
  if (promptsLoaded) return;
  const promptsDir = path.join(__dirname, '../../prompts');
  try {
    const files = fs.readdirSync(promptsDir);
    for (const file of files) {
      if (file.endsWith('.md')) {
        const skillName = path.basename(file, '.md');
        if (skillName !== 'dsa' && skillName !== 'programming' && skillName !== 'capture') continue;
        const filePath = path.join(promptsDir, file);
        const promptContent = fs.readFileSync(filePath, 'utf8');
        prompts.set(skillName, promptContent);
      }
    }
    promptsLoaded = true;
  } catch (error) {
    console.error('Error loading skill prompts:', error);
    throw new Error();
  }
}


function injectProgrammingLanguage(promptContent: string, programmingLanguage: string, skillName: string): string {
  const normalizedLanguage = normalizeProgrammingLanguage(programmingLanguage);
  const languageMeta = getProgrammingLanguageMeta(normalizedLanguage || programmingLanguage);
  const languageTitle = languageMeta.label;
  const fenceTag = languageMeta.fenceTag;

  let languageInjection = '';

  if (skillName === 'dsa') {
    if (normalizedLanguage === 'go' || normalizedLanguage === 'golang') {
      // Go needs explicit reinforcement — models drift to Python idioms without it
      languageInjection = `

Language: Go. All code uses \`\`\`go\`\`\` fences.
Go-specific rules (MANDATORY):
- Output ONLY the function body. No package declaration. No func main.
- Add imports only if strictly required (e.g. "fmt"); omit otherwise.
- Use []byte instead of []rune for string byte manipulation.
- Do NOT use built-in helpers like sort.Slice, strings.Split, etc. Write loops manually.
- Use := for short variable declarations. Use var only when needed.`;
    } else {
      // Minimal language injection — skill prompt handles behavior rules
      languageInjection = `

Language: ${languageTitle}. All code uses \`\`\`${fenceTag}\`\`\` fences.`;
    }
  } else {
    languageInjection = `

Language: ${languageTitle}. Use \`\`\`${fenceTag}\`\`\` code fences.`;
  }

  return promptContent + languageInjection;
}

export function getSkillPrompt(skillName: string, programmingLanguage: string | null = null): string | null {
  if (!promptsLoaded) loadPrompts();
  const normalizedSkillName = normalizeSkillName(skillName);
  let promptContent = prompts.get(normalizedSkillName) || null;
  if (!promptContent) return null;
  if (programmingLanguage && skillsRequiringProgrammingLanguage.includes(normalizedSkillName)) {
    promptContent = injectProgrammingLanguage(promptContent, programmingLanguage, normalizedSkillName);
  }
  return promptContent;
}

export function isFirstTimeInteraction(storedMemory: StoredMemoryEvent[]): boolean {
  return !storedMemory || storedMemory.length === 0;
}

export function shouldSendAsModelMemory(skillName: string, storedMemory: StoredMemoryEvent[]): boolean {
  const normalizedSkillName = normalizeSkillName(skillName);
  if (isFirstTimeInteraction(storedMemory)) return true;
  const hasSkillInMemory = storedMemory.some(event => event.skillUsed === normalizedSkillName && event.promptSentAsMemory === true);
  return !hasSkillInMemory;
}

export function getAvailableSkills(): string[] {
  if (!promptsLoaded) loadPrompts();
  return ['dsa', 'programming', 'capture'];
}

export function requiresProgrammingLanguage(skillName: string): boolean {
  return skillsRequiringProgrammingLanguage.includes(normalizeSkillName(skillName));
}

export function getSkillsRequiringProgrammingLanguage(): string[] {
  return [...skillsRequiringProgrammingLanguage];
}

export function normalizeSkillName(skillName: string): string {
  if (!skillName) return 'general';
  const normalized = skillName.toLowerCase().trim();
  const skillMap: Record<string, string> = {
    'dsa': 'dsa', 'data-structures': 'dsa', 'algorithms': 'dsa',
    'capture': 'capture', 'programming': 'programming', 'coding': 'programming',
  };
  return skillMap[normalized] || normalized;
}

export function resetSession(): void {
  skillPromptSent.clear();
}


export function getRequestComponents(
  skillName: string,
  userMessage: string,
  storedMemory: StoredMemoryEvent[],
  programmingLanguage: string | null = null
): RequestComponents {
  const normalizedSkillName = normalizeSkillName(skillName);
  const shouldUseMemory = shouldSendAsModelMemory(skillName, storedMemory);
  const skillPrompt = getSkillPrompt(normalizedSkillName, programmingLanguage);
  return {
    skillName: normalizedSkillName,
    userMessage,
    skillPrompt,
    shouldUseModelMemory: shouldUseMemory,
    isFirstTime: isFirstTimeInteraction(storedMemory),
    modelMemory: shouldUseMemory && skillPrompt ? skillPrompt : null,
    messageContent: userMessage,
    programmingLanguage,
    requiresProgrammingLanguage: skillsRequiringProgrammingLanguage.includes(normalizedSkillName)
  };
}

export function getSessionStats(): SessionStats {
  if (!promptsLoaded) loadPrompts();
  return {
    totalPrompts: prompts.size,
    skillsUsedInSession: skillPromptSent.size,
    availableSkills: getAvailableSkills(),
    skillsUsed: Array.from(skillPromptSent),
    skillsRequiringProgrammingLanguage
  };
}


// Export singleton instance


export { PROGRAMMING_LANGUAGE_META, normalizeProgrammingLanguage, getProgrammingLanguageMeta };

// ── Singleton object for backward compatibility ──
export const promptLoader = {
  loadPrompts,
  getSkillPrompt,
  isFirstTimeInteraction,
  shouldSendAsModelMemory,
  getRequestComponents,
  getAvailableSkills,
  requiresProgrammingLanguage,
  getSkillsRequiringProgrammingLanguage,
  normalizeSkillName,
  resetSession,
  getSessionStats,
};
