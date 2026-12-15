/**
 * client/src/__tests__/AuthForm.test.tsx
 * --------------------------------------
 * Production auth UX coverage:
 *   - Sign-up: Full Name → user_metadata, Confirm Password mismatch
 *     blocks + inline error, password strength requirements gate
 *     submission, eye toggles on both password fields
 *   - Friendly Supabase error mapping (invalid credentials, already
 *     registered)
 *   - Forgot password view → resetPasswordForEmail + confirmation
 *   - Passwords never land in localStorage
 *
 * `@/lib/supabase` + `next/navigation` are mocked; the real auth store
 * + AuthForm run.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const { authMock, replaceMock } = vi.hoisted(() => ({
  authMock: {
    signInWithPassword: vi.fn(),
    signUp: vi.fn(),
    resetPasswordForEmail: vi.fn(),
    signInWithOAuth: vi.fn(),
    getSession: vi.fn(async () => ({ data: { session: null }, error: null })),
    onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
    signOut: vi.fn(async () => undefined),
  },
  replaceMock: vi.fn(),
}));

vi.mock('@/lib/supabase', () => ({ getSupabase: () => ({ auth: authMock }) }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: replaceMock, push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

import AuthForm from '@/components/AuthForm';
import { useAuthStore } from '@/store/useAuthStore';
import { passwordChecks } from '@/lib/password';

beforeEach(() => {
  Object.values(authMock).forEach((fn) => fn.mockReset());
  authMock.getSession.mockResolvedValue({ data: { session: null }, error: null });
  authMock.onAuthStateChange.mockReturnValue({
    data: { subscription: { unsubscribe: vi.fn() } },
  });
  replaceMock.mockReset();
  window.localStorage.clear();
  useAuthStore.setState({
    status: 'unauthenticated',
    user: null,
    error: null,
    notice: null,
    isSubmitting: false,
  });
});

function fillSignUp(password: string, confirm: string, name = 'Test User') {
  fireEvent.change(screen.getByLabelText(/Full Name/i), { target: { value: name } });
  fireEvent.change(screen.getByLabelText(/^Email$/i), { target: { value: 'a@example.com' } });
  fireEvent.change(screen.getByLabelText(/^Password$/i), { target: { value: password } });
  fireEvent.change(screen.getByLabelText(/^Confirm Password$/i), { target: { value: confirm } });
}

describe('password policy helper', () => {
  it('enforces 8+ chars with letter and number', () => {
    expect(passwordChecks('abc1234')).toEqual({
      minLength: false,
      hasLetter: true,
      hasDigit: true,
      strong: false,
    });
    expect(passwordChecks('abcdefgh').strong).toBe(false);
    expect(passwordChecks('abcd1234').strong).toBe(true);
    expect(passwordChecks('12345678').strong).toBe(false);
  });
});

describe('AuthForm sign-up', () => {
  it('blocks submission and shows "Passwords do not match" when confirm differs', async () => {
    authMock.signUp.mockResolvedValue({ data: { session: { user: { id: 'u1' } }, user: { id: 'u1' } }, error: null });
    render(<AuthForm initialMode="sign-up" />);
    fillSignUp('Password1', 'Password2');

    expect(await screen.findByText('Passwords do not match')).toBeInTheDocument();
    const submit = screen.getByRole('button', { name: /Create account/i });
    expect(submit).toBeDisabled();
    fireEvent.click(submit);
    expect(authMock.signUp).not.toHaveBeenCalled();
  });

  it('enforces minimum length / letter / number with live requirement feedback', () => {
    render(<AuthForm initialMode="sign-up" />);
    fireEvent.change(screen.getByLabelText(/^Password$/i), { target: { value: 'abc123' } });

    // 6 chars: letter+digit pass, length fails.
    const items = screen.getAllByRole('listitem');
    const byText = (t: string) => items.find((li) => li.textContent?.includes(t));
    expect(byText('At least 8 characters')?.className).toContain('text-muted');
    expect(byText('At least 1 letter')?.className).toContain('text-emerald-600');
    expect(screen.getByRole('button', { name: /Create account/i })).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/^Password$/i), { target: { value: 'abcd1234' } });
    expect(byText('At least 8 characters')?.className).toContain('text-emerald-600');
    expect(screen.getByText('Strong password')).toBeInTheDocument();
  });

  it('eye toggles reveal both password fields independently', () => {
    render(<AuthForm initialMode="sign-up" />);
    const pw = screen.getByLabelText(/^Password$/i) as HTMLInputElement;
    const confirm = screen.getByLabelText(/^Confirm Password$/i) as HTMLInputElement;
    expect(pw.type).toBe('password');
    expect(confirm.type).toBe('password');

    fireEvent.click(screen.getByRole('button', { name: /Show password/i }));
    expect(pw.type).toBe('text');
    expect(confirm.type).toBe('password');

    fireEvent.click(screen.getByRole('button', { name: /Show confirm password/i }));
    expect(confirm.type).toBe('text');

    fireEvent.click(screen.getByRole('button', { name: /Hide password/i }));
    expect(pw.type).toBe('password');
  });

  it('passes Full Name into user_metadata on successful sign-up', async () => {
    authMock.signUp.mockResolvedValue({
      data: { session: null, user: { id: 'u1' } },
      error: null,
    });
    render(<AuthForm initialMode="sign-up" />);
    fillSignUp('Password1', 'Password1', 'Test User');

    fireEvent.click(screen.getByRole('button', { name: /Create account/i }));

    await waitFor(() => expect(authMock.signUp).toHaveBeenCalledTimes(1));
    expect(authMock.signUp).toHaveBeenCalledWith({
      email: 'a@example.com',
      password: 'Password1',
      options: { data: { full_name: 'Test User' } },
    });
  });
});

describe('AuthForm error mapping', () => {
  it('maps invalid credentials to a friendly message', async () => {
    authMock.signInWithPassword.mockResolvedValue({
      data: { user: null, session: null },
      error: { message: 'Invalid login credentials' },
    });
    render(<AuthForm initialMode="sign-in" />);
    fireEvent.change(screen.getByLabelText(/^Email$/i), { target: { value: 'a@example.com' } });
    fireEvent.change(screen.getByLabelText(/^Password$/i), { target: { value: 'whatever1' } });
    fireEvent.click(screen.getByRole('button', { name: /^Sign in$/i }));

    expect(
      await screen.findByText('Incorrect email or password. Please try again.'),
    ).toBeInTheDocument();
  });

  it('maps already-registered to a friendly message', async () => {
    authMock.signUp.mockResolvedValue({
      data: { user: null, session: null },
      error: { message: 'User already registered' },
    });
    render(<AuthForm initialMode="sign-up" />);
    fillSignUp('Password1', 'Password1');
    fireEvent.click(screen.getByRole('button', { name: /Create account/i }));

    expect(
      await screen.findByText('An account with this email already exists. Please sign in instead.'),
    ).toBeInTheDocument();
  });

  it('never writes the typed password to localStorage', async () => {
    authMock.signInWithPassword.mockResolvedValue({
      data: { user: null, session: null },
      error: { message: 'Invalid login credentials' },
    });
    render(<AuthForm initialMode="sign-in" />);
    fireEvent.change(screen.getByLabelText(/^Email$/i), { target: { value: 'a@example.com' } });
    fireEvent.change(screen.getByLabelText(/^Password$/i), { target: { value: 'Sup3rSecret99' } });
    fireEvent.click(screen.getByRole('button', { name: /^Sign in$/i }));
    await screen.findByRole('alert');

    const stored = Object.values(window.localStorage).join(' ');
    for (let i = 0; i < window.localStorage.length; i += 1) {
      expect(window.localStorage.getItem(window.localStorage.key(i) ?? '') ?? '').not.toContain(
        'Sup3rSecret99',
      );
    }
    expect(stored).not.toContain('Sup3rSecret99');
  });
});

describe('AuthForm forgot password', () => {
  it('switches to reset view, calls resetPasswordForEmail, shows confirmation', async () => {
    authMock.resetPasswordForEmail.mockResolvedValue({ error: null });
    render(<AuthForm initialMode="sign-in" />);

    fireEvent.click(screen.getByRole('button', { name: /Forgot password\?/i }));
    expect(screen.getByText(/Reset your password/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/^Email$/i), { target: { value: 'a@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: /Send reset link/i }));

    await waitFor(() => expect(authMock.resetPasswordForEmail).toHaveBeenCalledTimes(1));
    const [emailArg, opts] = authMock.resetPasswordForEmail.mock.calls[0] as [
      string,
      { redirectTo?: string },
    ];
    expect(emailArg).toBe('a@example.com');
    expect(opts.redirectTo).toContain('/auth/callback');

    expect(
      await screen.findByText('Password reset link sent — check your inbox.'),
    ).toBeInTheDocument();
  });
});
