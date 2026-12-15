/**
 * server/src/services/date.service.ts
 * -------------------------------
 * Authoritative date/time resolution for the configured timezone (Asia/Kolkata).
 *
 * Backend is the source of truth for all date calculations.
 * The LLM never invents its own calendar.
 */

/** Timezone used for user-facing dates. */
export const DEFAULT_TIMEZONE = 'Asia/Kolkata';

/** Controllable clock interface (for deterministic tests). */
export interface Clock {
  now(): Date;
  nowString(): string; // ISO-8601 UTC
}

/** Real system clock. */
export const systemClock: Clock = {
  now: () => new Date(),
  nowString: () => new Date().toISOString(),
};

/** Current active clock (overridden by tests). */
let activeClock: Clock = systemClock;

export function setClock(clock: Clock): void {
  activeClock = clock;
}

export function resetClock(): void {
  activeClock = systemClock;
}

/** Current local time string in configured timezone (fed to system prompt). */
export function getLocalNowString(timezone = DEFAULT_TIMEZONE): string {
  return activeClock.now().toLocaleString('en-US', {
    timeZone: timezone,
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    timeZoneName: 'short',
  });
}

/**
 * Live anchor line injected into the system prompt on EVERY chat turn:
 * `Current date/time: <ISO-8601 UTC> (<Weekday, Month D, YYYY at hh:mm TZ>)`.
 * The LLM resolves relative phrases ("tomorrow 6 PM") against this — never
 * against its training-cutoff calendar (the source of past-year dates).
 */
export function getCurrentDateTimeAnchor(timezone = DEFAULT_TIMEZONE): string {
  const now = activeClock.now();
  return `Current date/time: ${now.toISOString()} (${now.toLocaleString('en-US', {
    timeZone: timezone,
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
  })})`;
}

/** Current authoritative UTC timestamp. */
export function getNowUtcString(): string {
  return activeClock.nowString();
}

/** Compute tomorrow from a base date. */
export function tomorrow(baseDate?: Date): Date {
  const d = baseDate ? new Date(baseDate) : activeClock.now();
  d.setDate(d.getDate() + 1);
  return d;
}

/** Compute day after tomorrow from a base date. */
export function dayAfterTomorrow(baseDate?: Date): Date {
  const d = baseDate ? new Date(baseDate) : activeClock.now();
  d.setDate(d.getDate() + 2);
  return d;
}

/** Compute next Monday from a base date. */
export function nextMonday(baseDate?: Date): Date {
  const d = baseDate ? new Date(baseDate) : activeClock.now();
  const daysUntil = (1 + 7 - d.getDay()) % 7 || 7;
  d.setDate(d.getDate() + daysUntil);
  return d;
}

/** Compute next week (7 days) from a base date. */
export function nextWeek(baseDate?: Date): Date {
  const d = baseDate ? new Date(baseDate) : activeClock.now();
  d.setDate(d.getDate() + 7);
  return d;
}

/** Normalize an AI-provided due_date string to an absolute UTC timestamp string. */
export function normalizeDueDate(input: string): string | null {
  const parsed = new Date(input);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }
  return parsed.toISOString();
}

/** Check whether a date string is stale (more than 1 year in the past). */
export function isStaleDate(dateStr: string, referenceDate?: Date): boolean {
  const parsed = new Date(dateStr);
  if (Number.isNaN(parsed.getTime())) {
    return true;
  }
  const ref = referenceDate ? new Date(referenceDate) : activeClock.now();
  // Reject dates more than 6 months in the past — this catches model
  // training-cutoff hallucinations (e.g. May 2025 when the real date is
  // October/November 2026) while still accepting legitimate past dates.
  const monthsDiff =
    (ref.getFullYear() - parsed.getFullYear()) * 12 +
    (ref.getMonth() - parsed.getMonth());
  return monthsDiff > 6;
}

// ===========================================================================
// Milestone 2 — deterministic reminder-time resolution
// ===========================================================================

/**
 * Fixed UTC offset of Asia/Kolkata (IST observes no DST, so a constant
 * offset is always correct — unlike zones with daylight saving).
 */
