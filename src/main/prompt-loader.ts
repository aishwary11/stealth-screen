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

class PromptLoader {
  private prompts: Map<string, string>;
  private promptsLoaded: boolean;
  private skillPromptSent: Set<string>;
  private skillsRequiringProgrammingLanguage: string[];

  constructor() {
    this.prompts = new Map();
    this.promptsLoaded = false;
    this.skillPromptSent = new Set();
    this.skillsRequiringProgrammingLanguage = ['dsa'];
  }

  loadPrompts(): void {
    if (this.promptsLoaded) {
      return;
    }

    const promptsDir = path.join(__dirname, '../../prompts');

    try {
      const files = fs.readdirSync(promptsDir);

      for (const file of files) {
        if (file.endsWith('.md')) {
          const skillName = path.basename(file, '.md');
          if (skillName !== 'dsa') continue;
          const filePath = path.join(promptsDir, file);
          const promptContent = fs.readFileSync(filePath, 'utf8');

          this.prompts.set(skillName, promptContent);
        }
      }

      this.promptsLoaded = true;

    } catch (error) {
      console.error('Error loading skill prompts:', error);
      throw new Error(`Failed to load skill prompts: ${(error as Error).message}`);
    }
  }

  getSkillPrompt(skillName: string, programmingLanguage: string | null = null): string | null {
    if (!this.promptsLoaded) {
      this.loadPrompts();
    }

    const normalizedSkillName = this.normalizeSkillName(skillName);
    let promptContent = this.prompts.get(normalizedSkillName) || null;

    if (!promptContent) {
      return null;
    }

    if (programmingLanguage && this.skillsRequiringProgrammingLanguage.includes(normalizedSkillName)) {
      promptContent = this.injectProgrammingLanguage(promptContent, programmingLanguage, normalizedSkillName);
    }

    return promptContent;
  }

  injectProgrammingLanguage(promptContent: string, programmingLanguage: string, skillName: string): string {
    const normalizedLanguage = normalizeProgrammingLanguage(programmingLanguage);
    const languageMeta = getProgrammingLanguageMeta(normalizedLanguage || programmingLanguage);
    const norm = normalizedLanguage || (String(programmingLanguage || '').toLowerCase() || '');
    const languageTitle = languageMeta.label;
    const fenceTag = languageMeta.fenceTag;
    const languageUpper = languageTitle.toUpperCase();

    let languageInjection = '';

    if (skillName === 'dsa') {
      if (norm === 'go') {
        languageInjection = `\n\n## IMPLEMENTATION LANGUAGE: GO
STRICT REQUIREMENTS:
- Respond ONLY in Go. Do not include any snippets or alternatives in other languages.
- All code blocks must use triple backticks with the exact language tag: \`\`\`go\`\`\`.
- Aim for the best possible time and space complexity; prefer optimal algorithms and data structures.
- Provide: brief approach, then final Go implementation, followed by time/space complexity.
- If the user's input is a problem statement (and does not include code), produce a complete, runnable Go solution without asking for clarification.
- Avoid unnecessary verbosity; focus on correctness, clarity, and efficiency.

Go Standard Library Guidance:
- Sorting: use sort.Slice, sort.Ints, sort.Strings, sort.Search (binary search).
- Priority queue: implement container/heap interface (Len, Less, Swap, Push, Pop).
- Hash set pattern: make(map[T]struct{}) for O(1) membership checks.
- Stack/Queue: use slice with append and re-slice patterns.
- Integer bounds: math.MaxInt / math.MinInt (Go 1.17+).
- Multiple return values: prefer (val, bool) over sentinel values.
- Use := for short declarations; avoid unnecessary var blocks.`;
      } else {
        languageInjection = `\n\n## IMPLEMENTATION LANGUAGE: ${languageUpper}
STRICT REQUIREMENTS:
- Respond ONLY in ${languageTitle}. Do not include any snippets or alternatives in other languages.
- All code blocks must use triple backticks with the exact language tag: \`\`\`${fenceTag}\`\`\`.
- Aim for the best possible time and space complexity; prefer optimal algorithms and data structures.
- Provide: brief approach, then final ${languageTitle} implementation, followed by time/space complexity.
- If the user's input is a problem statement (and does not include code), produce a complete, runnable ${languageTitle} solution without asking for clarification.
- Avoid unnecessary verbosity; focus on correctness, clarity, and efficiency.`;
      }
    } else {
      languageInjection = `\n\n## PROGRAMMING LANGUAGE: ${languageUpper}\nAll code and examples must be in ${languageTitle}. Use code fences with tag: \`\`\`${fenceTag}\`\`\`.`;
    }

    return promptContent + languageInjection;
  }

