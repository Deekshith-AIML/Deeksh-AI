/**
 * client/src/__tests__/daily-assistant.test.tsx
 * ---------------------------------------------
 * Daily-assistant client tests:
 *   - TodaysBriefCard: renders greeting/date/progress/tasks/nudges/
 *     chips from GET /brief/today; collapse ↔ expand; compact-pill
 *     start; quick-action click sends the prompt; task toggle PATCHes
 *     done and refetches
 *   - KnowledgeImport: popover tabs, file upload success banner,
 *     URL learn success banner, error surfacing
 *   - Voice input: hidden when SpeechRecognition is unsupported;
 *     interim+final transcripts land in the composer when supported
 *
 * `@/lib/api` is mocked; no network.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const { apiMock } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

vi.mock('@/lib/api', () => ({ default: apiMock }));

vi.mock('@/lib/supabase', () => ({
  getSupabase: () => ({
    auth: {
      getSession: () => Promise.resolve({ data: { session: null }, error: null }),
      signOut: () => Promise.resolve(undefined),
    },
  }),
}));

import TodaysBriefCard from '@/components/TodaysBriefCard';
import KnowledgeImport from '@/components/chat/KnowledgeImport';
import ChatInput from '@/components/chat/ChatInput';
import { useChatStore } from '@/store/useChatStore';

const BRIEF = {
  greeting: 'Good morning',
  dateLabel: 'Monday, 14 December 2026',
  taskStats: { completedToday: 1, pendingCount: 2, overdueCount: 1 },
  priorityTasks: [
    { id: 't1', title: 'Submit assignment', dueAt: '2026-12-13T00:00:00.000Z', overdue: true },
    { id: 't2', title: 'Buy groceries', dueAt: null, overdue: false },
  ],
  memoryNudges: [
    {
      id: 'n1',
      fact: 'User exam is on 20 December.',
      category: 'deadline',
      suggestedPrompt: 'Help me prepare for this deadline: User exam is on 20 December.',
    },
  ],
  suggestedActions: [
    { label: 'Plan my day', prompt: 'Plan my day based on my tasks, deadlines and commitments.' },
    { label: 'Review overdue tasks', prompt: 'Review my overdue tasks and suggest an order to finish them.' },
    { label: 'Summarize recent notes', prompt: '/digest' },
  ],
};

const sendMessageMock = vi.fn();

beforeEach(() => {
  apiMock.get.mockReset();
  apiMock.post.mockReset();
  apiMock.patch.mockReset();
  apiMock.get.mockResolvedValue({ data: BRIEF });
  apiMock.patch.mockResolvedValue({ data: { task: { id: 't1', status: 'done' } } });
  sendMessageMock.mockReset();
  useChatStore.setState({ sendMessage: sendMessageMock, composerText: '', messages: [] });
});

afterEach(() => {
  vi.restoreAllMocks();
  delete (window as unknown as Record<string, unknown>).SpeechRecognition;
  delete (window as unknown as Record<string, unknown>).webkitSpeechRecognition;
});

describe('TodaysBriefCard', () => {
  it('renders greeting, date, progress, tasks, nudges and chips', async () => {
    render(<TodaysBriefCard />);

    expect(await screen.findByText('Good morning')).toBeInTheDocument();
    expect(screen.getByText(/Monday, 14 December 2026/)).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: /Tasks completed today/i })).toHaveAttribute(
      'aria-valuenow',
      '33',
    );
    expect(screen.getByText('Submit assignment')).toBeInTheDocument();
    expect(screen.getByText(/Overdue/)).toBeInTheDocument();
    expect(screen.getByText(/User exam is on 20 December\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Continue: User exam is on 20 December\./i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Plan my day/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Summarize recent notes/ })).toBeInTheDocument();
    // Heavier first-render under full-suite load; allow extra time.
  }, 15_000);

  it('collapses to a pill and expands back', async () => {
    render(<TodaysBriefCard />);
    expect(await screen.findByText('Good morning')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Collapse Today's Brief/i }));
    expect(screen.getByRole('button', { name: /Expand Today's Brief/i })).toBeInTheDocument();
    expect(screen.queryByText('Submit assignment')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Expand Today's Brief/i }));
    expect(await screen.findByText('Submit assignment')).toBeInTheDocument();
  });

  it('starts as a compact pill when compact prop is set', async () => {
    render(<TodaysBriefCard compact />);
    const pill = await screen.findByRole('button', { name: /Expand Today's Brief/i });
    expect(pill).toHaveTextContent(/2 pending/);
    expect(screen.queryByText('Submit assignment')).not.toBeInTheDocument();
  });

  it('quick-action chip click sends the prompt immediately', async () => {
    render(<TodaysBriefCard />);
    expect(await screen.findByText('Good morning')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Plan my day/ }));
    expect(sendMessageMock).toHaveBeenCalledWith(
      'Plan my day based on my tasks, deadlines and commitments.',
    );
  });

  it('memory nudge Continue sends the suggested prompt', async () => {
    render(<TodaysBriefCard />);
    expect(await screen.findByText('Good morning')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Continue: User exam is on 20 December\./i }));
    expect(sendMessageMock).toHaveBeenCalledWith(
      'Help me prepare for this deadline: User exam is on 20 December.',
    );
  });

  it('task toggle PATCHes done and refetches the brief', async () => {
    apiMock.get
      .mockReset()
      .mockResolvedValueOnce({ data: BRIEF })
      .mockResolvedValue({ data: { ...BRIEF, priorityTasks: [], taskStats: { completedToday: 2, pendingCount: 1, overdueCount: 0 } } });
    render(<TodaysBriefCard />);
    expect(await screen.findByText('Submit assignment')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Mark complete: Submit assignment/i }));

    await waitFor(() =>
      expect(apiMock.patch).toHaveBeenCalledWith('/tasks/t1', { status: 'done' }),
    );
    expect(await screen.findByText('No pending tasks')).toBeInTheDocument();
  });
});

describe('KnowledgeImport', () => {
  const onImported = vi.fn();

  beforeEach(() => {
    onImported.mockReset();
  });

  function openImport() {
    render(<KnowledgeImport onImported={onImported} />);
    fireEvent.click(screen.getByRole('button', { name: /Import knowledge/i }));
  }

  it('uploads a file and fires the confirmation banner callback', async () => {
    apiMock.post.mockResolvedValue({
      data: { ok: true, filename: 'notes.txt', chunksIndexed: 3, preview: 'hello' },
    });
    openImport();

    const input = screen.getByLabelText(/Choose file to upload/i);
    const file = new File(['# Notes\nhello world'], 'notes.txt', { type: 'text/plain' });
    fireEvent.change(input, { target: { files: [file] } });

    expect(await screen.findByText(/Indexed notes\.txt/)).toBeInTheDocument();
    expect(apiMock.post).toHaveBeenCalledWith(
      '/notes/upload',
      expect.any(FormData),
      expect.objectContaining({
        headers: expect.objectContaining({ 'Content-Type': 'multipart/form-data' }),
      }),
    );
    expect(onImported).toHaveBeenCalledWith(expect.stringContaining('notes.txt'));
    expect(onImported.mock.calls[0]![0]).toContain('/ask');
  });

  it('learns from a URL via the URL tab', async () => {
    apiMock.post.mockResolvedValue({
      data: { ok: true, title: 'Example Article', url: 'https://example.com/a', chunksIndexed: 2 },
    });
    openImport();

    fireEvent.click(screen.getByRole('tab', { name: /Learn from URL/i }));
    const input = screen.getByLabelText(/URL to learn from/i);
    fireEvent.change(input, { target: { value: 'https://example.com/a' } });
    fireEvent.submit(input.closest('form') as HTMLFormElement);

    expect(await screen.findByText(/Learned “Example Article”/)).toBeInTheDocument();
    expect(apiMock.post).toHaveBeenCalledWith('/notes/ingest-url', {
      url: 'https://example.com/a',
    });
    expect(onImported.mock.calls[0]![0]).toContain('Example Article');
  });

  it('surfaces backend errors without firing the banner', async () => {
    apiMock.post.mockRejectedValue(new Error('Unsupported file type ".exe".'));
    openImport();

    const input = screen.getByLabelText(/Choose file to upload/i);
    fireEvent.change(input, {
      target: { files: [new File(['MZ'], 'x.exe')] },
    });

    expect(await screen.findByRole('alert')).toHaveTextContent(/Unsupported file type/);
    expect(onImported).not.toHaveBeenCalled();
  });
});

describe('voice input graceful degradation', () => {
  it('renders no mic button when SpeechRecognition is unsupported', () => {
    render(<ChatInput />);
    expect(screen.queryByRole('button', { name: /voice input/i })).not.toBeInTheDocument();
    // The import (paperclip) button is still available; the duplicate
    // 🔗 Add-link composer button was removed (links auto-detect in chat).
    expect(screen.getByRole('button', { name: /Import knowledge/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Add link/i })).not.toBeInTheDocument();
  });

  it('streams interim + final transcripts into the composer when supported', async () => {
    class FakeRecognition {
      continuous = false;
      interimResults = false;
      lang = '';
      onresult: ((event: unknown) => void) | null = null;
      onend: (() => void) | null = null;
      onerror: ((event: { error: string }) => void) | null = null;
      start() {
        this.onresult?.({
          resultIndex: 0,
          results: [{ isFinal: false, length: 1, 0: { transcript: 'hello voice' } }],
        });
        this.onresult?.({
          resultIndex: 0,
          results: [{ isFinal: true, length: 1, 0: { transcript: 'hello voice world' } }],
        });
      }
      stop() {
        this.onend?.();
      }
    }
    (window as unknown as Record<string, unknown>).SpeechRecognition = FakeRecognition;

    render(<ChatInput />);
    fireEvent.click(screen.getByRole('button', { name: /Start voice input/i }));

    const composer = screen.getByLabelText(/Chat message/i) as HTMLInputElement;
    await waitFor(() => expect(composer.value).toContain('hello voice world'));
    expect(screen.getByText(/Listening…/)).toBeInTheDocument();
  });
});