export const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

/**
 * Default delivery time for date-only reminders (policy from the spec):
 * "tomorrow" or "2026-10-24" → 09:00 Asia/Kolkata. Explicit times are
 * always preserved and never overridden by this default.
 */
export const DEFAULT_REMINDER_HOUR = 9;

export type ReminderResolution =
  | { ok: true; date: Date }
  | { ok: false; reason: 'invalid' | 'past' | 'unsupported'; message: string };

function reminderFail(
  reason: 'invalid' | 'past' | 'unsupported',
  message: string,
): ReminderResolution {
  return { ok: false, reason, message };
}

/** Calendar date parts of an instant, as seen in Asia/Kolkata. */
function istParts(d: Date): { year: number; month: number; day: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: DEFAULT_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d);
  const num = (type: string) =>
    Number(parts.find((p) => p.type === type)?.value ?? 'NaN');
  return { year: num('year'), month: num('month'), day: num('day') };
}

/**
 * Build the UTC instant of `hours:minutes` on a civil (calendar) date,
 * interpreted in Asia/Kolkata.
 */
function istInstant(
  year: number,
  month: number,
  day: number,
  hours: number,
  minutes: number,
): Date {
  return new Date(Date.UTC(year, month - 1, day, hours, minutes) - IST_OFFSET_MS);
}

/** Shift an IST calendar date by whole days (DST-free, so simple math). */
function addIstDays(
  base: { year: number; month: number; day: number },
  days: number,
): { year: number; month: number; day: number } {
  const shifted = new Date(Date.UTC(base.year, base.month - 1, base.day + days));
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
  };
}

/** Full IST wall-clock parts of an instant (for stale-year reinterpretation). */
function istDateTimeParts(d: Date): {
  year: number; month: number; day: number; hours: number; minutes: number; seconds: number;
} {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: DEFAULT_TIMEZONE,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(d);
  const num = (type: string) =>
    Number(parts.find((p) => p.type === type)?.value ?? 'NaN');
  return {
    year: num('year'), month: num('month'), day: num('day'),
    hours: num('hour'), minutes: num('minute'), seconds: num('second'),
  };
}

/** Rebuild an instant in year `y` keeping IST month/day/time-of-day. */
function withIstYear(
  p: ReturnType<typeof istDateTimeParts>,
  y: number,
): Date {
  const base = istInstant(y, p.month, p.day, p.hours, p.minutes);
  return new Date(base.getTime() + (Number.isFinite(p.seconds) ? p.seconds * 1000 : 0));
}

/** Weekday (0=Sun..6=Sat) of an IST calendar date. */
function istWeekday(p: { year: number; month: number; day: number }): number {
  return new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
}

const WEEKDAYS: Record<string, number> = {
  sunday: 0, sun: 0,
  monday: 1, mon: 1,
  tuesday: 2, tue: 2,
  wednesday: 3, wed: 3,
  thursday: 4, thu: 4, thurs: 4,
  friday: 5, fri: 5,
  saturday: 6, sat: 6,
};

const NUMBER_WORDS: Record<string, number> = {
  a: 1, an: 1,
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6,
  seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
};

/** Amount words accepted in duration phrases ("in two hours", "a day"). */
const AMOUNT_RE = String.raw`\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|a|an`;
const UNIT_RE = String.raw`minutes?|mins?|hours?|hrs?|seconds?|secs?|days?`;

/** Milliseconds for an amount+unit pair, or null when unparseable/non-positive. */
export function durationPhraseToMs(amountRaw: string, unitRaw: string): number | null {
  const word = amountRaw.toLowerCase();
  const amount = /^\d+$/.test(word) ? Number(word) : NUMBER_WORDS[word];
  if (amount === undefined || amount <= 0) return null;
  const unit = unitRaw.toLowerCase();
  const per =
    unit.startsWith('hour') || unit.startsWith('hr')
      ? 60 * 60_000
      : unit.startsWith('day')
        ? 24 * 60 * 60_000
        : unit.startsWith('sec')
          ? 1_000
          : 60_000;
  return amount * per;
}

