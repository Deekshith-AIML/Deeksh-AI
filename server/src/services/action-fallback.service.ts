/**
 * services/action-fallback.service.ts
 * ----------------------------------
 * Deterministic task + reminder creation for pure action intents
 * ("Add a high-priority task to … by tomorrow 6 PM and remind me 1 hour
 * before"). Small local models intermittently fail to emit the
 * `create_task` tool call at all (plain-text hallucinated confirmation,
 * nothing persisted) — this parser extracts title / priority / due date /
 * reminder offset from the user's own words and persists through the same
 * task/reminder services the tools use. Returns null whenever the message
 * does not cleanly match a supported command shape, so the normal LLM
 * tool path remains the fallback for everything else.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Reminder, Task, TaskPriority } from '../../../shared/types.js';
import * as taskService from './task.service.js';
import * as reminderService from './reminder.service.js';
import {
  DEFAULT_TIMEZONE,
  extractBeforeOffsetMs,
  extractRelativeDatePhrase,
  getNowUtcString,
  resolveDueDateTime,
  resolveFutureReminderTime,
} from './date.service.js';

export interface ParsedTaskReminderCommand {
  title: string;
  priority: TaskPriority;
  dueDateIso: string | null;
  reminderAtIso: string | null;
}

export interface DeterministicActionResult {
  task: Task;
  reminder: Reminder | null;
  deduplicated: boolean;
}

function cleanTitle(raw: string): string | null {
  let t = raw.trim().replace(/\s+/g, ' ');
  // Strip leading command scaffolding left by the match ("to finalize…",
  // "called Buy milk", ": Buy milk").
  t = t.replace(/^(?:to|called|named|that|:)\s+/i, '');
  t = t.replace(/^(?:to|called|named|that|:)\s+/i, '');
  t = t.replace(/^["'`]+|["'`]+$/g, '');
  t = t.replace(/[\s.,;:!?]+$/, '');
  if (t.length < 3 || t.includes('?')) return null;
  t = t.charAt(0).toUpperCase() + t.slice(1);
  return t.slice(0, 500);
}

/** Cut a trailing due/reminder cue word left behind by a phrase split. */
function stripTrailingCue(text: string): string {
  return text.replace(/\s+(?:by|due|on|at|before|for)\s*$/i, '').trim();
}

/**
 * Split "title <relative phrase>" (phrase anywhere) into title + phrase.
 * When the phrase leads the text, the title is whatever follows it.
 */
function splitTitleAndPhrase(text: string): { titleRaw: string; phrase: string | null } {
  const phrase = extractRelativeDatePhrase(text);
  if (!phrase) return { titleRaw: text, phrase: null };
  const idx = text.toLowerCase().indexOf(phrase.toLowerCase());
  if (idx < 0) return { titleRaw: text, phrase };
  if (idx === 0) {
    return { titleRaw: text.slice(phrase.length).trim(), phrase };
  }
  return { titleRaw: stripTrailingCue(text.slice(0, idx)), phrase };
}

/**
 * Parse a pure task/reminder action command. Pure function (clock is the
 * date.service clock) — returns null when the shape is not confidently a
 * supported command or any date fails to resolve to a valid instant.
 */
