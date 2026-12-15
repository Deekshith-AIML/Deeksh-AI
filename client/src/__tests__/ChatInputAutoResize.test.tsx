/**
 * client/src/__tests__/ChatInputAutoResize.test.tsx
 * --------------------------------------------------
 * ChatGPT/Gemini-style composer auto-expansion:
 *   - starts at single-line height
 *   - grows with multi-line content, caps at 200px with overflowY auto
 *   - shrinks/reset to one line on delete and after submit
 *   - Enter submits, Shift+Enter does not, IME-composing Enter does not
 *
 * jsdom has no layout, so scrollHeight is mocked as lines × 24px on the
 * textarea prototype (restored afterwards).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';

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

import ChatInput from '@/components/chat/ChatInput';
import { useChatStore } from '@/store/useChatStore';

const LINE_PX = 24;
const originalScrollHeight = Object.getOwnPropertyDescriptor(
  HTMLTextAreaElement.prototype,
  'scrollHeight',
);

const sendMessageMock = vi.fn();

function mockScrollHeight() {
  Object.defineProperty(HTMLTextAreaElement.prototype, 'scrollHeight', {
    configurable: true,
    get(this: HTMLTextAreaElement) {
      return Math.max(LINE_PX, this.value.split('\n').length * LINE_PX);
    },
  });
}

function getComposer(): HTMLTextAreaElement {
  return screen.getByLabelText(/Chat message/i) as unknown as HTMLTextAreaElement;
}

beforeEach(() => {
  mockScrollHeight();
  sendMessageMock.mockReset().mockResolvedValue(undefined);
  apiMock.get.mockReset().mockResolvedValue({ data: { reminders: [], tasks: [], threads: [] } });
  apiMock.post.mockReset().mockResolvedValue({ data: { reply: 'ok', model: 'test' } });
  useChatStore.setState({
    sendMessage: sendMessageMock,
    composerText: '',
    messages: [],
    isLoading: false,
    error: null,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  if (originalScrollHeight) {
    Object.defineProperty(HTMLTextAreaElement.prototype, 'scrollHeight', originalScrollHeight);
  } else {
    delete (HTMLTextAreaElement.prototype as unknown as Record<string, unknown>).scrollHeight;
  }
});

describe('composer auto-resize textarea', () => {
  it('renders a rows=1 resize-none textarea at single-line height', () => {
    render(<ChatInput />);
    const el = getComposer();
    expect(el.tagName).toBe('TEXTAREA');
    expect(el.rows).toBe(1);
    expect(el.className).toContain('resize-none');
    expect(el.style.height).toBe(`${LINE_PX}px`);
    expect(el.style.overflowY).toBe('hidden');
  });

  it('expands as lines are added', () => {
    render(<ChatInput />);
    const el = getComposer();
    fireEvent.change(el, { target: { value: 'one\ntwo\nthree' } });
    expect(el.style.height).toBe(`${LINE_PX * 3}px`);
    expect(el.style.overflowY).toBe('hidden');
  });

  it('caps at 200px with overflowY auto for very long input, then shrinks back', () => {
    render(<ChatInput />);
    const el = getComposer();
    const long = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join('\n');
    fireEvent.change(el, { target: { value: long } });
    expect(el.style.height).toBe('200px');
    expect(el.style.overflowY).toBe('auto');

    fireEvent.change(el, { target: { value: 'one\ntwo' } });
    expect(el.style.height).toBe(`${LINE_PX * 2}px`);
    expect(el.style.overflowY).toBe('hidden');
  });

  it('Enter submits and resets to single-line height', async () => {
    render(<ChatInput />);
    const el = getComposer();
    fireEvent.change(el, { target: { value: 'hello there' } });

    fireEvent.keyDown(el, { key: 'Enter' });

    await waitFor(() => expect(sendMessageMock).toHaveBeenCalledTimes(1));
    expect(sendMessageMock).toHaveBeenCalledWith('hello there');
    await waitFor(() => expect(el.style.height).toBe(`${LINE_PX}px`));
    expect(useChatStore.getState().composerText).toBe('');
  });

  it('Shift+Enter does not submit', () => {
    render(<ChatInput />);
    const el = getComposer();
    fireEvent.change(el, { target: { value: 'hello there' } });

    fireEvent.keyDown(el, { key: 'Enter', shiftKey: true });

    expect(sendMessageMock).not.toHaveBeenCalled();
    expect(useChatStore.getState().composerText).toBe('hello there');
  });

  it('Enter during IME composition does not submit', () => {
    render(<ChatInput />);
    const el = getComposer();
    fireEvent.change(el, { target: { value: 'hello there' } });

    const evt = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    Object.defineProperty(evt, 'isComposing', { value: true });
    act(() => {
      el.dispatchEvent(evt);
    });

    expect(sendMessageMock).not.toHaveBeenCalled();
  });
});
