import * as config from '../core/config';
import { promptLoader } from './prompt-loader';

interface ConversationEvent {
  id: string;
  timestamp: string;
  role: 'user' | 'model' | 'system';
  content: string;
  skill: string;
  action: string | null;
  category: string;
  metadata: Record<string, unknown>;
  contextSummary: string;
  primaryContent?: string | null;
  compressed?: boolean;
}

interface EventDetails {
  role?: string;
  content?: string;
  skill?: string;
  text?: string;
  response?: string;
  preview?: string;
  responseLength?: number;
  contentLength?: number;
  textLength?: number;
  previousSkill?: string;
  newSkill?: string;
  duration?: number;
  size?: number;
  processingTime?: number;
  [key: string]: unknown;
}

interface HistoryEntry {
  role: string;
  content: string;
  timestamp: string;
  skill: string;
  action: string | null;
}

interface SkillContext {
  skillPrompt: string | null;
  recentEvents: ConversationEvent[];
  currentSkill: string;
  programmingLanguage?: string | null;
  requiresProgrammingLanguage: boolean;
}

interface OptimizedHistory {
  recent: Array<{
    timestamp: string;
    action: string | null;
    category: string;
    summary: string;
    metadata: Record<string, unknown>;
  }>;
  important: Array<{
    timestamp: string;
    category: string;
    summary: string;
    content: string | null;
  }>;
  summary: {
    duration: { start: string; end: string; durationMs: number } | null;
    activities: Record<string, number>;
    focus: Array<{ skill: string; count: number }>;
    eventCount: number;
  };
  totalEvents: number;
}

interface MemoryUsage {
  eventCount: number;
  approximateSize: string;
  utilizationPercent: number;
}

class SessionManager {
  private sessionMemory: ConversationEvent[];
  private compressionEnabled: boolean;
  private maxSize: number;
  private compressionThreshold: number;
  private currentSkill: string;
  private isInitialized: boolean;

  constructor() {
    this.sessionMemory = [];
    this.compressionEnabled = true;
    this.maxSize = config.get('session.maxMemorySize');
    this.compressionThreshold = config.get('session.compressionThreshold');
    this.currentSkill = 'dsa';
    this.isInitialized = false;

    this.initializeWithSkillPrompts();
  }

  async initializeWithSkillPrompts(): Promise<void> {
    if (this.isInitialized) return;

    try {
      promptLoader.loadPrompts();
      const availableSkills = promptLoader.getAvailableSkills();

      for (const skill of availableSkills) {
        const skillPrompt = promptLoader.getSkillPrompt(skill);
        if (skillPrompt) {
          const event = this.createConversationEvent({
            role: 'system',
            content: skillPrompt,
            skill: skill,
            action: 'skill_prompt_initialization',
            metadata: {
              isInitialization: true,
              skillName: skill
            }
          });
          this.sessionMemory.push(event);
        }
      }

      this.isInitialized = true;

    } catch {
      // ignore initialization errors
    }
  }

  setActiveSkill(skill: string): void {
    const previousSkill = this.currentSkill;
    this.currentSkill = skill;

    this.addConversationEvent({
      role: 'system',
      content: `Switched to ${skill} mode`,
      action: 'skill_change',
      metadata: {
        previousSkill,
        newSkill: skill
      }
    });
  }

  addConversationEvent({ role, content, action = null, metadata = {} }: {
    role: 'user' | 'model' | 'system';
    content: string;
    action?: string | null;
    metadata?: Record<string, unknown>;
  }): string {
    const event = this.createConversationEvent({
      role,
      content,
      skill: this.currentSkill,
      action: action || this.inferActionFromRole(role),
      metadata
    });

    this.sessionMemory.push(event);

    this.performMaintenanceIfNeeded();
    return event.id;
  }

  addUserInput(text: string, source = 'chat'): string {
    return this.addConversationEvent({
      role: 'user',
      content: text,
      action: source === 'speech' ? 'speech_transcription' : 'chat_input',
      metadata: {
        source,
        textLength: text.length
      }
    });
  }

  addModelResponse(text: string, metadata: Record<string, unknown> = {}): string {
    return this.addConversationEvent({
      role: 'model',
      content: text,
      action: 'llm_response',
      metadata: {
        ...metadata,
        responseLength: text.length
      }
    });
  }

  addOCREvent(extractedText: string, metadata: Record<string, unknown> = {}): string {
    return this.addConversationEvent({
      role: 'user',
      content: extractedText,
      action: 'ocr_extraction',
      metadata: {
        ...metadata,
        source: 'screenshot',
        textLength: extractedText.length
      }
    });
  }

