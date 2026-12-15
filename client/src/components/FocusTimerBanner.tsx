/**
 * src/components/FocusTimerBanner.tsx
 * -----------------------------------
 * Live 25-minute Pomodoro banner (Pass 3), shown in the workspace header
 * while a focus session is active. Purely presentational: all timer
 * state lives in `useFocusStore` (see there for the countdown/chime).
 *
 * Controls: Pause/Resume toggle, Reset (back to 25:00, ticking), Stop (×).
 * On finish (00:00) a one-click "Mark Completed" marks the focused task
 * done via the task store and clears the session.
 */

'use client';

import { CheckCircle2, Pause, Play, RotateCcw, Timer, X } from 'lucide-react';
import { useFocusStore, POMODORO_SECONDS } from '@/store/useFocusStore';
import { useTaskStore } from '@/store/useTaskStore';

function formatClock(totalSeconds: number): string {
  const mm = String(Math.floor(totalSeconds / 60)).padStart(2, '0');
  const ss = String(totalSeconds % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

export function FocusTimerBanner() {
  const taskId = useFocusStore((state) => state.taskId);
  const title = useFocusStore((state) => state.title);
  const remainingSeconds = useFocusStore((state) => state.remainingSeconds);
  const running = useFocusStore((state) => state.running);
  const finished = useFocusStore((state) => state.finished);
  const pause = useFocusStore((state) => state.pause);
  const resume = useFocusStore((state) => state.resume);
  const reset = useFocusStore((state) => state.reset);
  const stop = useFocusStore((state) => state.stop);

  if (!taskId) return null;

  const handleMarkCompleted = async () => {
    await useTaskStore.getState().updateTaskStatus(taskId, 'done');
    stop();
  };

  return (
    <div
      role="region"
      aria-label="Focus timer"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-white/[0.08] bg-neutral-950/90 px-4 py-2 text-white backdrop-blur-md sm:px-6"
    >
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted">
        <Timer className="h-4 w-4" aria-hidden="true" />
        Focusing
      </span>
      <span className="min-w-0 truncate text-sm font-medium">{title}</span>

      {/* Circular countdown progress ring */}
      <svg width="36" height="36" viewBox="0 0 36 36" className="-rotate-90 shrink-0" aria-hidden="true">
        <circle cx="18" cy="18" r="15" fill="none" stroke="rgba(255,255,255,0.15)" strokeWidth="3" />
        <circle
          cx="18"
          cy="18"
          r="15"
          fill="none"
          stroke="var(--accent-primary)"
          strokeWidth="3"
          strokeLinecap="round"
          strokeDasharray={2 * Math.PI * 15}
          strokeDashoffset={2 * Math.PI * 15 * (1 - remainingSeconds / POMODORO_SECONDS)}
        />
      </svg>

      <span
        className="font-mono text-lg font-semibold tabular-nums"
        aria-label={finished ? 'Time is up' : 'Time remaining'}
      >
        {formatClock(remainingSeconds)}
      </span>

      {finished ? (
        <span className="inline-flex items-center gap-2">
          <span className="text-xs font-medium text-amber-300">Time&apos;s up!</span>
          <button
            type="button"
            onClick={handleMarkCompleted}
            className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-2.5 py-1 text-xs font-semibold text-white hover:bg-emerald-400"
          >
            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
            Mark Completed
          </button>
        </span>
      ) : (
        <span className="inline-flex items-center gap-1.5">
          {running ? (
            <button
              type="button"
              onClick={pause}
              className="inline-flex items-center gap-1 rounded-lg bg-white/10 px-2.5 py-1 text-xs font-medium hover:bg-white/20"
            >
              <Pause className="h-3.5 w-3.5" aria-hidden="true" />
              Pause
            </button>
          ) : (
            <button
              type="button"
              onClick={resume}
              className="inline-flex items-center gap-1 rounded-lg bg-white/10 px-2.5 py-1 text-xs font-medium hover:bg-white/20"
            >
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
              Resume
            </button>
          )}
          <button
            type="button"
            onClick={reset}
            className="inline-flex items-center gap-1 rounded-lg bg-white/10 px-2.5 py-1 text-xs font-medium hover:bg-white/20"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            Reset
          </button>
        </span>
      )}

      <button
        type="button"
        onClick={stop}
        aria-label="Stop focus timer"
        className="ml-auto inline-flex h-7 w-7 items-center justify-center rounded-lg bg-white/10 hover:bg-white/20"
      >
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
}

export default FocusTimerBanner;
