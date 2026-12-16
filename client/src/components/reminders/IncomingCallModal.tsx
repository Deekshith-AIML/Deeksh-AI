/**
 * src/components/reminders/IncomingCallModal.tsx
 * ----------------------------------------------
 * "Incoming Call from DEEKSH AI" overlay — mobile-call-style alert that
 * rings when a reminder becomes due. Zero-cost, zero-setup:
 *   - ringtone: user's chosen preset/custom track via
 *     `@/utils/ringtonePlayer` (`startRingtone()`), fully guarded;
 *   - spoken voice: existing `window.speechSynthesis` wrapper
 *     (`@/lib/speech`) reads "Hi! Reminder from DEEKSH AI: <title>.";
 *   - actions: Answer & Speak / Snooze 5m / Dismiss (ack persisted by
 *     the watcher hook so the reminder never re-rings).
 *
 * Mounted once, globally, inside the authenticated workspace
 * (`src/app/page.tsx`). Uncontrolled by default (driven by
 * `useReminderCallAlert`); `reminder` + callbacks props make it
 * controllable for tests/previews.
 */

'use client';

import { useEffect, useRef, useState } from 'react';
import { format } from 'date-fns';
import { Phone, PhoneOff, Clock3, X } from 'lucide-react';
import { useReminderCallAlert } from '@/hooks/useReminderCallAlert';
import { speakText, stopSpeaking } from '@/lib/speech';
import {
  RINGTONE_OPTIONS,
  getCustomRingtoneName,
  resolveActiveRingtone,
  startRingtone,
  unlockAudio,
  type RingtoneHandle,
} from '@/utils/ringtonePlayer';
import { LogoMark } from '@/components/LogoMark';
import type { Reminder } from '@/types';

export interface IncomingCallModalProps {
  /**
   * Controlled reminder. When `undefined` the modal uses the watcher
   * hook's active reminder; when provided (including `null`) the prop
   * wins — `null` renders nothing.
   */
  reminder?: Reminder | null;
  onAnswer?: (reminder: Reminder) => void;
  onSnooze?: (reminder: Reminder) => void;
  onDismiss?: (reminder: Reminder) => void;
}

type Phase = 'ringing' | 'answered';

