/**
 * src/components/ApiKeySettings.tsx
 * ---------------------------------
 * BYOK (Bring Your Own Key) Gemini settings slot for the sidebar footer.
 *
 * The trigger shows the current provider status — a green
 * "Gemini: Connected (BYOK)" when a key is stored on this device, or a
 * neutral "Local / Default" otherwise. Clicking opens a compact popover
 * with a masked key input (show/hide toggle), a link to Google AI
 * Studio, and Verify & Save / Clear actions.
 *
 * SECURITY: the key is verified via POST /api/settings/verify-gemini-key
 * and, only on success, stored in this browser's localStorage
 * (`deeksh_gemini_api_key`). It is sent to our backend as the
 * `X-Gemini-Api-Key` header (see lib/api.ts) and never persisted
 * server-side. The stored value is never rendered back into the DOM.
 */

'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { Eye, EyeOff, KeyRound, Loader2 } from 'lucide-react';
import api from '@/lib/api';
import {
  clearStoredGeminiApiKey,
  hasStoredGeminiApiKey,
  setStoredGeminiApiKey,
} from '@/lib/byok';
import { cn } from '@/lib/utils';

interface ApiKeySettingsProps {
  /** Icon-rail mode: show only the key icon. */
  collapsed?: boolean;
}

type Feedback = { kind: 'ok' | 'error'; text: string } | null;

export function ApiKeySettings({ collapsed = false }: ApiKeySettingsProps) {
  const [open, setOpen] = useState(false);
  const [hasKey, setHasKey] = useState<boolean>(() => hasStoredGeminiApiKey());
  const [draft, setDraft] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputId = useId();

  // Refresh the stored-key status whenever the popover opens (another
  // tab/action may have saved or cleared it meanwhile).
  useEffect(() => {
    if (open) setHasKey(hasStoredGeminiApiKey());
  }, [open]);

  // Close on outside click / Escape (same pattern as AccountMenu).
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const handleVerifyAndSave = async () => {
    const candidate = draft.trim();
    if (!candidate) {
      setFeedback({ kind: 'error', text: 'Enter a Gemini API key first.' });
      return;
    }
    setVerifying(true);
    setFeedback(null);
    try {
      const res = await api.post<{ valid?: boolean; model?: string; error?: string }>(
        '/settings/verify-gemini-key',
        { apiKey: candidate },
      );
      if (res.data.valid) {
        setStoredGeminiApiKey(candidate);
        setHasKey(true);
        setDraft('');
        setShowKey(false);
        setFeedback({
          kind: 'ok',
          text: `Connected — ${res.data.model ?? 'Gemini'} key verified and saved on this device.`,
        });
      } else {
        setFeedback({
          kind: 'error',
          text: res.data.error ?? 'Verification failed. Please try again.',
        });
      }
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Verification failed. Please try again.',
      });
    } finally {
      setVerifying(false);
    }
  };

  const handleClear = () => {
    clearStoredGeminiApiKey();
    setHasKey(false);
    setDraft('');
    setFeedback({ kind: 'ok', text: 'Saved Gemini key cleared from this device.' });
  };

  const statusLabel = hasKey ? 'Gemini: Connected (BYOK)' : 'Local / Default';

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="API Key settings"
        title={collapsed ? statusLabel : undefined}
        className={cn(
          'inline-flex h-8 w-full items-center justify-center gap-2 rounded-lg text-xs font-medium hover:bg-subtle hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
          hasKey ? 'text-emerald-600' : 'text-muted',
          !collapsed && 'justify-start px-2',
        )}
      >
        <KeyRound className="h-4 w-4 shrink-0" aria-hidden="true" />
        {!collapsed && <span className="truncate">{statusLabel}</span>}
        {!collapsed && (
          <span
            aria-hidden="true"
            className={cn(
              'ml-auto h-1.5 w-1.5 shrink-0 rounded-full',
              hasKey ? 'bg-emerald-500' : 'bg-slate-400',
            )}
          />
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Gemini API key settings"
          className="absolute bottom-full left-0 z-50 mb-2 w-72 rounded-xl border border-line bg-elevated p-4 shadow-lg"
        >
          <p className="text-xs font-semibold text-ink">Gemini API Key (BYOK)</p>
          <p className="mt-1 text-[11px] leading-relaxed text-muted">
            {hasKey
              ? 'A Gemini key is saved on this device and sent only with your requests. It is never stored on the server.'
              : 'No key saved — chats use the local/default provider. Your key stays in this browser only.'}
          </p>

          <label
            htmlFor={inputId}
            className="mt-3 block text-[10px] font-medium uppercase tracking-wide text-muted"
          >
            Your Gemini API key
          </label>
          <div className="mt-1 flex items-center gap-1.5">
            <input
              id={inputId}
              type={showKey ? 'text' : 'password'}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={hasKey ? 'Saved key on this device — enter to replace' : 'AIza…'}
              autoComplete="off"
              className="h-8 min-w-0 flex-1 rounded-md border border-linestrong bg-surface px-2 text-xs text-ink focus:border-accent focus:outline-none"
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleVerifyAndSave();
              }}
            />
            <button
              type="button"
              onClick={() => setShowKey((v) => !v)}
              aria-label={showKey ? 'Hide API key' : 'Show API key'}
              aria-pressed={showKey}
              className="shrink-0 rounded-md p-1.5 text-muted hover:bg-subtle hover:text-ink"
            >
              {showKey ? (
                <EyeOff className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Eye className="h-4 w-4" aria-hidden="true" />
              )}
            </button>
          </div>

          <p className="mt-2 text-[11px] leading-relaxed text-muted">
            Get a key at{' '}
            <a
              href="https://aistudio.google.com/apikey"
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-accent underline-offset-2 hover:underline"
            >
              aistudio.google.com/apikey
            </a>
            . Free tier available — restrict key to Gemini API in AI Studio.
          </p>

          {feedback && (
            <p
              role={feedback.kind === 'error' ? 'alert' : 'status'}
              className={cn(
                'mt-2 text-[11px] leading-relaxed',
                feedback.kind === 'error' ? 'text-red-600' : 'text-emerald-600',
              )}
            >
              {feedback.text}
            </p>
          )}

          <div className="mt-3 flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleVerifyAndSave()}
              disabled={verifying || draft.trim() === ''}
              className="inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-md bg-accent px-2.5 text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-50"
            >
              {verifying && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              Verify &amp; Save
            </button>
            <button
              type="button"
              onClick={handleClear}
              disabled={!hasKey || verifying}
              className="h-8 rounded-md border border-line px-2.5 text-[11px] font-medium text-ink2 hover:bg-subtle disabled:opacity-40"
            >
              Clear
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default ApiKeySettings;
