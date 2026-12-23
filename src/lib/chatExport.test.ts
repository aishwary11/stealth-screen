import { describe, expect, it } from 'vitest';
import { buildChatMarkdown } from './chatExport';
import type { ChatSession } from './types';

const exportedAt = new Date('2026-12-23T10:00:00.000Z');

describe('buildChatMarkdown', () => {
  it('formats each entry with its question, cleaned answer, model, and error', () => {
    const session: ChatSession = {
      id: 'chat-1',
      title: 'Two Sum prep',
      createdAt: 1,
      updatedAt: 2,
      entries: [
        {
          id: 'e1',
          prompt: 'Two Sum',
          source: 'snip',
          skillId: 'dsa',
          provider: 'gemini',
          model: 'gemini-2.5-flash',
          content: '<think>private reasoning</think>\nUse a hash map.',
          streaming: false,
          createdAt: 1,
        },
        {
          id: 'e2',
          prompt: '',
          source: 'chat',
          skillId: 'general',
          content: '',
          streaming: false,
          error: 'Rate limit reached',
          createdAt: 2,
        },
      ],
    };

    const md = buildChatMarkdown(session, exportedAt);
    expect(md).toContain('# Two Sum prep');
    expect(md).toContain('_Exported from Stealth-Screen · 2026-12-23T10:00:00.000Z_');
    expect(md).toContain('## 1. Snip · gemini · gemini-2.5-flash');
    expect(md).toContain('**Question**\n\nTwo Sum');
    expect(md).toContain('**Answer**\n\nUse a hash map.');
    expect(md).not.toContain('private reasoning');
    expect(md).toContain('## 2. Chat');
    expect(md).toContain('**Answer**\n\n_No answer text._');
    expect(md).toContain('**Error:** Rate limit reached');
    expect(md.endsWith('\n')).toBe(true);
  });

  it('writes a placeholder for an empty chat and a blank title', () => {
    const md = buildChatMarkdown(
      { id: 'chat-2', title: '   ', createdAt: 1, updatedAt: 1, entries: [] },
      exportedAt
    );
    expect(md).toContain('# Chat\n');
    expect(md).toContain('_No messages yet._');
  });
});
