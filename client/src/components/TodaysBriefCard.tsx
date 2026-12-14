/**
 * src/components/TodaysBriefCard.tsx
 * ----------------------------------
 * Bento "Today's Brief" command-center card at the top of an empty/new
 * chat. Data comes from GET /api/brief/today (tasks + pinned/recent
 * deadline & commitment memories, derived server-side).
 *
 * Full layout: frosted-glass surface with a subtle gradient border,
 * time-aware greeting + date badge + completion progress bar, and a
 * 3-column Bento grid — Focus & Due Tasks (1-click complete), Memory
 * Nudges (1-click "Continue →"), Quick-Action chips.
 *
 * Collapsed: a compact status pill (Expand). ChatContainer renders the
 * card compact once messaging has started; the user can also collapse
 * or dismiss it manually. Renders nothing until brief data loads.
 */

'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  CalendarClock,
  Check,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  Loader2,
  Sparkles,
  Sun,
  X,
} from 'lucide-react';
import api from '@/lib/api';
import { useChatStore } from '@/store/useChatStore';
import { cn } from '@/lib/utils';

export interface TodayBriefData {
  greeting: string;
  dateLabel: string;
  taskStats: { completedToday: number; pendingCount: number; overdueCount: number };
  priorityTasks: Array<{ id: string; title: string; dueAt: string | null; overdue: boolean }>;
  memoryNudges: Array<{ id: string; fact: string; category: string; suggestedPrompt: string }>;
  suggestedActions: Array<{ label: string; prompt: string }>;
}

interface TodaysBriefCardProps {
  /** Start collapsed (compact pill) — used once the thread has messages. */
  compact?: boolean;
}

function formatDue(iso: string | null, overdue: boolean): string {
  if (!iso) return 'No due date';
  const d = new Date(iso);
  const label = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return overdue ? `Overdue · ${label}` : `Due ${label}`;
}

