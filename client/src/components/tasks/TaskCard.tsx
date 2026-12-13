/**
 * src/components/tasks/TaskCard.tsx
 * ---------------------------------
 * Individual task card rendered inside a Kanban column.
 * Shows:
 * - Task title
 * - Priority badge (red=high, amber=medium, green=low)
 * - Due date with a Clock icon (when set) — a DEADLINE, slate styling
 * - Reminder line with a Bell icon (when the task has reminders) — an
 *   email NOTIFICATION, violet styling, deliberately distinct from the
 *   due date so the two are never confused
 * - A "Move" button that advances the task to its next status
 *   (todo → in_progress → done). No drag-and-drop in v1.
 */

'use client';

import { format } from 'date-fns';
import { Clock, ArrowRight, Trash2, Bell, Timer } from 'lucide-react';
import { useTaskStore } from '@/store/useTaskStore';
import { useReminderStore } from '@/store/useReminderStore';
import { useFocusStore } from '@/store/useFocusStore';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import type { Task, TaskStatus, Reminder } from '@/types';

// ---------------------------------------------------------------------------
// Status flow configuration
// ---------------------------------------------------------------------------

/** The next status in the lifecycle, or null when the task is done. */
const NEXT_STATUS: Record<TaskStatus, TaskStatus | null> = {
  todo: 'in_progress',
  in_progress: 'done',
  done: null,
};

/** Button label for advancing out of each status. */
const NEXT_LABEL: Record<TaskStatus, string> = {
  todo: 'Start',
  in_progress: 'Complete',
  done: '',
};

/** Left priority bar color per priority (high rose, medium amber, low slate). */
const PRIORITY_BAR: Record<Task['priority'], string> = {
  high: 'bg-rose-500',
  medium: 'bg-amber-500',
  low: 'bg-slate-400',
};

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

interface TaskCardProps {
  task: Task;
}

export function TaskCard({ task }: TaskCardProps) {
  const updateTaskStatus = useTaskStore((state) => state.updateTaskStatus);
  const deleteTask = useTaskStore((state) => state.deleteTask);
  const reminders = useReminderStore((state) => state.reminders);
  const startFocus = useFocusStore((state) => state.start);

  const nextStatus = NEXT_STATUS[task.status];

  // Reminders linked to THIS task (kept separate from the due date).
  const taskReminders = reminders.filter((r) => r.task_id === task.id);
  const activeReminder: Reminder | undefined = taskReminders.find(
    (r) => r.status === 'pending' || r.status === 'claimed',
  );
  const failedReminder = taskReminders.find((r) => r.status === 'failed');

  const handleMove = async () => {
    if (!nextStatus) return;
    await updateTaskStatus(task.id, nextStatus);
  };

  const handleDelete = async () => {
    await deleteTask(task.id);
  };

  return (
    <article className="group relative animate-slide-up overflow-hidden rounded-xl border border-line bg-elevated p-3 pl-4 shadow-card transition-all duration-150 hover:-translate-y-0.5 hover:shadow-elevated">
      {/* Priority color bar */}
      <span
        aria-hidden="true"
        className={`absolute inset-y-0 left-0 w-1 ${PRIORITY_BAR[task.priority]}`}
      />
      {/* Title + priority badge */}
      <div className="flex items-start justify-between gap-2">
        <h4 className="text-sm font-medium leading-snug text-ink">
          {task.title}
        </h4>
        <Badge variant={task.priority}>{task.priority}</Badge>
      </div>

      {/* Due date — a DEADLINE (slate Clock styling) */}
      {task.due_date && (
        <div className="mt-2 flex items-center gap-1.5 text-xs text-muted">
          <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="tabular-nums">
            {format(new Date(task.due_date), 'MMM d, yyyy · h:mm a')}
          </span>
        </div>
      )}

      {/* Reminder — an EMAIL NOTIFICATION (violet Bell styling, never merged
          with the due date above). Shows the active or last outcome. */}
      {activeReminder && (
        <div className="mt-1.5 flex items-center gap-1.5 text-xs text-violet-700">
          <Bell className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>
            Remind · {format(new Date(activeReminder.reminder_at), 'MMM d · h:mm a')}
          </span>
        </div>
      )}
      {!activeReminder && failedReminder && (
        <div className="mt-1.5 flex items-center gap-1.5 text-xs text-red-600">
          <Bell className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">Reminder failed to deliver</span>
        </div>
      )}
      {!activeReminder && !failedReminder &&
        taskReminders.some((r) => r.status === 'sent') && (
          <div className="mt-1.5 flex items-center gap-1.5 text-xs text-emerald-600">
            <Bell className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Reminder delivered ✓</span>
          </div>
        )}

      {/* Actions */}
      <div className="mt-3 flex items-center justify-between gap-2 border-t border-line pt-2">
        {/* Pomodoro focus — open tasks only (todo / in_progress). */}
        {task.status !== 'done' && (
          <Button
            variant="ghost"
            size="sm"
            className="justify-center text-xs font-medium text-ink2 hover:text-ink"
            onClick={() => startFocus(task)}
            aria-label={`Focus on task "${task.title}"`}
          >
            <Timer className="h-3.5 w-3.5" aria-hidden="true" />
            Focus
          </Button>
        )}
        {nextStatus ? (
          <Button
            variant="ghost"
            size="sm"
            className="flex-1 justify-center text-xs font-medium text-ink2 hover:text-ink"
            onClick={handleMove}
            aria-label={`Move task "${task.title}" to ${NEXT_STATUS[task.status]}`}
          >
            {NEXT_LABEL[task.status]}
            <ArrowRight className="h-3 w-3" aria-hidden="true" />
          </Button>
        ) : (
          <span className="flex-1 text-center text-xs font-medium text-emerald-600">
            Completed ✓
          </span>
        )}

        {/* Delete is subtly hidden until hover on desktop. */}
        <Button
          variant="ghost"
          size="sm"
          className="h-7 w-7 p-0 text-muted opacity-0 transition-opacity group-hover:opacity-100 hover:bg-red-500/10 hover:text-red-500 focus-visible:opacity-100"
          onClick={handleDelete}
          aria-label={`Delete task "${task.title}"`}
        >
          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
      </div>
    </article>
  );
}

export default TaskCard;
