/**
 * src/components/chat/ChatInput.tsx
 * ---------------------------------
 * Message composer pinned to the bottom of the chat pane.
 * - Enter or the Send button submits the message.
 * - Input and button are disabled while an assistant reply is pending.
 * - Hands-free voice input (Pass 3): when the browser exposes
 *   `SpeechRecognition` / `webkitSpeechRecognition`, a microphone toggle
 *   appears next to the input. While listening, interim/final transcripts
 *   stream into the input box and a pulsing "Listening…" indicator shows.
 *   After ~2s of silence following captured speech
 *   (SILENCE_AUTO_SEND_MS), recognition stops and the transcript
 *   auto-sends hands-free; a manual mic stop cancels that timer and
 *   keeps the draft. In browsers without SpeechRecognition the button
 *   is not rendered at all, keeping unsupported browsers clutter-free.
 */

'use client';

import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Mic, MicOff, Send } from 'lucide-react';
import { useChatStore } from '@/store/useChatStore';
import KnowledgeImport from './KnowledgeImport';
import { Button } from '@/components/ui/Button';
import { cn } from '@/lib/utils';

// ---------------------------------------------------------------------------
// Minimal SpeechRecognition typings (lib.dom coverage varies for the
// webkit-prefixed constructor, so we declare just the surface we use).
// ---------------------------------------------------------------------------

interface RecognitionAlternativeLike {
  transcript: string;
}

interface RecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: RecognitionAlternativeLike;
}

interface RecognitionEventLike {
  resultIndex: number;
  results: { length: number; [index: number]: RecognitionResultLike };
}

interface RecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: RecognitionEventLike) => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  start: () => void;
  stop: () => void;
}

type RecognitionCtor = new () => RecognitionLike;

/**
 * Silence auto-send window: after captured speech, this many ms without
 * a new result stops listening and submits the transcript hands-free.
 * Only arms after non-empty speech — an empty session is left to the
 * browser's natural no-speech timeout (or manual stop).
 */
export const SILENCE_AUTO_SEND_MS = 2000;

/** Composer textarea grows to this height, then scrolls internally. */
export const COMPOSER_MAX_HEIGHT_PX = 200;

