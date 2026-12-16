/**
 * src/utils/ringtonePlayer.ts
 * ---------------------------
 * Ringtone manager for the incoming-call reminder alert.
 *
 * Presets are synthesized live with the Web Audio API (zero files,
 * zero cost): `classic` dual-tone, `marimba` soft chime, `pulse`
 * modern beeps. A user-uploaded track (`.mp3`/`.wav`/`.ogg`, ≤ 2 MB)
 * is stored as a Data URL in localStorage (`deeksh_custom_ringtone`)
 * and played looped via `Audio`; any playback failure falls back
 * automatically to the `classic` synth. The selected choice persists
 * in `deeksh_ringtone_choice`.
 *
 * Every entry point is guarded for SSR/jsdom/autoplay restrictions:
 * missing APIs degrade to a silent no-op handle, never a throw.
 */

export type RingtoneId = 'classic' | 'marimba' | 'pulse' | 'custom';

export const RINGTONE_OPTIONS: Array<{ id: RingtoneId; label: string }> = [
  { id: 'classic', label: 'Classic Dual-Tone' },
  { id: 'marimba', label: 'Soft Marimba Chime' },
  { id: 'pulse', label: 'Modern Pulse' },
  { id: 'custom', label: 'Custom Audio' },
];

export const CUSTOM_RINGTONE_KEY = 'deeksh_custom_ringtone';
export const CUSTOM_RINGTONE_NAME_KEY = 'deeksh_custom_ringtone_name';
export const RINGTONE_CHOICE_KEY = 'deeksh_ringtone_choice';
export const MAX_CUSTOM_RINGTONE_BYTES = 2 * 1024 * 1024;
export const DEFAULT_RINGTONE: Exclude<RingtoneId, 'custom'> = 'classic';

export interface RingtoneHandle {
  /** Stop playback immediately (idempotent). */
  stop: () => void;
}

const NOOP_HANDLE: RingtoneHandle = { stop: () => {} };

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

export function getStoredRingtoneChoice(): RingtoneId {
  try {
    const raw = storage()?.getItem(RINGTONE_CHOICE_KEY);
    if (raw === 'classic' || raw === 'marimba' || raw === 'pulse' || raw === 'custom') {
      return raw;
    }
  } catch {
    // Fall through to the default.
  }
  return DEFAULT_RINGTONE;
}

export function setRingtoneChoice(choice: RingtoneId): void {
  try {
    storage()?.setItem(RINGTONE_CHOICE_KEY, choice);
  } catch {
    // Storage unavailable — choice simply won't persist.
  }
}

export function getCustomRingtoneDataUrl(): string | null {
  try {
    return storage()?.getItem(CUSTOM_RINGTONE_KEY) ?? null;
  } catch {
    return null;
  }
}

export function hasCustomRingtone(): boolean {
  return getCustomRingtoneDataUrl() !== null;
}

export function getCustomRingtoneName(): string | null {
  try {
    return storage()?.getItem(CUSTOM_RINGTONE_NAME_KEY) ?? null;
  } catch {
    return null;
  }
}

/** The ringtone that will actually play for a stored/requested choice. */
export function resolveActiveRingtone(choice: RingtoneId = getStoredRingtoneChoice()): RingtoneId {
  if (choice === 'custom') return hasCustomRingtone() ? 'custom' : DEFAULT_RINGTONE;
  return choice;
}

// ---------------------------------------------------------------------------
// Custom upload validation + storage
// ---------------------------------------------------------------------------

export interface RingtoneFileLike {
  name: string;
  size: number;
  type?: string;
}

const AUDIO_EXTENSIONS = ['.mp3', '.wav', '.ogg'];

/** Returns a friendly error message, or null when the file is acceptable. */
export function validateCustomRingtoneFile(file: RingtoneFileLike): string | null {
  if (file.size > MAX_CUSTOM_RINGTONE_BYTES) {
    const mb = (file.size / (1024 * 1024)).toFixed(1);
    return `That file is ${mb} MB — please choose an audio file under 2 MB.`;
  }
  const name = file.name.toLowerCase();
  const byExtension = AUDIO_EXTENSIONS.some((ext) => name.endsWith(ext));
  const byMime = typeof file.type === 'string' && file.type.startsWith('audio/');
  if (!byExtension && !byMime) {
    return 'Please choose an audio file (.mp3, .wav or .ogg).';
  }
  return null;
}

