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
 * - A "New Chat" button starts a fresh server thread and clears the
 *   current message window.
 */

'use client';

import { useEffect, useRef } from 'react';
import { BookOpen, Download, Globe, ListPlus, Loader2, Play, Plus } from 'lucide-react';
import { useChatStore, type ChatStage } from '@/store/useChatStore';
import ChatBubble from './ChatBubble';
import ThreadSwitcher from './ThreadSwitcher';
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

function greetingForHour(hour: number): string {
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

/** Quick-start prompts shown on the empty-state welcome hero. */
const STARTER_PROMPTS: Array<{
  title: string;
  description: string;
  prompt: string;
  Icon: typeof ListPlus;
}> = [
  {
    title: 'Add a high-priority task',
    description: 'Capture work that matters, fast',
    prompt: '/todo Review the proposal !high',
    Icon: ListPlus,
  },
  {
    title: 'Search the web with citations',
    description: 'Live answers with [S#] sources',
    prompt: '/search ',
    Icon: Globe,
  },
  {
    title: 'Play lo-fi focus music',
    description: 'Instant playback, zero setup',
    prompt: '/play lofi beats',
    Icon: Play,
  },
  {
    title: 'Query my saved notes',
    description: 'Answers grounded in your notes',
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
  const threads = useChatStore((state) => state.threads);
  const threadId = useChatStore((state) => state.threadId);
  const hydrateHistory = useChatStore((state) => state.hydrateHistory);
  const startNewThread = useChatStore((state) => state.startNewThread);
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

  const handleExportChat = () => {
    const active = threads.find((t) => t.id === threadId);
    const markdown = buildChatExportMarkdown(messages, active?.title ?? null);
    const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `deeksh-chat-${dateLabelOf(new Date())}.md`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  };

  const toolbar = (
    <div className="flex items-center justify-between border-b border-line px-4 py-2">
      <ThreadSwitcher />
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={handleExportChat}
          disabled={messages.length === 0}
          className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium text-ink2 hover:bg-subtle hover:text-ink disabled:opacity-40"
        >
          <Download className="h-3.5 w-3.5" aria-hidden="true" />
          Export Chat
        </button>
        <button
          type="button"
          onClick={() => void startNewThread()}
          className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium text-ink2 hover:bg-subtle hover:text-ink"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          New Chat
        </button>
      </div>
    </div>
  );

  // Empty state — DEEKSH AI welcome hero with quick-start prompts.
  if (messages.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {toolbar}
        <div className="flex flex-1 flex-col items-center justify-center overflow-y-auto px-6 py-6 text-center">
          <LogoMark className="mb-3 h-14 w-14" />
          <h2 className="text-base font-semibold tracking-tight text-ink">
            {greetingForHour(new Date().getHours())}
          </h2>
          <p className="mt-0.5 text-sm font-medium text-ink2">Start a conversation</p>
          <p className="mt-1 max-w-xs text-xs leading-relaxed text-muted">
            Ask me to create tasks, e.g. “Remind me to buy groceries tomorrow at high priority”.
          </p>

          <div className="mt-5 w-full max-w-xl text-left">
            <TodaysBriefCard />
          </div>

          <div className="mt-5 grid w-full max-w-sm grid-cols-2 gap-2">
            {STARTER_PROMPTS.map(({ title, description, prompt, Icon }) => (
              <button
                key={title}
                type="button"
                onClick={() => startStarterPrompt(prompt)}
                className="rounded-xl border border-line bg-elevated p-3 text-left shadow-card transition-all hover:-translate-y-0.5 hover:border-accent"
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
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {toolbar}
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
