/**
 * client/src/__tests__/ThreadSwitcher.test.tsx
 * --------------------------------------------
 * Past-conversations switcher tests:
 *   - "History" button opens the popover and loads threads
 *   - clicking a thread switches the active conversation (history fetched)
 *   - deleting a non-active thread removes it from the list
 *   - deleting the ACTIVE thread falls back to the next thread
 *
 * `@/lib/api` is mocked; the real chat store + switcher run.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const { apiMock } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

vi.mock('@/lib/api', () => ({ default: apiMock }));

import ThreadSwitcher from '@/components/chat/ThreadSwitcher';
import { useChatStore } from '@/store/useChatStore';
import type { ChatThreadSummary } from '@/types';

const T1: ChatThreadSummary = {
  id: 'thread-1',
  title: 'Launch planning',
  created_at: '2026-12-13T00:00:00.000Z',
  updated_at: new Date(Date.now() - 1000 * 60 * 5).toISOString(),
};
const T2: ChatThreadSummary = {
  id: 'thread-2',
  title: 'Grocery list',
  created_at: '2026-12-13T00:00:00.000Z',
  updated_at: new Date(Date.now() - 1000 * 60 * 60 * 2).toISOString(),
};

function messagesFor(threadId: string) {
  return [
    { id: `${threadId}-u1`, role: 'user' as const, content: `msg in ${threadId}` },
    { id: `${threadId}-a1`, role: 'assistant' as const, content: `reply in ${threadId}` },
  ];
}

beforeEach(() => {
  apiMock.get.mockReset();
  apiMock.post.mockReset();
  apiMock.put.mockReset();
  apiMock.delete.mockReset();
  window.localStorage.clear();
  useChatStore.setState({
    messages: [],
    isLoading: false,
    chatStage: null,
    activeMedia: null,
    openedUrl: null,
    threads: [T1, T2],
    composerText: '',
    paletteOpen: false,
    threadId: T1.id,
    error: null,
  });
  apiMock.get.mockImplementation((url: string) => {
    if (url.startsWith('/chat/threads')) {
      return Promise.resolve({ data: { threads: [T1, T2] } });
    }
    if (url.startsWith('/chat/history')) {
      const id = new URLSearchParams(url.split('?')[1] ?? '').get('threadId') ?? T1.id;
      return Promise.resolve({
        data: { thread: { id }, messages: messagesFor(id) },
      });
    }
    return Promise.resolve({ data: { reminders: [] } });
  });
  apiMock.delete.mockResolvedValue({ data: { success: true } });
  apiMock.post.mockResolvedValue({ data: { threadId: 'thread-fresh' } });
});

describe('ThreadSwitcher', () => {
  it('opens the popover listing threads with titles and relative times', async () => {
    render(<ThreadSwitcher />);

    fireEvent.click(screen.getByRole('button', { name: /History/ }));

    expect(await screen.findByText('Launch planning')).toBeInTheDocument();
    expect(screen.getByText('Grocery list')).toBeInTheDocument();
    // Relative timestamps rendered (date-fns formatDistanceToNow).
    expect(screen.getAllByText(/ago/)).toHaveLength(2);
  });

  it('switches the active conversation on row click', async () => {
    render(<ThreadSwitcher />);
    fireEvent.click(screen.getByRole('button', { name: /History/ }));

    fireEvent.click(screen.getByRole('menuitem', { name: /Grocery list/ }));

    await waitFor(() => expect(useChatStore.getState().threadId).toBe(T2.id));
    expect(useChatStore.getState().messages.map((m) => m.content)).toEqual([
      'msg in thread-2',
      'reply in thread-2',
    ]);
    expect(window.localStorage.getItem('activeThreadId')).toBe(T2.id);
  });

  it('deletes a non-active thread and removes it from the list', async () => {
    render(<ThreadSwitcher />);
    fireEvent.click(screen.getByRole('button', { name: /History/ }));
    await screen.findByText('Grocery list');

    fireEvent.click(screen.getByRole('button', { name: 'Delete chat "Grocery list"' }));

    await waitFor(() =>
      expect(apiMock.delete).toHaveBeenCalledWith('/chat/threads/thread-2'),
    );
    await waitFor(() =>
      expect(screen.queryByText('Grocery list')).not.toBeInTheDocument(),
    );
    // Active thread untouched.
    expect(useChatStore.getState().threadId).toBe(T1.id);
  });

  it('deleting the ACTIVE thread switches to the next thread', async () => {
    render(<ThreadSwitcher />);
    fireEvent.click(screen.getByRole('button', { name: /History/ }));
    await screen.findByText('Launch planning');

    fireEvent.click(screen.getByRole('button', { name: 'Delete chat "Launch planning"' }));

    await waitFor(() => expect(useChatStore.getState().threadId).toBe(T2.id));
    expect(useChatStore.getState().messages.map((m) => m.content)).toEqual([
      'msg in thread-2',
      'reply in thread-2',
    ]);
  });
});
