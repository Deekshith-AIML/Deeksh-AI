/**
 * client/src/__tests__/KanbanSync.test.tsx
 * ----------------------------------------
 * Pass 1 reactive-sync tests:
 *   1. `refreshTasks()` trigger → mounted KanbanBoard re-fetches and
 *      shows the new task (no remount / page reload).
 *   2. Chat→board relay: a completed `POST /chat` turn (api.post) leads
 *      to a board re-fetch (api.get '/tasks') and the chat-created task
 *      appears in the right column.
 *   3. Optimistic status move: the card moves columns BEFORE the PUT
 *      resolves; a rejected PUT rolls the card back and shows the error.
 *   4. Visibility-aware 10s polling: fetches while visible, skips while
 *      hidden, catches up on becoming visible, stops after unmount.
 *   5. Chat stage progression: analyzing → tools (timer) → finalizing
 *      (reply in, refresh pending) → cleared.
 *
 * `@/lib/api` is mocked; the real Zustand stores + components run.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  render,
  screen,
  within,
  fireEvent,
  waitFor,
  act,
} from '@testing-library/react';

const { apiMock, callOrder } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  callOrder: [] as string[],
}));

vi.mock('@/lib/api', () => ({ default: apiMock }));

import KanbanBoard from '@/components/tasks/KanbanBoard';
import ChatContainer from '@/components/chat/ChatContainer';
import { useTaskStore } from '@/store/useTaskStore';
import { useReminderStore } from '@/store/useReminderStore';
import { useChatStore } from '@/store/useChatStore';
import type { Task } from '@/types';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeTask(id: string, title: string, status: Task['status'] = 'todo'): Task {
  return {
    id,
    user_id: 'user-1',
    title,
    status,
    priority: 'medium',
    due_date: null,
    created_at: '2026-12-13T00:00:00.000Z',
  };
}

function column(title: string): HTMLElement {
  const heading = screen.getByText(title);
  const section = heading.closest('section');
  if (!section) throw new Error(`No section for column "${title}"`);
  return section as HTMLElement;
}

function tasksGetCount(): number {
  return apiMock.get.mock.calls.filter((c) => String(c[0]).startsWith('/tasks')).length;
}

function setVisibility(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state,
  });
}

/**
 * Route api.get by URL and record call order for relay assertions.
 * `tasksImpl` receives the 1-based count of '/tasks' calls so tests can
 * return different payloads on the mount fetch vs the refresh fetch.
 */
function installGetRouter(
  tasksImpl: (callNumber: number) => Promise<{ data: { tasks: Task[] } }>,
  remindersImpl: () => Promise<{ data: { reminders: unknown[] } }> = () =>
    Promise.resolve({ data: { reminders: [] } }),
): void {
  apiMock.get.mockImplementation((url: string) => {
    callOrder.push(`get:${url}`);
    if (url.startsWith('/tasks')) {
      return tasksImpl(tasksGetCount());
    }
    if (url.startsWith('/reminders')) {
      return remindersImpl();
    }
    return Promise.resolve({ data: {} });
  });
}

function resetStores(): void {
  apiMock.get.mockReset();
  apiMock.post.mockReset();
  apiMock.put.mockReset();
  apiMock.delete.mockReset();
  callOrder.length = 0;
  useTaskStore.setState({ tasks: [], isLoading: false, error: null, refreshTrigger: 0 });
  useReminderStore.setState({ reminders: [], isLoading: false, error: null });
  useChatStore.setState({ messages: [], isLoading: false, chatStage: null, error: null });
}

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------

