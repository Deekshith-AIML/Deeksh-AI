/**
 * src/utils/ringtonePlayer.ts
 * ---------------------------
 * Ringtone manager for the incoming-call reminder alert.
 *
 * Presets are synthesized live with the Web Audio API (zero files,
 * zero cost) at a clearly audible gain (envelope `0.001 → 0.35 →
 * 0.001`, click-free): `classic` 440+480 Hz double-ring cadence,
 * `marimba` ascending C5→E5→G5→B5 chime, `pulse` 880 Hz triple-beep.
 * A user-uploaded song (`.mp3`/`.wav`/`.ogg`/`.m4a`, ≤ 25 MB) is
 * stored as a `Blob` in IndexedDB (`deeksh_ringtone_db` / `ringtones`
 * / key `custom_song`) — localStorage's ~5 MB quota made Data URLs
 * unusable for full songs. Playback creates an Object URL, plays it
 * looped at volume 0.9, and revokes the URL in `stop()`. The choice
 * (`'custom'`) and file name persist in localStorage
 * (`deeksh_ringtone_choice`, `deeksh_custom_ringtone_name`); any
 * playback failure — or no saved song — falls back to `classic`.
 * (Legacy ≤2 MB Data URLs under `deeksh_custom_ringtone` still play
 * when IndexedDB is unavailable.)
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
export const MAX_CUSTOM_RINGTONE_BYTES = 25 * 1024 * 1024;
/** Legacy localStorage Data-URL path (IndexedDB unavailable only). */
export const LEGACY_MAX_CUSTOM_RINGTONE_BYTES = 2 * 1024 * 1024;
export const RINGTONE_DB_NAME = 'deeksh_ringtone_db';
export const RINGTONE_DB_STORE = 'ringtones';
export const RINGTONE_DB_KEY = 'custom_song';
export const DEFAULT_RINGTONE: Exclude<RingtoneId, 'custom'> = 'classic';
/** Clearly audible (but click-free) synth peak gain. */
export const RINGTONE_PEAK_GAIN = 0.35;
/** Playback volume for user-uploaded custom tracks. */
export const CUSTOM_RINGTONE_VOLUME = 0.9;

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

/**
 * Synchronous existence probe: true when a legacy Data URL exists or a
 * custom file name is recorded (the name is only ever written together
 * with a successful IndexedDB save). For the authoritative async check
 * use `hasCustomRingtoneAsync()` / `loadCustomSong()`.
 */
