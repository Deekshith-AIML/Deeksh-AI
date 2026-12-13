/**
 * services/email.service.ts
 * -------------------------
 * Safe outbound email to ANY external recipient (draft-first flow).
 *
 * This module is ONLY reached after the user has confirmed a draft in the
 * UI (`POST /api/email/send`) — the chat tool / slash command never send
 * directly; they emit a CONFIRM_EMAIL client action instead.
 *
 * Dispatch order (all $0 cost):
 *   1. Gmail SMTP when `EMAIL_PROVIDER=gmail` and both `GMAIL_USER` +
 *      `GMAIL_APP_PASSWORD` are configured (smtp.gmail.com:465, TLS).
 *   2. Otherwise delegate to the shared provider factory
 *      (`services/email/index.ts`): Resend when configured, else the
 *      offline mock (tests / unconfigured deployments send nothing).
 *
 * SECURITY: credentials are read from env at send time and never logged,
 * serialized, or returned. Validation (recipient format, bounds) matches
 * `shared/schemas.ts` `emailSendSchema`.
 */

import nodemailer from 'nodemailer';
import { getEmailProvider } from './email/index.js';
import type { EmailMessage } from './email/types.js';

export interface OutboundEmail {
  to: string;
  subject: string;
  body: string;
}

export interface SendEmailOutcome {
  sent: true;
  /** Provider that actually dispatched: 'gmail' | 'resend' | 'mock'. */
  provider: string;
  messageId?: string;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmailAddress(to: string): boolean {
  return EMAIL_RE.test(to.trim());
}

export type EmailDraftValidation =
  | { ok: true }
  | { ok: false; error: string };

/** Friendly validation used by the draft generators (slash + LLM tool). */
export function validateEmailDraft(draft: OutboundEmail): EmailDraftValidation {
  if (!isValidEmailAddress(draft.to)) {
    return { ok: false, error: `"${draft.to}" is not a valid email address.` };
  }
  if (!draft.subject.trim()) {
    return { ok: false, error: 'A subject is required.' };
  }
  if (!draft.body.trim()) {
    return { ok: false, error: 'An email body is required.' };
  }
  return { ok: true };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Dispatch a CONFIRMED email. Throws on validation or provider failure
 * (callers map to 400/502); never silently pretends to have sent.
 */
export async function sendEmailViaProvider(draft: OutboundEmail): Promise<SendEmailOutcome> {
  const validation = validateEmailDraft(draft);
  if (!validation.ok) {
    throw new Error(validation.error);
  }

  const to = draft.to.trim();
  const providerChoice = (process.env.EMAIL_PROVIDER ?? 'auto').trim().toLowerCase();
  const gmailUser = process.env.GMAIL_USER?.trim();
  const gmailPassword = process.env.GMAIL_APP_PASSWORD?.trim();

  // 1) Gmail SMTP (explicit opt-in via EMAIL_PROVIDER=gmail + credentials).
  if (providerChoice === 'gmail' && gmailUser && gmailPassword) {
    const transport = nodemailer.createTransport({
      host: 'smtp.gmail.com',
      port: 465,
      secure: true,
      auth: { user: gmailUser, pass: gmailPassword },
    });
    const info = await transport.sendMail({
      from: gmailUser,
      to,
      subject: draft.subject,
      text: draft.body,
    });
    return {
      sent: true,
      provider: 'gmail',
      messageId: typeof info?.messageId === 'string' ? info.messageId : undefined,
    };
  }

  if (providerChoice === 'gmail') {
    console.warn(
      '[email] EMAIL_PROVIDER=gmail but GMAIL_USER / GMAIL_APP_PASSWORD are not both set — falling back to the configured provider.',
    );
  }

  // 2) Shared factory: Resend when configured, mock otherwise (offline).
  const provider = getEmailProvider();
  const message: EmailMessage = {
    to,
    subject: draft.subject,
    text: draft.body,
    html: `<pre>${escapeHtml(draft.body)}</pre>`,
  };
  const result = await provider.send(message);
  return { sent: true, provider: provider.name, messageId: result.id };
}
