/**
 * src/components/reminders/ReminderPanel.tsx
 * -----------------------------------------
 * Reminder management panel (Milestone 2) — rendered above the Kanban
 * board in the right pane.
 *
 * VISUAL DISTINCTION (important): reminders keep their own status pills,
 * deliberately different from task due dates (slate Clock line on each
 * task card). A reminder is a scheduled EMAIL notification; a due date
 * is a deadline — the UI never merges them. Surfaces/borders use the
 * shared muted hairline tokens (no bright violet/white chrome).
 *
 * States covered:
 * - loading      → spinner while the list fetches
 * - empty        → friendly "no reminders yet" message
 * - error        → alert banner with Dismiss (fetch/create/reschedule/cancel)
 * - success      → transient confirmation after create/reschedule/cancel
 * - delivery     → per-reminder status pill; FAILED rows show the real
 *                  failure_reason (never rendered as delivered)
 *
 * Mutations: create (any time), reschedule + cancel (pending only — the
 * API returns 409 otherwise, and the buttons are hidden for other states).
 */

'use client';

import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { format } from 'date-fns';
import { Bell, BellRing, Loader2, AlertCircle, XCircle, CheckCircle2, Music, Pencil, Phone, Trash2, Upload } from 'lucide-react';
import { useReminderStore } from '@/store/useReminderStore';
import {
  requestNotificationPermission,
  triggerTestCallAlert,
} from '@/hooks/useReminderCallAlert';
import {
  getCustomRingtoneName,
  getStoredRingtoneChoice,
  hasCustomRingtone,
  hasCustomRingtoneAsync,
  previewRingtone,
  removeCustomRingtone,
  saveCustomRingtone,
  setRingtoneChoice,
  unlockAudio,
  type RingtoneHandle,
  type RingtoneId,
} from '@/utils/ringtonePlayer';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import type { Reminder, ReminderStatus } from '@/types';

// ---------------------------------------------------------------------------
// Status presentation
// ---------------------------------------------------------------------------

const STATUS_STYLES: Record<ReminderStatus, { label: string; className: string }> = {
  pending: { label: 'Scheduled', className: 'bg-accentsoft text-accent ring-1 ring-line' },
  claimed: { label: 'Sending…', className: 'border border-amber-500/25 bg-amber-500/15 text-amber-600' },
  sent: {
    label: 'Delivered',
    className: 'border border-emerald-500/25 bg-emerald-500/15 text-emerald-600',
  },
  failed: { label: 'Failed', className: 'border border-red-500/25 bg-red-500/15 text-red-600' },
  cancelled: { label: 'Cancelled', className: 'bg-subtle text-muted ring-1 ring-line' },
};