export function parseTaskReminderCommand(message: string): ParsedTaskReminderCommand | null {
  const msg = message.trim();
  if (!msg) return null;

  const priorityMatch =
    /\b(high|medium|low)[-\s]?priority\b/i.exec(msg) ??
    /priority[:\s]+(high|medium|low)\b/i.exec(msg);
  const priority = (priorityMatch?.[1]?.toLowerCase() as TaskPriority | undefined) ?? 'medium';

  const offsetMs = extractBeforeOffsetMs(msg);

  // The explicit reminder clause (after the LAST "remind me"), when the
  // reminder is not an offset-before phrase.
  const remindIdx = msg.toLowerCase().lastIndexOf('remind me');
  const afterRemind = remindIdx >= 0 ? msg.slice(remindIdx) : null;

  let titleRaw: string | null = null;
  let duePhrase: string | null = null;
  let reminderPhrase: string | null = null;

  const taskMatch =
    /(?:add|create|make|schedule|new|set)\s+(?:a|an|the)?\s*(?:(?:high|medium|low)[-\s]?priority\s+)?(task|todo|reminder)\b\s*(?:called|named|to|:)?\s*(.+)/is.exec(
      msg,
    );

  if (taskMatch) {
    const noun = taskMatch[1]!.toLowerCase();
    const rest = taskMatch[2]!.trim();
    if (noun === 'reminder') {
      // "set a reminder [for] tomorrow 9 AM to call the dentist"
      const split = splitTitleAndPhrase(rest.replace(/^for\s+/i, ''));
      titleRaw = split.titleRaw;
      reminderPhrase = split.phrase;
    } else {
      // "add a … task <title> by <due> [and remind me …]"
      const head = rest
        .split(/\s+and\s+remind\s+me\b/i)[0]!
        .split(/\s+remind\s+me\b/i)[0]!;
      const split = splitTitleAndPhrase(head.trim());
      titleRaw = split.titleRaw;
      duePhrase = split.phrase;
      if (afterRemind && offsetMs === null) {
        reminderPhrase = extractRelativeDatePhrase(afterRemind);
      }
    }
  } else {
    // Remind-only: "remind me [to] <title> <when>" / "remind me <when> to <title>"
    const rm = /\bremind\s+me\s+(?:to\s+)?(.+)/is.exec(msg);
    if (!rm) return null;
    const split = splitTitleAndPhrase(rm[1]!.trim());
    titleRaw = split.titleRaw;
    reminderPhrase = split.phrase;
    // A remind-only command has no separate due date; its phrase is the
    // reminder time (the created task simply carries no due date).
    if (offsetMs !== null) return null; // "1 hour before" needs a due date
  }

  const title = titleRaw !== null ? cleanTitle(titleRaw) : null;
  if (!title) return null;

  let dueDateIso: string | null = null;
  if (duePhrase) {
    const resolved = resolveDueDateTime(duePhrase);
    if (!resolved.ok) return null;
    dueDateIso = resolved.date.toISOString();
  }

  let reminderAtIso: string | null = null;
  if (offsetMs !== null) {
    if (!dueDateIso) return null;
    const candidate = new Date(new Date(dueDateIso).getTime() - offsetMs);
    if (candidate.getTime() <= new Date(getNowUtcString()).getTime()) return null;
    reminderAtIso = candidate.toISOString();
  } else if (reminderPhrase) {
    const resolved = resolveFutureReminderTime(reminderPhrase);
    if (!resolved.ok) return null;
    reminderAtIso = resolved.iso;
  }

  return { title, priority, dueDateIso, reminderAtIso };
}

/**
 * Execute a parsed command: create (or dedupe) the task, then the linked
 * reminder when requested. Returns null when the message is not a
 * supported deterministic command — callers fall through to the LLM.
 */
export async function executeDeterministicTaskReminder(
  client: SupabaseClient,
  userId: string,
  message: string,
): Promise<DeterministicActionResult | null> {
  const parsed = parseTaskReminderCommand(message);
  if (!parsed) return null;

  const duplicate = await taskService.findDuplicateTask(
    client,
    userId,
    parsed.title,
    parsed.dueDateIso,
  );
  const task =
    duplicate ??
    (await taskService.createTask(client, userId, {
      title: parsed.title,
      priority: parsed.priority,
      due_date: parsed.dueDateIso,
    }));

  let reminder: Reminder | null = null;
  if (parsed.reminderAtIso) {
    const created = await reminderService.createReminder(client, userId, {
      title: parsed.title,
      task_id: task.id,
      reminder_at: parsed.reminderAtIso,
      idempotency_key: `det:${task.id}:${parsed.reminderAtIso}`,
    });
    reminder = created.reminder;
  }

  return { task, reminder, deduplicated: duplicate !== null };
}

/** Compact IST rendering for the deterministic confirmation reply. */
export function formatActionWhen(iso: string): string {
  return new Date(iso).toLocaleString('en-US', {
    timeZone: DEFAULT_TIMEZONE,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/** Confirmation reply for a deterministic creation. */
export function buildDeterministicReply(result: DeterministicActionResult): string {
  const { task, reminder } = result;
  const parts = [
    `Created task "${task.title}" (${task.priority} priority)`,
  ];
  if (task.due_date) parts.push(`due ${formatActionWhen(task.due_date)}`);
  let reply = parts.join(', ') + '.';
  if (reminder) {
    reply += ` Reminder set for ${formatActionWhen(reminder.reminder_at)}.`;
  }
  return reply;
}