export function hasCustomRingtone(): boolean {
  return getCustomRingtoneDataUrl() !== null || getCustomRingtoneName() !== null;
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
// IndexedDB song storage (deeksh_ringtone_db / ringtones / custom_song)
// ---------------------------------------------------------------------------

export interface StoredCustomSong {
  blob: Blob;
  fileName: string;
  savedAt: number;
}

export type LoadCustomSongResult =
  | { status: 'ok'; song: StoredCustomSong }
  | { status: 'empty' }
  | { status: 'unavailable' };

let idbOpenPromise: Promise<IDBDatabase | null> | null = null;

export function isIndexedDbAvailable(): boolean {
  try {
    return typeof indexedDB !== 'undefined' && indexedDB !== null;
  } catch {
    return false;
  }
}

function openRingtoneDb(): Promise<IDBDatabase | null> {
  if (!isIndexedDbAvailable()) return Promise.resolve(null);
  idbOpenPromise ??= new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(RINGTONE_DB_NAME, 1);
      req.onupgradeneeded = () => {
        try {
          const db = req.result;
          if (!db.objectStoreNames.contains(RINGTONE_DB_STORE)) {
            db.createObjectStore(RINGTONE_DB_STORE);
          }
        } catch {
          // Store may already exist — open still succeeds below.
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return idbOpenPromise;
}

function idbRequestToPromise<T>(req: IDBRequest<T>): Promise<T | null> {
  return new Promise<T | null>((resolve) => {
    try {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbPutSong(song: StoredCustomSong): Promise<boolean> {
  const db = await openRingtoneDb();
  if (!db) return false;
  try {
    const tx = db.transaction(RINGTONE_DB_STORE, 'readwrite');
    const result = await idbRequestToPromise(tx.objectStore(RINGTONE_DB_STORE).put(song, RINGTONE_DB_KEY));
    return result !== null;
  } catch {
    return false;
  }
}

async function idbDeleteSong(): Promise<void> {
  const db = await openRingtoneDb();
  if (!db) return;
  try {
    const tx = db.transaction(RINGTONE_DB_STORE, 'readwrite');
    await idbRequestToPromise(tx.objectStore(RINGTONE_DB_STORE).delete(RINGTONE_DB_KEY));
  } catch {
    // Already gone / unavailable.
  }
}

/** Load the uploaded song Blob from IndexedDB (never throws). */
export async function loadCustomSong(): Promise<LoadCustomSongResult> {
  if (!isIndexedDbAvailable()) return { status: 'unavailable' };
  const db = await openRingtoneDb();
  if (!db) return { status: 'unavailable' };
  try {
    const tx = db.transaction(RINGTONE_DB_STORE, 'readonly');
    const raw = await idbRequestToPromise(tx.objectStore(RINGTONE_DB_STORE).get(RINGTONE_DB_KEY));
    if (!raw || typeof raw !== 'object') return { status: 'empty' };
    const candidate = raw as Partial<StoredCustomSong>;
    if (!candidate.blob || typeof candidate.blob !== 'object') return { status: 'empty' };
    return {
      status: 'ok',
      song: {
        blob: candidate.blob,
        fileName: typeof candidate.fileName === 'string' ? candidate.fileName : 'custom-song',
        savedAt: typeof candidate.savedAt === 'number' ? candidate.savedAt : 0,
      },
    };
  } catch {
    return { status: 'empty' };
  }
}

/** Authoritative async existence check (IndexedDB first, legacy second). */
export async function hasCustomRingtoneAsync(): Promise<boolean> {
  const loaded = await loadCustomSong();
  if (loaded.status === 'ok') return true;
  if (loaded.status === 'unavailable') return getCustomRingtoneDataUrl() !== null;
  return false;
}

// ---------------------------------------------------------------------------
// Custom upload validation + storage
// ---------------------------------------------------------------------------

export interface RingtoneFileLike {
  name: string;
  size: number;
  type?: string;
}

const AUDIO_EXTENSIONS = ['.mp3', '.wav', '.ogg', '.m4a'];

/** Returns a friendly error message, or null when the file is acceptable. */
export function validateCustomRingtoneFile(file: RingtoneFileLike): string | null {
  if (file.size > MAX_CUSTOM_RINGTONE_BYTES) {
    const mb = (file.size / (1024 * 1024)).toFixed(1);
    return `That file is ${mb} MB — please choose an audio file under 25 MB.`;
  }
  const name = file.name.toLowerCase();
  const byExtension = AUDIO_EXTENSIONS.some((ext) => name.endsWith(ext));
  const byMime = typeof file.type === 'string' && file.type.startsWith('audio/');
  if (!byExtension && !byMime) {
    return 'Please choose an audio file (.mp3, .wav, .ogg or .m4a).';
  }
  return null;
}

export type SaveCustomRingtoneResult =
  | { ok: true; name: string; size: number }
  | { ok: false; error: string };

/**
 * Persist an uploaded song: the Blob goes to IndexedDB (≤25 MB OK);
 * localStorage keeps only the choice + file name. When IndexedDB is
 * unavailable, small files (≤2 MB) fall back to the legacy Data-URL
 * slot so older browsers still work.
 */
export async function saveCustomRingtone(
  file: Blob & { name?: string },
): Promise<SaveCustomRingtoneResult> {
  const name = file.name ?? 'custom-ringtone';
  const invalid = validateCustomRingtoneFile({ name, size: file.size, type: file.type });
  if (invalid) return { ok: false, error: invalid };

  if (isIndexedDbAvailable()) {
    const stored = await idbPutSong({ blob: file, fileName: name, savedAt: Date.now() });
    if (!stored) {
      return {
        ok: false,
        error: 'That song could not be saved — browser storage is unavailable or full. Please try again.',
      };
    }
    try {
      storage()?.removeItem(CUSTOM_RINGTONE_KEY);
      storage()?.setItem(CUSTOM_RINGTONE_NAME_KEY, name);
    } catch {
      // Name persistence failing must not lose the saved song.
    }
    setRingtoneChoice('custom');
    return { ok: true, name, size: file.size };
  }

  // IndexedDB unavailable: legacy small-file path only.
  if (file.size > LEGACY_MAX_CUSTOM_RINGTONE_BYTES) {
    return {
      ok: false,
      error: 'This browser cannot store large songs (IndexedDB unavailable) — please use a file under 2 MB.',
    };
  }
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

/** Remove the custom song (IndexedDB + keys) and reset choice to a preset. */
export async function removeCustomRingtone(): Promise<void> {
  try {
    storage()?.removeItem(CUSTOM_RINGTONE_KEY);
    storage()?.removeItem(CUSTOM_RINGTONE_NAME_KEY);
  } catch {
    // Already gone.
  }
  if (getStoredRingtoneChoice() === 'custom') setRingtoneChoice(DEFAULT_RINGTONE);
  await idbDeleteSong();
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
  idbOpenPromise = null;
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
  onBlockedChange?: (blocked: boolean) => void,
): RingtoneHandle {
  let audio: HTMLAudioElement | null = null;
  let fallback: RingtoneHandle | null = null;
  let stopped = false;
  let fellBack = false;
  let objectUrl: string | null = null;

  const revokeObjectUrl = () => {
    if (!objectUrl) return;
    try {
      URL.revokeObjectURL(objectUrl);
    } catch {
      // Already revoked / unsupported.
    }
    objectUrl = null;
  };

  const fallBack = () => {
    if (stopped || fellBack) return;
    fellBack = true;
    try {
      audio?.pause();
    } catch {
      // Nothing playing.
    }
    revokeObjectUrl();
    // Blocked (autoplay), missing song, or broken file: tell the caller,
    // then fall back to the classic synth — the outer duration timer in
    // startRingtone still calls stop(), which stops the fallback too.
    onBlockedChange?.(true);
    fallback = startSynthRingtone(DEFAULT_RINGTONE, onBlockedChange);
  };

  // IndexedDB reads are async: the handle returns immediately, playback
  // starts once the Blob loads, and stop() before that cancels safely.
  void (async () => {
    let url: string | null = null;
    try {
      if (typeof Audio === 'undefined') {
        fallBack();
        return;
      }
      const loaded = await loadCustomSong();
      if (stopped) return;
      if (loaded.status === 'ok') {
        if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
          url = URL.createObjectURL(loaded.song.blob);
          objectUrl = url;
        }
      } else if (loaded.status === 'unavailable') {
        // No IndexedDB in this browser: legacy ≤2 MB Data URL still plays.
        url = getCustomRingtoneDataUrl();
      }
      if (stopped) {
        revokeObjectUrl();
        return;
      }
      if (!url) {
        fallBack();
        return;
      }
      audio = new Audio(url);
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
      if (!stopped) fallBack();
    }
  })();

  return {
    stop: () => {
      if (stopped) return;
      stopped = true;
      try {
        audio?.pause();
      } catch {
        // Already stopped.
      }
      try {
        if (audio) audio.currentTime = 0;
      } catch {
        // No-op in headless environments.
      }
      revokeObjectUrl();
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
      ? startCustomRingtone(options.onBlockedChange)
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

/** Play a ringtone briefly (default 3s) as an audible preview. */
export function previewRingtone(choice?: RingtoneId, durationMs = 3000): RingtoneHandle {
  return startRingtone({ choice, durationMs });
}