/** Current calendar year in Asia/Kolkata (stale-year detection). */
export function getCurrentIstYear(): number {
  return istParts(activeClock.now()).year;
}

/**
 * Extract the first relative-date phrase from free user text — used to
 * rescue a task whose model-supplied due_date carried a stale
 * (training-cutoff) year: the USER's own words ("by tomorrow 6 PM") are
 * deterministic, the model's computed absolute date is not.
 *
 * Matches (in priority order): relative days, weekdays, month-name
 * dates, and explicit durations ("in 2 hours" / "5 minutes from now").
 * Bare durations inside offset phrases ("1 hour before") deliberately do
 * NOT match — that is a reminder offset, not a due date. Returns the
 * verbatim phrase (suitable for resolveDueDateTime) or null.
 */
export function extractRelativeDatePhrase(text: string): string | null {
  const TIME = String.raw`(?:\s+(?:at\s+)?\d{1,2}(?::\d{2})?\s*(?:am|pm)?|\s+(?:at\s+)?(?:morning|evening|noon|afternoon|night|midnight))?`;
  const MONTH =
    String.raw`(?:january|february|march|april|may|june|july|august|september|october|november|december)`;
  const patterns: RegExp[] = [
    new RegExp(
      String.raw`\b((?:day after tomorrow|tomorrow|today|next week)${TIME})\b`,
      'i',
    ),
    new RegExp(
      String.raw`\b((?:(?:next\s+)?(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tue|wed|thu|thurs|fri|sat))${TIME})\b`,
      'i',
    ),
    new RegExp(
      String.raw`\b(${MONTH}\s+\d{1,2}(?:st|nd|rd|th)?(?:\s*,?\s*\d{4})?(?:\s+(?:at\s+)?\d{1,2}(?::\d{2})?\s*(?:am|pm)?)?|\d{1,2}(?:st|nd|rd|th)?\s+${MONTH}(?:\s*,?\s*\d{4})?(?:\s+(?:at\s+)?\d{1,2}(?::\d{2})?\s*(?:am|pm)?)?)\b`,
      'i',
    ),
    new RegExp(
      String.raw`\b((?:in|after)\s+(?:${AMOUNT_RE})\s+(?:${UNIT_RE})(?:\s+from\s+now)?|(?:${AMOUNT_RE})\s+(?:${UNIT_RE})\s+from\s+now)\b`,
      'i',
    ),
  ];
  // Prefer an explicitly cued phrase ("by tomorrow 6 PM") over any other
  // date-shaped words in the sentence.
  for (const re of patterns) {
    const cued = new RegExp(String.raw`\bby\s+${re.source}`, 'i').exec(text);
    if (cued) return cued[1]!;
  }
  for (const re of patterns) {
    const m = re.exec(text);
    if (m) return m[1]!;
  }
  return null;
}

/**
 * Extract an offset-before duration from free text ("…remind me 1 hour
 * before…") as milliseconds, or null when no such phrase is present.
 * Used as the deterministic fallback when the model omits `reminder_at`.
 */
export function extractBeforeOffsetMs(text: string): number | null {
  const m = new RegExp(String.raw`\b(${AMOUNT_RE})\s+(${UNIT_RE})\s+before\b`, 'i').exec(text);
  if (!m) return null;
  return durationPhraseToMs(m[1]!, m[2]!);
}

/**
 * Parse a bare clock-time token ("9", "09:30", "18:00", "6pm", "9:30 am").
 * Without a meridiem the value is read as 24-hour time (deterministic —
 * no guessing between 9 AM and 9 PM).
 */
const WORD_CLOCK: Record<string, { hours: number; minutes: number }> = {
  morning: { hours: 9, minutes: 0 },
  noon: { hours: 12, minutes: 0 },
  afternoon: { hours: 15, minutes: 0 },
  evening: { hours: 18, minutes: 0 },
  night: { hours: 21, minutes: 0 },
  midnight: { hours: 0, minutes: 0 },
};