describe('KanbanBoard — refreshTrigger sync (Pass 1)', () => {
  beforeEach(resetStores);

  it('re-fetches and shows new tasks when refreshTasks() bumps the trigger', async () => {
    const first = makeTask('t1', 'First task');
    const second = makeTask('t2', 'Created by chat');
    installGetRouter((n) =>
      Promise.resolve({ data: { tasks: n === 1 ? [first] : [second, first] } }),
    );

    render(<KanbanBoard />);
    expect(await screen.findByText('First task')).toBeInTheDocument();
    expect(tasksGetCount()).toBe(1);

    // Simulate a completed chat turn signalling the board.
    act(() => {
      useTaskStore.getState().refreshTasks();
    });

    expect(await screen.findByText('Created by chat')).toBeInTheDocument();
    expect(tasksGetCount()).toBe(2);
    expect(within(column('To Do')).getByText('Created by chat')).toBeInTheDocument();
  });

  it('relays a completed POST /chat turn into a board refresh (new task appears)', async () => {
    const initial = makeTask('t1', 'Initial');
    const fromChat = makeTask('t9', 'Via chat tool');
    installGetRouter((n) =>
      Promise.resolve({ data: { tasks: n === 1 ? [initial] : [fromChat, initial] } }),
    );
    apiMock.post.mockImplementation((url: string) => {
      callOrder.push(`post:${url}`);
      return Promise.resolve({
        data: { reply: 'Created it.', model: 'test', tasks_changed: true },
      });
    });

    render(
      <>
        <ChatContainer />
        <KanbanBoard />
      </>,
    );
    expect(await screen.findByText('Initial')).toBeInTheDocument();

    await act(async () => {
      await useChatStore.getState().sendMessage('create a task called Via chat tool');
    });

    // The chat-created task shows up in To Do without a remount/reload…
    expect(await screen.findByText('Via chat tool')).toBeInTheDocument();
    expect(within(column('To Do')).getByText('Via chat tool')).toBeInTheDocument();
    // …and the refresh GET happened strictly AFTER the chat POST.
    const postIdx = callOrder.indexOf('post:/chat');
    const lastGetIdx = callOrder.lastIndexOf('get:/tasks');
    expect(postIdx).toBeGreaterThanOrEqual(0);
    expect(lastGetIdx).toBeGreaterThan(postIdx);
    expect(tasksGetCount()).toBeGreaterThanOrEqual(2);
  });
});

describe('KanbanBoard — optimistic status moves (Pass 1)', () => {
  beforeEach(() => {
    resetStores();
    installGetRouter(() =>
      Promise.resolve({ data: { tasks: [makeTask('t1', 'Draft plan', 'todo')] } }),
    );
  });

  it('moves the card immediately, before the PUT resolves', async () => {
    let resolvePut!: (v: { data: { task: Task } }) => void;
    apiMock.put.mockReturnValue(
      new Promise<{ data: { task: Task } }>((resolve) => {
        resolvePut = resolve;
      }),
    );

    render(<KanbanBoard />);
    const moveBtn = await screen.findByRole('button', {
      name: 'Move task "Draft plan" to in_progress',
    });

    fireEvent.click(moveBtn);

    // Optimistic: already in In Progress while the PUT is still pending.
    await waitFor(() =>
      expect(within(column('In Progress')).getByText('Draft plan')).toBeInTheDocument(),
    );
    expect(within(column('To Do')).queryByText('Draft plan')).not.toBeInTheDocument();
    expect(apiMock.put).toHaveBeenCalledWith('/tasks/t1', { status: 'in_progress' });

    // Server confirms → card stays put (reconciled with canonical row).
    await act(async () => {
      resolvePut({ data: { task: makeTask('t1', 'Draft plan', 'in_progress') } });
    });
    expect(within(column('In Progress')).getByText('Draft plan')).toBeInTheDocument();
  });

  it('rolls the card back and shows the error when the PUT fails', async () => {
    apiMock.put.mockRejectedValue(new Error('Failed to save'));

    render(<KanbanBoard />);
    const moveBtn = await screen.findByRole('button', {
      name: 'Move task "Draft plan" to in_progress',
    });
    fireEvent.click(moveBtn);

    // Briefly optimistic, then rolled back to To Do with an error banner.
    await waitFor(() =>
      expect(within(column('To Do')).getByText('Draft plan')).toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('Failed to save'),
    );
    expect(within(column('In Progress')).queryByText('Draft plan')).not.toBeInTheDocument();
  });
});

