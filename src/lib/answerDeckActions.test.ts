// @vitest-environment jsdom
import { flushSync, mount, unmount } from 'svelte';
import { describe, expect, it, vi } from 'vitest';
import { defaultSettings } from '../stores/app.svelte';
import AnswerDeck from '../windows/AnswerDeck.svelte';
import type { AnswerEntry, ChatSession } from './types';

function mountDeck(entries: AnswerEntry[]) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const session: ChatSession = {
    id: 'chat-1',
    title: 'Two Sum prep',
    createdAt: 1,
    updatedAt: 1,
    entries,
  };
  const onStopAnswer = vi.fn();
  const onCopyText = vi.fn();
  const instance = mount(AnswerDeck, {
    target,
    props: {
      platformOs: 'windows',
      settings: structuredClone(defaultSettings),
      sessions: [session],
      activeSessionId: 'chat-1',
      entries,
      activeIndex: entries.length - 1,
      liveTranscript: null,
      onStopAnswer,
      onCopyText,
      onAutoTypeText: vi.fn(),
      onChangeIndex: vi.fn(),
      onSubmitFollowUp: vi.fn(),
      onSolveTranscript: vi.fn(),
      onClearHistory: vi.fn(),
      onClose: vi.fn(),
      onInputFocusChange: vi.fn(),
    },
  });
  flushSync();
  return {
    target,
    onStopAnswer,
    onCopyText,
    done() {
      unmount(instance);
      target.remove();
    },
  };
}

describe('AnswerDeck actions', () => {
  it('shows a Stop button while an answer streams and sends the request id', () => {
    const ui = mountDeck([
      {
        id: 'req-42',
        prompt: 'Two Sum',
        source: 'snip',
        skillId: 'dsa',
        content: '',
        streaming: true,
        createdAt: 1,
      },
    ]);

    const stopBtn = ui.target.querySelector(
      'button[title="Stop generating"]'
    ) as HTMLButtonElement | null;
    expect(stopBtn).not.toBeNull();
    stopBtn!.click();
    expect(ui.onStopAnswer).toHaveBeenCalledWith('req-42');
    ui.done();
  });

  it('copies the active chat as Markdown', () => {
    const ui = mountDeck([
      {
        id: 'e1',
        prompt: 'Two Sum',
        source: 'snip',
        skillId: 'dsa',
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        content: 'Use a hash map.',
        streaming: false,
        createdAt: 1,
      },
    ]);

    const copyBtn = ui.target.querySelector(
      'button[title="Copy full chat as Markdown"]'
    ) as HTMLButtonElement | null;
    expect(copyBtn).not.toBeNull();
    copyBtn!.click();
    expect(ui.onCopyText).toHaveBeenCalledTimes(1);
    const markdown = ui.onCopyText.mock.calls[0][0] as string;
    expect(markdown).toContain('# Two Sum prep');
    expect(markdown).toContain('**Question**\n\nTwo Sum');
    expect(markdown).toContain('**Answer**\n\nUse a hash map.');
    ui.done();
  });
});