  createConversationEvent({ role, content, skill, action, metadata = {} }: {
    role: string;
    content: string;
    skill?: string;
    action: string | null;
    metadata?: Record<string, unknown>;
  }): ConversationEvent {
    return {
      id: this.generateEventId(),
      timestamp: new Date().toISOString(),
      role: role as 'user' | 'model' | 'system',
      content,
      skill: skill || this.currentSkill,
      action,
      category: this.categorizeAction(action),
      metadata: {
        ...metadata,
        contentLength: content?.length || 0
      },
      contextSummary: this.generateContextSummary(action, {
        role,
        content,
        skill: skill || this.currentSkill,
        ...metadata
      })
    };
  }

  inferActionFromRole(role: string): string {
    switch (role) {
      case 'user': return 'user_message';
      case 'model': return 'model_response';
      case 'system': return 'system_message';
      default: return 'unknown';
    }
  }

  getConversationHistory(maxEntries = 20): HistoryEntry[] {
    const conversationEvents = this.sessionMemory
      .filter(event => event.role !== 'system' || !(event.metadata as Record<string, unknown>)?.isInitialization)
      .slice(-maxEntries);

    return conversationEvents.map(event => ({
      role: event.role,
      content: event.content,
      timestamp: event.timestamp,
      skill: event.skill,
      action: event.action
    }));
  }

  getFullConversationHistory(): HistoryEntry[] {
    const conversationEvents = this.sessionMemory
      .filter(event => event.role !== 'system' || !(event.metadata as Record<string, unknown>)?.isInitialization);

    return conversationEvents.map(event => ({
      role: event.role,
      content: event.content,
      timestamp: event.timestamp,
      skill: event.skill,
      action: event.action
    }));
  }

  getSkillContext(skillName: string | null = null, programmingLanguage: string | null = null): SkillContext {
    const targetSkill = skillName || this.currentSkill;

    let skillPrompt: string | null = null;
    if (programmingLanguage && promptLoader.requiresProgrammingLanguage(targetSkill)) {
      skillPrompt = promptLoader.getSkillPrompt(targetSkill, programmingLanguage);
    } else {
      const skillPromptEvent = this.sessionMemory.find(event =>
        event.action === 'skill_prompt_initialization' &&
        event.skill === targetSkill
      );
      skillPrompt = skillPromptEvent?.content || null;
    }

    const skillEvents = this.sessionMemory
      .filter(event => event.skill === targetSkill && !(event.metadata as Record<string, unknown>)?.isInitialization)
      .slice(-10);

    return {
      skillPrompt,
      recentEvents: skillEvents,
      currentSkill: targetSkill,
      programmingLanguage,
      requiresProgrammingLanguage: promptLoader.requiresProgrammingLanguage(targetSkill)
    };
  }

  addEvent(action: string, details: EventDetails = {}): string {
    const event = this.createEvent(action, details);
    this.sessionMemory.push(event);

    this.performMaintenanceIfNeeded();
    return event.id;
  }

  createEvent(action: string, details: EventDetails): ConversationEvent {
    return {
      id: this.generateEventId(),
      timestamp: new Date().toISOString(),
      role: 'system',
      content: '',
      skill: this.currentSkill,
      action,
      category: this.categorizeAction(action),
      primaryContent: this.extractPrimaryContent(action, details),
      metadata: this.extractMetadata(action, details) || {},
      contextSummary: this.generateContextSummary(action, details)
    };
  }

  generateEventId(): string {
    return `${Date.now()}-${Math.random().toString(36).slice(2,11)}`;
  }

  categorizeAction(action: string | null): string {
    const actionLower = (action || '').toLowerCase();

    if (actionLower.includes('screenshot') || actionLower.includes('ocr')) {
      return 'capture';
    }
    if (actionLower.includes('speech') || actionLower.includes('transcription')) {
      return 'speech';
    }
    if (actionLower.includes('llm') || actionLower.includes('gemini')) {
      return 'llm';
    }
    if (actionLower.includes('skill') || actionLower.includes('switch')) {
      return 'navigation';
    }

    return 'system';
  }

  extractPrimaryContent(action: string, details: EventDetails): string | null {
    if (details.text && typeof details.text === 'string') {
      return details.text.substring(0, 200);
    }
    if (details.response && typeof details.response === 'string') {
      return details.response.substring(0, 200);
    }
    if (details.preview && typeof details.preview === 'string') {
      return details.preview;
    }

    return null;
  }

