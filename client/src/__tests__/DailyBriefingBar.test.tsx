/**
 * client/src/__tests__/DailyBriefingBar.test.tsx
 * ----------------------------------------------
 * Pass 3 briefing strip tests:
 *   - live metric counts computed locally from the task + reminder
 *     stores (Overdue incl. reminder-linked, Due Today, High Priority
 *     open, Completed)
 *   - chip clicks drive the shared boardFilter (Overdue / High
 *     Priority / reset-to-All on second click) and the mounted
 *     KanbanBoard reflects the filter immediately
 *
 * `@/lib/api` is mocked; stores are seeded directly.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';

const { apiMock } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

vi.mock('@/lib/api', () => ({ default: apiMock }));

import DailyBriefingBar from '@/components/DailyBriefingBar';
import KanbanBoard from '@/components/tasks/KanbanBoard';
import { useTaskStore } from '@/store/useTaskStore';
import { useReminderStore } from '@/store/useReminderStore';
import type { Reminder, Task } from '@/types';

// ---------------------------------------------------------------------------
// Seeds (relative to "now" so expectations are calendar-proof)
// ---------------------------------------------------------------------------

const DAY_MS = 24 * 60 * 60 * 1000;
const now = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();

function makeTask(over: Partial<Task> & { id: string; title: string }): Task {
  return {
    user_id: 'user-1',
    status: 'todo',
    priority: 'medium',
    due_date: null,
    created_at: iso(now),
    ...over,
  } as Task;
}

const overdueTask = makeTask({
  id: 't-overdue',
  title: 'Overdue report',
  due_date: iso(now - DAY_MS),
});
const overdueViaReminder = makeTask({
  id: 't-overdue-rem',
  title: 'Reminder overdue',
  due_date: iso(now + DAY_MS),
});
const todayEndOfDay = new Date();
todayEndOfDay.setHours(23, 59, 59, 999);
const todayTask = makeTask({
  id: 't-today',
  title: 'Today task',
  due_date: todayEndOfDay.toISOString(),
});
const highTask = makeTask({
  id: 't-high',
  title: 'Urgent launch',
  due_date: iso(now + 7 * DAY_MS),
  priority: 'high',
});
const doneHigh = makeTask({
  id: 't-done',
  title: 'Finished thing',
  due_date: iso(now - DAY_MS),
  priority: 'high',
  status: 'done',
});
const futureTask = makeTask({
  id: 't-future',
  title: 'Future thing',
  due_date: iso(now + 7 * DAY_MS),
  status: 'in_progress',
  priority: 'low',
});

const ALL_TASKS: Task[] = [overdueTask, overdueViaReminder, todayTask, highTask, doneHigh, futureTask];

const REMINDERS: Reminder[] = [
  {
    id: 'r1',
    user_id: 'user-1',
    task_id: 't-overdue-rem',
    title: 'Reminder overdue',
    // 26h ago = yesterday: overdue via reminder, but NOT "due today".
    reminder_at: iso(now - 26 * 60 * 60 * 1000),
    status: 'pending',
    attempts: 0,
    max_attempts: 3,
    next_attempt_at: iso(now - 26 * 60 * 60 * 1000),
    last_attempt_at: null,
    sent_at: null,
    failed_at: null,
    failure_reason: null,
    claimed_at: null,
    idempotency_key: 'k1',
    created_at: iso(now),
    updated_at: iso(now),
  } as Reminder,
];

function seedStores(): void {
  useTaskStore.setState({
    tasks: ALL_TASKS,
    isLoading: false,
    error: null,
    refreshTrigger: 0,
    boardFilter: 'all',
  });
  useReminderStore.setState({ reminders: REMINDERS, isLoading: false, error: null });
  // KanbanBoard's mount fetch must return the same seeds.
  apiMock.get.mockImplementation((url: string) =>
    url.startsWith('/tasks')
      ? Promise.resolve({ data: { tasks: ALL_TASKS } })
      : Promise.resolve({ data: { reminders: REMINDERS } }),
  );
}

beforeEach(() => {
  apiMock.get.mockReset();
  apiMock.post.mockReset();
  apiMock.put.mockReset();
  apiMock.delete.mockReset();
  seedStores();
});

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------

describe('DailyBriefingBar — metric counts', () => {
  it('computes Overdue / Due Today / High Priority / Completed from local stores', () => {
    render(<DailyBriefingBar />);

    // Chips embed their counts (unique text → unambiguous assertions).
    expect(screen.getByRole('button', { name: 'Overdue (2)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Today (1)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'High Priority (1)' })).toBeInTheDocument();

    // Completed metric tile (chip-less): exact combined text.
    expect(
      screen.getByText((_content, el) => el?.textContent === 'Completed 1'),
    ).toBeInTheDocument();
  });

  it('counts a task overdue via its past pending reminder (not done, future due date)', () => {
    render(<DailyBriefingBar />);
    // overdueViaReminder: due tomorrow, but its pending reminder is 1h ago.
    expect(screen.getByRole('button', { name: 'Overdue (2)' })).toBeInTheDocument();
  });
});

describe('DailyBriefingBar — click-to-filter', () => {
  it('Overdue chip filters the board; clicking again resets to All', async () => {
    render(
      <>
        <DailyBriefingBar />
        <KanbanBoard />
      </>,
    );

    // All tasks visible initially.
    expect(await screen.findByText('Urgent launch')).toBeInTheDocument();
    expect(screen.getByText('Future thing')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Overdue (2)' }));
    expect(useTaskStore.getState().boardFilter).toBe('overdue');

    // Only the two overdue tasks remain visible.
    expect(screen.getByText('Overdue report')).toBeInTheDocument();
    expect(screen.getByText('Reminder overdue')).toBeInTheDocument();
    expect(screen.queryByText('Urgent launch')).not.toBeInTheDocument();
    expect(screen.queryByText('Today task')).not.toBeInTheDocument();

    // Second click on the active chip resets to All.
    fireEvent.click(screen.getByRole('button', { name: 'Overdue (2)' }));
    expect(useTaskStore.getState().boardFilter).toBe('all');
    expect(await screen.findByText('Urgent launch')).toBeInTheDocument();
  });

  it('High Priority chip shows only open high-priority tasks', async () => {
    render(
      <>
        <DailyBriefingBar />
        <KanbanBoard />
      </>,
    );
    expect(await screen.findByText('Urgent launch')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'High Priority (1)' }));
    expect(useTaskStore.getState().boardFilter).toBe('high');

    expect(screen.getByText('Urgent launch')).toBeInTheDocument();
    // Done high-priority task is NOT shown under the open-only filter.
    expect(screen.queryByText('Finished thing')).not.toBeInTheDocument();
    expect(screen.queryByText('Future thing')).not.toBeInTheDocument();
  });

  it('All chip clears any active filter', async () => {
    render(<DailyBriefingBar />);
    useTaskStore.setState({ boardFilter: 'today' });

    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    expect(useTaskStore.getState().boardFilter).toBe('all');
  });
});

describe('DailyBriefingBar — Export Digest', () => {
  it('downloads a Markdown digest of today\'s work on click', async () => {
    // Reseed with a task completed TODAY (updated_at = now) for the digest.
    useTaskStore.setState({
      tasks: [
        makeTask({ id: 'd1', title: 'Finished thing', status: 'done', updated_at: iso(now) }),
        makeTask({ id: 'd2', title: 'Overdue report', due_date: iso(now - DAY_MS) }),
        makeTask({ id: 'd3', title: 'Urgent launch', priority: 'high', due_date: iso(now + 7 * DAY_MS) }),
      ],
      boardFilter: 'all',
    });
    useReminderStore.setState({ reminders: [] });

    let capturedBlob: Blob | null = null;
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn((blob: Blob) => {
      capturedBlob = blob;
      return 'blob:fake-digest';
    }) as typeof URL.createObjectURL;
    URL.revokeObjectURL = vi.fn() as typeof URL.revokeObjectURL;
    const anchorClick = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);

    try {
      render(<DailyBriefingBar />);
      fireEvent.click(screen.getByRole('button', { name: /Export Digest/ }));

      expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
      expect(capturedBlob).not.toBeNull();
      const text = await (capturedBlob as unknown as Blob).text();
      expect(text).toContain('# DEEKSH AI — Daily Digest');
      expect(text).toContain('## Completed today (1)');
      expect(text).toContain('- [x] Finished thing');
      expect(text).toContain('Overdue report');
      expect(text).toContain('Urgent launch');
    } finally {
      URL.createObjectURL = originalCreate;
      URL.revokeObjectURL = originalRevoke;
      anchorClick.mockRestore();
    }
  });
});
