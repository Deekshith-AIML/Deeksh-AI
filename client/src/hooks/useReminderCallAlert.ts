/**
 * src/hooks/useReminderCallAlert.ts
 * ---------------------------------
 * Real-time reminder watcher for the in-app "incoming call" experience.
 *
 * Read-only subscription to `useReminderStore`: polls `fetchReminders()`
 * every 15s and checks on the client clock every 1s whether any pending
 * reminder is due (`reminder_at <= now`) and neither acknowledged
 * (`localStorage` `deeksh_ack_reminders`) nor locally snoozed. The first
 * due reminder becomes `activeCallReminder` (the modal rings), and — when
 * Notification permission is granted — an OS desktop banner is shown
 * (`requireInteraction`, tagged by reminder id; clicking focuses the tab).
 *
 * Everything here is additive frontend-only: no store files are modified,
 * snooze reuses the store's existing `rescheduleReminder` action, and
 * every browser API (Notification, localStorage, AudioContext consumer)
 * is guarded so SSR/jsdom/unsupported browsers degrade silently.
 */

'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useReminderStore } from '@/store/useReminderStore';
import type { Reminder } from '@/types';

/** localStorage key holding the JSON array of acknowledged reminder ids. */
export const ACK_STORAGE_KEY = 'deeksh_ack_reminders';
/** localStorage key holding `{ [reminderId]: snoozedUntilMs }`. */
export const SNOOZE_STORAGE_KEY = 'deeksh_snoozed_reminders';
/** Window event the "Test Call" button dispatches to preview the alert. */
export const TEST_CALL_EVENT = 'deeksh:test-reminder-call';
/** Reminders are re-fetched this often (fresh due times arrive). */
export const POLL_FETCH_MS = 15_000;
/** The due check itself runs this often on the client clock. */
export const DUE_CHECK_MS = 1_000;
/** Snooze duration offered by the call modal. */
export const SNOOZE_MS = 5 * 60_000;

// ---------------------------------------------------------------------------
// Acknowledgement / snooze persistence (localStorage, all guarded)
// ---------------------------------------------------------------------------

