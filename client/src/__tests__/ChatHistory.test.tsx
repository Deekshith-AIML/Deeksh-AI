/**
 * client/src/__tests__/ChatHistory.test.tsx
 * -----------------------------------------
 * Persistent conversation tests (Pass: chat context):
 *   - mount hydrates messages from GET /api/chat/history (reload restore),
 *     passing the stored threadId
 *   - a chat response's threadId is adopted + persisted to localStorage
 *     and sent with subsequent turns
 *   - "New Chat" button creates a fresh thread, clears the window, and
 *     subsequent sends use the new threadId
 *
 * `@/lib/api` is mocked; the real chat store + ChatContainer run.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const { apiMock } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

vi.mock('@/lib/api', () => ({ default: apiMock }));

import ChatContainer from '@/components/chat/ChatContainer';
import SidebarThreadList from '@/components/SidebarThreadList';
import { useChatStore } from '@/store/useChatStore';
import { useTaskStore } from '@/store/useTaskStore';
import { useReminderStore } from '@/store/useReminderStore';

const STORED_THREAD = '11111111-1111-4111-8111-111111111111';
const NEW_THREAD = '22222222-2222-4222-8222-222222222222';

function resetStores(): void {
  apiMock.get.mockReset();
  apiMock.post.mockReset();
  apiMock.put.mockReset();
  apiMock.delete.mockReset();
  window.localStorage.clear();
  useChatStore.setState({
    messages: [],
    isLoading: false,
    chatStage: null,
    activeMedia: null,
    openedUrl: null,
    threadId: null,
    error: null,
  });
  useTaskStore.setState({ tasks: [], isLoading: false, error: null, refreshTrigger: 0, boardFilter: 'all' });
  useReminderStore.setState({ reminders: [], isLoading: false, error: null });
}

beforeEach(resetStores);

describe('Chat history hydration', () => {
  it('hydrates messages (incl. sources) from GET /chat/history on mount', async () => {
    window.localStorage.setItem('activeThreadId', STORED_THREAD);
    useChatStore.setState({ threadId: STORED_THREAD });
    apiMock.get.mockImplementation((url: string) => {
      if (url.startsWith('/chat/history')) {
        return Promise.resolve({
          data: {
            thread: { id: STORED_THREAD, title: 'Earlier chat' },
            messages: [
              { id: 'h1', role: 'user', content: 'What did we discuss?', created_at: '2026-12-13T00:00:00.000Z' },
              {
                id: 'h2',
                role: 'assistant',
                content: 'We discussed the launch plan [S1].',
                sources: [
                  {
                    marker: 'S1',
                    document_id: 'doc-1',
                    chunk_id: 'c1',
                    filename: 'plan.pdf',
                    page: 2,
                    heading: null,
                    similarity: 0.9,
                  },
                ],
              },
            ],
          },
        });
      }
      return Promise.resolve({ data: { reminders: [] } });
    });

    render(<ChatContainer />);

    expect(await screen.findByText('What did we discuss?')).toBeInTheDocument();
    expect(screen.getByText(/We discussed the launch plan/)).toBeInTheDocument();
    // Citation chip restored too.
    expect(screen.getByRole('link', { name: /S1: plan\.pdf/ })).toBeInTheDocument();

    // Hydration asked for the stored thread specifically.
    const historyCall = apiMock.get.mock.calls.find((c) =>
      String(c[0]).startsWith('/chat/history'),
    );
    expect(historyCall).toBeDefined();
    expect(String(historyCall![0])).toContain(`threadId=${STORED_THREAD}`);
  });

  it('adopts + persists threadId from a chat response and sends it next turn', async () => {
    apiMock.get.mockResolvedValue({ data: { reminders: [] } });
    apiMock.post.mockResolvedValue({
      data: { reply: 'Hi!', model: 'test', threadId: STORED_THREAD },
    });

    render(<ChatContainer />);

    await useChatStore.getState().sendMessage('hello');

    expect(useChatStore.getState().threadId).toBe(STORED_THREAD);
    expect(window.localStorage.getItem('activeThreadId')).toBe(STORED_THREAD);

    await useChatStore.getState().sendMessage('again');
    const secondBody = apiMock.post.mock.calls[1]![1] as Record<string, unknown>;
    expect(secondBody.threadId).toBe(STORED_THREAD);
  });
});

describe('"New Chat" thread reset', () => {
  it('creates a fresh thread, clears the window, and sends with the new threadId', async () => {
    apiMock.get.mockResolvedValue({ data: { reminders: [] } });
    apiMock.post.mockImplementation((url: string) => {
      if (url === '/chat/threads') {
        return Promise.resolve({ data: { threadId: NEW_THREAD } });
      }
      return Promise.resolve({
        data: { reply: 'Fresh reply', model: 'test', threadId: NEW_THREAD },
      });
    });

    // Pre-existing conversation in the window.
    useChatStore.setState({
      threadId: STORED_THREAD,
      messages: [
        { id: 'm1', role: 'user', content: 'Old message' },
        { id: 'm2', role: 'assistant', content: 'Old reply' },
      ],
    });

    render(<ChatContainer />);
    expect(screen.getByText('Old message')).toBeInTheDocument();
    // The in-pane sub-navbar (with its New Chat button) was removed — the
    // sidebar "+ New Chat" button invokes this same store action.
    expect(screen.queryByRole('button', { name: /New Chat/ })).not.toBeInTheDocument();

    await useChatStore.getState().startNewThread();

    await waitFor(() =>
      expect(apiMock.post).toHaveBeenCalledWith('/chat/threads', {}),
    );
    await waitFor(() =>
      expect(screen.queryByText('Old message')).not.toBeInTheDocument(),
    );
    expect(useChatStore.getState().threadId).toBe(NEW_THREAD);
    expect(window.localStorage.getItem('activeThreadId')).toBe(NEW_THREAD);

    // Next send rides the new thread.
    await useChatStore.getState().sendMessage('fresh start');
    const chatCall = apiMock.post.mock.calls.find((c) => c[0] === '/chat');
    expect((chatCall![1] as Record<string, unknown>).threadId).toBe(NEW_THREAD);
  });
});

describe('smart thread title (live sidebar update)', () => {
  it('applies threadTitle from the chat response to Recent Conversations immediately', async () => {
    // /chat/threads refetch never resolves: the title can only arrive via
    // the in-store threadTitle update, proving the live sidebar update.
    apiMock.get.mockImplementation((url: string) => {
      if (String(url).startsWith('/chat/threads')) return new Promise(() => undefined);
      return Promise.resolve({ data: { reminders: [], tasks: [] } });
    });
    apiMock.post.mockResolvedValue({
      data: {
        reply: 'ok',
        model: 'test',
        threadId: STORED_THREAD,
        threadTitle: 'Final Project Demo Plan',
      },
    });
    useChatStore.setState({
      threadId: STORED_THREAD,
      threads: [
        {
          id: STORED_THREAD,
          title: 'my final project demo is scheduled for december…',
          created_at: '2026-12-13T00:00:00.000Z',
          updated_at: '2026-12-13T00:00:00.000Z',
        },
      ],
    });

    render(<SidebarThreadList />);
    await useChatStore.getState().sendMessage('my final project demo plan');

    expect(useChatStore.getState().threads[0]?.title).toBe('Final Project Demo Plan');
    expect(await screen.findByText('Final Project Demo Plan')).toBeInTheDocument();
  });
});

describe('thread continuity across turns', () => {
  function chatThreadGets(): number {
    return apiMock.get.mock.calls.filter((c) =>
      String(c[0]).startsWith('/chat/threads'),
    ).length;
  }

  it('turn 1 adopts threadId + persists + refreshes threads; turns 2-3 send it', async () => {
    apiMock.get.mockImplementation((url: string) => {
      if (String(url).startsWith('/chat/threads')) {
        return Promise.resolve({
          data: {
            threads: [
              {
                id: 't-123',
                title: 'hello',
                created_at: '2026-12-13T00:00:00.000Z',
                updated_at: '2026-12-13T00:01:00.000Z',
              },
            ],
          },
        });
      }
      return Promise.resolve({ data: { reminders: [] } });
    });
    apiMock.post.mockResolvedValue({
      data: { reply: 'ok', model: 'test', threadId: 't-123' },
    });

    // Store-level flow (no mount → no hydration interference).
    await useChatStore.getState().sendMessage('first');

    expect(useChatStore.getState().threadId).toBe('t-123');
    expect(window.localStorage.getItem('activeThreadId')).toBe('t-123');
    // Adoption refreshed the saved-threads list.
    expect(chatThreadGets()).toBeGreaterThanOrEqual(1);

    await useChatStore.getState().sendMessage('second');
    await useChatStore.getState().sendMessage('third');

    const chatBodies = apiMock.post.mock.calls
      .filter((c) => c[0] === '/chat')
      .map((c) => c[1] as Record<string, unknown>);
    expect(chatBodies).toHaveLength(3);
    expect(chatBodies[1]!.threadId).toBe('t-123');
    expect(chatBodies[2]!.threadId).toBe('t-123');
  });

  it('startNewThread refreshes the threads list after creating one', async () => {
    apiMock.get.mockResolvedValue({ data: { threads: [] } });
    apiMock.post.mockResolvedValue({ data: { threadId: 't-new' } });

    await useChatStore.getState().startNewThread();

    expect(useChatStore.getState().threadId).toBe('t-new');
    expect(window.localStorage.getItem('activeThreadId')).toBe('t-new');
    expect(chatThreadGets()).toBeGreaterThanOrEqual(1);
  });
});