function parseClockTime(token: string): { hours: number; minutes: number } | null {
  const word = WORD_CLOCK[token.trim().toLowerCase()];
  if (word) return { ...word };
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(token.trim());
  if (!m) return null;
  let hours = Number(m[1]);
  const minutes = m[2] !== undefined ? Number(m[2]) : 0;
  const meridiem = m[3]?.toLowerCase();
  if (meridiem === 'pm' && hours < 12) hours += 12;
  if (meridiem === 'am' && hours === 12) hours = 0;
  if (hours > 23 || minutes > 59) return null;
  return { hours, minutes };
}

/** Friendly IST rendering for user-facing error messages. */
function formatIst(d: Date): string {
  return d.toLocaleString('en-US', {
    timeZone: DEFAULT_TIMEZONE,
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZoneName: 'short',
  });
}

/**
 * Resolve a reminder timestamp deterministically on the backend.
 *
 * Accepted inputs (Asia/Kolkata unless an explicit offset is given):
 *   - Durations:            "in 2 hours", "after 30 minutes", "in two hours",
 *                           "5 minutes from now", "in 45 seconds"
 *   - Offset-before:        "1 hour before", "remind me 30 minutes before
 *                           the due date" (needs `baseDate` = due date),
 *                           "2 hours before tomorrow 6 PM"
 *   - Relative days:        "tomorrow", "tomorrow at 9 AM", "tomorrow 6 PM"
 *                           (the "at" is optional), "today at 18:00",
 *                           "day after tomorrow at 7pm",
 *                           "next monday at 8 am", "friday at 18:30",
 *                           "next week at 10", "next Friday 5 PM"
 *   - Date only:            "2026-10-24"        → 09:00 IST (default policy)
 *   - Naive date-time:      "2026-10-24T18:00"  → interpreted as IST
 *   - Explicit offset/Z:    "2026-10-24T18:00:00+05:30" / "...Z" → preserved
 *
 * Rejected (never invented, never silently shifted):
 *   - unparseable text          → { reason: 'invalid' }
 *   - times at or before now    → { reason: 'past' }
 *   - recurrence phrases        → { reason: 'unsupported' } (must be
 *     expressed through the explicit `recurrence` field, not free text)
 */
