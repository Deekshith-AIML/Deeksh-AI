/**
 * src/components/reminders/IncomingCallModal.tsx
 * ----------------------------------------------
 * "Incoming Call from DEEKSH AI" overlay — mobile-call-style alert that
 * rings when a reminder becomes due. Zero-cost, zero-setup:
 *   - ringtone: Web Audio dual-tone (440+480 Hz) bursts, no audio files,
 *     fully try/catch-guarded against autoplay policies;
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

/** Gentle dual-tone ring burst (440+480 Hz), scheduled with envelopes. */
function playRingBurst(ctx: AudioContext): void {
  const t = ctx.currentTime;
  for (const freq of [440, 480]) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(0.1, t + 0.05);
    gain.gain.setValueAtTime(0.1, t + 1.3);
    gain.gain.linearRampToValueAtTime(0, t + 1.7);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 1.8);
  }
}

export function IncomingCallModal(props: IncomingCallModalProps) {
  const controlled = props.reminder !== undefined;
  const watcher = useReminderCallAlert();
  const reminder: Reminder | null = controlled ? (props.reminder ?? null) : watcher.activeCallReminder;

  const [phase, setPhase] = useState<Phase>('ringing');
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [hiddenLocally, setHiddenLocally] = useState(false);
  const reminderId = reminder?.id ?? null;
  const spokenRef = useRef(false);

  // Reset per-call UI whenever a different reminder starts ringing.
  useEffect(() => {
    setPhase('ringing');
    setElapsedSeconds(0);
    setHiddenLocally(false);
    spokenRef.current = false;
  }, [reminderId]);

  // Ringtone while ringing. Every browser-API touch is guarded: autoplay
  // policies (suspended context) and missing AudioContext (jsdom/SSR)
  // must never throw.
  useEffect(() => {
    if (!reminder || phase !== 'ringing' || hiddenLocally) return;
    let ctx: AudioContext | null = null;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const burst = () => {
      if (stopped || !ctx) return;
      try {
        playRingBurst(ctx);
      } catch {
        // Scheduling failed — the next burst tick still retries harmlessly.
      }
      timer = setTimeout(burst, 4000);
    };

    try {
      const AC = window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      ctx = new AC();
      try {
        const resumed = ctx.resume?.() as unknown;
        if (resumed && typeof (resumed as Promise<void>).catch === 'function') {
          (resumed as Promise<void>).catch(() => {});
        }
      } catch {
        // Still suspended — bursts schedule silently; answering stops them.
      }
      burst();
    } catch {
      return;
    }

    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      try {
        void ctx?.close();
      } catch {
        // Already closed.
      }
    };
  }, [reminder, phase, hiddenLocally]);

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
    setPhase('answered'); // ringtone effect cleans up on phase change
    if (!spokenRef.current) {
      spokenRef.current = true;
      speakText(`Hi! Reminder from DEEKSH AI: ${reminder.title}.`);
    }
    props.onAnswer?.(reminder);
  };

  const handleDismiss = () => {
    stopSpeaking();
    if (!controlled) watcher.dismissReminder(reminder.id);
    if (props.onDismiss) props.onDismiss(reminder);
    else if (controlled) setHiddenLocally(true);
  };

  const handleSnooze = () => {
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
          </p>
        )}
      </div>
    </div>
  );
}

export default IncomingCallModal;
