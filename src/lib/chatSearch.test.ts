import { describe, expect, it } from 'vitest';
import { searchChats } from './chatSearch';
import type { ChatSession } from './types';

const sessions: ChatSession[] = [
  {
    id: 'chat-1',
    title: 'Rust debugging',
    createdAt: 1,
    updatedAt: 3,
    entries: [
      {
        id: 'entry-1',
        prompt: 'Why does this borrow fail?',
        source: 'chat',
        skillId: 'dsa',
        content: 'The ownership rule requires a mutable borrow.',
        streaming: false,
        createdAt: 2,
      },
    ],
  },
  {
    id: 'chat-2',
    title: 'Empty session',
    createdAt: 4,
    updatedAt: 4,
    entries: [],
  },
];

describe('searchChats', () => {
  it('searches prompts, answers, and chat titles without case sensitivity', () => {
    expect(searchChats(sessions, 'MUTABLE')).toMatchObject([
      { sessionId: 'chat-1', entryId: 'entry-1', entryIndex: 0 },
    ]);
    expect(searchChats(sessions, 'rust')[0].sessionId).toBe('chat-1');
    expect(searchChats(sessions, 'borrow')[0].snippet).toContain('borrow');
  });

  it('returns no results for blank queries and supports title-only empty chats', () => {
    expect(searchChats(sessions, '  ')).toEqual([]);
    expect(searchChats(sessions, 'empty')).toMatchObject([
      { sessionId: 'chat-2', entryIndex: -1, snippet: 'Empty session' },
    ]);
  });
});
