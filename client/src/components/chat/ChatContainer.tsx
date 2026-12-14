/**
 * src/components/chat/ChatContainer.tsx
 * ------------------------------------
 * Scrollable message list.
 * - Auto-scrolls to the newest message whenever the list changes.
 * - Shows a friendly empty state when there are no messages yet.
 * - While a chat turn is in flight, shows a progressive stage badge
 *   ("Analyzing request…" → "Running tools…" → "Finalizing…") driven by
 *   the chat store's `chatStage`.
 * - On mount, hydrates the persisted thread history from the server so a
 *   page reload restores the full conversation (persistent context).
 * - No internal sub-navbar: New Chat lives in the sidebar, Export Chat
 *   in the global header, thread history in the sidebar list.
 */

'use client';

import { useEffect, useRef } from 'react';
import { BookOpen, Globe, ListPlus, Loader2, Play } from 'lucide-react';
import { useChatStore, type ChatStage } from '@/store/useChatStore';
import ChatBubble from './ChatBubble';
import LogoMark from '@/components/LogoMark';
import TodaysBriefCard from '@/components/TodaysBriefCard';
import { buildDocumentCitationHref } from '../../../../shared/citation-link';
import type { ChatMessage } from '@/types';

const STAGE_LABELS: Record<ChatStage, string> = {
  analyzing: 'Analyzing request…',
  tools: 'Running tools…',
  finalizing: 'Finalizing…',
};

function dateLabelOf(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Quick-start prompts shown on the empty state. */
const STARTER_PROMPTS: Array<{
  title: string;
  description: string;
  prompt: string;
  Icon: typeof ListPlus;
}> = [
  {
    title: 'Create a task',
    description: 'Set priority & due date',
    prompt: '/todo Review the proposal !high',
    Icon: ListPlus,
  },
  {
    title: 'Search the web',
    description: 'Live answers with citations',
    prompt: '/search ',
    Icon: Globe,
  },
  {
    title: 'Play focus audio',
    description: 'Lo-fi stream for deep work',
    prompt: '/play lofi beats',
    Icon: Play,
  },
  {
    title: 'Ask my notes',
    description: 'Search saved docs & memory',
    prompt: '/ask ',
    Icon: BookOpen,
  },
];

/**
 * Format the active thread as a clean Markdown transcript for export:
 * title header, You/DEEKSH AI turns with timestamps, and document
 * source links ([S#]) when present ([N#] citations live in the text).
 */
export function buildChatExportMarkdown(
  messages: ChatMessage[],
  title: string | null,
  now: Date = new Date(),
): string {
  const lines: string[] = [
    `# ${title?.trim() ? title : 'DEEKSH AI Chat'}`,
    '',
    `Exported: ${dateLabelOf(now)}`,
    '',
  ];

  for (const m of messages) {
    const who = m.role === 'user' ? 'You' : 'DEEKSH AI';
    const when = m.created_at ? new Date(m.created_at).toLocaleString() : '';
    lines.push(`## ${who}${when ? ` — ${when}` : ''}`, '', m.content ?? '', '');
    if (m.sources && m.sources.length > 0) {
      const links = m.sources
        .map((s) => `[${s.marker}](${buildDocumentCitationHref(s)})`)
        .join(' · ');
      lines.push(`Sources: ${links}`, '');
    }
  }

  return lines.join('\n');
}

export function ChatContainer() {
  const messages = useChatStore((state) => state.messages);
  const chatStage = useChatStore((state) => state.chatStage);
  const hydrateHistory = useChatStore((state) => state.hydrateHistory);
  const setComposerText = useChatStore((state) => state.setComposerText);
  const bottomRef = useRef<HTMLDivElement>(null);

  const startStarterPrompt = (prompt: string) => {
    setComposerText(prompt);
    document
      .querySelector<HTMLInputElement>('input[aria-label="Chat message"]')
      ?.focus();
  };

  // Hydrate persisted history once on mount (reload restore).
  useEffect(() => {
    void hydrateHistory();
  }, [hydrateHistory]);

  // Scroll the latest message into view whenever messages update.
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, chatStage]);

  // Empty state — symmetric column: brief card + starter grid share one
  // max-w-3xl container so their edges align flush. (Export/New Chat live
  // in the global header + sidebar; no redundant sub-navbar here.)
  if (messages.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex flex-1 flex-col items-center justify-start overflow-y-auto px-6 py-8">
          <LogoMark className="mb-4 h-10 w-10" />
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
            <TodaysBriefCard />
            <div className="grid w-full grid-cols-2 gap-2">
              {STARTER_PROMPTS.map(({ title, description, prompt, Icon }) => (
                <button
                  key={title}
                  type="button"
                  onClick={() => startStarterPrompt(prompt)}
                  className="flex min-h-[84px] flex-col justify-center rounded-xl border border-line bg-elevated p-3 text-left shadow-card transition-all hover:-translate-y-0.5 hover:border-accent"
                >
                  <Icon className="mb-1.5 h-4 w-4 text-accent" aria-hidden="true" />
                  <span className="block text-xs font-semibold text-ink">{title}</span>
                  <span className="mt-0.5 block text-[11px] leading-snug text-muted">
                    {description}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-6">
        {/* Today's Brief collapses to a compact pill once messaging starts. */}
        <div className="mx-auto w-full max-w-3xl">
          <TodaysBriefCard compact />
        </div>
        {messages.map((message) => (
          <ChatBubble key={message.id} message={message} />
        ))}
        {/* Progressive execution stage badge while a turn is in flight. */}
        {chatStage && (
          <div
            role="status"
            aria-live="polite"
            className="flex items-center gap-1.5 text-xs font-medium text-muted"
          >
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            <span>{STAGE_LABELS[chatStage]}</span>
          </div>
        )}
        {/* Anchor element for auto-scroll. */}
        <div ref={bottomRef} />
      </div>
    </div>
  );
}

export default ChatContainer;