  isFirstTimeInteraction(storedMemory: StoredMemoryEvent[]): boolean {
    return !storedMemory || storedMemory.length === 0;
  }

  shouldSendAsModelMemory(skillName: string, storedMemory: StoredMemoryEvent[]): boolean {
    const normalizedSkillName = this.normalizeSkillName(skillName);

    if (this.isFirstTimeInteraction(storedMemory)) {
      return true;
    }

    const hasSkillInMemory = storedMemory.some(event =>
      event.skillUsed === normalizedSkillName && event.promptSentAsMemory === true
    );

    if (!hasSkillInMemory) {
      return true;
    }

    return false;
  }

  prepareGeminiRequest(
    skillName: string,
    userMessage: string,
    storedMemory: StoredMemoryEvent[],
    programmingLanguage: string | null = null
  ): GeminiRequestConfig {
    const normalizedSkillName = this.normalizeSkillName(skillName);
    const skillPrompt = this.getSkillPrompt(normalizedSkillName, programmingLanguage);

    const requestConfig: GeminiRequestConfig = {
      model: 'gemini-pro',
      contents: [],
      systemInstruction: null,
      generationConfig: {
        temperature: 0.7,
        maxOutputTokens: 2048,
      }
    };

    if (this.shouldSendAsModelMemory(skillName, storedMemory)) {
      if (skillPrompt) {
        requestConfig.systemInstruction = {
          parts: [{ text: skillPrompt }]
        };

        requestConfig.contents.push({
          role: 'user',
          parts: [{ text: userMessage }]
        });

        this.skillPromptSent.add(normalizedSkillName);

        return {
          ...requestConfig,
          isUsingModelMemory: true,
          skillUsed: normalizedSkillName,
          programmingLanguage
        };
      } else {
        console.warn(`No system prompt found for skill: ${normalizedSkillName}`);
      }
    }

    requestConfig.contents.push({
      role: 'user',
      parts: [{ text: userMessage }]
    });

    return {
      ...requestConfig,
      isUsingModelMemory: false,
      skillUsed: normalizedSkillName,
      programmingLanguage
    };
  }

  getRequestComponents(
    skillName: string,
    userMessage: string,
    storedMemory: StoredMemoryEvent[],
    programmingLanguage: string | null = null
  ): RequestComponents {
    const normalizedSkillName = this.normalizeSkillName(skillName);
    const shouldUseModelMemory = this.shouldSendAsModelMemory(skillName, storedMemory);
    const skillPrompt = this.getSkillPrompt(normalizedSkillName, programmingLanguage);

    return {
      skillName: normalizedSkillName,
      userMessage,
      skillPrompt,
      shouldUseModelMemory,
      isFirstTime: this.isFirstTimeInteraction(storedMemory),
      modelMemory: shouldUseModelMemory && skillPrompt ? skillPrompt : null,
      messageContent: userMessage,
      programmingLanguage,
      requiresProgrammingLanguage: this.skillsRequiringProgrammingLanguage.includes(normalizedSkillName)
    };
  }

  updateStoredMemory(
    storedMemory: StoredMemoryEvent[],
    skillName: string,
    wasModelMemoryUsed: boolean,
    userMessage: string,
    aiResponse: string,
    programmingLanguage: string | null = null
  ): MemoryEntry[] {
    const normalizedSkillName = this.normalizeSkillName(skillName);
    const updatedMemory = [...(storedMemory || [])] as unknown as MemoryEntry[];

    const memoryEntry: MemoryEntry = {
      timestamp: new Date().toISOString(),
      skillUsed: normalizedSkillName,
      promptSentAsMemory: wasModelMemoryUsed,
      userMessage,
      aiResponse: aiResponse ? aiResponse.substring(0, 200) + '...' : null,
      action: wasModelMemoryUsed ? 'MODEL_MEMORY_SENT' : 'REGULAR_MESSAGE',
      programmingLanguage: programmingLanguage || null
    };

    updatedMemory.push(memoryEntry);

    return updatedMemory;
  }

