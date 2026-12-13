/**
 * client/src/__tests__/CommandPalette.test.tsx
 * --------------------------------------------
 * Ctrl/Cmd+K palette tests:
 *   - Ctrl+K (and Cmd+K) opens; Escape closes
 *   - filtering spans Quick Actions / Open Tasks / Recent Chats locally
 *   - ArrowDown moves selection; Enter executes (task → Focus session,
 *     thread → switch, /todo action → composer pre-fill)
 *
 * `@/lib/api` is mocked; real stores + palette run.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';

const { apiMock } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

vi.mock('@/lib/api', () => ({ default: apiMock }));

import CommandPalette from '@/components/CommandPalette';
import { useChatStore } from '@/store/useChatStore';
import { useTaskStore } from '@/store/useTaskStore';
import { useReminderStore } from '@/store/useReminderStore';
import { useFocusStore } from '@/store/useFocusStore';
import type { Task } from '@/types';

const TODO_TASK: Task = {
  id: 'task-1',
  user_id: 'user-1',
  title: 'Write report',
  status: 'todo',
  priority: 'medium',
  due_date: null,
  created_at: '2026-12-13T00:00:00.000Z',
};
const DONE_TASK: Task = {
  ...TODO_TASK,
  id: 'task-2',
  title: 'Finished thing',
  status: 'done',
};

function seedAll(): void {
  apiMock.get.mockReset();
  apiMock.post.mockReset();
  apiMock.put.mockReset();
  apiMock.delete.mockReset();
  window.localStorage.clear();

  useFocusStore.getState().stop();
  useChatStore.setState({
    messages: [],
    isLoading: false,
    chatStage: null,
    activeMedia: null,
    openedUrl: null,
    threads: [
      {
        id: 'thread-1',
        title: 'Launch planning',
        created_at: '2026-12-13T00:00:00.000Z',
        updated_at: '2026-12-13T01:00:00.000Z',
      },
    ],
    composerText: '',
    paletteOpen: false,
    threadId: null,
    error: null,
  });
  useTaskStore.setState({
    tasks: [TODO_TASK, DONE_TASK],
    isLoading: false,
    error: null,
    refreshTrigger: 0,
    boardFilter: 'all',
  });
  useReminderStore.setState({ reminders: [], isLoading: false, error: null });

  apiMock.get.mockImplementation((url: string) => {
    if (url.startsWith('/chat/threads')) {
      return Promise.resolve({
        data: {
          threads: [
            {
              id: 'thread-1',
              title: 'Launch planning',
              created_at: '2026-12-13T00:00:00.000Z',
              updated_at: '2026-12-13T01:00:00.000Z',
            },
          ],
        },
      });
    }
    if (url.startsWith('/chat/history')) {
      return Promise.resolve({
        data: {
          thread: { id: 'thread-1' },
          messages: [{ id: 'h1', role: 'user', content: 'launch msg' }],
        },
      });
    }
    return Promise.resolve({ data: { reminders: [] } });
  });
  apiMock.post.mockResolvedValue({ data: { threadId: 'thread-new' } });
  apiMock.put.mockImplementation((_url: string, body: Partial<Task>) =>
    Promise.resolve({ data: { task: { ...TODO_TASK, ...body } } }),
  );
}

function openPalette() {
  fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
}

describe('CommandPalette', () => {
  beforeEach(seedAll);

  afterEach(() => {
    useFocusStore.getState().stop();
  });

  it('opens with Ctrl+K and closes with Escape', () => {
    render(<CommandPalette />);
    expect(screen.queryByLabelText('Command search')).not.toBeInTheDocument();

    openPalette();
    expect(screen.getByLabelText('Command search')).toBeInTheDocument();
    expect(useChatStore.getState().paletteOpen).toBe(true);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByLabelText('Command search')).not.toBeInTheDocument();
    expect(useChatStore.getState().paletteOpen).toBe(false);
  });

  it('also opens with Cmd+K (metaKey)', () => {
    render(<CommandPalette />);
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    expect(screen.getByLabelText('Command search')).toBeInTheDocument();
  });

  it('filters tasks, threads, and actions locally (done tasks excluded)', () => {
    render(<CommandPalette />);
    openPalette();
    const input = screen.getByLabelText('Command search');

    // Tasks: only open ones match.
    fireEvent.change(input, { target: { value: 'report' } });
    expect(screen.getByText('Write report')).toBeInTheDocument();
    expect(screen.queryByText('Finished thing')).not.toBeInTheDocument();
    expect(screen.queryByText('Launch planning')).not.toBeInTheDocument();

    // Threads match by title.
    fireEvent.change(input, { target: { value: 'launch' } });
    expect(screen.getByText('Launch planning')).toBeInTheDocument();
    expect(screen.queryByText('Write report')).not.toBeInTheDocument();

    // Actions match by label/hint.
    fireEvent.change(input, { target: { value: '/todo' } });
    expect(screen.getByText('Create Task')).toBeInTheDocument();

    // No matches anywhere.
    fireEvent.change(input, { target: { value: 'zzz-no-match' } });
    expect(screen.getByText('No matching commands')).toBeInTheDocument();
  });

  it('Enter on a task starts a Focus session and closes the palette', async () => {
    render(<CommandPalette />);
    openPalette();
    const input = screen.getByLabelText('Command search');
    fireEvent.change(input, { target: { value: 'report' } });

    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });

    expect(useFocusStore.getState().taskId).toBe(TODO_TASK.id);
    expect(useChatStore.getState().paletteOpen).toBe(false);
  });

  it('Enter on a thread switches the active conversation', async () => {
    render(<CommandPalette />);
    openPalette();
    const input = screen.getByLabelText('Command search');
    fireEvent.change(input, { target: { value: 'launch' } });

    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });

    expect(useChatStore.getState().threadId).toBe('thread-1');
    expect(useChatStore.getState().messages.map((m) => m.content)).toEqual(['launch msg']);
  });

  it('ArrowDown moves selection and Enter executes the highlighted action', async () => {
    render(<CommandPalette />);
    openPalette();
    const input = screen.getByLabelText('Command search');

    // First item (New Chat) selected initially.
    expect(screen.getByRole('option', { name: /New Chat/ })).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(screen.getByRole('option', { name: /Create Task/ })).toHaveAttribute('aria-selected', 'true');

    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });

    // /todo quick action pre-fills the composer and closes.
    expect(useChatStore.getState().composerText).toBe('/todo ');
    expect(useChatStore.getState().paletteOpen).toBe(false);
  });
});