function formatTimer(totalSeconds: number): string {
  const mm = String(Math.floor(totalSeconds / 60)).padStart(2, '0');
  const ss = String(totalSeconds % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

export function IncomingCallModal(props: IncomingCallModalProps) {
  const controlled = props.reminder !== undefined;
  const watcher = useReminderCallAlert();
  const reminder: Reminder | null = controlled ? (props.reminder ?? null) : watcher.activeCallReminder;

  const [phase, setPhase] = useState<Phase>('ringing');
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [hiddenLocally, setHiddenLocally] = useState(false);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [ringAttempt, setRingAttempt] = useState(0);
  const reminderId = reminder?.id ?? null;
  const spokenRef = useRef(false);
  const ringtoneRef = useRef<RingtoneHandle | null>(null);

  /** Stop the ringtone right now (Answer/Snooze/Dismiss/unmount). */
  const stopRinging = () => {
    try {
      ringtoneRef.current?.stop();
    } catch {
      // Already stopped.
    }
    ringtoneRef.current = null;
  };

  // Reset per-call UI whenever a different reminder starts ringing.
  useEffect(() => {
    setPhase('ringing');
    setElapsedSeconds(0);
    setHiddenLocally(false);
    setAudioBlocked(false);
    spokenRef.current = false;
  }, [reminderId]);

  // Chosen ringtone while ringing (preset synth or custom looped track,
  // via ringtonePlayer). Cleanup — including phase change to answered —
  // stops it immediately.
  useEffect(() => {
    if (!reminder || phase !== 'ringing' || hiddenLocally) return;
    ringtoneRef.current = startRingtone({ onBlockedChange: setAudioBlocked });
    return () => {
      stopRinging();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reminderId, phase, hiddenLocally, ringAttempt]);

  /**
   * Autoplay recovery: this click IS the user gesture the browser
   * requires — resume the shared context, then restart the ringtone.
   */
  const handleUnmute = () => {
    unlockAudio();
    stopRinging();
    setAudioBlocked(false);
    setRingAttempt((a) => a + 1);
  };

  // Live call timer once answered.
  useEffect(() => {
    if (phase !== 'answered') return;
    const timer = setInterval(() => setElapsedSeconds((s) => s + 1), 1000);
    return () => clearInterval(timer);
  }, [phase]);

  // Stop speech when the modal goes away (dismiss/snooze/unmount).
  useEffect(() => stopSpeaking, []);

  if (!reminder || hiddenLocally) return null;

  const handleAnswer = () => {
    stopRinging();
    setPhase('answered'); // ringtone effect cleanup is then a no-op
    if (!spokenRef.current) {
      spokenRef.current = true;
      speakText(`Hi! Reminder from DEEKSH AI: ${reminder.title}.`);
    }
    props.onAnswer?.(reminder);
  };

  const handleDismiss = () => {
    stopRinging();
    stopSpeaking();
    if (!controlled) watcher.dismissReminder(reminder.id);
    if (props.onDismiss) props.onDismiss(reminder);
    else if (controlled) setHiddenLocally(true);
  };

  const handleSnooze = () => {
    stopRinging();
    stopSpeaking();
    if (!controlled) void watcher.snoozeReminder(reminder.id);
    if (props.onSnooze) props.onSnooze(reminder);
    else if (controlled) setHiddenLocally(true);
  };

  const scheduledLabel = (() => {
    const d = new Date(reminder.reminder_at);
    return Number.isNaN(d.getTime()) ? '' : format(d, 'MMM d, yyyy · h:mm a');
  })();

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Incoming call from DEEKSH AI"
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
    >
      <div className="brief-surface w-full max-w-sm rounded-3xl p-6 shadow-elevated">
        {/* Caller identity */}
        <div className="flex flex-col items-center text-center">
          <div className="relative mb-4">
            {phase === 'ringing' && (
              <>
                <span className="absolute inset-0 animate-ping rounded-full bg-emerald-500/40" aria-hidden="true" />
                <span className="absolute -inset-3 animate-pulse rounded-full bg-indigo-500/20" aria-hidden="true" />
              </>
            )}
            <div className="relative flex h-20 w-20 items-center justify-center rounded-full bg-gradient-to-br from-emerald-500 to-indigo-600 shadow-glow">
              <LogoMark className="h-10 w-10" />
            </div>
          </div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-accent">
            DEEKSH AI • Reminder Call
          </p>
          <h2 className="mt-1.5 text-lg font-semibold leading-snug text-ink">{reminder.title}</h2>
          {scheduledLabel && (
            <p className="mt-1 flex items-center gap-1 text-xs text-muted">
              <Clock3 className="h-3.5 w-3.5" aria-hidden="true" />
              Scheduled {scheduledLabel}
            </p>
          )}
          <p role="status" className="mt-2 text-sm font-medium text-ink2">
            {phase === 'ringing' ? (
              <span className="animate-pulse">Incoming Call...</span>
            ) : (
              <span className="font-mono tabular-nums" data-testid="call-timer">
                {formatTimer(elapsedSeconds)}
              </span>
            )}
          </p>
          {phase === 'answered' && (
            <p className="mt-0.5 text-[11px] text-muted">Call connected — reminder read aloud</p>
          )}
        </div>

        {/* Autoplay-blocked recovery: browsers keep the ringtone silent
            until a user gesture — this button IS that gesture. */}
        {phase === 'ringing' && audioBlocked && (
          <button
            type="button"
            onClick={handleUnmute}
            aria-label="Tap to Unmute Ringtone"
            className="mt-4 flex w-full animate-pulse items-center justify-center gap-2 rounded-full bg-amber-500 px-4 py-2.5 text-sm font-semibold text-white shadow-lg shadow-amber-500/30 transition hover:bg-amber-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
          >
            🔊 Tap to Unmute Ringtone
          </button>
        )}

        {/* Actions */}
        <div className="mt-6 flex items-center justify-center gap-3">
          {phase === 'ringing' ? (
            <button
              type="button"
              onClick={handleAnswer}
              aria-label="Answer & Speak"
              className="inline-flex h-14 w-14 items-center justify-center rounded-full bg-emerald-500 text-white shadow-lg shadow-emerald-500/30 transition hover:bg-emerald-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300"
            >
              <Phone className="h-6 w-6" aria-hidden="true" />
            </button>
          ) : (
            <span
              aria-label="Answered"
              className="inline-flex h-14 w-14 items-center justify-center rounded-full bg-emerald-600/25 text-emerald-500 ring-1 ring-emerald-500/40"
            >
              <Phone className="h-6 w-6" aria-hidden="true" />
            </span>
          )}
          <button
            type="button"
            onClick={handleSnooze}
            className="inline-flex h-11 items-center gap-1.5 rounded-full border border-line bg-subtle px-4 text-xs font-medium text-ink2 transition hover:bg-elevated hover:text-ink"
          >
            <Clock3 className="h-4 w-4" aria-hidden="true" />
            Snooze 5m
          </button>
          <button
            type="button"
            onClick={handleDismiss}
            aria-label="Dismiss"
            className="inline-flex h-11 items-center gap-1.5 rounded-full border border-red-500/30 bg-red-500/10 px-4 text-xs font-medium text-red-500 transition hover:bg-red-500/20"
          >
            {phase === 'answered' ? (
              <PhoneOff className="h-4 w-4" aria-hidden="true" />
            ) : (
              <X className="h-4 w-4" aria-hidden="true" />
            )}
            Dismiss
          </button>
        </div>

        {phase === 'ringing' && (
          <p className="mt-4 text-center text-[11px] text-muted">
            Tap the green phone to hear your reminder spoken aloud.
            <span className="mt-0.5 block">
              Ringtone:{' '}
              {resolveActiveRingtone() === 'custom'
                ? (getCustomRingtoneName() ?? 'Custom Audio')
                : (RINGTONE_OPTIONS.find((o) => o.id === resolveActiveRingtone())?.label ?? 'Classic Dual-Tone')}
            </span>
          </p>
        )}
      </div>
    </div>
  );
}

export default IncomingCallModal;