export type SaveCustomRingtoneResult =
  | { ok: true; name: string; size: number }
  | { ok: false; error: string };

/** Read + persist an uploaded audio file as a Data URL; selects `custom`. */
export async function saveCustomRingtone(
  file: Blob & { name?: string },
): Promise<SaveCustomRingtoneResult> {
  const name = file.name ?? 'custom-ringtone';
  const invalid = validateCustomRingtoneFile({ name, size: file.size, type: file.type });
  if (invalid) return { ok: false, error: invalid };

  const dataUrl = await new Promise<string | null>((resolve) => {
    try {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(file);
    } catch {
      resolve(null);
    }
  });
  if (!dataUrl) {
    return { ok: false, error: 'That file could not be read. Please try a different audio file.' };
  }

  try {
    storage()?.setItem(CUSTOM_RINGTONE_KEY, dataUrl);
    storage()?.setItem(CUSTOM_RINGTONE_NAME_KEY, name);
  } catch {
    return {
      ok: false,
      error: 'That ringtone could not be saved — browser storage is full. Try a shorter file.',
    };
  }
  setRingtoneChoice('custom');
  return { ok: true, name, size: file.size };
}

/** Remove the custom track and reset the choice back to a preset. */
export function removeCustomRingtone(): void {
  try {
    storage()?.removeItem(CUSTOM_RINGTONE_KEY);
    storage()?.removeItem(CUSTOM_RINGTONE_NAME_KEY);
  } catch {
    // Already gone.
  }
  if (getStoredRingtoneChoice() === 'custom') setRingtoneChoice(DEFAULT_RINGTONE);
}

// ---------------------------------------------------------------------------
// Synthesized presets (Web Audio, no files)
// ---------------------------------------------------------------------------

interface ToneSpec {
  freq: number;
  offset: number; // seconds from burst start
  duration: number; // seconds
  type: OscillatorType;
  peak: number;
}

function scheduleTone(ctx: AudioContext, spec: ToneSpec, baseTime: number): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  const start = baseTime + spec.offset;
  osc.type = spec.type;
  osc.frequency.value = spec.freq;
  // Attack/decay envelope (marimba-like pluck for short tones).
  gain.gain.setValueAtTime(0, start);
  gain.gain.linearRampToValueAtTime(spec.peak, start + 0.02);
  gain.gain.setValueAtTime(spec.peak, start + Math.max(0.02, spec.duration - 0.08));
  gain.gain.linearRampToValueAtTime(0, start + spec.duration);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(start);
  osc.stop(start + spec.duration + 0.05);
}

/** One burst of a preset; returns the full cycle length in ms. */
function playPresetBurst(ctx: AudioContext, preset: Exclude<RingtoneId, 'custom'>): number {
  const t = ctx.currentTime;
  if (preset === 'marimba') {
    // Soft descending chime: C6 → G5 → E5 → C5, gentle triangle plucks.
    const notes = [1046.5, 783.99, 659.25, 523.25];
    notes.forEach((freq, i) => {
      scheduleTone(ctx, { freq, offset: i * 0.16, duration: 0.55, type: 'triangle', peak: 0.12 }, t);
    });
    return 3000;
  }
  if (preset === 'pulse') {
    // Three short modern pulses, then a breath.
    for (let i = 0; i < 3; i += 1) {
      scheduleTone(ctx, { freq: 1046.5, offset: i * 0.28, duration: 0.16, type: 'sine', peak: 0.14 }, t);
    }
    return 2400;
  }
  // classic: US-style dual-tone ring (440 + 480 Hz) swell.
  for (const freq of [440, 480]) {
    scheduleTone(ctx, { freq, offset: 0, duration: 1.7, type: 'sine', peak: 0.1 }, t);
  }
  return 4000;
}

