/**
 * src/components/DailyBriefingBar.tsx
 * -----------------------------------
 * Instant daily briefing strip (Pass 3) rendered above the Kanban board.
 *
 * All metrics are computed locally from the already-loaded task +
 * reminder stores — zero extra API calls, zero LLM calls:
 *   - Overdue        open tasks past their due date / reminder time
 *   - Due Today      open tasks scheduled for today (due or reminder)
 *   - High Priority  open high-priority tasks
 *   - Completed      done tasks
 *
 * The chips (All / Overdue / Today / High Priority) drive the shared
 * `boardFilter` in the task store, filtering the Kanban cards instantly;
 * clicking the active chip again resets to All.
 */

'use client';

import { useMemo } from 'react';
import { AlertCircle, CalendarClock, CheckCircle2, Download, Flame } from 'lucide-react';
import { useTaskStore } from '@/store/useTaskStore';
import { useMemoryStore } from '@/store/useMemoryStore';
import { useReminderStore } from '@/store/useReminderStore';
import {
  remindersByTask,
  isOverdue,
  isDueToday,
  isHighPriorityOpen,
  type BoardFilter,
} from '@/lib/taskFilters';
import { cn } from '@/lib/utils';
import { buildDigestMarkdown, digestFileName, selectDigestMemories } from '@/lib/digest';

const CHIPS: Array<{ filter: BoardFilter; label: string }> = [
  { filter: 'all', label: 'All' },
  { filter: 'overdue', label: 'Overdue' },
  { filter: 'today', label: 'Today' },
  { filter: 'high', label: 'High Priority' },
];

export function DailyBriefingBar() {
  const tasks = useTaskStore((state) => state.tasks);
  const reminders = useReminderStore((state) => state.reminders);
  const memories = useMemoryStore((state) => state.memories);
  const boardFilter = useTaskStore((state) => state.boardFilter);
  const setBoardFilter = useTaskStore((state) => state.setBoardFilter);

  const metrics = useMemo(() => {
    const now = new Date();
    const byTask = remindersByTask(reminders);
    let overdue = 0;
    let dueToday = 0;
    let high = 0;
    let completed = 0;
    for (const task of tasks) {
      if (task.status === 'done') {
        completed += 1;
        continue;
      }
      if (isOverdue(task, byTask, now)) overdue += 1;
      if (isDueToday(task, byTask, now)) dueToday += 1;
      if (isHighPriorityOpen(task)) high += 1;
    }
    return { overdue, dueToday, high, completed };
  }, [tasks, reminders]);

  const countFor = (filter: BoardFilter): number | null => {
    switch (filter) {
      case 'overdue':
        return metrics.overdue;
      case 'today':
        return metrics.dueToday;
      case 'high':
        return metrics.high;
      default:
        return null;
    }
  };

  const handleChipClick = (filter: BoardFilter) => {
    // Clicking the active chip again resets to All.
    setBoardFilter(filter === boardFilter ? 'all' : filter);
  };

  /** One-click Markdown export of today's digest ($0, client-only). */
  const handleExportDigest = () => {
    const markdown = buildDigestMarkdown(
      tasks,
      reminders,
      new Date(),
      selectDigestMemories(memories),
    );
    const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = digestFileName();
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line bg-surface px-4 py-2 sm:px-6">
      {/* Live metrics (computed locally — see src/lib/taskFilters.ts) */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        <span className="inline-flex items-center gap-1 font-medium text-ink2">
          <AlertCircle
            className={cn('h-3.5 w-3.5', metrics.overdue > 0 ? 'text-red-500' : 'text-muted')}
            aria-hidden="true"
          />
          Overdue <span className="font-semibold tabular-nums">{metrics.overdue}</span>
        </span>
        <span className="inline-flex items-center gap-1 font-medium text-ink2">
          <CalendarClock className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
          Due Today <span className="font-semibold tabular-nums">{metrics.dueToday}</span>
        </span>
        <span className="inline-flex items-center gap-1 font-medium text-ink2">
          <Flame
            className={cn('h-3.5 w-3.5', metrics.high > 0 ? 'text-orange-500' : 'text-muted')}
            aria-hidden="true"
          />
          High Priority <span className="font-semibold tabular-nums">{metrics.high}</span>
        </span>
        <span className="inline-flex items-center gap-1 font-medium text-ink2">
          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />
          Completed <span className="font-semibold tabular-nums">{metrics.completed}</span>
        </span>
      </div>

      {/* Filter chips */}
      <div className="ml-auto flex items-center gap-1.5" role="group" aria-label="Filter tasks">
        {CHIPS.map((chip) => {
          const active = boardFilter === chip.filter;
          const count = countFor(chip.filter);
          return (
            <button
              key={chip.filter}
              type="button"
              onClick={() => handleChipClick(chip.filter)}
              aria-pressed={active}
              className={cn(
                'rounded-full px-2.5 py-1 text-xs font-medium transition-colors tabular-nums',
                active
                  ? 'bg-accent text-white shadow-glow'
                  : 'bg-subtle text-ink2 hover:bg-elevated hover:text-ink',
              )}
            >
              {chip.label}
              {count !== null ? ` (${count})` : ''}
            </button>
          );
        })}

        {/* One-click digest export */}
        <button
          type="button"
          onClick={handleExportDigest}
          className="inline-flex items-center gap-1.5 rounded-full bg-accent px-2.5 py-1 text-xs font-medium text-white shadow-glow hover:opacity-90"
        >
          <Download className="h-3.5 w-3.5" aria-hidden="true" />
          Export Digest
        </button>
      </div>
    </div>
  );
}

export default DailyBriefingBar;