export function TodaysBriefCard({ compact = false }: TodaysBriefCardProps) {
  const sendMessage = useChatStore((state) => state.sendMessage);
  const [brief, setBrief] = useState<TodayBriefData | null>(null);
  const [collapsed, setCollapsed] = useState(compact);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await api.get<TodayBriefData>('/brief/today');
      if (res.data && typeof res.data.greeting === 'string') {
        setBrief(res.data);
      }
    } catch {
      setBrief(null);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // A new thread (messages cleared) re-expands the card automatically.
  useEffect(() => {
    setCollapsed(compact);
  }, [compact]);

  if (!brief) return null;

  const { taskStats } = brief;
  const totalToday = taskStats.completedToday + taskStats.pendingCount;
  const progress = totalToday > 0 ? Math.round((taskStats.completedToday / totalToday) * 100) : 0;

  const completeTask = async (id: string) => {
    setBusyTaskId(id);
    try {
      await api.patch(`/tasks/${id}`, { status: 'done' });
      await load();
    } catch {
      // Keep the card as-is; the Kanban view remains the source of truth.
    } finally {
      setBusyTaskId(null);
    }
  };

  if (collapsed) {
    return (
      <button
        type="button"
        onClick={() => setCollapsed(false)}
        aria-label="Expand Today's Brief"
        aria-expanded={false}
        className="inline-flex items-center gap-2 rounded-full border border-line bg-elevated/80 px-3 py-1.5 text-xs font-medium text-ink2 shadow-card backdrop-blur transition-colors hover:bg-elevated hover:text-ink"
      >
        <Sun className="h-3.5 w-3.5 text-amber-500" aria-hidden="true" />
        <span>Today&apos;s Brief</span>
        <span className="text-muted">
          {taskStats.pendingCount} pending
          {taskStats.overdueCount > 0 ? ` · ${taskStats.overdueCount} overdue` : ''}
          {taskStats.completedToday > 0 ? ` · ${taskStats.completedToday} done today` : ''}
        </span>
        <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    );
  }

  return (
    <section
      aria-label="Today's Brief"
      className="rounded-2xl bg-gradient-to-br from-indigo-400/50 via-line to-emerald-400/40 p-px shadow-elevated"
    >
      <div className="rounded-2xl bg-surface/85 px-5 py-4 backdrop-blur-md">
        {/* Header: greeting, date badge, progress, actions */}
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold tracking-tight text-ink">{brief.greeting}</h2>
              <span className="inline-flex items-center gap-1 rounded-full bg-subtle px-2 py-0.5 text-[11px] font-medium text-ink2 ring-1 ring-line">
                <CalendarClock className="h-3 w-3" aria-hidden="true" />
                {brief.dateLabel}
              </span>
            </div>
            <p className="mt-1 text-xs text-muted">
              {taskStats.completedToday} done today · {taskStats.pendingCount} pending
              {taskStats.overdueCount > 0 ? ` · ${taskStats.overdueCount} overdue` : ''}
            </p>
            <div
              role="progressbar"
              aria-label="Tasks completed today"
              aria-valuenow={progress}
              aria-valuemin={0}
              aria-valuemax={100}
              className="mt-2 h-1.5 w-full max-w-xs overflow-hidden rounded-full bg-subtle"
            >
              <div
                className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-emerald-400 transition-all"
                style={{ width: `${progress}%` }}
              />
            </div>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setCollapsed(true)}
              aria-label="Collapse Today's Brief"
              aria-expanded={true}
              className="rounded-lg p-1.5 text-muted transition-colors hover:bg-subtle hover:text-ink"
            >
              <ChevronUp className="h-4 w-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setCollapsed(true)}
              aria-label="Dismiss Today's Brief"
              className="rounded-lg p-1.5 text-muted transition-colors hover:bg-subtle hover:text-ink"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Bento grid */}
        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          {/* Focus & due tasks */}
          <div className="rounded-xl border border-line bg-elevated/70 p-3">
            <h3 className="text-[11px] font-semibold uppercase tracking-wide text-muted">
              Focus &amp; Due Tasks
            </h3>
            {brief.priorityTasks.length === 0 ? (
              <p className="mt-2 text-xs leading-relaxed text-muted">
                All clear — nothing pending right now.
              </p>
            ) : (
              <ul className="mt-2 space-y-1.5">
                {brief.priorityTasks.map((task) => (
                  <li key={task.id} className="flex items-center gap-2">
                    <span
                      aria-hidden="true"
                      className={cn(
                        'h-2 w-2 shrink-0 rounded-full',
                        task.overdue ? 'bg-red-500' : 'bg-indigo-500',
                      )}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-medium text-ink">{task.title}</span>
                      <span className={cn('block text-[10px]', task.overdue ? 'font-medium text-red-600' : 'text-muted')}>
                        {formatDue(task.dueAt, task.overdue)}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => void completeTask(task.id)}
                      disabled={busyTaskId === task.id}
                      aria-label={`Mark complete: ${task.title}`}
                      className="shrink-0 rounded-full border border-line bg-surface p-1 text-muted transition-colors hover:border-emerald-400 hover:text-emerald-600 disabled:opacity-50"
                    >
                      {busyTaskId === task.id ? (
                        <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                      ) : (
                        <Check className="h-3 w-3" aria-hidden="true" />
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Memory nudges */}
          <div className="rounded-xl border border-line bg-elevated/70 p-3">
            <h3 className="text-[11px] font-semibold uppercase tracking-wide text-muted">
              Memory Nudges
            </h3>
            {brief.memoryNudges.length === 0 ? (
              <p className="mt-2 text-xs leading-relaxed text-muted">
                No deadline or commitment nudges right now.
              </p>
            ) : (
              <ul className="mt-2 space-y-2">
                {brief.memoryNudges.map((nudge) => (
                  <li key={nudge.id}>
                    <p className="text-xs leading-relaxed text-ink">
                      <span className="mr-1.5 inline-flex items-center rounded-full bg-indigo-50 px-1.5 py-0.5 align-middle text-[10px] font-medium capitalize text-indigo-700 ring-1 ring-indigo-200">
                        {nudge.category}
                      </span>
                      {nudge.fact}
                    </p>
                    <button
                      type="button"
                      onClick={() => void sendMessage(nudge.suggestedPrompt)}
                      aria-label={`Continue: ${nudge.fact}`}
                      className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-accent hover:underline"
                    >
                      Continue →
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Quick actions */}
          <div className="rounded-xl border border-line bg-elevated/70 p-3">
            <h3 className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-muted">
              <Sparkles className="h-3 w-3" aria-hidden="true" />
              Quick Actions
            </h3>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {brief.suggestedActions.map((action) => (
                <button
                  key={action.label}
                  type="button"
                  onClick={() => void sendMessage(action.prompt)}
                  className="inline-flex items-center gap-1 rounded-full border border-line bg-surface px-2.5 py-1 text-[11px] font-medium text-ink2 shadow-card transition-all hover:-translate-y-0.5 hover:border-accent hover:text-ink"
                >
                  {action.label === 'Review overdue tasks' && (
                    <CircleAlert className="h-3 w-3 text-red-500" aria-hidden="true" />
                  )}
                  {action.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

export default TodaysBriefCard;