function startSynthRingtone(preset: Exclude<RingtoneId, 'custom'>): RingtoneHandle {
  let ctx: AudioContext | null = null;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const burst = () => {
    if (stopped || !ctx) return;
    let cycleMs = 4000;
    try {
      cycleMs = playPresetBurst(ctx, preset);
    } catch {
      cycleMs = 4000;
    }
    timer = setTimeout(burst, cycleMs);
  };

  try {
    const AC = window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return NOOP_HANDLE;
    ctx = new AC();
    try {
      const resumed = ctx.resume?.() as unknown;
      if (resumed && typeof (resumed as Promise<void>).catch === 'function') {
        (resumed as Promise<void>).catch(() => {});
      }
    } catch {
      // Suspended by autoplay policy — bursts schedule silently.
    }
    burst();
  } catch {
    return NOOP_HANDLE;
  }

  const synthCtx = ctx;
  return {
    stop: () => {
      if (stopped) return;
      stopped = true;
      if (timer) clearTimeout(timer);
      try {
        void synthCtx?.close();
      } catch {
        // Already closed.
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Custom audio playback (with automatic synth fallback)
// ---------------------------------------------------------------------------

function startCustomRingtone(dataUrl: string, durationMs?: number): RingtoneHandle {
  let audio: HTMLAudioElement | null = null;
  let fallback: RingtoneHandle | null = null;
  let stopped = false;
  let fellBack = false;

  const fallBack = () => {
    if (stopped || fellBack) return;
    fellBack = true;
    try {
      audio?.pause();
    } catch {
      // Nothing playing.
    }
    // The outer duration timer in startRingtone still calls stop(), which
    // stops this fallback too.
    fallback = startSynthRingtone(DEFAULT_RINGTONE);
  };

  try {
    if (typeof Audio === 'undefined') return NOOP_HANDLE;
    audio = new Audio(dataUrl);
    audio.loop = true;
    audio.addEventListener?.('error', fallBack);
    const played = audio.play() as unknown;
    if (played && typeof (played as Promise<void>).catch === 'function') {
      (played as Promise<void>).catch(fallBack);
    }
  } catch {
    if (!fellBack) {
      fellBack = true;
      return startSynthRingtone(DEFAULT_RINGTONE);
    }
    return NOOP_HANDLE;
  }

  const customAudio = audio;
  return {
    stop: () => {
      if (stopped) return;
      stopped = true;
      try {
        customAudio?.pause();
      } catch {
        // Already stopped.
      }
      try {
        if (customAudio) customAudio.currentTime = 0;
      } catch {
        // No-op in headless environments.
      }
      fallback?.stop();
    },
  };
}

// ---------------------------------------------------------------------------
// Public entry points
// ---------------------------------------------------------------------------

export interface StartRingtoneOptions {
  /** Force a specific ringtone instead of the stored choice. */
  choice?: RingtoneId;
  /** Auto-stop after this many ms (used for the 2-second preview). */
  durationMs?: number;
}

/**
 * Start the user's chosen ringtone looping. Returns a `stop()` handle —
 * call it on Answer/Snooze/Dismiss/unmount. Never throws.
 */
export function startRingtone(options: StartRingtoneOptions = {}): RingtoneHandle {
  let inner: RingtoneHandle = NOOP_HANDLE;
  try {
    const active = resolveActiveRingtone(options.choice ?? getStoredRingtoneChoice());
    inner = active === 'custom'
      ? startCustomRingtone(getCustomRingtoneDataUrl() ?? '', options.durationMs)
      : startSynthRingtone(active);
  } catch {
    inner = NOOP_HANDLE;
  }

  if (options.durationMs === undefined) return inner;

  let stopped = false;
  const timer = setTimeout(() => {
    if (!stopped) {
      stopped = true;
      inner.stop();
    }
  }, options.durationMs);
  return {
    stop: () => {
      if (stopped) return;
      stopped = true;
      clearTimeout(timer);
      inner.stop();
    },
  };
}

/** Play a ringtone briefly (default 2s) as an audible preview. */
export function previewRingtone(choice?: RingtoneId, durationMs = 2000): RingtoneHandle {
  return startRingtone({ choice, durationMs });
}