  extractMetadata(action: string, details: EventDetails): Record<string, unknown> | null {
    const metadata: Record<string, unknown> = {};

    const metadataFields = ['skill', 'duration', 'size', 'textLength', 'processingTime'];
    metadataFields.forEach(field => {
      if ((details as Record<string, unknown>)[field] !== undefined) {
        metadata[field] = (details as Record<string, unknown>)[field];
      }
    });

    return Object.keys(metadata).length > 0 ? metadata : null;
  }

  generateContextSummary(action: string | null, details: EventDetails): string {
    const role = details.role;
    const skill = details.skill || this.currentSkill;

    switch (action) {
      case 'speech_transcription':
        return `User spoke: "${details.content?.substring(0, 50)}..." (${skill} mode)`;
      case 'chat_input':
        return `User typed: "${details.content?.substring(0, 50)}..." (${skill} mode)`;
      case 'llm_response':
        return `AI responded in ${skill} mode (${details.responseLength || details.contentLength} chars)`;
      case 'ocr_extraction':
        return `Screenshot text extracted: ${details.textLength || details.contentLength} characters (${skill} mode)`;
      case 'skill_change':
        return `Switched from ${details.previousSkill} to ${details.newSkill} mode`;
      case 'skill_prompt_initialization':
        return `${skill} skill prompt loaded for context`;
      case 'user_message':
        return `User: "${details.content?.substring(0, 50)}..." (${skill})`;
      case 'model_response':
        return `Model: Response in ${skill} mode (${details.contentLength} chars)`;
      default:
        if (role === 'user') {
          return `User input in ${skill} mode`;
        } else if (role === 'model') {
          return `Model response in ${skill} mode`;
        }
        return action || 'Unknown action';
    }
  }

  performMaintenanceIfNeeded(): void {
    if (this.sessionMemory.length > this.maxSize) {
      this.performMaintenance();
    } else if (this.compressionEnabled && this.sessionMemory.length > this.compressionThreshold) {
      this.compressOldEvents();
    }
  }

  performMaintenance(): void {
    this.removeOldSystemEvents();
    this.consolidateSimilarEvents();
  }

  removeOldSystemEvents(): void {
    const cutoffTime = Date.now() - (24 * 60 * 60 * 1000);

    this.sessionMemory = this.sessionMemory.filter(event => {
      const eventTime = new Date(event.timestamp).getTime();
      return event.category !== 'system' || eventTime > cutoffTime;
    });
  }

  consolidateSimilarEvents(): void {
    const groups = this.groupSimilarEvents();
    const consolidated: ConversationEvent[] = [];

    for (const group of groups) {
      if (group.length === 1) {
        consolidated.push(group[0]);
      } else {
        consolidated.push(this.createConsolidatedEvent(group));
      }
    }

    this.sessionMemory = consolidated;
  }

  groupSimilarEvents(): ConversationEvent[][] {
    const groups: ConversationEvent[][] = [];
    const processed = new Set<number>();

    for (let i = 0; i < this.sessionMemory.length; i++) {
      if (processed.has(i)) continue;

      const group = [this.sessionMemory[i]];
      processed.add(i);

      for (let j = i + 1; j < this.sessionMemory.length; j++) {
        if (processed.has(j)) continue;

        if (this.areEventsSimilar(this.sessionMemory[i], this.sessionMemory[j])) {
          group.push(this.sessionMemory[j]);
          processed.add(j);
        }
      }

      groups.push(group);
    }

    return groups;
  }

  areEventsSimilar(event1: ConversationEvent, event2: ConversationEvent): boolean {
    const timeDiff = Math.abs(
      new Date(event1.timestamp).getTime() - new Date(event2.timestamp).getTime()
    );

    return event1.category === event2.category &&
           event1.action === event2.action &&
           timeDiff < 60000;
  }

  createConsolidatedEvent(events: ConversationEvent[]): ConversationEvent {
    const firstEvent = events[0];
    const lastEvent = events[events.length - 1];

    return {
      ...firstEvent,
      id: this.generateEventId(),
      timestamp: lastEvent.timestamp,
      contextSummary: `${firstEvent.contextSummary} (${events.length} similar events)`,
      metadata: {
        ...firstEvent.metadata,
        consolidatedCount: events.length,
        timeSpan: {
          start: firstEvent.timestamp,
          end: lastEvent.timestamp
        }
      }
    };
  }

