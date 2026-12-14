/**
 * client/src/__tests__/WorkspacePage.test.tsx
 * -------------------------------------------
 * App-shell page tests for `src/app/page.tsx`:
 *   - unauthenticated `/` renders the public LandingPage (no redirect)
 *   - authenticated `/` renders the workspace: sidebar navigation
 *     (Chat / Tasks Board / Reminders / Notes & Docs / Memory) switches
 *     views, with the Kanban board mounted in the Tasks view
 *
 * Supabase auth, next/navigation, and `@/lib/api` are mocked; the real
 * auth store + Dashboard run.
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
import { useAuthStore } from '@/store/useAuthStore';
import { useWorkspaceStore } from '@/store/useWorkspaceStore';
import { useChatStore } from '@/store/useChatStore';

const TODO_TASK = {
  id: 'task-1',
  user_id: 'user-1',
  title: 'Write launch post',
  status: 'todo',
  priority: 'high',
  due_date: null,
  created_at: '2026-12-13T00:00:00.000Z',
  updated_at: '2026-12-13T00:00:00.000Z',
};

function installApiRouter(): void {
  apiMock.get.mockImplementation((url: string) => {
    const u = String(url);
    if (u.startsWith('/chat/history')) {
      return Promise.resolve({
        data: {
          thread: { id: 'thread-1', title: 'Earlier chat' },
          messages: [{ id: 'h1', role: 'user', content: 'hydrated hello' }],
        },
      });
    }
    if (u.startsWith('/chat/threads')) {
      return Promise.resolve({
        data: {
          threads: [
            { id: 'thread-1', title: 'Earlier chat', created_at: '2026-12-13T00:00:00.000Z', updated_at: '2026-12-13T01:00:00.000Z' },
          ],
        },
      });
    }
    if (u.startsWith('/tasks')) {
      return Promise.resolve({ data: { tasks: [TODO_TASK] } });
    }
    if (u.startsWith('/reminders')) {
      return Promise.resolve({ data: { reminders: [] } });
    }
    if (u.startsWith('/knowledge')) {
      return Promise.resolve({ data: { documents: [] } });
    }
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
    if (u.startsWith('/memories')) {
      return Promise.resolve({ data: { memories: [] } });
    }
    if (u.startsWith('/documents')) {
      return Promise.resolve({ data: { documents: [] } });
    }
    if (u.startsWith('/me')) {
      return Promise.resolve({ data: { profile: { id: 'user-1', email: 'a@example.com' } } });
    }
    if (u.startsWith('/integrations')) {
      return Promise.resolve({ data: { integrations: [] } });
    }
    return Promise.resolve({ data: {} });
  });
  apiMock.post.mockResolvedValue({ data: { reply: 'ok', model: 'test', threadId: 'thread-1' } });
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

// NOTE: the auth store's `initialize` guard runs once per module registry;
// the authenticated test must run first, then unauthenticated is forced
// via store state for the landing-page assertion.
describe('HomePage — authenticated workspace', () => {
  it('renders the app shell with view navigation and switches views', async () => {
    authBox.session = {
      access_token: 'tok',
      user: { id: 'user-1', email: 'a@example.com' },
    };
    useAuthStore.setState({
      status: 'loading',
      error: null,
      user: null,
      notice: null,
      isSubmitting: false,
    });

    render(<HomePage />);

    // Brand + sidebar nav present once authenticated.
    expect(await screen.findByRole('tab', { name: /Chat/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Tasks Board/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Reminders/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Notes & Docs/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Memory/ })).toBeInTheDocument();

    // Chat view is default; composer mounts.
    expect(screen.getByLabelText('Chat message')).toBeInTheDocument();
    expect(document.querySelector('#panel-chat')).not.toBeNull();

    // Switch to Tasks Board → Kanban mounts with the seeded task.
    fireEvent.click(screen.getByRole('tab', { name: /Tasks Board/ }));
    expect(useWorkspaceStore.getState().tab).toBe('tasks');
    expect(await screen.findByText('Write launch post')).toBeInTheDocument();
    expect(screen.getByText('To Do')).toBeInTheDocument();

    // Switch to Notes & Docs → panel mounts.
    fireEvent.click(screen.getByRole('tab', { name: /Notes & Docs/ }));
    expect(useWorkspaceStore.getState().tab).toBe('notes');
    expect(document.querySelector('#panel-notes')).not.toBeNull();

    // Switch to Memory → panel mounts.
    fireEvent.click(screen.getByRole('tab', { name: /Memory/ }));
    expect(useWorkspaceStore.getState().tab).toBe('memory');
    expect(document.querySelector('#panel-memory')).not.toBeNull();

    // Back to Chat.
    fireEvent.click(screen.getByRole('tab', { name: /Chat/ }));
    expect(useWorkspaceStore.getState().tab).toBe('chat');
    expect(document.querySelector('#panel-chat')).not.toBeNull();
  });
});

describe('HomePage — unauthenticated landing', () => {
  it('renders the public landing page (no redirect)', async () => {
    authBox.session = null;
    useAuthStore.setState({ status: 'unauthenticated', user: null, error: null });

    render(<HomePage />);

    expect(
      await screen.findByRole('heading', { name: /Your Private, Zero-Cost AI Command Center/ }),
    ).toBeInTheDocument();
    expect(screen.getByText('Persistent AI Chat & Memory')).toBeInTheDocument();
    // Workspace chrome is absent.
    expect(screen.queryByRole('tab', { name: /Chat/ })).not.toBeInTheDocument();
  });
});
