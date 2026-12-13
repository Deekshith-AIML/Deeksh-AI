/**
 * client/src/__tests__/MediaPlayerBar.test.tsx
 * --------------------------------------------
 * Pass 2 mini-player tests:
 *   - PLAY_MEDIA with an embedId mounts the YouTube iframe
 *     (`youtube.com/embed/<id>?autoplay=1`) with title + "Open in
 *     YouTube" link; Close (×) dismisses the bar cleanly
 *   - PLAY_MEDIA without an embedId (Spotify / unresolved) shows the
 *     "Open Link" launch button (window.open) and NO iframe
 *   - a chat response carrying `client_actions` loads the track into
 *     the store (useChatStore wiring)
 *
 * `@/lib/api` is mocked; the real chat store + player bar run.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';

const { apiMock } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

vi.mock('@/lib/api', () => ({ default: apiMock }));

import MediaPlayerBar from '@/components/MediaPlayerBar';
import { useChatStore } from '@/store/useChatStore';
import { useTaskStore } from '@/store/useTaskStore';
import { useReminderStore } from '@/store/useReminderStore';
import type { ClientAction } from '@/types';

const YT_ACTION: ClientAction = {
  type: 'PLAY_MEDIA',
  title: 'Real Song Title',
  url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  embedId: 'dQw4w9WgXcQ',
  platform: 'youtube',
};

const SPOTIFY_ACTION: ClientAction = {
  type: 'PLAY_MEDIA',
  title: 'lofi beats',
  url: 'https://open.spotify.com/search/lofi%20beats',
  embedId: null,
  platform: 'spotify',
};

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
    error: null,
  });
  useTaskStore.setState({ tasks: [], isLoading: false, error: null, refreshTrigger: 0 });
  useReminderStore.setState({ reminders: [], isLoading: false, error: null });
}

describe('MediaPlayerBar (Pass 2)', () => {
  beforeEach(resetStores);

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders nothing while idle', () => {
    render(<MediaPlayerBar />);
    expect(screen.queryByRole('region', { name: 'Media player' })).not.toBeInTheDocument();
  });

  it('mounts the YouTube iframe embed for an embeddable track', () => {
    useChatStore.setState({ activeMedia: YT_ACTION });

    render(<MediaPlayerBar />);

    expect(screen.getByText('Real Song Title')).toBeInTheDocument();
    const iframe = screen.getByTitle('Real Song Title');
    expect(iframe).toHaveAttribute(
      'src',
      'https://www.youtube.com/embed/dQw4w9WgXcQ?autoplay=1',
    );
    const openLink = screen.getByRole('link', { name: /Open in YouTube/ });
    expect(openLink).toHaveAttribute(
      'href',
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    );
  });

  it('dismisses cleanly via the Close (×) button', () => {
    useChatStore.setState({ activeMedia: YT_ACTION });

    render(<MediaPlayerBar />);
    expect(screen.getByTitle('Real Song Title')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Close player' }));

    expect(useChatStore.getState().activeMedia).toBeNull();
    expect(screen.queryByRole('region', { name: 'Media player' })).not.toBeInTheDocument();
    expect(screen.queryByTitle('Real Song Title')).not.toBeInTheDocument();
  });

  it('shows an "Open Link" launch button (no iframe) when embedId is null', () => {
    const openSpy = vi.fn();
    vi.stubGlobal('open', openSpy);
    useChatStore.setState({ activeMedia: SPOTIFY_ACTION });

    render(<MediaPlayerBar />);

    expect(screen.queryByTitle('lofi beats')).not.toBeInTheDocument();
    expect(document.querySelector('iframe')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Open Link/ }));
    expect(openSpy).toHaveBeenCalledWith(
      'https://open.spotify.com/search/lofi%20beats',
      '_blank',
      'noopener,noreferrer',
    );
  });

  it('loads the track from a chat response\'s client_actions (store wiring)', async () => {
    apiMock.get.mockResolvedValue({ data: { reminders: [] } });
    apiMock.post.mockResolvedValue({
      data: {
        reply: 'Playing **Real Song Title**',
        model: 'slash-command',
        client_actions: [YT_ACTION],
      },
    });

    render(<MediaPlayerBar />);
    expect(screen.queryByTitle('Real Song Title')).not.toBeInTheDocument();

    await act(async () => {
      await useChatStore.getState().sendMessage('/play real song');
    });

    expect(useChatStore.getState().activeMedia).toEqual(YT_ACTION);
    expect(screen.getByTitle('Real Song Title')).toBeInTheDocument();
  });
});
