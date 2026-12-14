/**
 * client/src/__tests__/ReminderDelete.test.tsx
 * --------------------------------------------
 * Delivery History delete tests:
 *   - every reminder row (pending/sent/failed) has a Trash delete button
 *   - clicking it calls DELETE /reminders/:id and removes the row
 *
 * `@/lib/api` is mocked; the real reminder store + panel run.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const { apiMock } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

vi.mock('@/lib/api', () => ({ default: apiMock }));

import ReminderPanel from '@/components/reminders/ReminderPanel';
import { useReminderStore } from '@/store/useReminderStore';
import type { Reminder } from '@/types';

function makeReminder(over: Partial<Reminder> & { id: string; title: string }): Reminder {
  return {
    user_id: 'user-1',
    task_id: null,
    reminder_at: new Date(Date.now() + 3600_000).toISOString(),
    status: 'pending',
    attempts: 0,
    max_attempts: 3,
    next_attempt_at: new Date(Date.now() + 3600_000).toISOString(),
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

const PENDING = makeReminder({ id: 'r1', title: 'Pending ping' });
const SENT = makeReminder({
  id: 'r2',
  title: 'Delivered hello',
  status: 'sent',
  sent_at: '2026-12-13T01:00:00.000Z',
});
const FAILED = makeReminder({
  id: 'r3',
  title: 'Failed bounce',
  status: 'failed',
  failure_reason: 'mailbox full',
});

beforeEach(() => {
  apiMock.get.mockReset();
  apiMock.post.mockReset();
  apiMock.put.mockReset();
  apiMock.delete.mockReset();
  useReminderStore.setState({
    reminders: [],
    isLoading: false,
    error: null,
    successMessage: null,
    isMutating: false,
  });
  apiMock.get.mockResolvedValue({ data: { reminders: [PENDING, SENT, FAILED] } });
  apiMock.delete.mockResolvedValue({ data: { success: true } });
});

describe('ReminderPanel — delete from Delivery History', () => {
  it('renders a Trash delete button on pending, sent, and failed rows', async () => {
    render(<ReminderPanel />);

    expect(await screen.findByText('Pending ping')).toBeInTheDocument();
    expect(screen.getByText('Delivered hello')).toBeInTheDocument();
    expect(screen.getByText('Failed bounce')).toBeInTheDocument();
    expect(screen.getByText('Delivery history')).toBeInTheDocument();

    expect(screen.getByRole('button', { name: 'Delete reminder "Pending ping"' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete reminder "Delivered hello"' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete reminder "Failed bounce"' })).toBeInTheDocument();
  });

  it('deleting a delivered reminder calls DELETE and removes the row', async () => {
    render(<ReminderPanel />);
    await screen.findByText('Delivered hello');

    fireEvent.click(screen.getByRole('button', { name: 'Delete reminder "Delivered hello"' }));

    await waitFor(() => expect(apiMock.delete).toHaveBeenCalledWith('/reminders/r2'));
    await waitFor(() =>
      expect(screen.queryByText('Delivered hello')).not.toBeInTheDocument(),
    );
    // Others remain.
    expect(screen.getByText('Pending ping')).toBeInTheDocument();
  });
});
