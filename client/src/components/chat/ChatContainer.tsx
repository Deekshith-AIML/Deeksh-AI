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
import { Loader2, MessageSquare, Plus } from 'lucide-react';
import { useChatStore, type ChatStage } from '@/store/useChatStore';
import ChatBubble from './ChatBubble';
import ThreadSwitcher from './ThreadSwitcher';

const STAGE_LABELS: Record<ChatStage, string> = {
  analyzing: 'Analyzing request…',
  tools: 'Running tools…',
  finalizing: 'Finalizing…',
};

export function ChatContainer() {
  const messages = useChatStore((state) => state.messages);
  const chatStage = useChatStore((state) => state.chatStage);
  const hydrateHistory = useChatStore((state) => state.hydrateHistory);
  const startNewThread = useChatStore((state) => state.startNewThread);
  const bottomRef = useRef<HTMLDivElement>(null);

  // Hydrate persisted history once on mount (reload restore).
  useEffect(() => {
    void hydrateHistory();
  }, [hydrateHistory]);

  // Scroll the latest message into view whenever messages update.
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, chatStage]);

  const toolbar = (
    <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2">
      <ThreadSwitcher />
      <button
        type="button"
        onClick={() => void startNewThread()}
        className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900"
      >
        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
        New Chat
      </button>
    </div>
  );

  // Empty state — invite the user to try a natural-language task request.
  if (messages.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {toolbar}
        <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
          <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-slate-100">
            <MessageSquare className="h-7 w-7 text-slate-400" aria-hidden="true" />
          </div>
          <h2 className="text-sm font-semibold text-slate-700">Start a conversation</h2>
          <p className="mt-1 max-w-xs text-xs leading-relaxed text-slate-400">
            Ask me to create tasks, e.g. “Remind me to buy groceries tomorrow at high priority”.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {toolbar}
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-6">
        {messages.map((message) => (
          <ChatBubble key={message.id} message={message} />
        ))}
        {/* Progressive execution stage badge while a turn is in flight. */}
        {chatStage && (
          <div
            role="status"
            aria-live="polite"
            className="flex items-center gap-1.5 text-xs font-medium text-slate-500"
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
