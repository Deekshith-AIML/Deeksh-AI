/**
 * src/components/AuthForm.tsx
 * ---------------------------
 * Shared auth form used by both /login and /register (initial mode
 * differs). Executive framed layout with a "← Back to Home" link.
 *
 * Production-grade flows:
 * - Sign-up: Full Name (→ user_metadata.full_name for first-login
 *   greetings), Confirm Password with live mismatch validation,
 *   live password requirements/strength meter (≥8 chars, letter +
 *   number), show/hide toggles on both password fields.
 * - Sign-in: friendly mapped errors + "Forgot password?" switching to
 *   a reset-email view (supabase.auth.resetPasswordForEmail).
 * - Credentials live ONLY in component state — never localStorage;
 *   Supabase Auth persists its own session tokens (library default).
 * Redirects to the workspace (/) when a session exists or is established.
 */

'use client';

import { useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeft, Check, Eye, EyeOff, Loader2, X } from 'lucide-react';
import LogoMark from '@/components/LogoMark';
import { useAuthStore } from '@/store/useAuthStore';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { passwordChecks, passwordStrengthScore } from '@/lib/password';

type Mode = 'sign-in' | 'sign-up' | 'forgot';

function PasswordField({
  id,
  label,
  value,
  onChange,
  autoComplete,
  show,
  onToggleShow,
  showLabel,
  hideLabel,
  disabled,
  invalid,
  describedBy,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  autoComplete: string;
  show: boolean;
  onToggleShow: () => void;
  showLabel: string;
  hideLabel: string;
  disabled?: boolean;
  invalid?: boolean;
  describedBy?: string;
}) {
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs font-medium text-ink2">
        {label}
      </label>
      <div className="relative">
        <Input
          id={id}
          type={show ? 'text' : 'password'}
          autoComplete={autoComplete}
          required
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="••••••••"
          disabled={disabled}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          className="pr-10"
        />
        <button
          type="button"
          onClick={onToggleShow}
          aria-label={show ? hideLabel : showLabel}
          aria-pressed={show}
          disabled={disabled}
          className="absolute right-1 top-1/2 -translate-y-1/2 rounded-md p-1.5 text-muted transition-colors hover:bg-subtle hover:text-ink disabled:opacity-50"
        >
          {show ? (
            <EyeOff className="h-4 w-4" aria-hidden="true" />
          ) : (
            <Eye className="h-4 w-4" aria-hidden="true" />
          )}
        </button>
      </div>
    </div>
  );
}

