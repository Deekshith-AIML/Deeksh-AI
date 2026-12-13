/**
 * src/components/chat/EmailDraftCard.tsx
 * --------------------------------------
 * Inline email draft confirmation card (safe outbound email flow).
 *
 * Rendered inside the assistant bubble whenever a chat response carries
 * a CONFIRM_EMAIL client action (the `send_email` tool or the `/email`
 * slash command). NOTHING has been sent at this point: the user reviews
 * and edits To/Subject/Body, then either presses Send Email
 * (POST /api/email/send) or Cancel (card dismisses, nothing sent).
 */

'use client';

import { useState } from 'react';
import { CheckCircle2, Mail, Send, X } from 'lucide-react';
import api from '@/lib/api';
import type { ConfirmEmailAction } from '@/types';

interface EmailDraftCardProps {
  action: ConfirmEmailAction;
}

type SendStatus = 'idle' | 'sending' | 'sent' | 'error';

const FIELD_CLASS =
  'w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-sm text-slate-900 outline-none focus:border-slate-400 focus:bg-white disabled:opacity-60';
const LABEL_CLASS = 'block text-[11px] font-semibold uppercase tracking-wide text-slate-500';

export function EmailDraftCard({ action }: EmailDraftCardProps) {
  const [to, setTo] = useState(action.to);
  const [subject, setSubject] = useState(action.subject);
  const [body, setBody] = useState(action.body);
  const [status, setStatus] = useState<SendStatus>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);

  if (dismissed) return null;

  const busy = status === 'sending';
  const done = status === 'sent';

  const handleSend = async () => {
    setStatus('sending');
    setErrorMessage(null);
    try {
      await api.post('/email/send', { to, subject, body });
      setStatus('sent');
    } catch (err) {
      setStatus('error');
      setErrorMessage(err instanceof Error ? err.message : 'Failed to send email');
    }
  };

  return (
    <div className="mt-2 rounded-xl border border-slate-200 bg-white p-3 text-slate-900 shadow-sm">
      <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
        <Mail className="h-3.5 w-3.5" aria-hidden="true" />
        Email draft — review before sending
      </div>

      <div className="mt-2.5 space-y-2">
        <label className="block">
          <span className={LABEL_CLASS}>To</span>
          <input
            aria-label="Recipient email"
            type="email"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            disabled={busy || done}
            className={FIELD_CLASS}
          />
        </label>
        <label className="block">
          <span className={LABEL_CLASS}>Subject</span>
          <input
            aria-label="Subject"
            type="text"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            disabled={busy || done}
            className={FIELD_CLASS}
          />
        </label>
        <label className="block">
          <span className={LABEL_CLASS}>Body</span>
          <textarea
            aria-label="Email body"
            value={body}
            onChange={(e) => setBody(e.target.value)}
            disabled={busy || done}
            rows={4}
            className={FIELD_CLASS}
          />
        </label>
      </div>

      {status === 'error' && errorMessage && (
        <p role="alert" className="mt-2 rounded-lg bg-red-50 px-2.5 py-1.5 text-xs font-medium text-red-700">
          {errorMessage}
        </p>
      )}

      <div className="mt-3 flex items-center gap-2">
        {done ? (
          <span role="status" className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-600">
            <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
            Email sent
          </span>
        ) : (
          <>
            <button
              type="button"
              onClick={handleSend}
              disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-700 disabled:opacity-60"
            >
              <Send className="h-3.5 w-3.5" aria-hidden="true" />
              {busy ? 'Sending…' : 'Send Email'}
            </button>
            <button
              type="button"
              onClick={() => setDismissed(true)}
              disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-100 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-200 disabled:opacity-60"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
              Cancel
            </button>
          </>
        )}
      </div>
    </div>
  );
}

export default EmailDraftCard;
