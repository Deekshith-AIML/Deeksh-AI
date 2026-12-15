/**
 * src/lib/digest.ts
 * -----------------
 * End-of-day Markdown digest builder (client mirror of the server
 * `/digest` slash command). Built purely from already-loaded stores —
 * zero API/LLM calls — and downloaded as a .md file by DailyBriefingBar.
 */

import type { Memory, Reminder, Task } from '@/types';
import { remindersByTask, isOverdue, isHighPriorityOpen } from './taskFilters';

function formatDateLabel(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function isSameLocalDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/**
 * Order memories for the Remembered context section (mirrors the server
 * `/digest` handler): pinned first, then deadlines, then most recently
 * updated; capped at 8.
 */
export function selectDigestMemories(
  memories: Array<Pick<Memory, 'content' | 'category' | 'pinned' | 'updated_at'>>,
): Array<Pick<Memory, 'content' | 'category' | 'pinned'>> {
  return [...memories]
    .sort((a, b) => {
      const pinDiff = Number(b.pinned === true) - Number(a.pinned === true);
      if (pinDiff !== 0) return pinDiff;
      const aDeadline = a.category === 'deadline' ? 0 : 1;
      const bDeadline = b.category === 'deadline' ? 0 : 1;
      if (aDeadline !== bDeadline) return aDeadline - bDeadline;
      return String(b.updated_at ?? '').localeCompare(String(a.updated_at ?? ''));
    })
    .slice(0, 8)
    .map((m) => ({ content: m.content, category: m.category, pinned: m.pinned === true }));
}

/** Filename for a digest export on `now`'s date (local). */
export function digestFileName(now: Date = new Date()): string {
  return `deeksh-ai-digest-${formatDateLabel(now)}.md`;
}

/**
 * Build today's digest Markdown from the loaded tasks (+ reminders for
 * overdue detection). Sections: Completed today / In progress /
 * Overdue / High priority.
 */
export function buildDigestMarkdown(
  tasks: Task[],
  reminders: Reminder[],
  now: Date = new Date(),
  memories: Array<Pick<Memory, 'content' | 'category' | 'pinned'>> = [],
): string {
  const byTask = remindersByTask(reminders);

  const completedToday = tasks.filter(
    (t) => t.status === 'done' && t.updated_at && isSameLocalDay(new Date(t.updated_at), now),
  );
  const inProgress = tasks.filter((t) => t.status === 'in_progress');
  const overdue = tasks.filter((t) => isOverdue(t, byTask, now));
  const highPriority = tasks.filter((t) => isHighPriorityOpen(t));

  const section = (heading: string, lines: string[]): string =>
    `## ${heading} (${lines.length})\n${lines.length ? lines.join('\n') : '- None'}`;

  return [
    `# DEEKSH AI — Daily Digest (${formatDateLabel(now)})`,
    '',
    section('Completed today', completedToday.map((t) => `- [x] ${t.title}`)),
    '',
    section(
      'In progress',
      inProgress.map((t) => `- [ ] ${t.title} (priority: ${t.priority})`),
    ),
    '',
    section(
      'Overdue',
      overdue.map(
        (t) =>
          `- [ ] ${t.title}${t.due_date ? ` (due ${formatDateLabel(new Date(t.due_date))})` : ''}`,
      ),
    ),
    '',
    section('High priority', highPriority.map((t) => `- [ ] ${t.title}`)),
    '',
    section(
      'Remembered context',
      memories.map((m) => `- ${m.pinned ? '📌 ' : ''}[${m.category}] ${m.content}`),
    ),
  ].join('\n');
}