describe('KanbanBoard — visibility-aware polling (Pass 1)', () => {
  beforeEach(() => {
    resetStores();
    vi.useFakeTimers();
    setVisibility('visible');
    installGetRouter(() => Promise.resolve({ data: { tasks: [makeTask('t1', 'Poll me')] } }));
  });

  afterEach(() => {
    vi.useRealTimers();
    setVisibility('visible');
  });

  async function flushMicrotasks(): Promise<void> {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  it('polls every 10s while visible, skips while hidden, catches up on visible, stops on unmount', async () => {
    const { unmount } = render(<KanbanBoard />);
    await flushMicrotasks();
    expect(screen.getByText('Poll me')).toBeInTheDocument();
    expect(tasksGetCount()).toBe(1); // mount fetch

    // +10s while visible → one more fetch.
    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });
    await flushMicrotasks();
    expect(tasksGetCount()).toBe(2);

    // Hidden tab → the 10s tick is skipped entirely.
    setVisibility('hidden');
    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });
    await flushMicrotasks();
    expect(tasksGetCount()).toBe(2);

    // Back to visible → immediate catch-up fetch (no waiting for the tick).
    setVisibility('visible');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await flushMicrotasks();
    expect(tasksGetCount()).toBe(3);

    // Unmounted → interval + listener gone; no further fetches.
    unmount();
    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });
    await flushMicrotasks();
    expect(tasksGetCount()).toBe(3);
  });
});

describe('ChatContainer — live stage progression (Pass 1)', () => {
  beforeEach(() => {
    resetStores();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('progresses analyzing → tools → finalizing → cleared across a chat turn', async () => {
    installGetRouter(() => Promise.resolve({ data: { tasks: [] } }));

    let resolvePost!: (v: { data: Record<string, unknown> }) => void;
    apiMock.post.mockReturnValue(
      new Promise<{ data: Record<string, unknown> }>((resolve) => {
        resolvePost = resolve;
      }),
    );
    // Hold the reminders refresh pending so 'finalizing' is observable.
    let resolveReminders!: (v: { data: { reminders: unknown[] } }) => void;
    apiMock.get.mockImplementation((url: string) => {
      if (url.startsWith('/reminders')) {
        return new Promise<{ data: { reminders: unknown[] } }>((resolve) => {
          resolveReminders = resolve;
        });
      }
      return Promise.resolve({ data: { tasks: [] } });
    });

    render(<ChatContainer />);

    let sendPromise!: Promise<void>;
    act(() => {
      sendPromise = useChatStore.getState().sendMessage('do something');
    });

    // Stage 1: analyzing (immediately after send).
    expect(screen.getByText('Analyzing request…')).toBeInTheDocument();
    expect(useChatStore.getState().chatStage).toBe('analyzing');

    // Stage 2: tools (after the 1.5s analyzing window).
    await act(async () => {
      vi.advanceTimersByTime(1500);
    });
    expect(screen.getByText('Running tools…')).toBeInTheDocument();
    expect(useChatStore.getState().chatStage).toBe('tools');

    // Stage 3: finalizing (reply in; board signalled; reminders pending).
    await act(async () => {
      resolvePost({ data: { reply: 'All done.', model: 'test' } });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(useChatStore.getState().chatStage).toBe('finalizing');
    expect(screen.getByText('Finalizing…')).toBeInTheDocument();
    expect(screen.getByText('All done.')).toBeInTheDocument();

    // Reminders settle → stage cleared, badge gone.
    await act(async () => {
      resolveReminders({ data: { reminders: [] } });
    });
    await sendPromise;
    expect(useChatStore.getState().chatStage).toBeNull();
    expect(screen.queryByText('Finalizing…')).not.toBeInTheDocument();
  });
});
