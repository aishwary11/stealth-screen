import type { ChatSession } from './types';

export interface ChatSearchResult {
  sessionId: string;
  sessionTitle: string;
  entryIndex: number;
  entryId?: string;
  source?: string;
  snippet: string;
  createdAt: number;
}

const MAX_RESULTS = 50;
const SNIPPET_LENGTH = 180;

function makeSnippet(text: string, query: string): string {
  const normalized = text.trim().replace(/\s+/g, ' ');
  const matchAt = normalized.toLocaleLowerCase().indexOf(query);
  if (matchAt < 0) return normalized.slice(0, SNIPPET_LENGTH);

  const start = Math.max(0, matchAt - Math.floor(SNIPPET_LENGTH / 3));
  const end = Math.min(normalized.length, start + SNIPPET_LENGTH);
  return `${start > 0 ? '…' : ''}${normalized.slice(start, end)}${end < normalized.length ? '…' : ''}`;
}

export function searchChats(sessions: ChatSession[], rawQuery: string): ChatSearchResult[] {
  const query = rawQuery.trim().toLocaleLowerCase();
  if (!query) return [];

  const results: ChatSearchResult[] = [];
  for (const session of sessions) {
    let sessionMatched = false;
    for (let entryIndex = 0; entryIndex < session.entries.length; entryIndex++) {
      const entry = session.entries[entryIndex];
      const searchable = [
        session.title,
        entry.prompt,
        entry.content,
        entry.provider,
        entry.model,
        entry.error,
      ]
        .filter(Boolean)
        .join('\n')
        .toLocaleLowerCase();
      if (!searchable.includes(query)) continue;

      const previewText = [entry.prompt, entry.content, entry.error, entry.provider, entry.model, session.title]
        .find((text) => text?.toLocaleLowerCase().includes(query)) ?? entry.prompt;
      results.push({
        sessionId: session.id,
        sessionTitle: session.title,
        entryIndex,
        entryId: entry.id,
        source: entry.source,
        snippet: makeSnippet(previewText, query),
        createdAt: entry.createdAt,
      });
      sessionMatched = true;
      if (results.length >= MAX_RESULTS) return results;
    }

    if (!sessionMatched && session.entries.length === 0 && session.title.toLocaleLowerCase().includes(query)) {
      results.push({
        sessionId: session.id,
        sessionTitle: session.title,
        entryIndex: -1,
        snippet: session.title,
        createdAt: session.updatedAt,
      });
      if (results.length >= MAX_RESULTS) return results;
    }
  }
  return results;
}
