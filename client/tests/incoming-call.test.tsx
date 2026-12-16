/**
 * client/tests/incoming-call.test.tsx
 * -----------------------------------
 * Incoming-call reminder experience:
 *   - modal renders when a pending reminder is due (watcher hook)
 *   - Answer & Speak transitions Ringing → Answered, starts the call
 *     timer, stops the ringtone and speaks via speechSynthesis
 *   - Snooze 5m reschedules via the existing reminder action + closes
 *   - Dismiss persists the ack in localStorage so it never re-rings
 *   - granted Notification permission fires the OS desktop banner
 *   - Reminders header exposes "Test Call" + "Enable Alerts"
 *
 * `@/lib/api` is mocked; the real reminder store, watcher hook and
 * modal run. Speech/Notification/AudioContext are fakes (jsdom lacks
 * them) installed per-test.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';

const { apiMock } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

vi.mock('@/lib/api', () => ({ default: apiMock }));

import IncomingCallModal from '@/components/reminders/IncomingCallModal';
import ReminderPanel from '@/components/reminders/ReminderPanel';
import {
  ACK_STORAGE_KEY,
  findDueReminder,
  loadSnoozedUntil,
  triggerTestCallAlert,
} from '@/hooks/useReminderCallAlert';
import { useReminderStore } from '@/store/useReminderStore';
import {
  CUSTOM_RINGTONE_KEY,
  RINGTONE_CHOICE_KEY,
  getCustomRingtoneDataUrl,
  getStoredRingtoneChoice,
  hasCustomRingtone,
  hasCustomRingtoneAsync,
  isAudioUnlocked,
  loadCustomSong,
  previewRingtone,
  removeCustomRingtone,
  resetSharedAudioContextForTests,
  resolveActiveRingtone,
  saveCustomRingtone,
  setRingtoneChoice,
  startRingtone,
  unlockAudio,
  validateCustomRingtoneFile,
} from '@/utils/ringtonePlayer';
import type { Reminder } from '@/types';

// ---------------------------------------------------------------------------
// Fakes for browser APIs jsdom does not provide
// ---------------------------------------------------------------------------

const speechSpeak = vi.fn();
const speechCancel = vi.fn();
interface FakeOscillator {
  type: string;
  frequency: { value: number };
  onended: (() => void) | null;
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
}

const audioInstances: Array<{
  state: string;
  resume: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  createOscillator: ReturnType<typeof vi.fn>;
  createGain: ReturnType<typeof vi.fn>;
  oscillators: FakeOscillator[];
}> = [];
const notificationInstances: Array<{ title: string; options?: NotificationOptions }> = [];

class FakeUtterance {
  rate = 1;
  lang = '';
  voice: unknown = null;
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public text: string) {}
}

class FakeAudioContext {
  static initialState = 'running';
  static resumeSucceeds = true;
  currentTime = 0;
  destination = {};
  state = FakeAudioContext.initialState;
  oscillators: FakeOscillator[] = [];
  resume = vi.fn(async () => {
    // Flip asynchronously like a real browser resume() resolution.
    await Promise.resolve();
    if (FakeAudioContext.resumeSucceeds) this.state = 'running';
  });
  close = vi.fn(async () => {
    this.state = 'closed';
  });
  createOscillator = vi.fn(() => {
    const osc: FakeOscillator = {
      type: '',
      frequency: { value: 0 },
      onended: null,
      connect: vi.fn(),
      disconnect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    };
    this.oscillators.push(osc);
    return osc;
  });
  createGain = vi.fn(() => ({
    gain: {
      value: 0,
      setValueAtTime: vi.fn(),
      linearRampToValueAtTime: vi.fn(),
      cancelScheduledValues: vi.fn(),
    },
    connect: vi.fn(),
    disconnect: vi.fn(),
  }));
  constructor() {
    audioInstances.push(this as never);
  }
}

class FakeNotification {
  static permission: NotificationPermission = 'granted';
  static requestPermission = vi.fn(async () => {
    FakeNotification.permission = 'granted';
    return 'granted' as NotificationPermission;
  });
  onclick: (() => void) | null = null;
  constructor(title: string, options?: NotificationOptions) {
    notificationInstances.push({ title, options });
  }
}

const audioElementInstances: FakeAudio[] = [];

class FakeAudio {
  static playImpl: () => Promise<void> = async () => undefined;
  loop = false;
  volume = 1;
  currentTime = 0;
  play = vi.fn(() => FakeAudio.playImpl());
  pause = vi.fn();
  addEventListener = vi.fn();
  constructor(public src: string) {
    audioElementInstances.push(this);
  }
}

// --- Minimal fake IndexedDB (player uses open/put/get/delete only) --------
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyHandler = ((ev: any) => void) | null;

class FakeIDBRequest<T> {
  result!: T;
  error: unknown = null;
  onsuccess: AnyHandler = null;
  onerror: AnyHandler = null;
  onupgradeneeded: AnyHandler = null;
}

function fakeIDBRequest<T>(produce: () => T): FakeIDBRequest<T> {
  const req = new FakeIDBRequest<T>();
  queueMicrotask(() => {
    try {
      req.result = produce();
      req.onsuccess?.({} as Event);
    } catch (err) {
      req.error = err;
      req.onerror?.({} as Event);
    }
  });
  return req;
}

class FakeIDBObjectStore {
  constructor(private map: Map<string, unknown>) {}
  get(key: string) {
    return fakeIDBRequest(() => this.map.get(key));
  }
  put(value: unknown, key: string) {
    return fakeIDBRequest(() => {
      this.map.set(key, value);
      return key;
    });
  }
  delete(key: string) {
    return fakeIDBRequest(() => {
      this.map.delete(key);
      return undefined;
    });
  }
}

class FakeIDBDatabase {
  stores = new Map<string, Map<string, unknown>>();
  objectStoreNames = {
    contains: (name: string) => this.stores.has(name),
  };
  createObjectStore(name: string) {
    if (!this.stores.has(name)) this.stores.set(name, new Map());
    return new FakeIDBObjectStore(this.stores.get(name)!);
  }
  transaction(name: string) {
    if (!this.stores.has(name)) this.stores.set(name, new Map());
    const map = this.stores.get(name)!;
    return { objectStore: () => new FakeIDBObjectStore(map) };
  }
  close() {}
}

class FakeIDBFactory {
  dbs = new Map<string, FakeIDBDatabase>();
  open(name: string) {
    const req = new FakeIDBRequest<FakeIDBDatabase>();
    queueMicrotask(() => {
      let db = this.dbs.get(name);
      const isNew = !db;
      if (isNew) {
        db = new FakeIDBDatabase();
        this.dbs.set(name, db);
      }
      req.result = db!;
      if (isNew) req.onupgradeneeded?.({} as Event);
      req.onsuccess?.({} as Event);
    });
    return req;
  }
}

const createdObjectUrls: string[] = [];
const revokedObjectUrls: string[] = [];

function installBrowserFakes(): void {
  Object.defineProperty(window, 'speechSynthesis', {
    configurable: true,
    value: {
      speak: speechSpeak,
      cancel: speechCancel,
      getVoices: () => [],
      pause: vi.fn(),
      resume: vi.fn(),
    },
  });
  (window as unknown as Record<string, unknown>).SpeechSynthesisUtterance = FakeUtterance;
  (globalThis as unknown as Record<string, unknown>).SpeechSynthesisUtterance = FakeUtterance;
  (window as unknown as Record<string, unknown>).AudioContext = FakeAudioContext;
  (window as unknown as Record<string, unknown>).Notification = FakeNotification;
  (globalThis as unknown as Record<string, unknown>).Notification = FakeNotification;
  (window as unknown as Record<string, unknown>).Audio = FakeAudio;
  (globalThis as unknown as Record<string, unknown>).Audio = FakeAudio;
  FakeAudio.playImpl = async () => undefined;
  audioElementInstances.length = 0;
  // Fresh fake IndexedDB per test + tracked Object URL creation/revocation.
  createdObjectUrls.length = 0;
  revokedObjectUrls.length = 0;
  const idb = new FakeIDBFactory();
  Object.defineProperty(window, 'indexedDB', { configurable: true, value: idb });
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: idb });
  Object.defineProperty(window.URL, 'createObjectURL', {
    configurable: true,
    value: (_blob: Blob) => {
      const url = `blob:fake-${createdObjectUrls.length + 1}`;
      createdObjectUrls.push(url);
      return url;
    },
  });
  Object.defineProperty(window.URL, 'revokeObjectURL', {
    configurable: true,
    value: (url: string) => {
      revokedObjectUrls.push(url);
    },
  });
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function makeReminder(over: Partial<Reminder> & { id: string; title: string }): Reminder {
  const at = new Date(Date.now() - 60_000).toISOString(); // already due
  return {
    user_id: 'user-1',
    task_id: null,
    reminder_at: at,
    status: 'pending',
    attempts: 0,
    max_attempts: 3,
    next_attempt_at: at,
    last_attempt_at: null,
    sent_at: null,
    failed_at: null,
    failure_reason: null,
    claimed_at: null,
    idempotency_key: `k-${over.id}`,
    created_at: '2026-12-13T00:00:00.000Z',
    updated_at: '2026-12-13T00:00:00.000Z',
    ...over,
  } as Reminder;
}

const DUE = makeReminder({ id: 'r-due', title: 'Call the dentist' });

let serverReminders: Reminder[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  resetSharedAudioContextForTests();
  FakeAudioContext.initialState = 'running';
  FakeAudioContext.resumeSucceeds = true;
  installBrowserFakes();
  audioInstances.length = 0;
  notificationInstances.length = 0;
  FakeNotification.permission = 'granted';
  serverReminders = [];
  apiMock.get.mockImplementation(async () => ({ data: { reminders: serverReminders } }));
  apiMock.post.mockResolvedValue({ data: {} });
  apiMock.put.mockImplementation(async (_url: string, body: { reminder_at: string }) => ({
    data: { reminder: { ...DUE, reminder_at: body.reminder_at } },
  }));
  apiMock.delete.mockResolvedValue({ data: { success: true } });
  useReminderStore.setState({
    reminders: [],
    isLoading: false,
    error: null,
    successMessage: null,
    isMutating: false,
  });
});

afterEach(() => {
  vi.useRealTimers();
});

function seedDue(): void {
  serverReminders = [DUE];
  useReminderStore.setState({ reminders: [DUE] });
}

describe('IncomingCallModal — due reminder rings', () => {
  it('renders the incoming call overlay for a due pending reminder', async () => {
    seedDue();
    render(<IncomingCallModal />);

    expect(await screen.findByRole('dialog', { name: /Incoming call from DEEKSH AI/i })).toBeInTheDocument();
    expect(screen.getByText('DEEKSH AI • Reminder Call')).toBeInTheDocument();
    expect(screen.getByText('Call the dentist')).toBeInTheDocument();
    expect(screen.getByText(/Incoming Call\.\.\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Answer & Speak' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Snooze 5m/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Dismiss' })).toBeInTheDocument();
    // Ringtone context created while ringing.
    expect(audioInstances.length).toBeGreaterThan(0);
  });

  it('fires the OS desktop notification when permission is granted', async () => {
    seedDue();
    render(<IncomingCallModal />);

    await screen.findByText('Call the dentist');
    await waitFor(() => expect(notificationInstances.length).toBe(1));
    expect(notificationInstances[0]!.title).toBe('📞 DEEKSH AI Reminder Call');
    expect(notificationInstances[0]!.options).toMatchObject({
      body: 'Call the dentist',
      requireInteraction: true,
      tag: 'r-due',
    });
  });

  it('does not ring for future or already-delivered reminders', async () => {
    const future = makeReminder({
      id: 'r-future',
      title: 'Future thing',
      reminder_at: new Date(Date.now() + 3600_000).toISOString(),
      next_attempt_at: new Date(Date.now() + 3600_000).toISOString(),
    });
    const sent = makeReminder({ id: 'r-sent', title: 'Already sent', status: 'sent' });
    serverReminders = [future, sent];
    useReminderStore.setState({ reminders: [future, sent] });

    render(<IncomingCallModal />);

    await waitFor(() => expect(apiMock.get).toHaveBeenCalled());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('IncomingCallModal — answer & speak', () => {
  it('transitions ringing → answered, speaks the reminder, stops the ringtone', async () => {
    seedDue();
    render(<IncomingCallModal />);

    fireEvent.click(await screen.findByRole('button', { name: 'Answer & Speak' }));

    await waitFor(() => expect(speechSpeak).toHaveBeenCalledTimes(1));
    const utterance = speechSpeak.mock.calls[0]![0] as FakeUtterance;
    expect(utterance.text).toBe('Hi! Reminder from DEEKSH AI: Call the dentist.');

    // Ringing status replaced by the live call timer.
    expect(screen.queryByText(/Incoming Call\.\.\./)).not.toBeInTheDocument();
    expect(screen.getByTestId('call-timer')).toHaveTextContent(/^00:\d\d$/);
    expect(screen.getByText(/Call connected/)).toBeInTheDocument();

    // Ringtone silenced on answer: scheduled oscillators stopped.
    await waitFor(() =>
      expect(audioInstances[0]!.oscillators.some((o) => o.stop.mock.calls.length > 0)).toBe(true),
    );
  });

  it('ticks the live call timer (00:00 → 00:01)', () => {
    vi.useFakeTimers();
    seedDue();
    render(<IncomingCallModal />);
    // Flush the mount effects (due check) under fake timers.
    act(() => {
      vi.advanceTimersByTime(0);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Answer & Speak' }));
    expect(screen.getByTestId('call-timer')).toHaveTextContent('00:00');

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByTestId('call-timer')).toHaveTextContent('00:01');

    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.getByTestId('call-timer')).toHaveTextContent('00:03');
  });
});

describe('IncomingCallModal — snooze & dismiss', () => {
  it('Snooze 5m reschedules ~5 minutes out and closes the modal', async () => {
    seedDue();
    render(<IncomingCallModal />);

    const before = Date.now();
    fireEvent.click(await screen.findByRole('button', { name: /Snooze 5m/ }));

    await waitFor(() =>
      expect(apiMock.put).toHaveBeenCalledWith(
        '/reminders/r-due',
        expect.objectContaining({ reminder_at: expect.any(String) }),
      ),
    );
    const snoozedTo = new Date(
      (apiMock.put.mock.calls[0]![1] as { reminder_at: string }).reminder_at,
    ).getTime();
    expect(snoozedTo).toBeGreaterThanOrEqual(before + 4 * 60_000);
    expect(snoozedTo).toBeLessThanOrEqual(Date.now() + 6 * 60_000);
    // Local guard recorded too.
    expect(loadSnoozedUntil()['r-due']).toBeGreaterThan(Date.now());

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('Dismiss persists the acknowledgement and never re-rings', async () => {
    seedDue();
    const first = render(<IncomingCallModal />);

    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const acked = JSON.parse(window.localStorage.getItem(ACK_STORAGE_KEY) ?? '[]') as string[];
    expect(acked).toContain('r-due');

    // Fresh mount with the same due reminder: acknowledged → silent.
    first.unmount();
    render(<IncomingCallModal />);
    await waitFor(() => expect(apiMock.get).toHaveBeenCalled());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('Test Call preview + Reminders header', () => {
  it('triggerTestCallAlert opens the call modal on demand', async () => {
    render(<IncomingCallModal />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    act(() => {
      triggerTestCallAlert();
    });

    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText('Test reminder call from DEEKSH AI')).toBeInTheDocument();
    expect(screen.getByText(/Incoming Call\.\.\./)).toBeInTheDocument();
  });

  it('Reminders header has Test Call + Enable Alerts; Test Call rings the modal', async () => {
    FakeNotification.permission = 'default';
    render(
      <>
        <ReminderPanel />
        <IncomingCallModal />
      </>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Test Call' }));
    expect(await screen.findByText('Test reminder call from DEEKSH AI')).toBeInTheDocument();

    // Enable Alerts requests permission and flips its label on grant.
    fireEvent.click(screen.getByRole('button', { name: 'Enable Alerts' }));
    await waitFor(() => expect(FakeNotification.requestPermission).toHaveBeenCalled());
    expect(await screen.findByText('Alerts Enabled')).toBeInTheDocument();
  });
});

function fakeAudioFile(name = 'humko.mp3', bytes = 2048): File {
  return new File([new Uint8Array(bytes)], name, { type: 'audio/mpeg' });
}

describe('ringtonePlayer — presets', () => {
  it('persists the selected preset in deeksh_ringtone_choice', () => {
    expect(getStoredRingtoneChoice()).toBe('classic');
    setRingtoneChoice('marimba');
    expect(window.localStorage.getItem(RINGTONE_CHOICE_KEY)).toBe('marimba');
    expect(getStoredRingtoneChoice()).toBe('marimba');
    setRingtoneChoice('pulse');
    expect(getStoredRingtoneChoice()).toBe('pulse');
  });

  it('synthesizes each preset via the shared AudioContext and stops cleanly', () => {
    for (const preset of ['classic', 'marimba', 'pulse'] as const) {
      const handle = startRingtone({ choice: preset });
      // Shared context: created once, reused across rings.
      expect(audioInstances.length).toBe(1);
      const ctx = audioInstances[0]!;
      expect(ctx.createOscillator).toHaveBeenCalled();
      const oscs = [...ctx.oscillators];
      expect(oscs.length).toBeGreaterThan(0);
      handle.stop();
      // Scheduled oscillators silenced; shared context NOT closed.
      for (const osc of oscs) expect(osc.stop).toHaveBeenCalled();
      expect(ctx.close).not.toHaveBeenCalled();
      handle.stop(); // idempotent — no throw, no double-stop
    }
  });

  it('uses the audible 0.35 peak gain envelope (click-free)', () => {
    const handle = startRingtone({ choice: 'classic' });
    const ctx = audioInstances[0]!;
    // Inspect scheduled gain ramps on the tone gains: 0.001 → 0.35 → 0.001.
    const gainNodes = (ctx.createGain as unknown as { mock: { results: Array<{ value: { gain: { setValueAtTime: ReturnType<typeof vi.fn>; linearRampToValueAtTime: ReturnType<typeof vi.fn> } } }> } }).mock.results
      .map((r) => r.value.gain);
    const toneGain = gainNodes.find((g) => g.linearRampToValueAtTime.mock.calls.length > 0);
    expect(toneGain).toBeTruthy();
    expect(toneGain!.setValueAtTime).toHaveBeenCalledWith(0.001, expect.any(Number));
    expect(toneGain!.linearRampToValueAtTime).toHaveBeenCalledWith(0.35, expect.any(Number));
    expect(toneGain!.linearRampToValueAtTime).toHaveBeenCalledWith(0.001, expect.any(Number));
    handle.stop();
  });
});

describe('ringtonePlayer — 3-second preview', () => {
  it('previewRingtone auto-stops after 3 seconds', () => {
    vi.useFakeTimers();
    const handle = previewRingtone('classic');
    const ctx = audioInstances[0]!;
    expect(ctx.oscillators.length).toBeGreaterThan(0);
    // Scheduled stops carry a timestamp; cleanup stops carry no argument.
    const cleanupStops = () =>
      ctx.oscillators.filter((o) => o.stop.mock.calls.some((c) => c.length === 0)).length;
    expect(cleanupStops()).toBe(0);

    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(cleanupStops()).toBeGreaterThan(0);
    handle.stop();
  });
});

describe('ringtonePlayer — custom upload', () => {
  it('validates type (incl. .m4a) and the 25 MB size limit with friendly messages', () => {
    expect(validateCustomRingtoneFile({ name: 'a.mp3', size: 1024, type: 'audio/mpeg' })).toBeNull();
    expect(validateCustomRingtoneFile({ name: 'a.m4a', size: 1024, type: 'audio/mp4' })).toBeNull();
    expect(validateCustomRingtoneFile({ name: 'a.txt', size: 1024, type: 'text/plain' })).toMatch(/audio file/);
    expect(
      validateCustomRingtoneFile({ name: 'big.mp3', size: 30 * 1024 * 1024, type: 'audio/mpeg' }),
    ).toMatch(/under 25 MB/);
  });

  it('stores the Blob in IndexedDB; localStorage keeps only choice + name', async () => {
    const result = await saveCustomRingtone(fakeAudioFile('humko_sirf_tumse.mp3'));
    expect(result.ok).toBe(true);

    const loaded = await loadCustomSong();
    expect(loaded.status).toBe('ok');
    if (loaded.status === 'ok') {
      expect(loaded.song.fileName).toBe('humko_sirf_tumse.mp3');
      expect(loaded.song.blob.size).toBe(2048);
      expect(loaded.song.blob.type).toBe('audio/mpeg');
    }
    // No bulky Data URL in localStorage anymore.
    expect(window.localStorage.getItem(CUSTOM_RINGTONE_KEY)).toBeNull();
    expect(window.localStorage.getItem('deeksh_custom_ringtone_name')).toBe('humko_sirf_tumse.mp3');
    expect(hasCustomRingtone()).toBe(true);
    expect(await hasCustomRingtoneAsync()).toBe(true);
    expect(getStoredRingtoneChoice()).toBe('custom');
    expect(resolveActiveRingtone()).toBe('custom');
  });

  it('accepts files over the old 2 MB localStorage limit (up to 25 MB)', async () => {
    const tenMb = new File([new Uint8Array(10 * 1024 * 1024)], 'full-song.mp3', { type: 'audio/mpeg' });
    const result = await saveCustomRingtone(tenMb);
    expect(result.ok).toBe(true);
    const loaded = await loadCustomSong();
    expect(loaded.status).toBe('ok');
    if (loaded.status === 'ok') expect(loaded.song.blob.size).toBe(10 * 1024 * 1024);
  });

  it('rejects oversize files without touching storage', async () => {
    const big = new File([new Uint8Array(25 * 1024 * 1024 + 1)], 'big.ogg', { type: 'audio/ogg' });
    const result = await saveCustomRingtone(big);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/under 25 MB/);
    expect((await loadCustomSong()).status).toBe('empty');
    expect(getCustomRingtoneDataUrl()).toBeNull();
  });

  it('plays the IndexedDB Blob via a looped Object URL at volume 0.9, revoking on stop', async () => {
    await saveCustomRingtone(fakeAudioFile());
    const ctxBefore = audioInstances.length;

    const handle = startRingtone();
    await waitFor(() => expect(audioElementInstances.length).toBe(1));
    const el = audioElementInstances[0]!;
    expect(el.src.startsWith('blob:fake-')).toBe(true);
    expect(el.loop).toBe(true);
    expect(el.volume).toBe(0.9);
    expect(el.play).toHaveBeenCalledTimes(1);
    expect(audioInstances.length).toBe(ctxBefore); // no synth fallback needed

    handle.stop();
    expect(el.pause).toHaveBeenCalledTimes(1);
    expect(revokedObjectUrls).toContain(el.src);
  });

  it('falls back to classic synth when IndexedDB has no saved song', async () => {
    // Choice says custom (with a stale name hint) but IDB is empty.
    setRingtoneChoice('custom');
    window.localStorage.setItem('deeksh_custom_ringtone_name', 'ghost.mp3');
    const handle = startRingtone();
    await waitFor(() => expect(audioInstances.length).toBeGreaterThan(0));
    expect(audioInstances[0]!.createOscillator).toHaveBeenCalled();
    expect(audioElementInstances.length).toBe(0);
    handle.stop();
  });

  it('legacy Data-URL path still plays when IndexedDB is unavailable', async () => {
    Object.defineProperty(window, 'indexedDB', { configurable: true, value: undefined });
    Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: undefined });
    resetSharedAudioContextForTests();

    const result = await saveCustomRingtone(fakeAudioFile('legacy.mp3'));
    expect(result.ok).toBe(true);
    expect(getCustomRingtoneDataUrl() ?? '').toContain('data:audio/mpeg');

    const handle = startRingtone();
    await waitFor(() => expect(audioElementInstances.length).toBe(1));
    expect(audioElementInstances[0]!.src).toContain('data:audio/mpeg');
    handle.stop();
  });

  it('falls back to the classic synth when custom playback rejects', async () => {
    await saveCustomRingtone(fakeAudioFile());
    FakeAudio.playImpl = async () => {
      throw new Error('decode failed');
    };

    const handle = startRingtone();
    await waitFor(() => expect(audioInstances.length).toBe(1));
    expect(audioInstances[audioInstances.length - 1]!.createOscillator).toHaveBeenCalled();

    handle.stop();
    const fallbackCtx = audioInstances[audioInstances.length - 1]!;
    expect(fallbackCtx.oscillators.some((o) => o.stop.mock.calls.length > 0)).toBe(true);
  });

  it('removeCustomRingtone clears IndexedDB + keys and resets choice to classic', async () => {
    await saveCustomRingtone(fakeAudioFile());
    expect(getStoredRingtoneChoice()).toBe('custom');

    await removeCustomRingtone();
    expect((await loadCustomSong()).status).toBe('empty');
    expect(getCustomRingtoneDataUrl()).toBeNull();
    expect(hasCustomRingtone()).toBe(false);
    expect(getStoredRingtoneChoice()).toBe('classic');
    expect(resolveActiveRingtone()).toBe('classic');
  });
});

describe('IncomingCallModal — chosen ringtone plays and stops', () => {
  it('rings with the custom track and stops + revokes it on Answer', async () => {
    await saveCustomRingtone(fakeAudioFile());
    seedDue();
    render(<IncomingCallModal />);

    await screen.findByRole('dialog');
    await waitFor(() => expect(audioElementInstances.length).toBe(1));
    const el = audioElementInstances[0]!;
    expect(el.loop).toBe(true);
    expect(el.volume).toBe(0.9);
    expect(el.play).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Answer & Speak' }));
    expect(el.pause).toHaveBeenCalled();
    expect(revokedObjectUrls).toContain(el.src);
  });

  it('stops the custom track on Dismiss', async () => {
    await saveCustomRingtone(fakeAudioFile());
    seedDue();
    render(<IncomingCallModal />);

    await waitFor(() => expect(audioElementInstances.length).toBe(1));
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(audioElementInstances[0]!.pause).toHaveBeenCalled();
    expect(revokedObjectUrls).toContain(audioElementInstances[0]!.src);
  });

  it('uses the stored Marimba preset for incoming calls', async () => {
    setRingtoneChoice('marimba');
    seedDue();
    render(<IncomingCallModal />);

    await screen.findByRole('dialog');
    expect(audioInstances.length).toBe(1);
    expect(audioElementInstances.length).toBe(0);
    expect(screen.getByText(/Soft Marimba Chime/)).toBeInTheDocument();
  });
});

describe('Reminders header — Ringtone selector', () => {
  it('preset change persists + previews; upload stores custom; remove resets', async () => {
    const { container } = render(<ReminderPanel />);

    const select = await screen.findByLabelText('Ringtone') as HTMLSelectElement;
    expect(select.value).toBe('classic');
    // Custom option disabled until a track is uploaded.
    expect((select.querySelector('option[value="custom"]') as HTMLOptionElement).disabled).toBe(true);

    const ctxBefore = audioInstances.length;
    fireEvent.change(select, { target: { value: 'marimba' } });
    expect(window.localStorage.getItem(RINGTONE_CHOICE_KEY)).toBe('marimba');
    expect(audioInstances.length).toBeGreaterThan(ctxBefore); // 2s preview started

    const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(fileInput).not.toBeNull();
    expect(fileInput!.accept).toBe('audio/*');
    fireEvent.change(fileInput!, { target: { files: [fakeAudioFile('humko_sirf_tumse.mp3')] } });

    // Blob lives in IndexedDB now — not in localStorage.
    await waitFor(async () => {
      const loaded = await loadCustomSong();
      expect(loaded.status).toBe('ok');
    });
    expect(window.localStorage.getItem(CUSTOM_RINGTONE_KEY)).toBeNull();
    await waitFor(() => expect(select.value).toBe('custom'));
    // Dropdown shows the song file name; badge confirms it loaded.
    expect(select.querySelector('option[value="custom"]')!.textContent).toContain('humko_sirf_tumse.mp3');
    expect(await screen.findByText(/Song loaded/)).toBeInTheDocument();
    // 3-second preview started playing the uploaded song.
    await waitFor(() => expect(audioElementInstances.length).toBeGreaterThan(0));
    expect(screen.getByRole('button', { name: 'Remove Custom' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Remove Custom' }));
    expect(getCustomRingtoneDataUrl()).toBeNull();
    expect(getStoredRingtoneChoice()).toBe('classic');
    await waitFor(() => expect(select.value).toBe('classic'));
    expect(screen.queryByRole('button', { name: 'Remove Custom' })).not.toBeInTheDocument();
    expect((await loadCustomSong()).status).toBe('empty');
  });

  it('shows a friendly error for an oversize upload and stores nothing', async () => {
    const { container } = render(<ReminderPanel />);
    await screen.findByLabelText('Ringtone');

    const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    const big = new File([new Uint8Array(25 * 1024 * 1024 + 1)], 'big.mp3', { type: 'audio/mpeg' });
    fireEvent.change(fileInput, { target: { files: [big] } });

    expect(await screen.findByRole('alert')).toHaveTextContent(/under 25 MB/);
    expect(getCustomRingtoneDataUrl()).toBeNull();
    expect((await loadCustomSong()).status).toBe('empty');
  });
});

describe('autoplay suspension: resume, gesture unlock, blocked UI', () => {
  it('startRingtone resumes a suspended context before scheduling', async () => {
    FakeAudioContext.initialState = 'suspended';
    const blocked: boolean[] = [];
    const handle = startRingtone({ choice: 'classic', onBlockedChange: (b) => blocked.push(b) });

    const ctx = audioInstances[0]!;
    expect(ctx.state).toBe('suspended'); // created suspended
    expect(ctx.resume).toHaveBeenCalled();
    expect(blocked).toContain(true);
    // Resume (allowed here) flips it running and clears the blocked flag.
    await waitFor(() => expect(blocked).toContain(false));
    expect(ctx.state).toBe('running');
    handle.stop();
  });

  it('reports blocked and stays suspended when resume is refused', async () => {
    FakeAudioContext.initialState = 'suspended';
    FakeAudioContext.resumeSucceeds = false;
    const blocked: boolean[] = [];
    const handle = startRingtone({ choice: 'pulse', onBlockedChange: (b) => blocked.push(b) });

    expect(audioInstances[0]!.resume).toHaveBeenCalled();
    expect(blocked).toEqual([true]);
    handle.stop();
  });

  it('first user gesture unlocks the shared context (isAudioUnlocked)', async () => {
    FakeAudioContext.initialState = 'suspended';
    const handle = startRingtone({ choice: 'classic' });
    expect(isAudioUnlocked()).toBe(false);

    act(() => {
      window.dispatchEvent(new Event('pointerdown'));
    });

    await waitFor(() => expect(isAudioUnlocked()).toBe(true));
    expect(audioInstances[0]!.state).toBe('running');
    handle.stop();
  });

  it('unlockAudio() resumes from an explicit gesture handler', async () => {
    FakeAudioContext.initialState = 'suspended';
    expect(unlockAudio()).toBe(false); // resume is async in the fake
    await waitFor(() => expect(isAudioUnlocked()).toBe(true));
    expect(unlockAudio()).toBe(true);
  });

  it('modal shows "Tap to Unmute Ringtone" when blocked, and the tap starts audio', async () => {
    FakeAudioContext.initialState = 'suspended';
    FakeAudioContext.resumeSucceeds = false;
    seedDue();
    render(<IncomingCallModal />);

    const unmute = await screen.findByRole('button', { name: 'Tap to Unmute Ringtone' });
    expect(unmute).toHaveTextContent('Tap to Unmute Ringtone');
    const ctx = audioInstances[0]!;
    const oscBefore = ctx.oscillators.length;
    expect(ctx.resume).toHaveBeenCalled();

    // The tap is the gesture: browser now allows resume.
    FakeAudioContext.resumeSucceeds = true;
    fireEvent.click(unmute);

    await waitFor(() => expect(ctx.state).toBe('running'));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Tap to Unmute Ringtone' })).not.toBeInTheDocument(),
    );
    // Ringtone restarted after unmute (fresh oscillators scheduled).
    await waitFor(() => expect(ctx.oscillators.length).toBeGreaterThan(oscBefore));
  });

  it('shows no unmute button when audio starts running', async () => {
    seedDue();
    render(<IncomingCallModal />);
    await screen.findByRole('dialog');
    expect(screen.queryByRole('button', { name: 'Tap to Unmute Ringtone' })).not.toBeInTheDocument();
  });
});

describe('findDueReminder (pure watcher logic)', () => {
  const now = Date.now();
  const past = new Date(now - 1000).toISOString();
  const future = new Date(now + 60_000).toISOString();

  it('picks the earliest due pending reminder', () => {
    const a = makeReminder({ id: 'a', title: 'A', reminder_at: past });
    const b = makeReminder({
      id: 'b',
      title: 'B',
      reminder_at: new Date(now - 500).toISOString(),
    });
    expect(findDueReminder([b, a], now, new Set(), {})?.id).toBe('a');
  });

  it('skips future, non-pending, acknowledged and snoozed reminders', () => {
    const dueR = makeReminder({ id: 'due', title: 'Due', reminder_at: past });
    const futureR = makeReminder({ id: 'fut', title: 'Fut', reminder_at: future });
    const sentR = makeReminder({ id: 'sent', title: 'Sent', reminder_at: past, status: 'sent' });

    expect(findDueReminder([futureR], now, new Set(), {})).toBeNull();
    expect(findDueReminder([sentR], now, new Set(), {})).toBeNull();
    expect(findDueReminder([dueR], now, new Set(['due']), {})).toBeNull();
    expect(findDueReminder([dueR], now, new Set(), { due: now + 1000 })).toBeNull();
    expect(findDueReminder([dueR], now, new Set(), { due: now - 1000 })?.id).toBe('due');
  });
});
