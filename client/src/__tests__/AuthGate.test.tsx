/**
 * client/src/__tests__/AuthGate.test.tsx
 * --------------------------------------
 * Tests for `src/components/auth/AuthGate.tsx` (requirement b):
 *   - unauthenticated → sign-in notice + router.replace('/login')
 *   - authenticated    → children (dashboard) render
 *   - loading          → session-check spinner, no children yet
 *
 * next/navigation and the Supabase client are mocked; the real Zustand
 * auth store drives the component state.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';

const { replaceMock, authBox } = vi.hoisted(() => ({
  replaceMock: vi.fn(),
  authBox: {
    /** What getSession() resolves with; `pending` simulates a slow session. */
    session: null as unknown,
    pending: false,
  },
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: replaceMock, push: vi.fn(), refresh: vi.fn() }),
}));

vi.mock('@/lib/supabase', () => ({
  getSupabase: () => ({
    auth: {
      getSession: () =>
        authBox.pending
          ? new Promise(() => {}) // never settles → stays 'loading'
          : Promise.resolve({ data: { session: authBox.session }, error: null }),
      onAuthStateChange: () => ({
        data: { subscription: { unsubscribe: vi.fn() } },
      }),
      signOut: vi.fn().mockResolvedValue(undefined),
    },
  }),
}));

import { AuthGate } from '@/components/auth/AuthGate';
import { useAuthStore } from '@/store/useAuthStore';

function renderGate() {
  return render(
    <AuthGate>
      <div>Dashboard content</div>
    </AuthGate>,
  );
}

describe('AuthGate', () => {
  beforeEach(() => {
    replaceMock.mockReset();
    authBox.session = null;
    authBox.pending = false;
    useAuthStore.setState({
      status: 'loading',
      error: null,
      user: null,
      notice: null,
      isSubmitting: false,
    });
  });

  it('shows the session-check state while the session resolves', () => {
    authBox.pending = true;
    renderGate();

    expect(screen.getByText('Checking your session…')).toBeInTheDocument();
    expect(screen.queryByText('Dashboard content')).not.toBeInTheDocument();
    expect(replaceMock).not.toHaveBeenCalled();
  });

  it('redirects an unauthenticated visitor to /login with a sign-in notice', () => {
    authBox.session = null;
    useAuthStore.setState({ status: 'unauthenticated' });
    renderGate();

    expect(
      screen.getByText(/You need to sign in to continue/),
    ).toBeInTheDocument();
    expect(screen.queryByText('Dashboard content')).not.toBeInTheDocument();
    expect(replaceMock).toHaveBeenCalledWith('/login');
  });

  it('shows the store error verbatim for an unauthenticated visitor', () => {
    useAuthStore.setState({
      status: 'unauthenticated',
      error: 'Supabase is not configured. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY in client/.env.local (see .env.example).',
    });
    renderGate();

    expect(screen.getByText(/Supabase is not configured/)).toBeInTheDocument();
    expect(replaceMock).toHaveBeenCalledWith('/login');
  });

  it('renders the protected children when authenticated', () => {
    authBox.session = { access_token: 'tok', user: { id: 'u1' } };
    useAuthStore.setState({ status: 'authenticated' });
    renderGate();

    expect(screen.getByText('Dashboard content')).toBeInTheDocument();
    expect(screen.queryByText('Checking your session…')).not.toBeInTheDocument();
    expect(screen.queryByText(/You need to sign in/)).not.toBeInTheDocument();
    expect(replaceMock).not.toHaveBeenCalled();
  });
});
