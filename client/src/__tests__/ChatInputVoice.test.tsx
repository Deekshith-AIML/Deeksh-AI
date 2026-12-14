/**
 * client/src/__tests__/ChatInputVoice.test.tsx
 * --------------------------------------------
 * Silence auto-send behavior for the composer voice input
 * (SILENCE_AUTO_SEND_MS = 2000):
 *   1. speech + 2000ms silence → recognition.stop() + auto-submit
 *   2. continued speech resets the timer (no mid-sentence send)
 *   3. empty session (no onresult) never auto-submits
 *   4. manual mic stop cancels auto-send, draft stays for editing
 *
 * A controllable FakeRecognition records instances and lets each test
 * emit results on demand; vitest fake timers drive the silence window.
 * `@/lib/api` + `@/lib/supabase` are mocked (no network).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';

const { apiMock } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

vi.mock('@/lib/api', () => ({ default: apiMock }));
vi.mock('@/lib/supabase', () => ({
  getSupabase: () => ({
    auth: {
      getSession: () => Promise.resolve({ data: { session: null }, error: null }),
      signOut: () => Promise.resolve(undefined),
    },
  }),
}));

import ChatInput, { SILENCE_AUTO_SEND_MS } from '@/components/chat/ChatInput';
import { useChatStore } from '@/store/useChatStore';

type ResultHandler = (event: unknown) => void;

class FakeRecognition {
  static instances: FakeRecognition[] = [];
  continuous = false;
  interimResults = false;
  lang = '';
  onresult: ResultHandler | null = null;
  onend: (() => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  start = vi.fn();
  stop = vi.fn(() => {
    this.onend?.();
  });

  constructor() {
    FakeRecognition.instances.push(this);
  }

  emit(transcript: string, isFinal = false) {
    this.onresult?.({
      resultIndex: 0,
      results: [{ isFinal, length: 1, 0: { transcript } }],
    });
  }
}

const sendMessageMock = vi.fn();

function latestRecognition(): FakeRecognition {
  const rec = FakeRecognition.instances[FakeRecognition.instances.length - 1];
  if (!rec) throw new Error('no recognition instance');
  return rec;
}

function startListening() {
  fireEvent.click(screen.getByRole('button', { name: /Start voice input/i }));
  return latestRecognition();
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeRecognition.instances = [];
  (window as unknown as Record<string, unknown>).SpeechRecognition = FakeRecognition;
  sendMessageMock.mockReset().mockResolvedValue(undefined);
  useChatStore.setState({
    sendMessage: sendMessageMock,
    composerText: '',
    messages: [],
    isLoading: false,
    error: null,
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete (window as unknown as Record<string, unknown>).SpeechRecognition;
});

describe('voice silence auto-send', () => {
  it('exports the configured 2s silence window', () => {
    expect(SILENCE_AUTO_SEND_MS).toBe(2000);
  });

  it('speaking then 2000ms of silence stops recognition and auto-submits', () => {
    render(<ChatInput />);
    const rec = startListening();

    act(() => rec.emit('hello voice'));
    expect(useChatStore.getState().composerText).toBe('hello voice');
    expect(sendMessageMock).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(SILENCE_AUTO_SEND_MS);
    });

    expect(rec.stop).toHaveBeenCalledTimes(1);
    expect(sendMessageMock).toHaveBeenCalledTimes(1);
    expect(sendMessageMock).toHaveBeenCalledWith('hello voice');
    // Input reset, exactly like pressing Enter.
    expect(useChatStore.getState().composerText).toBe('');
  });

  it('continued speech before 2000ms resets the timer (no mid-sentence send)', () => {
    render(<ChatInput />);
    const rec = startListening();

    act(() => rec.emit('hello'));
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(sendMessageMock).not.toHaveBeenCalled();

    // More speech just before the deadline re-arms the window. (A final
    // result carries the completed utterance, replacing its interim.)
    act(() => rec.emit('hello voice world', true));
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(sendMessageMock).not.toHaveBeenCalled();
    expect(rec.stop).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(rec.stop).toHaveBeenCalledTimes(1);
    expect(sendMessageMock).toHaveBeenCalledTimes(1);
    expect(sendMessageMock).toHaveBeenCalledWith('hello voice world');
  });

  it('empty session (no onresult) does not auto-submit empty text', () => {
    render(<ChatInput />);
    const rec = startListening();

    act(() => {
      vi.advanceTimersByTime(10_000);
    });

    expect(rec.stop).not.toHaveBeenCalled();
    expect(sendMessageMock).not.toHaveBeenCalled();
    expect(useChatStore.getState().composerText).toBe('');
  });

  it('manual mic stop cancels auto-send and keeps the draft text', () => {
    render(<ChatInput />);
    const rec = startListening();

    act(() => rec.emit('draft words here', true));
    expect(useChatStore.getState().composerText).toContain('draft words here');

    // Manual stop while listening.
    fireEvent.click(screen.getByRole('button', { name: /Stop voice input/i }));
    expect(rec.stop).toHaveBeenCalledTimes(1);

    act(() => {
      vi.advanceTimersByTime(5_000);
    });

    expect(sendMessageMock).not.toHaveBeenCalled();
    expect(useChatStore.getState().composerText).toContain('draft words here');
  });

  it('whitespace-only results do not arm the auto-send timer', () => {
    render(<ChatInput />);
    const rec = startListening();

    act(() => rec.emit('   '));
    act(() => {
      vi.advanceTimersByTime(5_000);
    });

    expect(rec.stop).not.toHaveBeenCalled();
    expect(sendMessageMock).not.toHaveBeenCalled();
  });
});