  compressOldEvents(): void {
    const cutoffTime = Date.now() - (2 * 60 * 60 * 1000);

    this.sessionMemory = this.sessionMemory.map(event => {
      const eventTime = new Date(event.timestamp).getTime();

      if (eventTime < cutoffTime && event.primaryContent && event.primaryContent.length > 100) {
        return {
          ...event,
          primaryContent: event.primaryContent.substring(0, 100) + '...[compressed]',
          compressed: true
        };
      }

      return event;
    });
  }

  getOptimizedHistory(): OptimizedHistory {
    const recent = this.getRecentEvents(10);
    const important = this.getImportantEvents(5);
    const summary = this.generateSessionSummary();

    return {
      recent,
      important,
      summary,
      totalEvents: this.sessionMemory.length
    };
  }

  getRecentEvents(count = 10) {
    return this.sessionMemory
      .slice(-count)
      .map(event => ({
        timestamp: event.timestamp,
        action: event.action,
        category: event.category,
        summary: event.contextSummary,
        metadata: event.metadata
      }));
  }

  getImportantEvents(count = 5) {
    return this.sessionMemory
      .filter(event => ['capture', 'llm'].includes(event.category))
      .slice(-count)
      .map(event => ({
        timestamp: event.timestamp,
        category: event.category,
        summary: event.contextSummary,
        content: event.primaryContent?.substring(0, 150) || null
      }));
  }

  generateSessionSummary() {
    const categoryStats = this.getCategoryStatistics();
    const timeSpan = this.getSessionTimeSpan();
    const primaryActivities = this.getPrimaryActivities();

    return {
      duration: timeSpan,
      activities: categoryStats,
      focus: primaryActivities,
      eventCount: this.sessionMemory.length
    };
  }

  getCategoryStatistics(): Record<string, number> {
    const stats: Record<string, number> = {};

    this.sessionMemory.forEach(event => {
      stats[event.category] = (stats[event.category] || 0) + 1;
    });

    return stats;
  }

  getSessionTimeSpan(): { start: string; end: string; durationMs: number } | null {
    if (this.sessionMemory.length === 0) return null;

    const timestamps = this.sessionMemory.map(e => new Date(e.timestamp).getTime());
    const start = Math.min(...timestamps);
    const end = Math.max(...timestamps);

    return {
      start: new Date(start).toISOString(),
      end: new Date(end).toISOString(),
      durationMs: end - start
    };
  }

  getPrimaryActivities(): Array<{ skill: string; count: number }> {
    const activities: Record<string, number> = {};

    this.sessionMemory.forEach(event => {
      if (event.metadata?.skill) {
        const skill = event.metadata.skill as string;
        activities[skill] = (activities[skill] || 0) + 1;
      }
    });

    return Object.entries(activities)
      .sort(([,a], [,b]) => b - a)
      .slice(0, 3)
      .map(([skill, count]) => ({ skill, count }));
  }

  clear(): void {
    this.sessionMemory = [];
    this.isInitialized = false;

    this.initializeWithSkillPrompts();
  }

  getMemoryUsage(): MemoryUsage {
    const totalSize = JSON.stringify(this.sessionMemory).length;

    return {
      eventCount: this.sessionMemory.length,
      approximateSize: `${(totalSize / 1024).toFixed(2)} KB`,
      utilizationPercent: Math.round((this.sessionMemory.length / this.maxSize) * 100)
    };
  }
}



// ── Functional API ──
export function createSessionManager() {
  const instance = new SessionManager();
  return {
    addEvent: (...args: Parameters<SessionManager['addEvent']>) => instance.addEvent(...args),
    addUserInput: (...args: Parameters<SessionManager['addUserInput']>) => instance.addUserInput(...args),
    addModelResponse: (...args: Parameters<SessionManager['addModelResponse']>) => instance.addModelResponse(...args),
    addOCREvent: (...args: Parameters<SessionManager['addOCREvent']>) => instance.addOCREvent(...args),
    addConversationEvent: (...args: Parameters<SessionManager['addConversationEvent']>) => instance.addConversationEvent(...args),
    setActiveSkill: (...args: Parameters<SessionManager['setActiveSkill']>) => instance.setActiveSkill(...args),
    getConversationHistory: (...args: Parameters<SessionManager['getConversationHistory']>) => instance.getConversationHistory(...args),
    getFullConversationHistory: (...args: Parameters<SessionManager['getFullConversationHistory']>) => instance.getFullConversationHistory(...args),
    getSkillContext: (...args: Parameters<SessionManager['getSkillContext']>) => instance.getSkillContext(...args),
    getOptimizedHistory: () => instance.getOptimizedHistory(),
    clear: () => instance.clear(),
    getMemoryUsage: () => instance.getMemoryUsage(),
  };
}

export default new SessionManager();
