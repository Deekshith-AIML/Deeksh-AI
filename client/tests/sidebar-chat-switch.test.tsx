/**
 * client/tests/sidebar-chat-switch.test.tsx
 * -----------------------------------------
 * Regression: clicking a conversation under RECENT CONVERSATIONS (or
 * "+ New Chat") must switch the dashboard back to the Chat view from
 * EVERY tab (tasks / reminders / notes / memory) — previously the
 * thread switched underneath while the active panel stayed put.
 *
 * Mounts the real HomePage dashboard (auth + api mocked), presets each
 * non-chat tab, clicks the sidebar conversation, and asserts: tab is
 * 'chat', the chat panel shows the selected conversation, and the URL
 * carries `?c=<id>` (cleared by "+ New Chat").
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const { apiMock, authBox } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  authBox: { session: null as unknown },
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('@/lib/supabase', () => ({
  getSupabase: () => ({
    auth: {
      getSession: () => Promise.resolve({ data: { session: authBox.session }, error: null }),
      onAuthStateChange: () => ({
        data: { subscription: { unsubscribe: vi.fn() } },
      }),
      signOut: vi.fn().mockResolvedValue(undefined),
      signInWithPassword: vi.fn(),
      signUp: vi.fn(),
      signInWithOAuth: vi.fn(),
    },
  }),
}));

vi.mock('@/lib/api', () => ({ default: apiMock }));

import HomePage from '@/app/page';
import SidebarThreadList from '@/components/SidebarThreadList';
import { useAuthStore } from '@/store/useAuthStore';
import { useWorkspaceStore, type WorkspaceTab } from '@/store/useWorkspaceStore';
import { useChatStore } from '@/store/useChatStore';
import type { ChatThreadSummary } from '@/types';

const T_EARLIER: ChatThreadSummary = {
  id: 'thread-earlier',
  title: 'Earlier chat',
  created_at: '2026-12-13T00:00:00.000Z',
  updated_at: '2026-12-13T01:00:00.000Z',
};
const T_TARGET: ChatThreadSummary = {
  id: 'thread-target',
  title: 'Target convo',
  created_at: '2026-12-13T00:00:00.000Z',
  updated_at: '2026-12-13T02:00:00.000Z',
};

const SESSION_USER = { id: 'user-1', email: 'a@example.com' };

function installApiRouter(): void {
  apiMock.get.mockImplementation((url: string) => {
    const u = String(url);
    if (u.startsWith('/chat/history')) {
      const id = new URLSearchParams(u.split('?')[1] ?? '').get('threadId') ?? T_EARLIER.id;
      return Promise.resolve({
        data: {
          thread: { id, title: id === T_TARGET.id ? T_TARGET.title : T_EARLIER.title },
          messages: [{ id: `${id}-u1`, role: 'user', content: `hello from ${id}` }],
        },
      });
    }
    if (u.startsWith('/chat/threads')) {
      return Promise.resolve({ data: { threads: [T_EARLIER, T_TARGET] } });
    }
    if (u.startsWith('/tasks')) return Promise.resolve({ data: { tasks: [] } });
    if (u.startsWith('/reminders')) return Promise.resolve({ data: { reminders: [] } });
    if (u.startsWith('/knowledge')) return Promise.resolve({ data: { documents: [] } });
    if (u.startsWith('/documents')) return Promise.resolve({ data: { documents: [] } });
    if (u.startsWith('/memories/settings')) {
      return Promise.resolve({
        data: {
          settings: {
            automatic_memory_extraction: false,
            include_memory_in_chat: true,
            include_sensitive_in_chat: false,
            similarity_threshold: 0.65,
            max_memory_context_chars: 1500,
          },
        },
      });
    }
    if (u.startsWith('/memories')) return Promise.resolve({ data: { memories: [] } });
    if (u.startsWith('/me')) {
      return Promise.resolve({ data: { profile: { id: 'user-1', email: 'a@example.com' } } });
    }
    if (u.startsWith('/integrations')) return Promise.resolve({ data: { integrations: [] } });
    return Promise.resolve({ data: {} });
  });
  apiMock.post.mockImplementation(async (url: string) => {
    if (String(url).startsWith('/chat/threads')) {
      return { data: { threadId: 'thread-fresh' } };
    }
    return { data: { reply: 'ok', model: 'test', threadId: 'thread-target' } };
  });
  apiMock.put.mockResolvedValue({ data: {} });
  apiMock.delete.mockResolvedValue({ data: { success: true } });
}

beforeEach(() => {
  apiMock.get.mockReset();
  apiMock.post.mockReset();
  apiMock.put.mockReset();
  apiMock.delete.mockReset();
  installApiRouter();
  window.localStorage.clear();
  window.history.replaceState({}, '', '/');
  authBox.session = { access_token: 'tok', user: SESSION_USER };
  useAuthStore.setState({
    status: 'authenticated',
    user: SESSION_USER as never,
    error: null,
    notice: null,
    isSubmitting: false,
  });
  useWorkspaceStore.setState({ tab: 'chat', notesCount: 0, sidebarCollapsed: false });
  useChatStore.setState({
    messages: [],
    isLoading: false,
    chatStage: null,
    activeMedia: null,
    openedUrl: null,
    threads: [],
    composerText: '',
    paletteOpen: false,
    threadId: null,
    error: null,
  });
});

const NON_CHAT_TABS: Array<{ tab: Exclude<WorkspaceTab, 'chat'>; panelId: string }> = [
  { tab: 'tasks', panelId: 'panel-tasks' },
  { tab: 'reminders', panelId: 'panel-reminders' },
  { tab: 'notes', panelId: 'panel-notes' },
  { tab: 'memory', panelId: 'panel-memory' },
];

describe('sidebar conversation click → Chat view (dashboard)', () => {
  it.each(NON_CHAT_TABS)(
    'from $tab: clicking a recent conversation switches to chat and loads it',
    async ({ tab, panelId }) => {
      useWorkspaceStore.setState({ tab });
      render(<HomePage />);

      // Sidebar list loaded; starting panel is the non-chat one.
      expect(await screen.findByText('Target convo')).toBeInTheDocument();
      expect(document.querySelector(`#${panelId}`)).not.toBeNull();
      expect(document.querySelector('#panel-chat')).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: /^Target convo/ }));

      // Active view flips to chat immediately...
      await waitFor(() => expect(useWorkspaceStore.getState().tab).toBe('chat'));
      expect(document.querySelector('#panel-chat')).not.toBeNull();
      expect(document.querySelector(`#${panelId}`)).toBeNull();

      // ...the conversation loads into the chat panel...
      expect(await screen.findByText('hello from thread-target')).toBeInTheDocument();
      expect(useChatStore.getState().threadId).toBe(T_TARGET.id);

      // ...and the URL syncs ?c=<id>.
      expect(new URLSearchParams(window.location.search).get('c')).toBe(T_TARGET.id);
    },
  );

  it('"+ New Chat" from Memory switches to chat and clears ?c=', async () => {
    useWorkspaceStore.setState({ tab: 'memory' });
    window.history.replaceState({}, '', '/?c=thread-target');
    render(<HomePage />);

    expect(await screen.findByText('Target convo')).toBeInTheDocument();
    expect(document.querySelector('#panel-memory')).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'New Chat' }));

    await waitFor(() => expect(useWorkspaceStore.getState().tab).toBe('chat'));
    expect(document.querySelector('#panel-chat')).not.toBeNull();
    expect(new URLSearchParams(window.location.search).get('c')).toBeNull();
    await waitFor(() => expect(useChatStore.getState().threadId).toBe('thread-fresh'));
  });
});

describe('SidebarThreadList standalone (no dashboard callback)', () => {
  it('clicking a row still switches the workspace tab to chat + syncs ?c=', async () => {
    useWorkspaceStore.setState({ tab: 'reminders' });
    useChatStore.setState({ threads: [T_EARLIER, T_TARGET], threadId: T_EARLIER.id });

    render(<SidebarThreadList />);
    await screen.findByText('Target convo');

    fireEvent.click(screen.getByRole('button', { name: /^Target convo/ }));

    expect(useWorkspaceStore.getState().tab).toBe('chat');
    expect(new URLSearchParams(window.location.search).get('c')).toBe(T_TARGET.id);
    await waitFor(() => expect(useChatStore.getState().threadId).toBe(T_TARGET.id));
    expect(useChatStore.getState().messages.map((m) => m.content)).toContain('hello from thread-target');
  });
});
