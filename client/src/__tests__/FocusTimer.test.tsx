/**
 * client/src/__tests__/FocusTimer.test.tsx
 * ----------------------------------------
 * Pass 3 Pomodoro tests:
 *   - clicking "Focus" on a todo task auto-moves it to in_progress and
 *     starts the 25:00 banner countdown
 *   - countdown ticks 25:00 → 24:59 …; Pause/Resume/Reset behave
 *   - at 00:00 a Web-Audio chime is attempted (stubbed AudioContext) and
 *     "Mark Completed" appears; clicking it marks the task done and
 *     clears the banner
 *   - Stop (×) clears the session without completing the task;
 *     focusing an in_progress task does NOT re-PUT in_progress
 *
 * `@/lib/api` is mocked; real stores/components run under fake timers.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor, within } from '@testing-library/react';

const { apiMock } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

vi.mock('@/lib/api', () => ({ default: apiMock }));

import KanbanBoard from '@/components/tasks/KanbanBoard';
import FocusTimerBanner from '@/components/FocusTimerBanner';
import { useTaskStore } from '@/store/useTaskStore';
import { useReminderStore } from '@/store/useReminderStore';
import { useFocusStore } from '@/store/useFocusStore';
import type { Task } from '@/types';

// ---------------------------------------------------------------------------
// Fakes & helpers
// ---------------------------------------------------------------------------

interface FakeOscillator {
  type: string;
  frequency: { value: number };
  connect: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
}

class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  currentTime = 0;
  destination = {};
  oscillators: FakeOscillator[] = [];

  constructor() {
    FakeAudioContext.instances.push(this);
  }

  createOscillator(): FakeOscillator {
    const osc: FakeOscillator = {
      type: '',
      frequency: { value: 0 },
      connect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    };
    this.oscillators.push(osc);
    return osc;
  }

  createGain() {
    return {
      gain: {
        setValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
    };
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}

function makeTask(over: Partial<Task> & { id: string; title: string }): Task {
  return {
    user_id: 'user-1',
    status: 'todo',
    priority: 'medium',
    due_date: null,
    created_at: '2026-12-13T00:00:00.000Z',
    ...over,
  } as Task;
}

const TODO_TASK = makeTask({ id: 't1', title: 'Write report' });
const ACTIVE_TASK = makeTask({ id: 't2', title: 'Ship feature', status: 'in_progress' });

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
  await flush();
}

function resetAll(): void {
  apiMock.get.mockReset();
  apiMock.post.mockReset();
  apiMock.put.mockReset();
  apiMock.delete.mockReset();
  useFocusStore.getState().stop();
  useTaskStore.setState({
    tasks: [TODO_TASK, ACTIVE_TASK],
    isLoading: false,
    error: null,
    refreshTrigger: 0,
    boardFilter: 'all',
  });
  useReminderStore.setState({ reminders: [], isLoading: false, error: null });
  // Dynamic GET: poll/refetch returns the CURRENT store tasks so optimistic
  // moves are never clobbered by a background poll in these tests.
  apiMock.get.mockImplementation((url: string) =>
    url.startsWith('/tasks')
      ? Promise.resolve({ data: { tasks: useTaskStore.getState().tasks } })
      : Promise.resolve({ data: { reminders: [] } }),
  );
  apiMock.put.mockImplementation((url: string, body: Partial<Task>) => {
    const id = String(url).split('/').pop();
    const current = useTaskStore.getState().tasks.find((t) => t.id === id);
    const merged = { ...(current ?? TODO_TASK), ...body, id };
    return Promise.resolve({ data: { task: merged } });
  });
  FakeAudioContext.instances = [];
}

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------

describe('Focus timer (Pass 3)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('AudioContext', FakeAudioContext);
    resetAll();
  });

  afterEach(() => {
    useFocusStore.getState().stop();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function renderBoard() {
    return render(
      <>
        <FocusTimerBanner />
        <KanbanBoard />
      </>,
    );
  }

  /** The focus banner region (titles also appear on cards — scope to it). */
  function banner(): HTMLElement {
    return screen.getByRole('region', { name: 'Focus timer' });
  }

  it('Focus on a todo task auto-moves it to in_progress and starts the 25:00 countdown', async () => {
    renderBoard();
    await flush();

    fireEvent.click(screen.getByRole('button', { name: 'Focus on task "Write report"' }));

    // Auto-move fired (optimistic)… banner shows title + 25:00.
    expect(apiMock.put).toHaveBeenCalledWith('/tasks/t1', { status: 'in_progress' });
    expect(useTaskStore.getState().tasks.find((t) => t.id === 't1')!.status).toBe('in_progress');
    expect(within(banner()).getByText('Write report')).toBeInTheDocument();
    expect(screen.getByText('25:00')).toBeInTheDocument();

    // Countdown ticks.
    await advance(1000);
    expect(screen.getByText('24:59')).toBeInTheDocument();
    await advance(59_000);
    expect(screen.getByText('24:00')).toBeInTheDocument();
  });

  it('Pause freezes the countdown, Resume continues, Reset restarts at 25:00', async () => {
    renderBoard();
    await flush();

    fireEvent.click(screen.getByRole('button', { name: 'Focus on task "Write report"' }));
    await advance(2000);
    expect(screen.getByText('24:58')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Pause/ }));
    await advance(10_000);
    expect(screen.getByText('24:58')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Resume/ }));
    await advance(1000);
    expect(screen.getByText('24:57')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Reset/ }));
    expect(screen.getByText('25:00')).toBeInTheDocument();
  });

  it('at 00:00 plays the chime, shows Mark Completed, and marking completes the task', async () => {
    renderBoard();
    await flush();

    fireEvent.click(screen.getByRole('button', { name: 'Focus on task "Write report"' }));
    expect(screen.getByText('25:00')).toBeInTheDocument();

    // Run the full pomodoro down.
    await advance(25 * 60 * 1000);

    expect(screen.getByText('00:00')).toBeInTheDocument();
    expect(screen.getByText(/Time's up/)).toBeInTheDocument();

    // Chime attempted via Web Audio.
    expect(FakeAudioContext.instances.length).toBeGreaterThanOrEqual(1);
    const ctx = FakeAudioContext.instances[0]!;
    expect(ctx.oscillators.length).toBeGreaterThanOrEqual(1);
    expect(ctx.oscillators[0]!.start).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /Mark Completed/ }));
    await flush();

    expect(apiMock.put).toHaveBeenCalledWith('/tasks/t1', { status: 'done' });
    expect(useTaskStore.getState().tasks.find((t) => t.id === 't1')!.status).toBe('done');
    // Banner cleared after completion.
    expect(screen.queryByText('Mark Completed')).not.toBeInTheDocument();
    expect(useFocusStore.getState().taskId).toBeNull();
  });

  it('Stop (×) clears the session without completing the task', async () => {
    renderBoard();
    await flush();

    fireEvent.click(screen.getByRole('button', { name: 'Focus on task "Write report"' }));
    expect(screen.getByText('25:00')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Stop focus timer' }));

    expect(useFocusStore.getState().taskId).toBeNull();
    expect(screen.queryByText('25:00')).not.toBeInTheDocument();
    expect(apiMock.put).not.toHaveBeenCalledWith('/tasks/t1', { status: 'done' });
  });

  it('focusing an in_progress task does not re-PUT in_progress', async () => {
    renderBoard();
    await flush();

    fireEvent.click(screen.getByRole('button', { name: 'Focus on task "Ship feature"' }));

    expect(within(banner()).getByText('Ship feature')).toBeInTheDocument();
    expect(screen.getByText('25:00')).toBeInTheDocument();
    expect(apiMock.put).not.toHaveBeenCalled();
  });
});
