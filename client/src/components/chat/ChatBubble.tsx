/**
 * src/components/chat/ChatBubble.tsx
 * ---------------------------------
 * Renders a single chat message.
 * - User messages: right-aligned, dark bubble, user avatar.
 * - DEEKSH messages: left-aligned, light bubble, bot avatar.
 * - While `isLoading` is true, renders an animated typing indicator.
 */

'use client';

import { useState } from 'react';
import { Bot, Brain, Square, User, Volume2, X } from 'lucide-react';
import { isSpeechSupported, speakText, stopSpeaking } from '@/lib/speech';
import { cn } from '@/lib/utils';
import { buildDocumentCitationHref } from '../../../../shared/citation-link';
import EmailDraftCard from './EmailDraftCard';
import type { ChatMessage, ConfirmEmailAction } from '@/types';

interface ChatBubbleProps {
  message: ChatMessage;
}

/** Three bouncing dots shown while the assistant reply is pending. */
function TypingIndicator() {
  return (
    <div className="flex items-center gap-1 py-1" aria-label="DEEKSH is typing">
      <span className="h-2 w-2 animate-bounce rounded-full bg-muted [animation-delay:-0.3s]" />
      <span className="h-2 w-2 animate-bounce rounded-full bg-muted [animation-delay:-0.15s]" />
      <span className="h-2 w-2 animate-bounce rounded-full bg-muted" />
    </div>
  );
}

export function ChatBubble({ message }: ChatBubbleProps) {
  const isUser = message.role === 'user';
  const [dismissedMemoryIds, setDismissedMemoryIds] = useState<ReadonlySet<string>>(new Set());
  const [speaking, setSpeaking] = useState(false);
  const canListen = !isUser && !message.isLoading && isSpeechSupported();

  const toggleListen = () => {
    if (speaking) {
      stopSpeaking();
      setSpeaking(false);
      return;
    }
    setSpeaking(
      speakText(message.content, {
        onEnd: () => setSpeaking(false),
        onError: () => setSpeaking(false),
      }),
    );
  };

  return (
    <div
      className={cn(
        'group flex w-full items-end gap-2 animate-fade-in',
        isUser ? 'justify-end' : 'justify-start',
      )}
    >
      {/* DEEKSH avatar (left) */}
      {!isUser && (
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent text-white shadow-glow">
          <Bot className="h-4 w-4" aria-hidden="true" />
        </div>
      )}

      {/* Message bubble */}
      <div
        className={cn(
          'max-w-[80%] px-4 py-2.5 text-sm leading-relaxed',
          isUser
            ? 'rounded-2xl rounded-br-md border border-line bg-accentsoft text-ink'
            : 'rounded-2xl rounded-bl-md border border-line bg-elevated text-ink shadow-card',
        )}
      >
        {message.isLoading ? (
          <TypingIndicator />
        ) : (
          <>
            <p className="whitespace-pre-wrap break-words">{message.content}</p>
            {message.sources && message.sources.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {message.sources.map((src) => (
                  <a
                    key={src.marker}
                    href={buildDocumentCitationHref(src)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded-full bg-subtle px-2 py-0.5 text-xs font-medium text-ink2 ring-1 ring-line hover:bg-elevated"
                    title={src.heading ?? undefined}
                  >
                    {src.marker}: {src.filename}
                    {src.page ? ` p.${src.page}` : ''}
                  </a>
                ))}
              </div>
            )}
            {/* Draft-first email confirmation (nothing sent until confirmed) */}
            {message.client_actions
              ?.filter((a): a is ConfirmEmailAction => a.type === 'CONFIRM_EMAIL')
              .map((a, i) => (
                <EmailDraftCard key={`email-${i}`} action={a} />
              ))}
            {/* Auto-saved memories from this turn (dismissible pills) */}
            {message.memoriesSaved
              ?.filter((m) => !dismissedMemoryIds.has(m.id))
              .map((m) => (
                <span
                  key={m.id}
                  className="mt-2 flex items-center gap-1.5 rounded-full bg-accentsoft py-1 pl-2.5 pr-1.5 text-xs font-medium text-accent ring-1 ring-line"
                >
                  <Brain className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="min-w-0">
                    Remembered: <span className="font-normal">{m.fact}</span>
                  </span>
                  <button
                    type="button"
                    aria-label={`Dismiss remembered fact: ${m.fact}`}
                    onClick={() =>
                      setDismissedMemoryIds((prev) => new Set(prev).add(m.id))
                    }
                    className="shrink-0 rounded-full p-0.5 hover:bg-subtle"
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                </span>
              ))}
            {/* Read-aloud (🔊) hover action — speaks this reply, click again stops */}
            {canListen && (
              <span className="mt-1.5 flex opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
                <button
                  type="button"
                  onClick={toggleListen}
                  aria-label={speaking ? 'Stop reading' : 'Read aloud'}
                  aria-pressed={speaking}
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-muted transition-colors hover:bg-subtle hover:text-ink"
                >
                  {speaking ? (
                    <Square className="h-3 w-3" aria-hidden="true" />
                  ) : (
                    <Volume2 className="h-3 w-3" aria-hidden="true" />
                  )}
                  {speaking ? 'Stop' : 'Listen'}
                </button>
              </span>
            )}
          </>
        )}
      </div>

      {/* User avatar (right) */}
      {isUser && (
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-line bg-subtle text-ink2">
          <User className="h-4 w-4" aria-hidden="true" />
        </div>
      )}
    </div>
  );
}

export default ChatBubble;
