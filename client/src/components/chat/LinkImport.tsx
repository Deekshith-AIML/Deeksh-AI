/**
 * src/components/chat/LinkImport.tsx
 * ----------------------------------
 * Quick 🔗 "Add Link" button for the chat composer: opens a compact
 * inline popover to paste a webpage or YouTube URL, which is ingested
 * server-side into the knowledge base (POST /api/notes/ingest-url,
 * SSRF-guarded) and noted in the active thread when threadId is known.
 * Success fires the same in-chat confirmation banner as 📎 uploads.
 */

'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link2, Loader2, X } from 'lucide-react';
import api from '@/lib/api';
import { useChatStore } from '@/store/useChatStore';
import { cn } from '@/lib/utils';

interface LinkImportProps {
  /** Called with the confirmation banner text on successful indexing. */
  onImported?: (banner: string) => void;
}

export function LinkImport({ onImported }: LinkImportProps) {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState('');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [doneText, setDoneText] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const threadId = useChatStore((state) => state.threadId);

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

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const target = url.trim();
    if (!target || working) return;
    setWorking(true);
    setError(null);
    setDoneText(null);
    try {
      const res = await api.post<{ title?: string; url?: string; chunksIndexed?: number }>(
        '/notes/ingest-url',
        { url: target, ...(threadId ? { threadId } : {}) },
      );
      const title = res.data.title ?? target;
      const learnedUrl = res.data.url ?? target;
      const chunks = res.data.chunksIndexed ?? 0;
      setDoneText(`Indexed “${title}” — ${chunks} chunk(s) added to your knowledge base.`);
      setUrl('');
      onImported?.(
        `🔗 Indexed “${title}” from ${learnedUrl} — ${chunks} chunk(s) indexed in your knowledge base. Ask me about it with /ask …`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not index that link. Please try again.');
    } finally {
      setWorking(false);
    }
  };

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="Add link"
        title="Add link (webpage or YouTube)"
        className={cn(
          'flex h-8 w-8 items-center justify-center rounded-lg text-muted transition-colors hover:bg-subtle hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
          open && 'bg-subtle text-ink',
        )}
      >
        <Link2 className="h-4 w-4" aria-hidden="true" />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Add link"
          className="absolute bottom-full left-0 z-50 mb-2 w-80 rounded-xl border border-line bg-elevated p-4 shadow-elevated"
        >
          <div className="flex items-center gap-2">
            <p className="text-xs font-semibold text-ink">Add link</p>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close add link"
              className="ml-auto rounded p-1 text-muted hover:bg-subtle hover:text-ink"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          <form onSubmit={(e) => void handleSubmit(e)} className="mt-3">
            <label htmlFor="link-import-url" className="sr-only">
              Paste a webpage or YouTube URL
            </label>
            <div className="flex items-center gap-1.5">
              <input
                id="link-import-url"
                type="url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="Paste a webpage or YouTube URL..."
                className="h-8 min-w-0 flex-1 rounded-md border border-linestrong bg-surface px-2 text-xs text-ink placeholder:text-muted focus:border-accent focus:outline-none"
              />
              <button
                type="submit"
                disabled={working || !url.trim()}
                className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md bg-accent px-2.5 text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-50"
              >
                {working && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                Save &amp; Index
              </button>
            </div>
            <p className="mt-2 text-[10px] text-muted">
              Public http/https pages and YouTube videos — private/local addresses are blocked.
            </p>
          </form>

          {doneText && (
            <p role="status" className="mt-3 text-[11px] font-medium text-emerald-600">
              {doneText}
            </p>
          )}
          {error && (
            <p role="alert" className="mt-3 text-[11px] text-red-600">
              {error}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

export default LinkImport;