function resolveReminderTimeRaw(
  input: string,
  baseDate?: Date,
): ReminderResolution {
  const raw = input.trim().replace(/\.$/, '');
  if (!raw) {
    return reminderFail('invalid', 'The reminder time is empty.');
  }

  // Recurrence must be explicit (handled via the tool's `recurrence`
  // field), never resolved here as a one-time instant.
  if (/\b(every|recurring|weekly)\b/i.test(raw)) {
    return reminderFail(
      'unsupported',
      'Recurring reminder text must be passed via the explicit "recurrence" field, not as a timestamp.',
    );
  }

  const now = activeClock.now();

  // 0) Offset-before: "1 hour before" / "remind me 30 minutes before the
  //    due date" / "2 hours before tomorrow 6 PM". The base is the task due
  //    date (supplied by the tool executor) unless the phrase names its own
  //    base after "before". Without any base the phrase is meaningless, so
  //    reject it honestly instead of inventing a time.
  const beforeRe = new RegExp(
    String.raw`^(?:remind\s+me\s+)?(${AMOUNT_RE})\s+(${UNIT_RE})\s+before(?:\s+(.+))?$`,
    'i',
  );
  const before = beforeRe.exec(raw);
  if (before) {
    const ms = durationPhraseToMs(before[1]!, before[2]!);
    if (ms === null) {
      return reminderFail('invalid', `Could not understand the duration "${raw}".`);
    }
    const rest = before[3]?.trim();
    let base: Date | null = null;
    if (!rest || /^(the\s+)?(due|deadline|task|it)\b/i.test(rest)) {
      base = baseDate ?? null;
    } else {
      const sub = resolveReminderTime(rest);
      if (!sub.ok) return sub;
      base = sub.date;
    }
    if (!base) {
      return reminderFail(
        'invalid',
        `"${raw}" is relative to a due date, but no due date was provided. Pass the due date so the reminder can be scheduled before it.`,
      );
    }
    return { ok: true, date: new Date(base.getTime() - ms) };
  }

  // 1) Durations: "in 2 hours" / "after 30 minutes" / "5 minutes from now".
  //
  // All three phrasings must resolve — local models paraphrase
  // "in 1 minute" into "1 minute from now" before calling the tool; an
  // unhandled phrasing rejects an otherwise-valid reminder with
  // "Could not understand the reminder time ...".
  const durRe = new RegExp(
    String.raw`^(?:in\s+|after\s+)?(${AMOUNT_RE})\s+(${UNIT_RE})(?:\s+from\s+now)?$`,
    'i',
  );
  const dur = durRe.exec(raw) ?? null;
  if (dur) {
    const ms = durationPhraseToMs(dur[1]!, dur[2]!);
    if (ms === null) {
      return reminderFail('invalid', `Could not understand the duration "${raw}".`);
    }
    return { ok: true, date: new Date(now.getTime() + ms) };
  }

  // 2) Relative-day phrases with an optional time part. The "at" is
  //    optional — users (and models) say "tomorrow 6 PM" as often as
  //    "tomorrow at 6 PM"; both must resolve, never fall through to
  //    `new Date(...)` and fail as unparseable.
  const rel =
    /^(today|tomorrow|day after tomorrow|next week)(?:\s+(?:at\s+)?(.+))?$/i.exec(raw);
  if (rel) {
    const dayWord = rel[1]!.toLowerCase();
    const p = istParts(now);
    let target = p;
    if (dayWord === 'tomorrow') target = addIstDays(p, 1);
    else if (dayWord === 'day after tomorrow') target = addIstDays(p, 2);
    else if (dayWord === 'next week') target = addIstDays(p, 7);

    let hours = DEFAULT_REMINDER_HOUR;
    let minutes = 0;
    if (rel[2]) {
      const t = parseClockTime(rel[2]);
      if (!t) {
        return reminderFail(
          'invalid',
          `Could not understand the time "${rel[2]}" — use e.g. "9 AM", "18:00" or "6:30pm".`,
        );
      }
      hours = t.hours;
      minutes = t.minutes;
    }
    return { ok: true, date: istInstant(target.year, target.month, target.day, hours, minutes) };
  }

  // 3) Weekday phrases: "next monday at 8 am", "friday at 18:30",
  //    "next Friday 5 PM" (the "at" is optional, as above).
  const wd =
    /^(?:next\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tue|wed|thu|thurs|fri|sat)(?:\s+(?:at\s+)?(.+))?$/i.exec(
      raw,
    );
  if (wd) {
    const targetDow = WEEKDAYS[wd[1]!.toLowerCase()];
    if (targetDow === undefined) {
      return reminderFail('invalid', `Unknown weekday in "${raw}".`);
    }
    const p = istParts(now);
    const todayDow = istWeekday(p);
    // "monday" while it is already Monday → the NEXT occurrence (7 days).
    let daysAhead = (targetDow - todayDow + 7) % 7;
    if (daysAhead === 0) daysAhead = 7;
    const target = addIstDays(p, daysAhead);

    let hours = DEFAULT_REMINDER_HOUR;
    let minutes = 0;
    if (wd[2]) {
      const t = parseClockTime(wd[2]);
      if (!t) {
        return reminderFail(
          'invalid',
          `Could not understand the time "${wd[2]}" — use e.g. "8 AM" or "18:00".`,
        );
      }
      hours = t.hours;
      minutes = t.minutes;
    }
    return { ok: true, date: istInstant(target.year, target.month, target.day, hours, minutes) };
  }

  // 4) Date-only ISO ("2026-10-24") → 09:00 IST (default-time policy).
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (dateOnly) {
    const date = istInstant(
      Number(dateOnly[1]),
      Number(dateOnly[2]),
      Number(dateOnly[3]),
      DEFAULT_REMINDER_HOUR,
      0,
    );
    if (Number.isNaN(date.getTime())) {
      return reminderFail('invalid', `"${raw}" is not a valid date.`);
    }
    return { ok: true, date };
  }

  // 5) Naive date-time without offset ("2026-10-24T18:00[:ss]") → IST.
  const naive = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/.exec(raw);
  const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw);
  if (naive && !hasZone) {
    const date = istInstant(
      Number(naive[1]),
      Number(naive[2]),
      Number(naive[3]),
      Number(naive[4]),
      Number(naive[5]),
    );
    if (Number.isNaN(date.getTime())) {
      return reminderFail('invalid', `"${raw}" is not a valid date-time.`);
    }
    return { ok: true, date };
  }

  // 6) Anything else: standard parsing (explicit offsets / Z preserved).
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    return reminderFail(
      'invalid',
      `Could not understand the reminder time "${raw}". Use an ISO-8601 timestamp or a phrase like "tomorrow at 9 AM".`,
    );
  }
  return { ok: true, date: parsed };
}

