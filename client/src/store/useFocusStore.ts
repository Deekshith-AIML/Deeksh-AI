/**
 * src/store/useFocusStore.ts
 * --------------------------
 * 25-minute Pomodoro focus timer tied to Kanban tasks (Pass 3).
 *
 * - `start(task)` moves a `todo` task to `in_progress` (optimistic store
 *   update) and begins a live 25:00 countdown.
 * - Tick handling lives here (single module-level interval) so the banner
 *   component is purely presentational; pause/resume/reset/stop just
 *   manipulate the interval + state.
 * - At 00:00 the timer finishes and plays a gentle Web-Audio chime
 *   (sine tones, zero dependencies, fully try/catch-guarded for
 *   headless/test environments without AudioContext).
 */

'use client';

import { create } from 'zustand';
import { useTaskStore } from './useTaskStore';
import type { Task } from '@/types';

/** One pomodoro: 25 minutes, in seconds. */
export const POMODORO_SECONDS = 25 * 60;

interface FocusState {
  taskId: string | null;
  title: string | null;
  /** Seconds remaining (1500 → 0). */
  remainingSeconds: number;
  running: boolean;
  /** True once the countdown reached 00:00 (awaiting Mark Completed). */
  finished: boolean;

  /** Focus a task: auto-advance todo → in_progress, start the countdown. */
  start: (task: Task) => void;
  pause: () => void;
  resume: () => void;
  /** Back to 25:00 and ticking again. */
  reset: () => void;
  /** Clear the session and the interval. */
  stop: () => void;
}

let tickHandle: ReturnType<typeof setInterval> | null = null;

function clearTick(): void {
  if (tickHandle !== null) {
    clearInterval(tickHandle);
    tickHandle = null;
  }
}

type FocusApi = {
  get: () => FocusState;
  set: (partial: Partial<FocusState>) => void;
};

function startTicking(api: FocusApi): void {
  clearTick();
  tickHandle = setInterval(() => {
    const s = api.get();
    if (!s.running) return;
    const next = s.remainingSeconds - 1;
    if (next <= 0) {
      clearTick();
      api.set({ remainingSeconds: 0, running: false, finished: true });
      playChime();
    } else {
      api.set({ remainingSeconds: next });
    }
  }, 1000);
}

/**
 * Gentle two-note chime via Web Audio (sine + gain envelope).
 * Zero dependencies; silently no-ops where AudioContext is unavailable
 * (SSR, headless tests, locked-down browsers).
 */
function playChime(): void {
  try {
    const win = window as unknown as {
      AudioContext?: typeof AudioContext;
      webkitAudioContext?: typeof AudioContext;
    };
    const Ctor = win.AudioContext ?? win.webkitAudioContext;
    if (!Ctor) return;

    const ctx = new Ctor();
    const notes = [523.25, 783.99]; // C5 → G5
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const t0 = ctx.currentTime + i * 0.35;
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(0.15, t0 + 0.05);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.55);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.6);
    });

    const closeSoon = () => {
      try {
        void ctx.close?.()?.catch?.(() => undefined);
      } catch {
        /* already closed */
      }
    };
    if (typeof window.setTimeout === 'function') {
      window.setTimeout(closeSoon, 1500);
    } else {
      closeSoon();
    }
  } catch {
    // No audio in this environment — the timer still finishes visually.
  }
}

export const useFocusStore = create<FocusState>((set, get) => {
  const api: FocusApi = { get, set };
  return {
    taskId: null,
    title: null,
    remainingSeconds: POMODORO_SECONDS,
    running: false,
    finished: false,

    start: (task) => {
      clearTick();
      // Auto-advance: focusing a todo task puts it in progress first.
      if (task.status === 'todo') {
        void useTaskStore.getState().updateTaskStatus(task.id, 'in_progress');
      }
      set({
        taskId: task.id,
        title: task.title,
        remainingSeconds: POMODORO_SECONDS,
        running: true,
        finished: false,
      });
      startTicking(api);
    },

    pause: () => {
      clearTick();
      set({ running: false });
    },

    resume: () => {
      const s = get();
      if (!s.taskId || s.finished) return;
      set({ running: true });
      startTicking(api);
    },

    reset: () => {
      const s = get();
      if (!s.taskId) return;
      set({ remainingSeconds: POMODORO_SECONDS, running: true, finished: false });
      startTicking(api);
    },

    stop: () => {
      clearTick();
      set({
        taskId: null,
        title: null,
        remainingSeconds: POMODORO_SECONDS,
        running: false,
        finished: false,
      });
    },
  };
});
