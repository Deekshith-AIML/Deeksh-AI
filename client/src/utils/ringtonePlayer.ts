/**
 * src/utils/ringtonePlayer.ts
 * ---------------------------
 * Ringtone manager for the incoming-call reminder alert.
 *
 * Presets are synthesized live with the Web Audio API (zero files,
 * zero cost) at a clearly audible gain (envelope `0.001 → 0.35 →
 * 0.001`, click-free): `classic` 440+480 Hz double-ring cadence,
 * `marimba` ascending C5→E5→G5→B5 chime, `pulse` 880 Hz triple-beep.
 * A user-uploaded track (`.mp3`/`.wav`/`.ogg`, ≤ 2 MB) is stored as a
 * Data URL in localStorage (`deeksh_custom_ringtone`) and played
 * looped at volume 0.85 via `Audio`; any playback failure falls back
 * automatically to the `classic` synth. The selected choice persists
 * in `deeksh_ringtone_choice`.
 *
 * Autoplay: a single shared `AudioContext` is resumed before every
 * ring and on the first user gesture (`pointerdown`/`keydown`/`click`
 * unlock listeners, which also flip `isAudioUnlocked()`). When the
 * context stays suspended the caller is told via `onBlockedChange`
 * so the UI can offer a "Tap to Unmute" recovery.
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
/** Clearly audible (but click-free) synth peak gain. */
export const RINGTONE_PEAK_GAIN = 0.35;
/** Playback volume for user-uploaded custom tracks. */
export const CUSTOM_RINGTONE_VOLUME = 0.85;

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
// Shared resumable AudioContext + one-time gesture unlock
// ---------------------------------------------------------------------------
//
// Browsers suspend AudioContexts created without a user gesture, and a
// `resume()` issued outside one may never take effect — the classic
// "silent ringtone" bug. One shared context is therefore created once,
// resumed before every ring, and unlocked by the first pointer/key/click
// anywhere on the page (listeners remove themselves once running).

let sharedCtx: AudioContext | null = null;
let audioUnlocked = false;
let unlockListenersInstalled = false;
let unlockHandler: (() => void) | null = null;
/** Oscillators scheduled by live synth handles (stopped on cleanup). */
const activeOscillators = new Set<OscillatorNode>();

/** True once the shared context has been heard running after a gesture. */
export function isAudioUnlocked(): boolean {
  return audioUnlocked;
}

function removeUnlockListeners(): void {
  if (!unlockHandler || typeof window === 'undefined') return;
  window.removeEventListener('pointerdown', unlockHandler);
  window.removeEventListener('keydown', unlockHandler);
  window.removeEventListener('click', unlockHandler);
  unlockHandler = null;
  unlockListenersInstalled = false;
}

function markUnlockedIfRunning(ctx: AudioContext): void {
  if (ctx.state === 'running') {
    audioUnlocked = true;
    removeUnlockListeners();
  }
}

/** Resume a context; resolves true when it ends up running. Never throws. */
function resumeContext(ctx: AudioContext): Promise<boolean> {
  try {
    if (ctx.state === 'running') {
      markUnlockedIfRunning(ctx);
      return Promise.resolve(true);
    }
    const resumed = ctx.resume?.() as unknown;
    if (resumed && typeof (resumed as Promise<void>).then === 'function') {
      return (resumed as Promise<void>).then(
        () => {
          markUnlockedIfRunning(ctx);
          return (ctx.state as string) === 'running';
        },
        () => false,
      );
    }
    markUnlockedIfRunning(ctx);
    return Promise.resolve((ctx.state as string) === 'running');
  } catch {
    return Promise.resolve(false);
  }
}

/** Install the one-time gesture unlock listeners (idempotent). */
export function installAudioUnlockListeners(): void {
  if (unlockListenersInstalled || typeof window === 'undefined') return;
  unlockHandler = () => {
    const ctx = getSharedAudioContext();
    if (ctx) void resumeContext(ctx);
  };
  window.addEventListener('pointerdown', unlockHandler);
  window.addEventListener('keydown', unlockHandler);
  window.addEventListener('click', unlockHandler);
  unlockListenersInstalled = true;
}

