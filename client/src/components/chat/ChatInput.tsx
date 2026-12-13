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
 *   In browsers without SpeechRecognition the button is not rendered at
 *   all, keeping unsupported browsers clutter-free.
 */

'use client';

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Mic, MicOff, Send } from 'lucide-react';
import { useChatStore } from '@/store/useChatStore';
import { Input } from '@/components/ui/Input';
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
  const isLoading = useChatStore((state) => state.isLoading);

  const recognitionRef = useRef<RecognitionLike | null>(null);
  /** Committed (final) transcript text for the current dictation session. */
  const finalTextRef = useRef('');

  const canSend = value.trim().length > 0 && !isLoading;
  const RecognitionCtor = getRecognitionCtor();
  const voiceSupported = RecognitionCtor !== undefined;

  const stopListening = () => {
    try {
      recognitionRef.current?.stop();
    } catch {
      // Already stopped.
    }
    recognitionRef.current = null;
    setListening(false);
  };

  // Clean up recognition on unmount.
  useEffect(() => {
    return () => {
      try {
        recognitionRef.current?.stop();
      } catch {
        // Already stopped.
      }
      recognitionRef.current = null;
    };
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
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        if (!result) continue;
        const transcript = result[0]?.transcript ?? '';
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
    };
    recognition.onend = () => {
      recognitionRef.current = null;
      setListening(false);
    };
    recognition.onerror = () => {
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
    const text = value;
    setValue(''); // Clear immediately for a snappy feel.
    await sendMessage(text);
  };

  // Allow Enter to submit, Shift+Enter for a newline.
  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      // Trigger the form submit programmatically.
      event.currentTarget.form?.requestSubmit();
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="flex items-center gap-2 border-t border-slate-200 bg-white p-4"
    >
      {/* Voice input — only rendered when the browser supports it. */}
      {voiceSupported && (
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={toggleListening}
            disabled={isLoading}
            aria-label={listening ? 'Stop voice input' : 'Start voice input'}
            aria-pressed={listening}
            className={cn(
              listening && 'animate-pulse bg-red-50 text-red-600 hover:text-red-700',
            )}
          >
            {listening ? (
              <MicOff className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Mic className="h-4 w-4" aria-hidden="true" />
            )}
          </Button>
          {listening && (
            <span role="status" className="animate-pulse text-xs font-medium text-red-600">
              Listening…
            </span>
          )}
        </div>
      )}
      <Input
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={handleKeyDown}
        placeholder="Type a message…"
        disabled={isLoading}
        aria-label="Chat message"
        className="flex-1"
      />
      <Button
        type="submit"
        size="icon"
        disabled={!canSend}
        isLoading={isLoading}
        aria-label="Send message"
      >
        <Send className="h-4 w-4" aria-hidden="true" />
      </Button>
    </form>
  );
}

export default ChatInput;