export function loadAcknowledgedIds(): string[] {
  try {
    const raw = window.localStorage.getItem(ACK_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

export function acknowledgeReminder(id: string): void {
  try {
    const ids = loadAcknowledgedIds();
    if (!ids.includes(id)) ids.push(id);
    window.localStorage.setItem(ACK_STORAGE_KEY, JSON.stringify(ids));
  } catch {
    // Storage unavailable (privacy mode) — dismissal still closes the modal.
  }
}

export function loadSnoozedUntil(): Record<string, number> {
  try {
    const raw = window.localStorage.getItem(SNOOZE_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

export function snoozeReminderLocally(id: string, untilMs: number): void {
  try {
    const map = loadSnoozedUntil();
    map[id] = untilMs;
    window.localStorage.setItem(SNOOZE_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Storage unavailable — the rescheduled server time still guards re-ring.
  }
}

// ---------------------------------------------------------------------------
// Due detection (pure — unit-tested directly)
// ---------------------------------------------------------------------------

export function isReminderDue(
  reminder: Reminder,
  nowMs: number,
  acknowledged: ReadonlySet<string>,
  snoozedUntil: Readonly<Record<string, number>>,
): boolean {
  if (reminder.status !== 'pending') return false;
  if (acknowledged.has(reminder.id)) return false;
  const snoozedUntilMs = snoozedUntil[reminder.id];
  if (snoozedUntilMs !== undefined && snoozedUntilMs > nowMs) return false;
  const at = new Date(reminder.reminder_at).getTime();
  return Number.isFinite(at) && at <= nowMs;
}

/** Earliest due reminder, or null. Pure: inputs are explicit (no clock reads). */
export function findDueReminder(
  reminders: readonly Reminder[],
  nowMs: number,
  acknowledged: ReadonlySet<string>,
  snoozedUntil: Readonly<Record<string, number>>,
): Reminder | null {
  let best: Reminder | null = null;
  for (const r of reminders) {
    if (!isReminderDue(r, nowMs, acknowledged, snoozedUntil)) continue;
    if (!best || r.reminder_at < best.reminder_at) best = r;
  }
  return best;
}

// ---------------------------------------------------------------------------
// Test-call preview + OS notifications
// ---------------------------------------------------------------------------

export function makeTestReminder(nowMs: number = Date.now()): Reminder {
  const iso = new Date(nowMs).toISOString();
  return {
    id: 'test-call',
    user_id: '',
    task_id: null,
    title: 'Test reminder call from DEEKSH AI',
    reminder_at: iso,
    status: 'pending',
    attempts: 0,
    max_attempts: 3,
    next_attempt_at: iso,
    last_attempt_at: null,
    sent_at: null,
    failed_at: null,
    failure_reason: null,
    claimed_at: null,
    idempotency_key: null,
    created_at: iso,
    updated_at: iso,
  };
}

/** Dispatch the preview event the mounted modal listens for. */
export function triggerTestCallAlert(reminder: Reminder = makeTestReminder()): void {
  try {
    window.dispatchEvent(new CustomEvent<Reminder>(TEST_CALL_EVENT, { detail: reminder }));
  } catch {
    // Non-browser environment — nothing to preview.
  }
}

export async function requestNotificationPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (typeof Notification === 'undefined') return 'unsupported';
  try {
    if (Notification.permission === 'granted' || Notification.permission === 'denied') {
      return Notification.permission;
    }
    return await Notification.requestPermission();
  } catch {
    return 'unsupported';
  }
}

function showDesktopNotification(reminder: Reminder): void {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  try {
    const banner = new Notification('📞 DEEKSH AI Reminder Call', {
      body: reminder.title,
      requireInteraction: true,
      tag: reminder.id,
    });
    banner.onclick = () => {
      try {
        window.focus();
      } catch {
        // Tab may already be focused.
      }
    };
  } catch {
    // Constructor missing/blocked (jsdom quirks) — the in-app modal still rings.
  }
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export interface UseReminderCallAlertReturn {
  /** The reminder currently ringing (modal should be open), or null. */
  activeCallReminder: Reminder | null;
  /** Mark acknowledged forever (localStorage) and close the call. */
  dismissReminder: (id: string) => void;
  /** Snooze 5 minutes (server reschedule + local guard) and close the call. */
  snoozeReminder: (id: string) => Promise<void>;
  /** Open a preview call immediately (used by the "Test Call" button). */
  triggerTestCall: () => void;
}

export function useReminderCallAlert(): UseReminderCallAlertReturn {
  const reminders = useReminderStore((s) => s.reminders);
  const fetchReminders = useReminderStore((s) => s.fetchReminders);
  const rescheduleReminder = useReminderStore((s) => s.rescheduleReminder);

  const [activeCallReminder, setActiveCallReminder] = useState<Reminder | null>(null);
  const activeIdRef = useRef<string | null>(null);
  const notifiedRef = useRef<Set<string>>(new Set());
  const remindersRef = useRef(reminders);
  remindersRef.current = reminders;

  const checkDue = useCallback(() => {
    if (activeIdRef.current !== null) return; // a call is already on screen
    const due = findDueReminder(
      remindersRef.current,
      Date.now(),
      new Set(loadAcknowledgedIds()),
      loadSnoozedUntil(),
    );
    if (!due) return;
    activeIdRef.current = due.id;
    setActiveCallReminder(due);
    if (!notifiedRef.current.has(due.id)) {
      notifiedRef.current.add(due.id);
      showDesktopNotification(due);
    }
  }, []);

  const closeActive = useCallback((id: string) => {
    if (activeIdRef.current === id) activeIdRef.current = null;
    setActiveCallReminder((curr) => (curr?.id === id ? null : curr));
  }, []);

  // Poll: fetch on mount + every 15s; due-check every 1s; instant check
  // whenever the reminder list changes.
  useEffect(() => {
    void fetchReminders();
    const fetchTimer = setInterval(() => {
      void fetchReminders();
    }, POLL_FETCH_MS);
    const checkTimer = setInterval(checkDue, DUE_CHECK_MS);
    return () => {
      clearInterval(fetchTimer);
      clearInterval(checkTimer);
    };
  }, [fetchReminders, checkDue]);

  useEffect(() => {
    checkDue();
  }, [reminders, checkDue]);

  // "Test Call" preview (dispatched by the Reminders header button).
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<Reminder | undefined>).detail;
      const reminder = detail && typeof detail === 'object' ? detail : makeTestReminder();
      activeIdRef.current = reminder.id;
      setActiveCallReminder(reminder);
      if (!notifiedRef.current.has(reminder.id)) {
        notifiedRef.current.add(reminder.id);
        showDesktopNotification(reminder);
      }
    };
    window.addEventListener(TEST_CALL_EVENT, handler);
    return () => window.removeEventListener(TEST_CALL_EVENT, handler);
  }, []);

  const dismissReminder = useCallback(
    (id: string) => {
      acknowledgeReminder(id);
      closeActive(id);
    },
    [closeActive],
  );

  const snoozeReminder = useCallback(
    async (id: string) => {
      const untilMs = Date.now() + SNOOZE_MS;
      snoozeReminderLocally(id, untilMs);
      const target = remindersRef.current.find((r) => r.id === id);
      // Real reminders snooze server-side too (existing reschedule action);
      // synthetic test calls stop at the local guard above.
      if (target && target.status === 'pending' && !id.startsWith('test-')) {
        try {
          await rescheduleReminder(id, { reminder_at: new Date(untilMs).toISOString() });
        } catch {
          // Local snooze guard still prevents an immediate re-ring.
        }
      }
      closeActive(id);
    },
    [closeActive, rescheduleReminder],
  );

  const triggerTestCall = useCallback(() => {
    triggerTestCallAlert();
  }, []);

  return { activeCallReminder, dismissReminder, snoozeReminder, triggerTestCall };
}
