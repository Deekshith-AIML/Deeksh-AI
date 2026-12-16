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
import type { Reminder } from '@/types';

// ---------------------------------------------------------------------------
// Fakes for browser APIs jsdom does not provide
// ---------------------------------------------------------------------------

const speechSpeak = vi.fn();
const speechCancel = vi.fn();
const audioInstances: Array<{
  close: ReturnType<typeof vi.fn>;
  createOscillator: ReturnType<typeof vi.fn>;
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
  currentTime = 0;
  destination = {};
  resume = vi.fn(async () => undefined);
  close = vi.fn(async () => undefined);
  createOscillator = vi.fn(() => ({
    type: '',
    frequency: { value: 0 },
    connect: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(),
  }));
  createGain = vi.fn(() => ({
    gain: {
      value: 0,
      setValueAtTime: vi.fn(),
      linearRampToValueAtTime: vi.fn(),
    },
    connect: vi.fn(),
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

    // Ringtone context closed on answer.
    await waitFor(() => expect(audioInstances[0]!.close).toHaveBeenCalled());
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
