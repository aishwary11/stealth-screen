import { stripReasoningTags } from './sanitizer';
import type { ChatSession } from './types';

const SOURCE_LABELS: Record<string, string> = {
  screen: 'Screen',
  snip: 'Snip',
  voice: 'Voice',
  chat: 'Chat',
};

/** Formats one saved chat as Markdown for copying or pasting into notes. */
export function buildChatMarkdown(session: ChatSession, exportedAt: Date = new Date()): string {
  const title = session.title?.trim() || 'Chat';
  const lines: string[] = [
    `# ${title}`,
    '',
    `_Exported from Stealth-Screen · ${exportedAt.toISOString()}_`,
  ];

  if (session.entries.length === 0) {
    lines.push('', '_No messages yet._');
    return `${lines.join('\n')}\n`;
  }

  session.entries.forEach((entry, index) => {
    const label = SOURCE_LABELS[entry.source] ?? entry.source;
    const modelBits = [entry.provider, entry.model].filter(Boolean).join(' · ');
    lines.push('', '---', '', `## ${index + 1}. ${label}${modelBits ? ` · ${modelBits}` : ''}`, '');
    if (entry.prompt.trim()) {
      lines.push('**Question**', '', entry.prompt.trim(), '');
    }
    const answer = stripReasoningTags(entry.content).trim();
    lines.push('**Answer**', '', answer || '_No answer text._');
    if (entry.error) {
      lines.push('', `**Error:** ${entry.error}`);
    }
  });

  return `${lines.join('\n')}\n`;
}
