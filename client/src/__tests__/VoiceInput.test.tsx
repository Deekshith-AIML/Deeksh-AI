/**
 * client/src/__tests__/VoiceInput.test.tsx
 * ----------------------------------------
 * Pass 3 voice-input tests:
 *   - with `window.SpeechRecognition` mocked, the mic toggle renders;
 *     clicking it starts recognition and shows "Listening…"
 *   - interim/final results stream transcript text into the chat input
 *   - second click stops recognition; unmount also stops it cleanly
 *   - without SpeechRecognition the mic button is absent (graceful hide)
 *
 * The real ChatInput + chat store run; `@/lib/api` is mocked.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';

const { apiMock } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

vi.mock('@/lib/api', () => ({ default: apiMock }));

import ChatInput from '@/components/chat/ChatInput';
import { useChatStore } from '@/store/useChatStore';

// ---------------------------------------------------------------------------
// Fake SpeechRecognition
// ---------------------------------------------------------------------------

interface FakeResult {
  0: { transcript: string };
  isFinal: boolean;
  length: number;
}

class FakeRecognition {
  static instances: FakeRecognition[] = [];

  continuous = false;
  interimResults = false;
  lang = '';
  onresult: ((e: { resultIndex: number; results: FakeResult[] }) => void) | null = null;
  onend: (() => void) | null = null;
  onerror: ((e: { error: string }) => void) | null = null;
  start = vi.fn();
  stop = vi.fn();

  constructor() {
    FakeRecognition.instances.push(this);
  }

  emit(transcript: string, isFinal: boolean): void {
    this.onresult?.({
      resultIndex: 0,
      results: [{ 0: { transcript }, isFinal, length: 1 } as FakeResult],
    });
  }
}

function setSpeechRecognition(value: unknown): void {
  const win = window as unknown as Record<string, unknown>;
  if (value === undefined) {
    delete win.SpeechRecognition;
    delete win.webkitSpeechRecognition;
  } else {
    win.SpeechRecognition = value;
  }
}

function inputEl(): HTMLInputElement {
  return screen.getByLabelText('Chat message') as HTMLInputElement;
}

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------

describe('ChatInput voice input (Pass 3)', () => {
  beforeEach(() => {
    apiMock.get.mockReset();
    apiMock.post.mockReset();
    apiMock.put.mockReset();
    apiMock.delete.mockReset();
    apiMock.post.mockResolvedValue({ data: { reply: 'ok', model: 'test' } });
    apiMock.get.mockResolvedValue({ data: { reminders: [] } });
    useChatStore.setState({ messages: [], isLoading: false, chatStage: null, activeMedia: null, error: null });
    FakeRecognition.instances = [];
  });

  afterEach(() => {
    setSpeechRecognition(undefined);
  });

  it('renders the mic toggle when SpeechRecognition is available', () => {
    setSpeechRecognition(FakeRecognition);

    render(<ChatInput />);

    expect(screen.getByRole('button', { name: 'Start voice input' })).toBeInTheDocument();
  });

  it('hides the mic button when SpeechRecognition is absent', () => {
    setSpeechRecognition(undefined);

    render(<ChatInput />);

    expect(screen.queryByRole('button', { name: 'Start voice input' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Stop voice input' })).not.toBeInTheDocument();
    // The text input still works normally.
    expect(inputEl()).toBeInTheDocument();
  });

  it('streams interim/final transcripts into the input and stops on second click', () => {
    setSpeechRecognition(FakeRecognition);

    render(<ChatInput />);
    fireEvent.click(screen.getByRole('button', { name: 'Start voice input' }));

    const rec = FakeRecognition.instances[0]!;
    expect(rec.start).toHaveBeenCalledTimes(1);
    expect(rec.continuous).toBe(true);
    expect(rec.interimResults).toBe(true);
    expect(screen.getByText('Listening…')).toBeInTheDocument();

    // Interim result streams into the box…
    act(() => rec.emit('hello wor', false));
    expect(inputEl().value).toBe('hello wor');

    // …and the final result replaces it with committed text.
    act(() => rec.emit('hello world', true));
    expect(inputEl().value).toBe('hello world');

    // Second click stops recognition and clears the indicator.
    fireEvent.click(screen.getByRole('button', { name: 'Stop voice input' }));
    expect(rec.stop).toHaveBeenCalled();
    expect(screen.queryByText('Listening…')).not.toBeInTheDocument();
    expect(inputEl().value).toBe('hello world');
  });

  it('stops recognition cleanly on unmount', () => {
    setSpeechRecognition(FakeRecognition);

    const { unmount } = render(<ChatInput />);
    fireEvent.click(screen.getByRole('button', { name: 'Start voice input' }));
    const rec = FakeRecognition.instances[0]!;
    expect(rec.start).toHaveBeenCalledTimes(1);

    unmount();

    expect(rec.stop).toHaveBeenCalled();
  });
});
