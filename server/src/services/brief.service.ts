/**
 * services/brief.service.ts
 * -------------------------
 * "Today's Brief" command-center payload for GET /api/brief/today.
 *
 * Derived per-request from the user's own rows (verified identity via
 * the user-scoped client): task stats + top priority/overdue tasks,
 * memory nudges from pinned/recent deadline & commitment memories, and
 * suggested quick actions. All date math is Asia/Kolkata (the app's
 * canonical timezone, matching chat's date handling).
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import type { MemoryCategory, Task, TaskPriority } from '../../../shared/types.js';

export interface BriefPriorityTask {
  id: string;
  title: string;
  dueAt: string | null;
  overdue: boolean;
}

export interface BriefMemoryNudge {
  id: string;
  fact: string;
  category: string;
  suggestedPrompt: string;
}

export interface TodayBrief {
  greeting: string;
  dateLabel: string;
  taskStats: { completedToday: number; pendingCount: number; overdueCount: number };
  priorityTasks: BriefPriorityTask[];
  memoryNudges: BriefMemoryNudge[];
  suggestedActions: Array<{ label: string; prompt: string }>;
}

const TZ = 'Asia/Kolkata';
const PRIORITY_RANK: Record<TaskPriority, number> = { high: 0, medium: 1, low: 2 };

/** YYYY-MM-DD for `date` in Asia/Kolkata. */
function kolkataDateKey(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

function greetingForHour(hour: number): string {
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

function suggestedPromptFor(category: string, fact: string): string {
  if (category === 'deadline') return `Help me prepare for this deadline: ${fact}`;
  if (category === 'commitment') return `Help me follow through on this: ${fact}`;
  return `Tell me more about this memory: ${fact}`;
}

export async function getTodayBrief(
  client: SupabaseClient,
  userId: string,
  now: Date = new Date(),
): Promise<TodayBrief> {
  const todayKey = kolkataDateKey(now);
  const hour = Number(
    new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hour12: false }).format(now),
  );
  const dateLabel = new Intl.DateTimeFormat('en-IN', {
    timeZone: TZ,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(now);

  // --- Tasks ---------------------------------------------------------------
  const { data: taskRows } = await client
    .from('tasks')
    .select('*')
    .eq('user_id', userId)
    .limit(200);
  const tasks = (Array.isArray(taskRows) ? taskRows : []) as Task[];

  const isToday = (iso: string | undefined | null): boolean =>
    Boolean(iso && kolkataDateKey(new Date(iso)) === todayKey);

  const pending = tasks.filter((t) => t.status !== 'done');
  const completedToday = tasks.filter((t) => t.status === 'done' && isToday(t.updated_at)).length;

  const priorityTasks: BriefPriorityTask[] = pending
    .map((t) => ({
      id: t.id,
      title: t.title,
      dueAt: t.due_date ?? null,
      overdue: Boolean(t.due_date && new Date(t.due_date).getTime() < now.getTime()),
      priority: t.priority,
    }))
    .sort((a, b) => {
      if (a.overdue !== b.overdue) return a.overdue ? -1 : 1;
      const rank = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
      if (rank !== 0) return rank;
      const aDue = a.dueAt ? new Date(a.dueAt).getTime() : Number.POSITIVE_INFINITY;
      const bDue = b.dueAt ? new Date(b.dueAt).getTime() : Number.POSITIVE_INFINITY;
      return aDue - bDue;
    })
    .slice(0, 5)
    .map(({ priority: _priority, ...rest }) => rest);

  const overdueCount = priorityTasks.filter((t) => t.overdue).length +
    pending.filter(
      (t) => t.due_date && new Date(t.due_date).getTime() < now.getTime() &&
        !priorityTasks.some((p) => p.id === t.id),
    ).length;

  // --- Memory nudges (pinned + recent deadline/commitment memories) -------
  const { data: memoryRows } = await client
    .from('memories')
    .select('*')
    .eq('user_id', userId)
    .in('status', ['active', 'needs_review'])
    .limit(50);
  const memories = (Array.isArray(memoryRows) ? memoryRows : []) as Array<{
    id: string;
    content: string;
    category: MemoryCategory;
    pinned?: boolean;
    updated_at?: string;
  }>;
  const NUDGE_CATEGORIES: ReadonlySet<string> = new Set(['deadline', 'commitment', 'important_event']);
  const memoryNudges: BriefMemoryNudge[] = memories
    .filter((m) => m.pinned === true || NUDGE_CATEGORIES.has(m.category))
    .sort((a, b) => {
      const pinnedDiff = Number(b.pinned === true) - Number(a.pinned === true);
      if (pinnedDiff !== 0) return pinnedDiff;
      return String(b.updated_at ?? '').localeCompare(String(a.updated_at ?? ''));
    })
    .slice(0, 3)
    .map((m) => ({
      id: m.id,
      fact: m.content,
      category: m.category,
      suggestedPrompt: suggestedPromptFor(m.category, m.content),
    }));

  // --- Suggested quick actions ---------------------------------------------
  const suggestedActions: TodayBrief['suggestedActions'] = [
    { label: 'Plan my day', prompt: 'Plan my day based on my tasks, deadlines and commitments.' },
    { label: 'Summarize recent notes', prompt: '/digest' },
  ];
  if (overdueCount > 0) {
    suggestedActions.splice(1, 0, {
      label: 'Review overdue tasks',
      prompt: 'Review my overdue tasks and suggest an order to finish them.',
    });
  }

  return {
    greeting: greetingForHour(hour),
    dateLabel,
    taskStats: { completedToday, pendingCount: pending.length, overdueCount },
    priorityTasks,
    memoryNudges,
    suggestedActions,
  };
}