function StatusPill({ status }: { status: ReminderStatus }) {
  const style = STATUS_STYLES[status];
  return (
    <span
      data-status={status}
      className={`inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ${style.className}`}
    >
      {style.label}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Convert a `datetime-local` value ("2026-11-05T18:00") into an ISO-8601
 * string with an explicit offset (what the API schema requires).
 */
function localValueToIso(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toISOString();
}

/**
 * "Enable Alerts" bell: grants OS desktop-notification permission so due
 * reminders can banner outside the tab. Label flips to "Alerts Enabled"
 * once granted; unsupported browsers get a disabled, explained button.
 */
function NotificationAlertsButton() {
  const [permission, setPermission] = useState<NotificationPermission | 'unsupported'>(
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported',
  );
  const granted = permission === 'granted';

  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      onClick={() => void requestNotificationPermission().then(setPermission)}
      disabled={granted || permission === 'unsupported'}
      aria-label="Enable Alerts"
      title={
        permission === 'unsupported'
          ? 'Desktop notifications are not supported in this browser'
          : granted
            ? 'Desktop alerts are on'
            : 'Allow desktop notifications for reminder calls'
      }
      className="h-7 shrink-0 px-2 text-[11px]"
    >
      {granted ? (
        <BellRing className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />
      ) : (
        <Bell className="h-3.5 w-3.5" aria-hidden="true" />
      )}
      <span className="hidden sm:inline">{granted ? 'Alerts Enabled' : 'Enable Alerts'}</span>
    </Button>
  );
}

/**
 * Ringtone control: preset selector (Classic / Marimba / Pulse /
 * Custom), full-song upload (≤ 25 MB, stored in IndexedDB) and
 * one-click remove. Uploading switches to Custom, shows a
 * "🎵 Song loaded" badge and plays a 3-second preview; the chosen
 * ringtone is what incoming/test calls ring with.
 */
function RingtoneSelector() {
  const [hasCustom, setHasCustom] = useState<boolean>(() => hasCustomRingtone());
  const [customName, setCustomName] = useState<string | null>(() => getCustomRingtoneName());
  const [choice, setChoice] = useState<RingtoneId>(() => {
    const stored = getStoredRingtoneChoice();
    return stored === 'custom' && !hasCustomRingtone() ? 'classic' : stored;
  });
  const [error, setError] = useState<string | null>(null);
  const previewRef = useRef<RingtoneHandle | null>(null);

  useEffect(() => () => previewRef.current?.stop(), []);

  // Authoritative existence check in IndexedDB (the sync probe only sees
  // localStorage hints): corrects the selector if the song is gone.
  useEffect(() => {
    let cancelled = false;
    void hasCustomRingtoneAsync().then((ok) => {
      if (cancelled) return;
      setHasCustom(ok);
      if (ok) {
        setCustomName(getCustomRingtoneName());
      } else if (getStoredRingtoneChoice() === 'custom') {
        setChoice('classic');
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const playPreview = (id: RingtoneId) => {
    // The click/change that got us here is a user gesture — creating and
    // resuming the AudioContext inside it defeats autoplay suspension.
    unlockAudio();
    previewRef.current?.stop();
    previewRef.current = previewRingtone(id, 3000);
  };

  const handleSelect = (e: ChangeEvent<HTMLSelectElement>) => {
    const id = e.target.value as RingtoneId;
    setChoice(id);
    setRingtoneChoice(id);
    setError(null);
    playPreview(id);
  };

  const handleFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const result = await saveCustomRingtone(file);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setError(null);
    setHasCustom(true);
    setCustomName(result.name);
    setChoice('custom');
    playPreview('custom');
  };

  const handleRemoveCustom = async () => {
    await removeCustomRingtone();
    setHasCustom(false);
    setCustomName(null);
    setChoice('classic');
    setError(null);
    playPreview('classic');
  };

  return (
    <>
      <span className="inline-flex items-center gap-1.5">
        <Music className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
        <label className="sr-only" htmlFor="deeksh-ringtone-select">
          Ringtone
        </label>
        <select
          id="deeksh-ringtone-select"
          aria-label="Ringtone"
          value={choice}
          onChange={handleSelect}
          className="h-7 rounded-md border border-line bg-subtle px-1 text-[11px] text-ink2 hover:bg-elevated focus:outline-none focus-visible:ring-1 focus-visible:ring-accent"
        >
          <option value="classic">Classic</option>
          <option value="marimba">Marimba</option>
          <option value="pulse">Pulse</option>
          <option value="custom" disabled={!hasCustom}>
            {hasCustom ? `🎵 ${customName ?? 'Custom'}` : 'Custom'}
          </option>
        </select>
        <label
          className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[11px] font-medium text-ink2 transition-colors hover:bg-subtle hover:text-ink"
          title="Upload your own ringtone (.mp3, .wav, .ogg or .m4a, up to 25 MB)"
        >
          <Upload className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="hidden sm:inline">Upload .mp3</span>
          <input
            type="file"
            accept="audio/*"
            aria-label="Upload .mp3"
            className="sr-only"
            onChange={(e) => void handleFile(e)}
          />
        </label>
        {hasCustom && choice === 'custom' && (
          <span
            role="status"
            title={customName ? `Custom song loaded: ${customName}` : 'Custom song loaded'}
            className="inline-flex h-6 max-w-[170px] items-center truncate rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 text-[10px] font-medium text-emerald-600"
          >
            🎵 Song loaded
          </span>
        )}
        {hasCustom && (
          <button
            type="button"
            onClick={() => void handleRemoveCustom()}
            aria-label="Remove Custom"
            title={customName ? `Remove custom ringtone (${customName})` : 'Remove custom ringtone'}
            className="inline-flex h-7 items-center gap-1 rounded-md px-1.5 text-[11px] font-medium text-red-500 transition-colors hover:bg-red-500/10"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">Remove</span>
          </button>
        )}
      </span>
      {error && (
        <span role="alert" className="w-full basis-full text-right text-[10px] text-red-500">
          {error}
        </span>
      )}
    </>
  );
}

/** Smallest allowed datetime-local value: now (server enforces future). */
function nowLocalValue(): string {
  const d = new Date(Date.now() + 60_000); // 1 minute ahead as a safe floor
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// ---------------------------------------------------------------------------
// Create form
// ---------------------------------------------------------------------------

function ReminderCreateForm() {
  const createReminder = useReminderStore((s) => s.createReminder);
  const isMutating = useReminderStore((s) => s.isMutating);
  const clearSuccess = useReminderStore((s) => s.clearSuccess);

  const [title, setTitle] = useState('');
  const [when, setWhen] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    clearSuccess();

    const trimmed = title.trim();
    if (!trimmed) {
      setLocalError('Give the reminder a title.');
      return;
    }
    const iso = localValueToIso(when);
    if (!iso) {
      setLocalError('Pick a date and time.');
      return;
    }
    if (new Date(iso).getTime() <= Date.now()) {
      setLocalError('The reminder time must be in the future.');
      return;
    }
    setLocalError(null);

    const created = await createReminder({ title: trimmed, reminder_at: iso });
    if (created) {
      setTitle('');
      setWhen('');
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="flex flex-col gap-2 rounded-xl border border-line bg-elevated/70 p-3 sm:flex-row sm:items-end"
      aria-label="Schedule a new reminder"
    >
      <label className="flex-1">
        <span className="mb-1 block text-[11px] font-medium text-muted">Reminder for</span>
        <Input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="e.g. Call the dentist"
          maxLength={500}
          className="h-9 bg-elevated text-xs"
          aria-label="Reminder title"
        />
      </label>
      <label>
        <span className="mb-1 block text-[11px] font-medium text-muted">Email me at</span>
        <Input
          type="datetime-local"
          value={when}
          onChange={(e) => setWhen(e.target.value)}
          min={nowLocalValue()}
          className="h-9 bg-elevated text-xs"
          aria-label="Reminder time"
        />
      </label>
      <Button
        type="submit"
        size="sm"
        isLoading={isMutating}
        className="h-9 shrink-0 bg-accent text-xs text-white hover:opacity-90"
      >
        <Bell className="h-3.5 w-3.5" aria-hidden="true" />
        Schedule
      </Button>
      {localError && (
        <p role="alert" className="w-full text-[11px] text-red-600 sm:basis-full">
          {localError}
        </p>
      )}
    </form>
  );
}

// ---------------------------------------------------------------------------
// Single reminder row
// ---------------------------------------------------------------------------

interface ReminderRowProps {
  reminder: Reminder;
}

function ReminderRow({ reminder }: ReminderRowProps) {
  const cancelReminder = useReminderStore((s) => s.cancelReminder);
  const deleteReminder = useReminderStore((s) => s.deleteReminder);
  const rescheduleReminder = useReminderStore((s) => s.rescheduleReminder);
  const isMutating = useReminderStore((s) => s.isMutating);

  const [rescheduling, setRescheduling] = useState(false);
  const [newWhen, setNewWhen] = useState('');

  const isPending = reminder.status === 'pending';

  const handleReschedule = async () => {
    const iso = localValueToIso(newWhen);
    if (!iso || new Date(iso).getTime() <= Date.now()) return;
    const updated = await rescheduleReminder(reminder.id, { reminder_at: iso });
    if (updated) {
      setRescheduling(false);
      setNewWhen('');
    }
  };

  return (
    <li
      className="rounded-xl border border-line/60 bg-elevated p-3 shadow-sm"
      data-status={reminder.status}
    >
      <div className="flex items-start gap-2">
        <Bell className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <p className="truncate text-xs font-medium text-ink">{reminder.title}</p>
            <span className="flex shrink-0 items-center gap-1">
              <StatusPill status={reminder.status} />
              <button
                type="button"
                onClick={() => void deleteReminder(reminder.id)}
                disabled={isMutating}
                aria-label={`Delete reminder "${reminder.title}"`}
                className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted transition-colors hover:bg-red-500/10 hover:text-red-500 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </span>
          </div>

          {/* Delivery time — muted, distinct from the slate due-date line. */}
          <p className="mt-1 text-[11px] text-muted">
            Email · {format(new Date(reminder.reminder_at), 'MMM d, yyyy · h:mm a')}
          </p>

          {/* Honest delivery outcome — only shown when meaningful. */}
          {reminder.status === 'sent' && reminder.sent_at && (
            <p className="mt-1 flex items-center gap-1 text-[11px] text-emerald-600">
              <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
              Delivered {format(new Date(reminder.sent_at), 'MMM d · h:mm a')}
            </p>
          )}
          {reminder.status === 'failed' && (
            <p className="mt-1 text-[11px] text-red-600">
              Delivery failed
              {reminder.failure_reason ? ` — ${reminder.failure_reason}` : '.'}
            </p>
          )}
          {reminder.status === 'cancelled' && (
            <p className="mt-1 text-[11px] text-muted">Cancelled before delivery.</p>
          )}
          {reminder.status === 'pending' && (
            <p className="mt-1 text-[11px] text-muted">
              Will be emailed at the time above.
              {reminder.attempts > 0
                ? ` Retry ${reminder.attempts}/${reminder.max_attempts} pending.`
                : ''}
            </p>
          )}
        </div>
      </div>

      {/* Actions — reschedule/cancel only for pending reminders (the API
          rejects other states with 409, and we don't offer doomed buttons). */}
      {isPending && (
        <div className="mt-2 flex items-center justify-end gap-2 border-t border-line pt-2">
          {rescheduling ? (
            <>
              <Input
                type="datetime-local"
                value={newWhen}
                onChange={(e) => setNewWhen(e.target.value)}
                min={nowLocalValue()}
                className="h-7 w-[170px] px-2 text-[11px]"
                aria-label="New reminder time"
              />
              <Button
                size="sm"
                variant="outline"
                className="h-7 px-2 text-[11px]"
                onClick={handleReschedule}
                disabled={isMutating}
              >
                Save
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-[11px]"
                onClick={() => setRescheduling(false)}
              >
                Keep
              </Button>
            </>
          ) : (
            <>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-[11px]"
                onClick={() => setRescheduling(true)}
                aria-label={`Reschedule reminder "${reminder.title}"`}
              >
                <Pencil className="h-3 w-3" aria-hidden="true" />
                Reschedule
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-[11px] text-red-500 hover:bg-red-50 hover:text-red-600"
                onClick={() => void cancelReminder(reminder.id)}
                disabled={isMutating}
                aria-label={`Cancel reminder "${reminder.title}"`}
              >
                <XCircle className="h-3 w-3" aria-hidden="true" />
                Cancel
              </Button>
            </>
          )}
        </div>
      )}
    </li>
  );
}

// ---------------------------------------------------------------------------
// Panel
// ---------------------------------------------------------------------------

export function ReminderPanel() {
  const reminders = useReminderStore((s) => s.reminders);
  const isLoading = useReminderStore((s) => s.isLoading);
  const error = useReminderStore((s) => s.error);
  const successMessage = useReminderStore((s) => s.successMessage);
  const fetchReminders = useReminderStore((s) => s.fetchReminders);
  const clearError = useReminderStore((s) => s.clearError);
  const clearSuccess = useReminderStore((s) => s.clearSuccess);

  // Load reminders on first mount (same pattern as the Kanban board).
  useEffect(() => {
    void fetchReminders();
  }, [fetchReminders]);

  // Split: upcoming (pending/claimed, future first) vs history.
  const upcoming = reminders
    .filter((r) => r.status === 'pending' || r.status === 'claimed')
    .sort((a, b) => (a.reminder_at < b.reminder_at ? -1 : 1));
  const history = reminders
    .filter((r) => r.status !== 'pending' && r.status !== 'claimed')
    .sort((a, b) => (a.reminder_at > b.reminder_at ? -1 : 1));

  return (
    <section
      aria-label="Reminders"
      className="mb-4 rounded-xl border border-line bg-elevated p-4"
    >
      {/* Header */}
      <div className="mb-3 flex items-center gap-2">
        <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-accentsoft">
          <Bell className="h-4 w-4 text-accent" aria-hidden="true" />
        </div>
        <h3 className="text-xs font-semibold text-ink">Email Reminders</h3>
        <span className="hidden text-[10px] font-medium text-muted lg:inline">
          scheduled notifications — not due dates
        </span>
        <span className="ml-auto flex flex-wrap items-center justify-end gap-1.5">
          <RingtoneSelector />
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              unlockAudio();
              triggerTestCallAlert();
            }}
            aria-label="Test Call"
            title="Preview the incoming-call reminder alert"
            className="h-7 shrink-0 px-2 text-[11px]"
          >
            <Phone className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">Test Call</span>
          </Button>
          <NotificationAlertsButton />
        </span>
      </div>

      {/* Error banner */}
      {error && (
        <div
          role="alert"
          className="mb-3 flex items-center gap-2 rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-xs text-red-600"
        >
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="flex-1">{error}</span>
          <button
            type="button"
            onClick={() => {
              clearError();
              void fetchReminders();
            }}
            className="font-medium underline hover:no-underline"
          >
            Retry
          </button>
          <button
            type="button"
            onClick={clearError}
            className="font-medium underline hover:no-underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Success confirmation */}
      {successMessage && (
        <div
          role="status"
          className="mb-3 flex items-center gap-2 rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-600"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="flex-1">{successMessage}</span>
          <button
            type="button"
            onClick={clearSuccess}
            className="font-medium underline hover:no-underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Create form */}
      <ReminderCreateForm />

      {/* List states */}
      {isLoading && reminders.length === 0 ? (
        <div className="flex items-center justify-center gap-2 py-6 text-xs text-muted">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          Loading reminders…
        </div>
      ) : reminders.length === 0 ? (
        <p className="py-6 text-center text-xs text-muted">
          No reminders yet — schedule one above, or ask DEEKSH AI in chat
          (&quot;remind me tomorrow at 9 AM&quot;).
        </p>
      ) : (
        <div className="space-y-4">
          {upcoming.length > 0 && (
            <div>
              <h4 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted">
                Upcoming
              </h4>
              <ul className="space-y-2">
                {upcoming.map((r) => (
                  <ReminderRow key={r.id} reminder={r} />
                ))}
              </ul>
            </div>
          )}
          {history.length > 0 && (
            <div>
              <h4 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted">
                Delivery history
              </h4>
              <ul className="space-y-2">
                {history.map((r) => (
                  <ReminderRow key={r.id} reminder={r} />
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

export default ReminderPanel;