export function AuthForm({ initialMode = 'sign-in' }: { initialMode?: Mode }) {
  const router = useRouter();
  const searchParams = useSearchParams();

  const status = useAuthStore((s) => s.status);
  const error = useAuthStore((s) => s.error);
  const notice = useAuthStore((s) => s.notice);
  const isSubmitting = useAuthStore((s) => s.isSubmitting);
  const signIn = useAuthStore((s) => s.signIn);
  const signUp = useAuthStore((s) => s.signUp);
  const resetPassword = useAuthStore((s) => s.resetPassword);
  const signInWithGoogle = useAuthStore((s) => s.signInWithGoogle);
  const clearError = useAuthStore((s) => s.clearError);

  const [mode, setMode] = useState<Mode>(initialMode);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Show why the user landed here (e.g. kicked out on expired session).
  const reason = searchParams.get('reason');
  const expiredNotice =
    reason === 'session_expired' ? 'Your session expired. Please sign in again.' : null;

  // Already authenticated → go to the workspace.
  useEffect(() => {
    if (status === 'authenticated') {
      router.replace('/');
    }
  }, [status, router]);

  const checks = passwordChecks(password);
  const strength = passwordStrengthScore(password);
  const mismatch =
    mode === 'sign-up' && confirmPassword.length > 0 && confirmPassword !== password;

  const submitDisabled =
    isSubmitting ||
    !email.trim() ||
    (mode === 'sign-in' && !password) ||
    (mode === 'sign-up' && (!fullName.trim() || !checks.strong || mismatch || !confirmPassword)) ||
    (mode === 'forgot' && false);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    clearError();
    setFormError(null);

    if (mode === 'forgot') {
      await resetPassword(email.trim());
      return;
    }

    if (mode === 'sign-up') {
      if (confirmPassword !== password) {
        setFormError('Passwords do not match');
        return;
      }
      if (!checks.strong) {
        setFormError('Password must be at least 8 characters and include a letter and a number.');
        return;
      }
      await signUp(email.trim(), password, fullName);
      return;
    }

    const ok = await signIn(email.trim(), password);
    if (ok) {
      router.replace('/');
    }
  };

  const switchMode = (next: Mode) => {
    setMode(next);
    clearError();
    setFormError(null);
  };

  const heading =
    mode === 'sign-in'
      ? 'Sign in to your account'
      : mode === 'sign-up'
        ? 'Create a new account'
        : 'Reset your password';
  const subheading =
    mode === 'forgot'
      ? 'Reset your password — we will email you a secure link.'
      : heading;

  const strengthLabel = strength >= 3 ? 'Strong password' : strength === 2 ? 'Good' : strength === 1 ? 'Getting there' : 'Weak';
  const strengthColor =
    strength >= 3 ? 'bg-emerald-500' : strength === 2 ? 'bg-amber-500' : 'bg-red-500';

  return (
    <main className="flex min-h-dvh items-center justify-center bg-canvas px-4 py-10">
      <div className="w-full max-w-sm rounded-2xl border border-line bg-elevated p-6 shadow-elevated">
        <Link
          href="/"
          className="mb-4 inline-flex items-center gap-1 text-xs font-medium text-muted hover:text-ink"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Back to Home
        </Link>

        {/* Brand header */}
        <div className="mb-6 flex flex-col items-center text-center">
          <LogoMark className="mb-3 h-11 w-11" />
          <h1 className="text-lg font-semibold tracking-tight text-ink">DEEKSH AI</h1>
          <p className="mt-1 text-xs text-muted">{subheading}</p>
        </div>

        {/* Session-expiry notice */}
        {expiredNotice && (
          <div
            role="status"
            className="mb-4 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-xs text-amber-700"
          >
            {expiredNotice}
          </div>
        )}

        {/* Supabase sign-up / reset notice */}
        {notice && (
          <div
            role="status"
            className="mb-4 rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700"
          >
            {notice}
          </div>
        )}

        {/* Auth error */}
        {(error || formError) && (
          <div
            role="alert"
            className="mb-4 rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-xs text-red-600"
          >
            {formError ?? error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3">
          {mode === 'sign-up' && (
            <div>
              <label htmlFor="fullName" className="mb-1 block text-xs font-medium text-ink2">
                Full Name
              </label>
              <Input
                id="fullName"
                type="text"
                autoComplete="name"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Your name"
                disabled={isSubmitting}
              />
            </div>
          )}

          <div>
            <label htmlFor="email" className="mb-1 block text-xs font-medium text-ink2">
              Email
            </label>
            <Input
              id="email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              disabled={isSubmitting}
            />
          </div>

          {mode !== 'forgot' && (
            <>
              <PasswordField
                id="password"
                label="Password"
                value={password}
                onChange={(v) => {
                  setPassword(v);
                  setFormError(null);
                }}
                autoComplete={mode === 'sign-in' ? 'current-password' : 'new-password'}
                show={showPassword}
                onToggleShow={() => setShowPassword((v) => !v)}
                showLabel="Show password"
                hideLabel="Hide password"
                disabled={isSubmitting}
              />

              {mode === 'sign-up' && (
                <>
                  {/* Live strength meter + requirements */}
                  <div>
                    <div
                      role="progressbar"
                      aria-label="Password strength"
                      aria-valuenow={strength}
                      aria-valuemin={0}
                      aria-valuemax={3}
                      className="h-1.5 w-full overflow-hidden rounded-full bg-subtle"
                    >
                      <div
                        className={`h-full rounded-full transition-all ${strengthColor}`}
                        style={{ width: `${(strength / 3) * 100}%` }}
                      />
                    </div>
                    <p className="mt-1 text-[11px] font-medium text-muted">{strengthLabel}</p>
                    <ul aria-label="Password requirements" className="mt-1.5 space-y-1 text-[11px]">
                      {(
                        [
                          { ok: checks.minLength, label: 'At least 8 characters' },
                          { ok: checks.hasLetter, label: 'At least 1 letter' },
                          { ok: checks.hasDigit, label: 'At least 1 number' },
                        ] as const
                      ).map((req) => (
                        <li
                          key={req.label}
                          className={`flex items-center gap-1.5 ${req.ok ? 'text-emerald-600' : 'text-muted'}`}
                        >
                          {req.ok ? (
                            <Check className="h-3 w-3" aria-hidden="true" />
                          ) : (
                            <X className="h-3 w-3" aria-hidden="true" />
                          )}
                          {req.label}
                        </li>
                      ))}
                    </ul>
                  </div>

                  <PasswordField
                    id="confirmPassword"
                    label="Confirm Password"
                    value={confirmPassword}
                    onChange={(v) => {
                      setConfirmPassword(v);
                      setFormError(null);
                    }}
                    autoComplete="new-password"
                    show={showConfirm}
                    onToggleShow={() => setShowConfirm((v) => !v)}
                    showLabel="Show confirm password"
                    hideLabel="Hide confirm password"
                    disabled={isSubmitting}
                    invalid={mismatch}
                    describedBy={mismatch ? 'confirm-password-error' : undefined}
                  />
                  {mismatch && (
                    <p id="confirm-password-error" role="alert" className="-mt-1 text-[11px] text-red-600">
                      Passwords do not match
                    </p>
                  )}
                </>
              )}

              {mode === 'sign-in' && (
                <div className="text-right">
                  <button
                    type="button"
                    onClick={() => switchMode('forgot')}
                    disabled={isSubmitting}
                    className="text-xs font-medium text-accent underline-offset-2 hover:underline"
                  >
                    Forgot password?
                  </button>
                </div>
              )}
            </>
          )}

          <Button type="submit" className="w-full" disabled={submitDisabled}>
            {isSubmitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {mode === 'sign-in'
              ? 'Sign in'
              : mode === 'sign-up'
                ? 'Create account'
                : 'Send reset link'}
          </Button>
        </form>

        {mode === 'forgot' ? (
          <p className="mt-4 text-center text-xs text-muted">
            Remembered it?{' '}
            <button
              type="button"
              onClick={() => switchMode('sign-in')}
              className="font-medium text-ink underline underline-offset-2 hover:no-underline"
              disabled={isSubmitting}
            >
              Back to sign in
            </button>
          </p>
        ) : (
          <>
            {/* Google OAuth — IDENTITY SCOPES ONLY */}
            <div className="my-4 flex items-center gap-3" aria-hidden="true">
              <span className="h-px flex-1 bg-subtle" />
              <span className="text-[10px] font-medium uppercase tracking-wide text-muted">or</span>
              <span className="h-px flex-1 bg-subtle" />
            </div>

            <Button
              type="button"
              variant="outline"
              className="w-full"
              disabled={isSubmitting}
              onClick={() => void signInWithGoogle()}
            >
              <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="#4285F4"
                  d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                />
                <path
                  fill="#34A853"
                  d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
                />
                <path
                  fill="#EA4335"
                  d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07H12z"
                />
              </svg>
              Continue with Google
            </Button>

            <p className="mt-4 text-center text-xs text-muted">
              {mode === 'sign-in' ? 'No account yet?' : 'Already have an account?'}{' '}
              <button
                type="button"
                onClick={() => switchMode(mode === 'sign-in' ? 'sign-up' : 'sign-in')}
                className="font-medium text-ink underline underline-offset-2 hover:no-underline"
                disabled={isSubmitting}
              >
                {mode === 'sign-in' ? 'Sign up' : 'Sign in'}
              </button>
            </p>
          </>
        )}
      </div>
    </main>
  );
}

export default AuthForm;
