/**
 * src/lib/taskFilters.ts
 * ----------------------
 * Shared definitions for the Daily Briefing metrics and the Kanban board
 * filter chips (Pass 3). Both the briefing bar (counts) and the board
 * (filtering) use these predicates so the numbers and the filtered cards
 * can never disagree.
 *
 * Everything is computed locally from stores already on the page — zero
 * extra API calls, zero LLM calls.
 */

import type { Reminder, Task } from '@/types';

/** Active Kanban filter (set from the briefing bar's chips). */
export type BoardFilter = 'all' | 'overdue' | 'today' | 'high';

/** Index reminders by their linked task id. */
export function remindersByTask(reminders: Reminder[]): Map<string, Reminder[]> {
  const map = new Map<string, Reminder[]>();
  for (const r of reminders) {
    if (!r.task_id) continue;
    const list = map.get(r.task_id);
    if (list) list.push(r);
    else map.set(r.task_id, [r]);
  }
  return map;
}

/** Instants of a task's still-pending reminders (pending/claimed only). */
function pendingReminderTimes(task: Task, byTask: Map<string, Reminder[]>): number[] {
  const list = byTask.get(task.id) ?? [];
  const times: number[] = [];
  for (const r of list) {
    if (r.status !== 'pending' && r.status !== 'claimed') continue;
    const t = new Date(r.reminder_at).getTime();
    if (!Number.isNaN(t)) times.push(t);
  }
  return times;
}

function isSameLocalDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/** Open task whose due date (or linked pending reminder) is in the past. */
export function isOverdue(
  task: Task,
  byTask: Map<string, Reminder[]>,
  now: Date = new Date(),
): boolean {
  if (task.status === 'done') return false;
  const nowMs = now.getTime();
  if (task.due_date && new Date(task.due_date).getTime() < nowMs) return true;
  return pendingReminderTimes(task, byTask).some((t) => t < nowMs);
}

/** Open task scheduled (due date or linked pending reminder) for today. */
export function isDueToday(
  task: Task,
  byTask: Map<string, Reminder[]>,
  now: Date = new Date(),
): boolean {
  if (task.status === 'done') return false;
  if (task.due_date && isSameLocalDay(new Date(task.due_date), now)) return true;
  return pendingReminderTimes(task, byTask).some((t) => isSameLocalDay(new Date(t), now));
}

/** Open task with high priority. */
export function isHighPriorityOpen(task: Task): boolean {
  return task.priority === 'high' && task.status !== 'done';
}

/** Does this task pass the active board filter? */
export function matchesBoardFilter(
  task: Task,
  filter: BoardFilter,
  byTask: Map<string, Reminder[]>,
  now: Date = new Date(),
): boolean {
  switch (filter) {
    case 'overdue':
      return isOverdue(task, byTask, now);
    case 'today':
      return isDueToday(task, byTask, now);
    case 'high':
      return isHighPriorityOpen(task);
    case 'all':
    default:
      return true;
  }
}