  async processUserRequest(
    skillName: string,
    userMessage: string,
    storedMemory: StoredMemoryEvent[],
    programmingLanguage: string | null = null
  ): Promise<ProcessResult> {
    try {
      const components = this.getRequestComponents(skillName, userMessage, storedMemory, programmingLanguage);
      const geminiRequest = this.prepareGeminiRequest(skillName, userMessage, storedMemory, programmingLanguage);

      return {
        requestReady: true,
        geminiRequest,
        components,
        needsMemoryUpdate: true,
        programmingLanguage
      };

    } catch (error) {
      console.error('Error processing user request:', error);
      return {
        requestReady: false,
        error: (error as Error).message,
        programmingLanguage
      };
    }
  }

  requiresProgrammingLanguage(skillName: string): boolean {
    const normalizedSkillName = this.normalizeSkillName(skillName);
    return this.skillsRequiringProgrammingLanguage.includes(normalizedSkillName);
  }

  getSkillsRequiringProgrammingLanguage(): string[] {
    return [...this.skillsRequiringProgrammingLanguage];
  }

  normalizeSkillName(skillName: string): string {
    if (!skillName) return 'general';

    const normalized = skillName.toLowerCase().trim();

    const skillMap: Record<string, string> = {
      'dsa': 'dsa',
      'data-structures': 'dsa',
      'algorithms': 'dsa',
      'data-structures-algorithms': 'dsa',
      [SKILL_BEHAVIORAL]: SKILL_BEHAVIORAL,
      'behavioral-interview': 'behavioral',
      'behavior': 'behavioral',
      [SKILL_SALES]: SKILL_SALES,
      'selling': 'sales',
      'business-development': 'sales',
      [SKILL_PRESENTATION]: SKILL_PRESENTATION,
      'presentations': 'presentation',
      'public-speaking': 'presentation',
      [SKILL_DATA_SCIENCE]: SKILL_DATA_SCIENCE,
      'datascience': 'data-science',
      'machine-learning': 'data-science',
      'ml': 'data-science',
      [SKILL_PROGRAMMING]: SKILL_PROGRAMMING,
      'coding': 'programming',
      'software-development': 'programming',
      'development': 'programming',
      [SKILL_DEVOPS]: SKILL_DEVOPS,
      'dev-ops': 'devops',
      'infrastructure': 'devops',
      [SKILL_SYSTEM_DESIGN]: SKILL_SYSTEM_DESIGN,
      'systems-design': 'system-design',
      'architecture': 'system-design',
      'distributed-systems': 'system-design',
      'negotiation': 'negotiation',
      'negotiating': 'negotiation',
      'conflict-resolution': 'negotiation'
    };

    return skillMap[normalized] || normalized;
  }

  getAvailableSkills(): string[] {
    if (!this.promptsLoaded) {
      this.loadPrompts();
    }
    return ['dsa'];
  }

  resetSession(): void {
    this.skillPromptSent.clear();
  }

  getSessionStats(): SessionStats {
    if (!this.promptsLoaded) {
      this.loadPrompts();
    }

    return {
      totalPrompts: this.prompts.size,
      skillsUsedInSession: this.skillPromptSent.size,
      availableSkills: this.getAvailableSkills(),
      skillsUsed: Array.from(this.skillPromptSent),
      skillsRequiringProgrammingLanguage: this.skillsRequiringProgrammingLanguage
    };
  }
}

// Export singleton instance
const promptLoader = new PromptLoader();

export {
  PromptLoader,
  promptLoader,
  PROGRAMMING_LANGUAGE_META,
  normalizeProgrammingLanguage,
  getProgrammingLanguageMeta
};
