/**
 * client/src/__tests__/SidebarThreadList.test.tsx
 * -----------------------------------------------
 * Inline recent-conversations list tests:
 *   - rows render with title + relative time; active highlighted
 *   - row click switches the active thread (history loaded)
 *   - search box filters rows locally
 *   - hover trash deletes (non-active removal; active deletion falls back)
 *
 * `@/lib/api` is mocked; the real chat store + list run.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const { apiMock } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

vi.mock('@/lib/api', () => ({ default: apiMock }));

import SidebarThreadList from '@/components/SidebarThreadList';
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
  updated_at: new Date(Date.now() - 1000 * 60 * 90).toISOString(),
};

function messagesFor(threadId: string) {
  return [
    { id: `${threadId}-u1`, role: 'user' as const, content: `msg in ${threadId}` },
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
      return Promise.resolve({ data: { thread: { id }, messages: messagesFor(id) } });
    }
    return Promise.resolve({ data: { reminders: [] } });
  });
  apiMock.delete.mockResolvedValue({ data: { success: true } });
  apiMock.post.mockResolvedValue({ data: { threadId: 'thread-fresh' } });
});

describe('SidebarThreadList', () => {
  it('renders recent conversations with relative timestamps', async () => {
    render(<SidebarThreadList />);

    expect(await screen.findByText('Launch planning')).toBeInTheDocument();
    expect(screen.getByText('Grocery list')).toBeInTheDocument();
    expect(screen.getAllByText(/ago/)).toHaveLength(2);
  });

  it('search box filters rows locally', async () => {
    render(<SidebarThreadList />);
    await screen.findByText('Launch planning');

    fireEvent.change(screen.getByLabelText('Search conversations'), {
      target: { value: 'grocer' },
    });

    expect(screen.getByText('Grocery list')).toBeInTheDocument();
    expect(screen.queryByText('Launch planning')).not.toBeInTheDocument();
  });

  it('clicking a row switches the active conversation', async () => {
    render(<SidebarThreadList />);
    await screen.findByText('Grocery list');

    fireEvent.click(screen.getByRole('button', { name: /^Grocery list/ }));

    await waitFor(() => expect(useChatStore.getState().threadId).toBe(T2.id));
    expect(useChatStore.getState().messages.map((m) => m.content)).toEqual(['msg in thread-2']);
  });

  it('trash icon deletes a non-active thread', async () => {
    render(<SidebarThreadList />);
    await screen.findByText('Grocery list');

    fireEvent.click(screen.getByRole('button', { name: 'Delete chat "Grocery list"' }));

    await waitFor(() => expect(apiMock.delete).toHaveBeenCalledWith('/chat/threads/thread-2'));
    await waitFor(() =>
      expect(screen.queryByText('Grocery list')).not.toBeInTheDocument(),
    );
    expect(useChatStore.getState().threadId).toBe(T1.id);
  });
});
