/**
 * client/src/__tests__/memory-sync.test.tsx
 * -----------------------------------------
 * Immediate frontend memory sync after a chat turn:
 *   - response `savedMemories` (spec alias) lands on the assistant
 *     message → inline "Remembered: ..." pill renders
 *   - the memory store refetches → sidebar Memory tab badge updates
 *     from 0 to the exact active count without a reload
 *   - legacy `memoriesSaved` field still works the same way
 *
 * `@/lib/api` + `@/lib/supabase` mocked; real stores + components run.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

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

import ChatBubble from '@/components/chat/ChatBubble';
import WorkspaceTabs from '@/components/WorkspaceTabs';
import { useChatStore } from '@/store/useChatStore';
import { useMemoryStore } from '@/store/useMemoryStore';
import { useWorkspaceStore } from '@/store/useWorkspaceStore';
import type { Memory } from '@/types';

function mem(id: string, content: string): Memory {
  return {
    id,
    content,
    content_summary: content,
    category: 'deadline',
    source_message_id: null,
    source_evidence: null,
    confidence: 'high',
    status: 'active',
    superseded_by: null,
    supersession_confirmed_by_user: false,
    conflict_with: null,
    sensitivity: 'normal',
    pinned: false,
    extraction_timestamp: '2026-12-14T00:00:00.000Z',
    created_at: '2026-12-14T00:00:00.000Z',
    updated_at: '2026-12-14T00:00:00.000Z',
    expired_at: null,
  };
}

const SERVER_MEMORIES = [
  mem('m1', "User's final B.Tech project review is on January 4."),
  mem('m2', "User's semester exam starts on January 6."),
  mem('m3', 'User is preparing for GATE 2027.'),
];
let serverMemories: Memory[] = [];

beforeEach(() => {
  apiMock.get.mockReset();
  apiMock.post.mockReset();
  serverMemories = [];
  apiMock.get.mockImplementation((url: string) => {
    if (String(url).startsWith('/memories')) {
      return Promise.resolve({ data: { memories: serverMemories } });
    }
    if (String(url).startsWith('/chat/threads')) {
      return Promise.resolve({ data: { threads: [] } });
    }
    return Promise.resolve({ data: { reminders: [], tasks: [] } });
  });
  window.localStorage.clear();
  useMemoryStore.setState({ memories: [], isLoading: false, error: null });
  useWorkspaceStore.setState({ tab: 'chat', voiceReplyEnabled: false });
  useChatStore.setState({
    messages: [],
    isLoading: false,
    error: null,
    composerText: '',
    threadId: 't-1',
    threads: [],
  });
});

describe('memory sync after chat', () => {
  it('savedMemories (SSE done payload) → Remembered pill + sidebar Memory badge 0→3 live', async () => {
    apiMock.post.mockImplementation(async () => {
      serverMemories = SERVER_MEMORIES;
      return {
        data: {
          reply: 'Noted.',
          model: 'test',
          threadId: 't-1',
          savedMemories: [
            { id: 'm1', fact: "User's final B.Tech project review is on January 4.", action: 'created' },
            { id: 'm2', fact: "User's semester exam starts on January 6.", action: 'created' },
            { id: 'm3', fact: 'User is preparing for GATE 2027.', action: 'created' },
          ],
        },
      };
    });

    render(<WorkspaceTabs />);
    const memoryTab = screen.getByRole('tab', { name: /Memory/ });
    // Mount fetch ran (empty server list) → badge starts at 0.
    await waitFor(() => expect(memoryTab).toHaveTextContent('0'));

    await useChatStore.getState().sendMessage('my final B.Tech project review is on January 4th');

    // Store refetched memories → badge count updates without reload.
    await waitFor(() => expect(memoryTab).toHaveTextContent('3'));
    expect(apiMock.get).toHaveBeenCalledWith(
      '/memories',
      expect.anything(),
    );

    // Inline pill on the assistant message (via savedMemories alias).
    const assistant = useChatStore
      .getState()
      .messages.find((m) => m.role === 'assistant' && !m.isLoading);
    expect(assistant?.memoriesSaved).toHaveLength(3);
    render(<ChatBubble message={assistant!} />);
    expect(screen.getAllByText(/Remembered:/)).toHaveLength(3);
    expect(screen.getByText(/January 4/)).toBeInTheDocument();
  });

  it('legacy memoriesSaved field still renders the pill and refreshes the counter', async () => {
    apiMock.post.mockImplementation(async () => {
      serverMemories = SERVER_MEMORIES;
      return {
        data: {
          reply: 'Noted.',
          model: 'test',
          threadId: 't-1',
          memoriesSaved: [
            { id: 'm2', fact: 'User is preparing for GATE 2027.', action: 'created' },
          ],
        },
      };
    });

    await useChatStore.getState().sendMessage('I am preparing for GATE 2027');

    await waitFor(() =>
      expect(useMemoryStore.getState().memories.length).toBe(3),
    );
    const assistant = useChatStore
      .getState()
      .messages.find((m) => m.role === 'assistant' && !m.isLoading);
    render(<ChatBubble message={assistant!} />);
    expect(screen.getByText(/Remembered:/)).toBeInTheDocument();
    expect(screen.getByText(/GATE 2027/)).toBeInTheDocument();
  });

  it('switchThread hydration preserves memoriesSaved on the assistant message (pill survives)', async () => {
    apiMock.post.mockImplementation(async () => {
      serverMemories = SERVER_MEMORIES;
      return {
        data: {
          reply: 'Noted.',
          model: 'test',
          threadId: 't-1',
          savedMemories: [
            { id: 'm3', fact: 'User is preparing for GATE 2027.', action: 'created' },
          ],
        },
      };
    });
    apiMock.get.mockImplementation((url: string) => {
      if (String(url).startsWith('/chat/history')) {
        return Promise.resolve({
          data: {
            thread: { id: 't-1' },
            messages: [
              { id: 'srv-u1', role: 'user', content: 'I am preparing for GATE 2027' },
              { id: 'srv-a1', role: 'assistant', content: 'Noted.' },
            ],
          },
        });
      }
      if (String(url).startsWith('/memories')) {
        return Promise.resolve({ data: { memories: serverMemories } });
      }
      if (String(url).startsWith('/chat/threads')) {
        return Promise.resolve({ data: { threads: [] } });
      }
      return Promise.resolve({ data: { reminders: [], tasks: [] } });
    });

    await useChatStore.getState().sendMessage('I am preparing for GATE 2027');
    const before = useChatStore.getState().messages.find((m) => m.role === 'assistant');
    expect(before?.memoriesSaved).toHaveLength(1);

    await useChatStore.getState().switchThread('t-1');

    const after = useChatStore.getState().messages.find((m) => m.role === 'assistant');
    expect(after?.memoriesSaved).toHaveLength(1);
    expect(after?.memoriesSaved?.[0]?.fact).toContain('GATE 2027');
  });
});
