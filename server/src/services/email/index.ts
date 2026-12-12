/**
 * services/email/index.ts
 * -----------------------
 * Email provider factory (Milestone 2), provider flag decoupled from
 * NODE_ENV in Priority 6.
 *
 * Selection is driven by `EMAIL_PROVIDER` (default `auto`):
 *
 *   auto   NODE_ENV=test            → MockEmailProvider (never sends)
 *          NODE_ENV≠test + creds    → ResendEmailProvider
 *          otherwise                → MockEmailProvider + a warning log, so
 *                                     missing configuration degrades to
 *                                     "no email sent" instead of a crash —
 *                                     and the scheduler still records honest
 *                                     delivery status.
 *   resend ResendEmailProvider when RESEND_API_KEY + RESEND_FROM_EMAIL are
 *          both set; otherwise a loud warning and the mock provider (a typo
 *          in this flag must NEVER take the worker down — it also runs the
 *          reminder, memory and document schedulers).
 *   mock   MockEmailProvider unconditionally (offline / automated tests).
 *
 * An unrecognised value is warned about and treated as `auto` rather than
 * thrown: this factory runs during worker STARTUP, where throwing would
 * kill every scheduler instead of just disabling email.
 *
 * SECURITY: this module is the only place that reads RESEND_API_KEY.
 * The key is handed to the provider constructor and never logged,
 * serialized, or exposed through any API response.
 */

import type { EmailProvider } from './types.js';
import { MockEmailProvider } from './mock.provider.js';
import { ResendEmailProvider } from './resend.provider.js';

/** Accepted values of the `EMAIL_PROVIDER` environment variable. */
export type EmailProviderChoice = 'auto' | 'resend' | 'mock';

/** What `EMAIL_PROVIDER` actually resolves to. */
export type ResolvedEmailProvider = 'resend' | 'mock';

/** Both Resend settings present? (Credentials are never echoed.) */
function hasResendConfig(): boolean {
  return Boolean(process.env.RESEND_API_KEY && process.env.RESEND_FROM_EMAIL);
}

/**
 * Resolve the email provider from `EMAIL_PROVIDER` (default `auto`).
 *
 * Exported so the selection rules are unit-testable without depending on
 * the process-wide cache. Never throws — a bad flag degrades to `auto`
 * with a warning instead of taking the worker's schedulers down.
 *
 * All diagnostics are emitted here so `getEmailProvider()` stays a pure
 * construction step.
 */
export function resolveEmailProviderChoice(): ResolvedEmailProvider {
  const raw = (process.env.EMAIL_PROVIDER ?? 'auto').trim().toLowerCase();

  if (raw === 'mock') return 'mock';

  if (raw === 'resend') {
    if (hasResendConfig()) return 'resend';
    console.warn(
      '[email] EMAIL_PROVIDER=resend but RESEND_API_KEY / RESEND_FROM_EMAIL ' +
        'are not both configured — NO emails will actually be delivered.',
    );
    return 'mock';
  }

  if (raw !== '' && raw !== 'auto') {
    console.warn(
      `[email] Unknown EMAIL_PROVIDER "${raw.slice(0, 40)}" (expected auto|resend|mock) — ` +
        'falling back to auto selection.',
    );
  }

  // `auto` (and any unrecognised value): historical behaviour.
  if (process.env.NODE_ENV === 'test') return 'mock';
  if (hasResendConfig()) return 'resend';

  console.warn(
    '[email] RESEND_API_KEY / RESEND_FROM_EMAIL not configured — ' +
      'using the mock provider; NO emails will actually be delivered.',
  );
  return 'mock';
}

let cached: EmailProvider | null = null;

/** Return the process-wide email provider (created on first use). */
export function getEmailProvider(): EmailProvider {
  if (cached) return cached;

  if (resolveEmailProviderChoice() === 'resend') {
    cached = new ResendEmailProvider({
      apiKey: process.env.RESEND_API_KEY as string,
      fromEmail: process.env.RESEND_FROM_EMAIL as string,
    });
    console.log('[email] Provider: resend (sender configured)');
  } else {
    cached = new MockEmailProvider();
  }
  return cached;
}

/** Replace the process-wide provider (tests only). */
export function setEmailProvider(provider: EmailProvider | null): void {
  cached = provider;
}

export { MockEmailProvider } from './mock.provider.js';
export { ResendEmailProvider } from './resend.provider.js';
export * from './types.js';
