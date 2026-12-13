/**
 * client/src/__tests__/ActionBanner.test.tsx
 * ------------------------------------------
 * OPEN_URL handling tests:
 *   - a chat response carrying an OPEN_URL action calls window.open
 *     and shows the "Opened <label>" pill with a fallback link
 *   - dismissing the pill clears it
 *
 * `@/lib/api` is mocked; the real chat store + banner run.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';

const { apiMock } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

vi.mock('@/lib/api', () => ({ default: apiMock }));

import ActionBanner from '@/components/ActionBanner';
import { useChatStore } from '@/store/useChatStore';
import { useTaskStore } from '@/store/useTaskStore';
import { useReminderStore } from '@/store/useReminderStore';

function resetStores(): void {
  apiMock.get.mockReset();
  apiMock.post.mockReset();
  apiMock.put.mockReset();
  apiMock.delete.mockReset();
  useChatStore.setState({
    messages: [],
    isLoading: false,
    chatStage: null,
    activeMedia: null,
    openedUrl: null,
    error: null,
  });
  useTaskStore.setState({ tasks: [], isLoading: false, error: null, refreshTrigger: 0, boardFilter: 'all' });
  useReminderStore.setState({ reminders: [], isLoading: false, error: null });
}

describe('OPEN_URL handling (ActionBanner)', () => {
  const openSpy = vi.fn();

  beforeEach(() => {
    resetStores();
    openSpy.mockReset();
    vi.stubGlobal('open', openSpy);
    apiMock.get.mockResolvedValue({ data: { reminders: [] } });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('opens the URL in a new tab and shows the "Opened …" pill', async () => {
    apiMock.post.mockResolvedValue({
      data: {
        reply: 'Opening GitHub for you.',
        model: 'test',
        client_actions: [
          { type: 'OPEN_URL', label: 'GitHub', url: 'https://github.com' },
        ],
      },
    });

    render(<ActionBanner />);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();

    await act(async () => {
      await useChatStore.getState().sendMessage('open github');
    });

    expect(openSpy).toHaveBeenCalledWith('https://github.com', '_blank', 'noopener,noreferrer');

    const pill = screen.getByRole('status');
    expect(pill).toHaveTextContent('Opened GitHub');
    // Fallback link (popup-blocker safety) points at the same URL.
    const link = screen.getByRole('link', { name: /Opened GitHub/ });
    expect(link).toHaveAttribute('href', 'https://github.com');
    expect(link).toHaveAttribute('target', '_blank');
  });

  it('dismisses the pill via the close button', async () => {
    apiMock.post.mockResolvedValue({
      data: {
        reply: 'Opening LeetCode for you.',
        model: 'test',
        client_actions: [
          { type: 'OPEN_URL', label: 'LeetCode', url: 'https://leetcode.com' },
        ],
      },
    });

    render(<ActionBanner />);
    await act(async () => {
      await useChatStore.getState().sendMessage('open leetcode');
    });
    expect(screen.getByRole('status')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(useChatStore.getState().openedUrl).toBeNull();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('does not open anything for a plain reply (no client_actions)', async () => {
    apiMock.post.mockResolvedValue({
      data: { reply: 'Just chatting.', model: 'test' },
    });

    render(<ActionBanner />);
    await act(async () => {
      await useChatStore.getState().sendMessage('hello');
    });

    expect(openSpy).not.toHaveBeenCalled();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});