/** The one shared AudioContext (created lazily), or null when unsupported. */
export function getSharedAudioContext(): AudioContext | null {
  try {
    if (sharedCtx) return sharedCtx;
    const AC = window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return null;
    sharedCtx = new AC();
    return sharedCtx;
  } catch {
    return null;
  }
}

/**
 * Unlock/resume the shared context from a user gesture (button click).
 * Returns true when the context is (or just became) running.
 */
export function unlockAudio(): boolean {
  installAudioUnlockListeners();
  const ctx = getSharedAudioContext();
  if (!ctx) return false;
  if (ctx.state === 'suspended') {
    void resumeContext(ctx);
  }
  markUnlockedIfRunning(ctx);
  return ctx.state === 'running';
}

/** Test-only: drop the shared context + unlock state between specs. */
export function resetSharedAudioContextForTests(): void {
  removeUnlockListeners();
  audioUnlocked = false;
  activeOscillators.clear();
  try {
    void sharedCtx?.close();
  } catch {
    // Already closed.
  }
  sharedCtx = null;
}

// ---------------------------------------------------------------------------
// Synthesized presets (Web Audio, no files)
// ---------------------------------------------------------------------------

interface ToneSpec {
  freq: number;
  offset: number; // seconds from burst start
  duration: number; // seconds
  type: OscillatorType;
}

/**
 * Schedule one tone into the ring's master gain with a click-free
 * envelope: 0.001 → 0.35 → 0.001. Oscillators are tracked so `stop()`
 * can silence already-scheduled future tones immediately.
 */
function scheduleTone(
  ctx: AudioContext,
  master: GainNode,
  spec: ToneSpec,
  baseTime: number,
): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  const start = baseTime + spec.offset;
  osc.type = spec.type;
  osc.frequency.value = spec.freq;
  gain.gain.setValueAtTime(0.001, start);
  gain.gain.linearRampToValueAtTime(RINGTONE_PEAK_GAIN, start + 0.03);
  gain.gain.setValueAtTime(
    RINGTONE_PEAK_GAIN,
    start + Math.max(0.03, spec.duration - 0.06),
  );
  gain.gain.linearRampToValueAtTime(0.001, start + spec.duration);
  osc.connect(gain);
  gain.connect(master);
  activeOscillators.add(osc);
  osc.onended = () => {
    activeOscillators.delete(osc);
  };
  osc.start(start);
  osc.stop(start + spec.duration + 0.05);
}

/** One burst of a preset; returns the full cycle length in ms. */
function playPresetBurst(ctx: AudioContext, master: GainNode, preset: Exclude<RingtoneId, 'custom'>): number {
  const t = ctx.currentTime;
  if (preset === 'marimba') {
    // Pleasant ascending chime C5 → E5 → G5 → B5, repeating every 2.2s.
    const notes = [523.25, 659.25, 783.99, 987.77];
    notes.forEach((freq, i) => {
      scheduleTone(ctx, master, { freq, offset: i * 0.18, duration: 0.5, type: 'triangle' }, t);
    });
    return 2200;
  }
  if (preset === 'pulse') {
    // Crisp digital alert: 880 Hz triple-beep.
    for (let i = 0; i < 3; i += 1) {
      scheduleTone(ctx, master, { freq: 880, offset: i * 0.22, duration: 0.14, type: 'sine' }, t);
    }
    return 1800;
  }
  // classic: 440+480 Hz double-ring cadence — 0.4s on, 0.2s off,
  // 0.4s on, 1.8s pause (2.8s cycle).
  for (const offset of [0, 0.6]) {
    for (const freq of [440, 480]) {
      scheduleTone(ctx, master, { freq, offset, duration: 0.4, type: 'sine' }, t);
    }
  }
  return 2800;
}

