/**
 * src/components/tasks/KanbanBoard.tsx
 * -----------------------------------
 * Three-column Kanban board (To Do → In Progress → Done).
 * - Fetches tasks from the backend on mount.
 * - Reactively re-fetches when `refreshTrigger` bumps (a completed chat
 *   turn — LLM tool or /todo /done slash command — signals via
 *   `useTaskStore.refreshTasks()`), so chat changes appear instantly.
 * - Background-polls every 10s while the tab is VISIBLE (skips hidden
 *   tabs; immediate refetch when the tab becomes visible again).
 * - Subscribes to the task store so it re-renders automatically on any
 *   change (including optimistic card moves with rollback on error).
 * - Responsive: 1 column on mobile, 3 columns on md+ screens.
 */

'use client';

import { useEffect, useMemo } from 'react';
import { AlertCircle, Loader2 } from 'lucide-react';
import { useTaskStore } from '@/store/useTaskStore';
import { useReminderStore } from '@/store/useReminderStore';
import { remindersByTask, matchesBoardFilter } from '@/lib/taskFilters';
import KanbanColumn from './KanbanColumn';
import type { Task, TaskStatus } from '@/types';

// ---------------------------------------------------------------------------
// Column configuration
// ---------------------------------------------------------------------------

interface ColumnConfig {
  status: TaskStatus;
  title: string;
  accentColor: string;
}

const COLUMNS: ColumnConfig[] = [
  { status: 'todo', title: 'To Do', accentColor: 'bg-slate-400' },
  { status: 'in_progress', title: 'In Progress', accentColor: 'bg-blue-500' },
  { status: 'done', title: 'Done', accentColor: 'bg-emerald-500' },
];

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function KanbanBoard() {
  // Individual selectors keep re-renders granular.
  const tasks = useTaskStore((state) => state.tasks);
  const isLoading = useTaskStore((state) => state.isLoading);
  const error = useTaskStore((state) => state.error);
  const fetchTasks = useTaskStore((state) => state.fetchTasks);
  const refreshTrigger = useTaskStore((state) => state.refreshTrigger);
  const boardFilter = useTaskStore((state) => state.boardFilter);
  const reminders = useReminderStore((state) => state.reminders);

  // Load tasks on first mount.
  useEffect(() => {
    void fetchTasks();
  }, [fetchTasks]);

  // Reactive sync: a completed chat turn bumps refreshTrigger → re-fetch
  // immediately (covers AI tool mutations and slash-command fast paths).
  useEffect(() => {
    if (refreshTrigger > 0) {
      void fetchTasks();
    }
  }, [refreshTrigger, fetchTasks]);

  // Visibility-aware background polling (10s): only polls while the tab is
  // visible, catches up immediately when it becomes visible again, and is
  // fully cleaned up on unmount.
  useEffect(() => {
    const poll = () => {
      if (document.visibilityState === 'visible') {
        void fetchTasks();
      }
    };
    const interval = setInterval(poll, 10_000);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void fetchTasks();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [fetchTasks]);

  // Group tasks by status into the three lanes, then apply the briefing
  // bar's active filter (All / Overdue / Today / High Priority) instantly.
  const byTask = useMemo(() => remindersByTask(reminders), [reminders]);
  const visible = useMemo(() => {
    if (boardFilter === 'all') return tasks;
    const now = new Date();
    return tasks.filter((t) => matchesBoardFilter(t, boardFilter, byTask, now));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tasks, boardFilter, byTask]);

  const grouped: Record<TaskStatus, Task[]> = {
    todo: visible.filter((t) => t.status === 'todo'),
    in_progress: visible.filter((t) => t.status === 'in_progress'),
    done: visible.filter((t) => t.status === 'done'),
  };

  // Initial full-page loading state.
  if (isLoading && tasks.length === 0) {
    return (
      <div className="flex h-full min-h-[320px] items-center justify-center gap-2 text-sm text-muted">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        Loading tasks…
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      {/* Error banner */}
      {error && (
        <div
          role="alert"
          className="mb-4 flex items-center gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400"
        >
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
          <button
            type="button"
            onClick={() => useTaskStore.getState().clearError()}
            className="ml-auto font-medium underline hover:no-underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Columns */}
      <div className="grid flex-1 grid-cols-1 gap-4 md:grid-cols-3">
        {COLUMNS.map((column) => (
          <KanbanColumn
            key={column.status}
            title={column.title}
            status={column.status}
            tasks={grouped[column.status]}
            accentColor={column.accentColor}
          />
        ))}
      </div>
    </div>
  );
}

export default KanbanBoard;
