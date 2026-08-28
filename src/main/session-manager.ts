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

function createSessionManager(options: any = {}) {
  let sessionMemory: any[] = [];
  const compressionEnabled = true;
  const maxSize = config.get('session.maxMemorySize');
  const compressionThreshold = config.get('session.compressionThreshold');
  let currentSkill = 'dsa';
  let isInitialized = false;

  async function initializeWithSkillPrompts(): Promise<void> {
  if (isInitialized) return;
  
  try {
    promptLoader.loadPrompts();
    const availableSkills = promptLoader.getAvailableSkills();
  
    for (const skill of availableSkills) {
      const skillPrompt = promptLoader.getSkillPrompt(skill);
      if (skillPrompt) {
        const event = createConversationEvent({
          role: 'system',
          content: skillPrompt,
          skill: skill,
          action: 'skill_prompt_initialization',
          metadata: {
            isInitialization: true,
            skillName: skill
          }
        });
        sessionMemory.push(event);
      }
    }
  
    isInitialized = true;
  
  } catch {
    // ignore initialization errors
  }
    }

  function setActiveSkill(skill: string) {
  const previousSkill = currentSkill;
  currentSkill = skill;
  
  addConversationEvent({
    role: 'system',
    content: `Switched to ${skill} mode`,
    action: 'skill_change',
    metadata: {
      previousSkill,
      newSkill: skill
    }
  });
    }

  function addConversationEvent({ role, content, action = null, metadata = {} }: {
  role: 'user' | 'model' | 'system';
  content: string;
  action?: string | null;
  metadata?: Record<string, unknown>;
    }): string {
  const event = createConversationEvent({
    role,
    content,
    skill: currentSkill,
    action: action || inferActionFromRole(role),
    metadata
  });
  
  sessionMemory.push(event);
  
  performMaintenanceIfNeeded();
  return event.id;
    }

  function addUserInput(text: string, source = 'chat') {
  return addConversationEvent({
    role: 'user',
    content: text,
    action: source === 'speech' ? 'speech_transcription' : 'chat_input',
    metadata: {
      source,
      textLength: text.length
    }
  });
    }

  function addModelResponse(text: string, metadata: Record<string, unknown> = {}) {
  return addConversationEvent({
    role: 'model',
    content: text,
    action: 'llm_response',
    metadata: {
      ...metadata,
      responseLength: text.length
    }
  });
    }

  function addOCREvent(extractedText: string, metadata: Record<string, unknown> = {}) {
  return addConversationEvent({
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

  function createConversationEvent({ role, content, skill, action, metadata = {} }: {
  role: string;
  content: string;
  skill?: string;
  action: string | null;
  metadata?: Record<string, unknown>;
    }): ConversationEvent {
  return {
    id: generateEventId(),
    timestamp: new Date().toISOString(),
    role: role as 'user' | 'model' | 'system',
    content,
    skill: skill || currentSkill,
    action,
    category: categorizeAction(action),
    metadata: {
      ...metadata,
      contentLength: content?.length || 0
    },
    contextSummary: generateContextSummary(action, {
      role,
      content,
      skill: skill || currentSkill,
      ...metadata
    })
  };
    }

  function inferActionFromRole(role: string) {
  switch (role) {
    case 'user': return 'user_message';
    case 'model': return 'model_response';
    case 'system': return 'system_message';
    default: return 'unknown';
  }
    }

  function getConversationHistory(maxEntries = 20) {
  const conversationEvents = sessionMemory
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

  function getFullConversationHistory() {
  const conversationEvents = sessionMemory
    .filter(event => event.role !== 'system' || !(event.metadata as Record<string, unknown>)?.isInitialization);
  
  return conversationEvents.map(event => ({
    role: event.role,
    content: event.content,
    timestamp: event.timestamp,
    skill: event.skill,
    action: event.action
  }));
    }

  function getSkillContext(skillName: string | null = null, programmingLanguage: string | null = null) {
  const targetSkill = skillName || currentSkill;
  
  let skillPrompt: string | null = null;
  if (programmingLanguage && promptLoader.requiresProgrammingLanguage(targetSkill)) {
    skillPrompt = promptLoader.getSkillPrompt(targetSkill, programmingLanguage);
  } else {
    const skillPromptEvent = sessionMemory.find(event =>
      event.action === 'skill_prompt_initialization' &&
      event.skill === targetSkill
    );
    skillPrompt = skillPromptEvent?.content || null;
  }
  
  const skillEvents = sessionMemory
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

  function addEvent(action: string, details: EventDetails = {}) {
  const event = createEvent(action, details);
  sessionMemory.push(event);
  
  performMaintenanceIfNeeded();
  return event.id;
    }

  function createEvent(action: string, details: EventDetails) {
  return {
    id: generateEventId(),
    timestamp: new Date().toISOString(),
    role: 'system',
    content: '',
    skill: currentSkill,
    action,
    category: categorizeAction(action),
    primaryContent: extractPrimaryContent(action, details),
    metadata: extractMetadata(action, details) || {},
    contextSummary: generateContextSummary(action, details)
  };
    }

  function generateEventId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2,11)}`;
    }

  function categorizeAction(action: string | null) {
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

  function extractPrimaryContent(action: string, details: EventDetails): string | null {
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

  function extractMetadata(action: string, details: EventDetails): Record<string, unknown> | null {
  const metadata: Record<string, unknown> = {};
  
  const metadataFields = ['skill', 'duration', 'size', 'textLength', 'processingTime'];
  metadataFields.forEach(field => {
    if ((details as Record<string, unknown>)[field] !== undefined) {
      metadata[field] = (details as Record<string, unknown>)[field];
    }
  });
  
  return Object.keys(metadata).length > 0 ? metadata : null;
    }

  function generateContextSummary(action: string | null, details: EventDetails) {
  const role = details.role;
  const skill = details.skill || currentSkill;
  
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

  function performMaintenanceIfNeeded() {
  if (sessionMemory.length > maxSize) {
    performMaintenance();
  } else if (compressionEnabled && sessionMemory.length > compressionThreshold) {
    compressOldEvents();
  }
    }

  function performMaintenance() {
  removeOldSystemEvents();
  consolidateSimilarEvents();
    }

  function removeOldSystemEvents() {
  const cutoffTime = Date.now() - (24 * 60 * 60 * 1000);
  
  sessionMemory = sessionMemory.filter(event => {
    const eventTime = new Date(event.timestamp).getTime();
    return event.category !== 'system' || eventTime > cutoffTime;
  });
    }

  function consolidateSimilarEvents() {
  const groups = groupSimilarEvents();
  const consolidated: ConversationEvent[] = [];
  
  for (const group of groups) {
    if (group.length === 1) {
      consolidated.push(group[0]);
    } else {
      consolidated.push(createConsolidatedEvent(group));
    }
  }
  
  sessionMemory = consolidated;
    }

  function groupSimilarEvents(): ConversationEvent[][] {
  const groups: ConversationEvent[][] = [];
  const processed = new Set<number>();
  
  for (let i = 0; i < sessionMemory.length; i++) {
    if (processed.has(i)) continue;
  
    const group = [sessionMemory[i]];
    processed.add(i);
  
    for (let j = i + 1; j < sessionMemory.length; j++) {
      if (processed.has(j)) continue;
  
      if (areEventsSimilar(sessionMemory[i], sessionMemory[j])) {
        group.push(sessionMemory[j]);
        processed.add(j);
      }
    }
  
    groups.push(group);
  }
  
  return groups;
    }

  function areEventsSimilar(event1: ConversationEvent, event2: ConversationEvent) {
  const timeDiff = Math.abs(
    new Date(event1.timestamp).getTime() - new Date(event2.timestamp).getTime()
  );
  
  return event1.category === event2.category &&
         event1.action === event2.action &&
         timeDiff < 60000;
    }

  function createConsolidatedEvent(events: ConversationEvent[]) {
  const firstEvent = events[0];
  const lastEvent = events[events.length - 1];
  
  return {
    ...firstEvent,
    id: generateEventId(),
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

  function compressOldEvents() {
  const cutoffTime = Date.now() - (2 * 60 * 60 * 1000);
  
  sessionMemory = sessionMemory.map(event => {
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

  function getOptimizedHistory() {
  const recent = getRecentEvents(10);
  const important = getImportantEvents(5);
  const summary = generateSessionSummary();
  
  return {
    recent,
    important,
    summary,
    totalEvents: sessionMemory.length
  };
    }

  function getRecentEvents(count = 10) {
  return sessionMemory
    .slice(-count)
    .map(event => ({
      timestamp: event.timestamp,
      action: event.action,
      category: event.category,
      summary: event.contextSummary,
      metadata: event.metadata
    }));
    }

  function getImportantEvents(count = 5) {
  return sessionMemory
    .filter(event => ['capture', 'llm'].includes(event.category))
    .slice(-count)
    .map(event => ({
      timestamp: event.timestamp,
      category: event.category,
      summary: event.contextSummary,
      content: event.primaryContent?.substring(0, 150) || null
    }));
    }

  function generateSessionSummary() {
  const categoryStats = getCategoryStatistics();
  const timeSpan = getSessionTimeSpan();
  const primaryActivities = getPrimaryActivities();
  
  return {
    duration: timeSpan,
    activities: categoryStats,
    focus: primaryActivities,
    eventCount: sessionMemory.length
  };
    }

  function getCategoryStatistics(): Record<string, number> {
  const stats: Record<string, number> = {};
  
  sessionMemory.forEach(event => {
    stats[event.category] = (stats[event.category] || 0) + 1;
  });
  
  return stats;
    }

  function getSessionTimeSpan(): { start: string; end: string; durationMs: number } | null {
  if (sessionMemory.length === 0) return null;
  
  const timestamps = sessionMemory.map(e => new Date(e.timestamp).getTime());
  const start = Math.min(...timestamps);
  const end = Math.max(...timestamps);
  
  return {
    start: new Date(start).toISOString(),
    end: new Date(end).toISOString(),
    durationMs: end - start
  };
    }

  function getPrimaryActivities(): Array<{ skill: string; count: number }> {
  const activities: Record<string, number> = {};
  
  sessionMemory.forEach(event => {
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

  function clear() {
  sessionMemory = [];
  isInitialized = false;
  
  initializeWithSkillPrompts();
    }

  function getMemoryUsage() {
  const totalSize = JSON.stringify(sessionMemory).length;
  
  return {
    eventCount: sessionMemory.length,
    approximateSize: `${(totalSize / 1024).toFixed(2)} KB`,
    utilizationPercent: Math.round((sessionMemory.length / maxSize) * 100)
  };
    }

  return { initializeWithSkillPrompts, setActiveSkill, addConversationEvent, addUserInput, addModelResponse, addOCREvent, createConversationEvent, inferActionFromRole, getConversationHistory, getFullConversationHistory, getSkillContext, addEvent, createEvent, generateEventId, categorizeAction, extractPrimaryContent, extractMetadata, generateContextSummary, performMaintenanceIfNeeded, performMaintenance, removeOldSystemEvents, consolidateSimilarEvents, groupSimilarEvents, areEventsSimilar, createConsolidatedEvent, compressOldEvents, getOptimizedHistory, getRecentEvents, getImportantEvents, generateSessionSummary, getCategoryStatistics, getSessionTimeSpan, getPrimaryActivities, clear, getMemoryUsage };
}

export default createSessionManager;