function getRecognitionCtor(): RecognitionCtor | undefined {
  if (typeof window === 'undefined') return undefined;
  const win = window as unknown as {
    SpeechRecognition?: RecognitionCtor;
    webkitSpeechRecognition?: RecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function ChatInput() {
  const [listening, setListening] = useState(false);
  // Composer text lives in the chat store so the command palette can
  // pre-fill it (e.g. "/todo ") and focus the input.
  const value = useChatStore((state) => state.composerText);
  const setValue = useChatStore((state) => state.setComposerText);
  const sendMessage = useChatStore((state) => state.sendMessage);
  const addLocalAssistantMessage = useChatStore((state) => state.addLocalAssistantMessage);
  const isLoading = useChatStore((state) => state.isLoading);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const recognitionRef = useRef<RecognitionLike | null>(null);
  /** Committed (final) transcript text for the current dictation session. */
  const finalTextRef = useRef('');
  /** Pending silence auto-send timer (reset on every speech result). */
  const silenceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const canSend = value.trim().length > 0 && !isLoading;
  const RecognitionCtor = getRecognitionCtor();
  const voiceSupported = RecognitionCtor !== undefined;

  // Auto-grow (ChatGPT/Gemini-style): reset to auto so shrinking works,
  // then size to content up to the 200px cap; beyond the cap the box
  // scrolls internally instead of growing the composer.
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, COMPOSER_MAX_HEIGHT_PX)}px`;
    el.style.overflowY = el.scrollHeight > COMPOSER_MAX_HEIGHT_PX ? 'auto' : 'hidden';
  }, [value]);

  const clearSilenceTimer = () => {
    if (silenceTimerRef.current) {
      clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
  };

  const stopListening = () => {
    // Manual stop cancels any pending auto-send: text stays for editing.
    clearSilenceTimer();
    try {
      recognitionRef.current?.stop();
    } catch {
      // Already stopped.
    }
    recognitionRef.current = null;
    setListening(false);
  };

  /** Shared submit path for Enter, Send button, and silence auto-send. */
  const submitComposerText = async (raw: string) => {
    setValue(''); // Clear immediately for a snappy feel.
    await sendMessage(raw);
  };

  /**
   * (Re)arm the silence timer after captured speech. On expiry with a
   * non-empty transcript: stop recognition cleanly, then submit exactly
   * like pressing Enter. Empty transcripts never reach here.
   */
  const scheduleSilenceAutoSend = () => {
    clearSilenceTimer();
    silenceTimerRef.current = setTimeout(() => {
      silenceTimerRef.current = null;
      const text = useChatStore.getState().composerText;
      if (!text.trim() || useChatStore.getState().isLoading) return;
      stopListening();
      void submitComposerText(text);
    }, SILENCE_AUTO_SEND_MS);
  };

  // Clean up timers + recognition on unmount.
  useEffect(() => {
    return () => {
      clearSilenceTimer();
      try {
        recognitionRef.current?.stop();
      } catch {
        // Already stopped.
      }
      recognitionRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toggleListening = () => {
    if (listening) {
      stopListening();
      return;
    }
    if (!RecognitionCtor) return;

    const recognition = new RecognitionCtor();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = 'en-US';
    finalTextRef.current = value;

    recognition.onresult = (event) => {
      let interim = '';
      let hasSpeech = false;
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        if (!result) continue;
        const transcript = result[0]?.transcript ?? '';
        if (transcript.trim()) hasSpeech = true;
        if (result.isFinal) {
          if (transcript) {
            finalTextRef.current = `${finalTextRef.current} ${transcript}`.trim();
          }
        } else {
          interim += transcript;
        }
      }
      setValue(
        interim
          ? `${finalTextRef.current} ${interim}`.trim()
          : finalTextRef.current,
      );
      // Any captured speech (re)arms the silence auto-send window.
      if (hasSpeech) scheduleSilenceAutoSend();
    };
    recognition.onend = () => {
      clearSilenceTimer();
      recognitionRef.current = null;
      setListening(false);
    };
    recognition.onerror = () => {
      clearSilenceTimer();
      recognitionRef.current = null;
      setListening(false);
    };

    recognitionRef.current = recognition;
    try {
      recognition.start();
      setListening(true);
    } catch {
      recognitionRef.current = null;
      setListening(false);
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSend) return;

    stopListening();
    await submitComposerText(value);
  };

  // Enter submits (unless Shift for newline or an IME composition is
  // in progress — confirming an IME candidate must never send).
  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      // Trigger the form submit programmatically.
      event.currentTarget.form?.requestSubmit();
    }
  };

  return (
    <div className="px-3 pb-2 pt-1">
      <form
        onSubmit={handleSubmit}
        className="glass flex items-end gap-2 rounded-2xl border border-line p-2 shadow-elevated transition-shadow focus-within:ring-2 focus-within:ring-accent"
      >
        {/* Knowledge import (📎 file upload — links auto-detect in chat) */}
        <KnowledgeImport onImported={addLocalAssistantMessage} />
        {/* Voice input — only rendered when the browser supports it. */}
        {voiceSupported && (
          <div className="flex items-center gap-1.5 self-end pb-1.5">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={toggleListening}
              disabled={isLoading}
              aria-label={listening ? 'Stop voice input' : 'Start voice input'}
              aria-pressed={listening}
              className={cn(
                listening && 'animate-pulse bg-red-500/10 text-red-500 hover:text-red-400',
              )}
            >
              {listening ? (
                <MicOff className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Mic className="h-4 w-4" aria-hidden="true" />
              )}
            </Button>
            {listening && (
              <>
                <span className="flex items-end gap-0.5" aria-hidden="true">
                  {[0, 1, 2].map((i) => (
                    <span
                      key={i}
                      className="w-0.5 animate-pulse rounded bg-red-500"
                      style={{ height: `${6 + i * 3}px`, animationDelay: `${i * 0.15}s` }}
                    />
                  ))}
                </span>
                <span role="status" className="animate-pulse text-xs font-medium text-red-500">
                  Listening…
                </span>
              </>
            )}
          </div>
        )}
        <textarea
          ref={textareaRef}
          rows={1}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Type a message…"
          disabled={isLoading}
          aria-label="Chat message"
          className="composer-textarea max-h-[200px] flex-1 resize-none overflow-hidden border-0 bg-transparent px-1 py-1.5 text-sm leading-relaxed text-ink placeholder:text-muted focus:outline-none disabled:opacity-50"
        />
        <Button
          type="submit"
          size="icon"
          disabled={!canSend}
          isLoading={isLoading}
          aria-label="Send message"
          className="self-end pb-1.5"
        >
          <Send className="h-4 w-4" aria-hidden="true" />
        </Button>
      </form>
      <p className="pt-1 text-center text-[10px] text-muted">
        Enter to send • Shift+Enter for a new line • / for commands
      </p>
    </div>
  );
}

export default ChatInput;