function startSynthRingtone(
  preset: Exclude<RingtoneId, 'custom'>,
  onBlockedChange?: (blocked: boolean) => void,
): RingtoneHandle {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastBlocked: boolean | null = null;
  const reportBlocked = (blocked: boolean) => {
    if (blocked === lastBlocked) return;
    lastBlocked = blocked;
    onBlockedChange?.(blocked);
  };

  let ctx: AudioContext | null = null;
  let master: GainNode | null = null;
  const myOscillators = new Set<OscillatorNode>();

  try {
    installAudioUnlockListeners();
    ctx = getSharedAudioContext();
    if (!ctx) return NOOP_HANDLE;

    // Always attempt resume right before scheduling (autoplay guard).
    if (ctx.state === 'suspended') {
      reportBlocked(true);
      void resumeContext(ctx).then((running) => {
        if (running && !stopped) reportBlocked(false);
      });
    }

    master = ctx.createGain();
    master.gain.value = 1;
    master.connect(ctx.destination);
  } catch {
    return NOOP_HANDLE;
  }

  const synthCtx = ctx;
  const synthMaster = master;

  const burst = () => {
    if (stopped) return;
    let cycleMs = 2800;
    try {
      const before = new Set(activeOscillators);
      cycleMs = playPresetBurst(synthCtx, synthMaster, preset);
      if (!stopped) {
        for (const osc of activeOscillators) {
          if (!before.has(osc)) myOscillators.add(osc);
        }
      }
    } catch {
      cycleMs = 2800;
    }
    if (!stopped) timer = setTimeout(burst, cycleMs);
  };
  burst();

  return {
    stop: () => {
      if (stopped) return;
      stopped = true;
      if (timer) clearTimeout(timer);
      // Silence already-scheduled tones immediately (shared ctx stays open).
      for (const osc of myOscillators) {
        try {
          osc.stop();
        } catch {
          // Already ended.
        }
        try {
          osc.disconnect();
        } catch {
          // Already disconnected.
        }
        activeOscillators.delete(osc);
      }
      myOscillators.clear();
      try {
        synthMaster?.disconnect();
      } catch {
        // Already disconnected.
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Custom audio playback (with automatic synth fallback)
// ---------------------------------------------------------------------------

function startCustomRingtone(
  dataUrl: string,
  onBlockedChange?: (blocked: boolean) => void,
): RingtoneHandle {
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
    // Blocked (autoplay) or broken file: tell the caller, then fall back
    // to the classic synth — the outer duration timer in startRingtone
    // still calls stop(), which stops the fallback too.
    onBlockedChange?.(true);
    fallback = startSynthRingtone(DEFAULT_RINGTONE, onBlockedChange);
  };

  try {
    if (typeof Audio === 'undefined') return NOOP_HANDLE;
    audio = new Audio(dataUrl);
    audio.loop = true;
    audio.volume = CUSTOM_RINGTONE_VOLUME;
    audio.addEventListener?.('error', fallBack);
    const played = audio.play() as unknown;
    if (played && typeof (played as Promise<void>).then === 'function') {
      (played as Promise<void>).then(
        () => {
          if (!stopped && !fellBack) onBlockedChange?.(false);
        },
        fallBack,
      );
    } else if (!fellBack) {
      onBlockedChange?.(false);
    }
  } catch {
    if (!fellBack) {
      fellBack = true;
      onBlockedChange?.(true);
      return startSynthRingtone(DEFAULT_RINGTONE, onBlockedChange);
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
  /**
   * Called when playback is blocked by the browser autoplay policy
   * (suspended context / rejected `play()`) and again when it clears —
   * drives the modal's "Tap to Unmute Ringtone" recovery.
   */
  onBlockedChange?: (blocked: boolean) => void;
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
      ? startCustomRingtone(getCustomRingtoneDataUrl() ?? '', options.onBlockedChange)
      : startSynthRingtone(active, options.onBlockedChange);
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