/**
 * Public reminder-time resolution with stale-year repair: an explicit
 * timestamp in a PAST year whose same month/day/time in the CURRENT year
 * is still in the future is a training-cutoff hallucination (the model
 * meant a near-term date but stamped a cutoff year) — adopt the
 * current-year occurrence. When the current-year occurrence is also past,
 * the original date stands and the future-gate rejects it honestly.
 */
export function resolveReminderTime(
  input: string,
  baseDate?: Date,
): ReminderResolution {
  const resolved = resolveReminderTimeRaw(input, baseDate);
  if (!resolved.ok) return resolved;
  const now = activeClock.now();
  const parts = istDateTimeParts(resolved.date);
  const currentYear = istParts(now).year;
  if (parts.year >= currentYear) return resolved;
  const candidate = withIstYear(parts, currentYear);
  if (candidate.getTime() > now.getTime()) return { ok: true, date: candidate };
  return resolved;
}

/**
 * Task due-date resolution (chat tool path). Same phrases as reminders,
 * plus full stale-year repair: a due date stamped in a past year is
 * re-anchored to its NEXT occurrence (this year when still future, else
 * next year) so "tomorrow 6 PM" emitted as a cutoff-year timestamp still
 * lands tomorrow instead of failing validation. Relative phrases never
 * reach the year repair — they resolve directly against the live clock.
 */
export function resolveDueDateTime(input: string): ReminderResolution {
  const resolved = resolveReminderTime(input);
  if (!resolved.ok) return resolved;
  const now = activeClock.now();
  const parts = istDateTimeParts(resolved.date);
  const currentYear = istParts(now).year;
  if (parts.year >= currentYear) return resolved;
  let candidate = withIstYear(parts, currentYear);
  if (candidate.getTime() <= now.getTime()) {
    candidate = withIstYear(parts, currentYear + 1);
  }
  return { ok: true, date: candidate };
}

/**
 * Final gate shared by API and AI-tool paths: resolution must succeed
 * AND land in the future. Returns the canonical UTC ISO string on success.
 * `baseDate` (the task due date) anchors "1 hour before" phrases.
 */
export function resolveFutureReminderTime(
  input: string,
  baseDate?: Date,
): { ok: true; iso: string } | { ok: false; reason: 'invalid' | 'past' | 'unsupported'; message: string } {
  const resolved = resolveReminderTime(input, baseDate);
  if (!resolved.ok) return resolved;
  if (resolved.date.getTime() <= activeClock.now().getTime()) {
    return {
      ok: false,
      reason: 'past',
      message: `The reminder time ${formatIst(resolved.date)} is in the past. Please choose a future time.`,
    };
  }
  return { ok: true, iso: resolved.date.toISOString() };
}

/** Render an instant in Asia/Kolkata for display (API/emails/tests). */
export function formatInIst(d: Date): string {
  return d.toLocaleString('en-US', {
    timeZone: DEFAULT_TIMEZONE,
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
    timeZoneName: 'short',
  });
}
