/**
 * src/components/chat/ChatBubble.tsx
 * ---------------------------------
 * Renders a single chat message.
 * - User messages: right-aligned, dark bubble, user avatar.
 * - Assistant messages: left-aligned, light bubble, bot avatar.
 * - While `isLoading` is true, renders an animated typing indicator.
 */

'use client';

import { Bot, User } from 'lucide-react';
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
    <div className="flex items-center gap-1 py-1" aria-label="Assistant is typing">
      <span className="h-2 w-2 animate-bounce rounded-full bg-muted [animation-delay:-0.3s]" />
      <span className="h-2 w-2 animate-bounce rounded-full bg-muted [animation-delay:-0.15s]" />
      <span className="h-2 w-2 animate-bounce rounded-full bg-muted" />
    </div>
  );
}

export function ChatBubble({ message }: ChatBubbleProps) {
  const isUser = message.role === 'user';

  return (
    <div
      className={cn(
        'flex w-full items-end gap-2 animate-fade-in',
        isUser ? 'justify-end' : 'justify-start',
      )}
    >
      {/* Assistant avatar (left) */}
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
