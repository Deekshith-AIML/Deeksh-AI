/**
 * src/components/chat/KnowledgeImport.tsx
 * ----------------------------------------
 * Paperclip knowledge-import popover for the chat composer:
 *   - Upload File tab: drag-and-drop or pick a .pdf/.txt/.md/.csv
 *     (≤10 MB) → POST /api/notes/upload (multipart, memory storage
 *     server-side), indexed into the RAG knowledge base.
 *   - Learn from URL tab: POST /api/notes/ingest-url (SSRF-guarded
 *     server-side) — same path as the `/learn <url>` slash command.
 *
 * Live indexing feedback is shown in the popover; on success the
 * `onImported` callback posts a confirmation banner into the chat
 * (local assistant message via the chat store).
 */

'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Globe, Loader2, Paperclip, UploadCloud, X } from 'lucide-react';
import api from '@/lib/api';
import { useChatStore } from '@/store/useChatStore';
import { cn } from '@/lib/utils';

interface KnowledgeImportProps {
  /** Called with the confirmation banner text on successful import. */
  onImported?: (banner: string) => void;
}

type Tab = 'upload' | 'url';
type Status =
  | { kind: 'idle' }
  | { kind: 'working' }
  | { kind: 'done'; text: string }
  | { kind: 'error'; text: string };

const ACCEPTED = '.pdf,.txt,.md,.csv';

export function KnowledgeImport({ onImported }: KnowledgeImportProps) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>('upload');
  const [url, setUrl] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const containerRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const threadId = useChatStore((state) => state.threadId);

  // Close on outside click / Escape.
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

  const fail = (err: unknown, fallback: string) => {
    setStatus({
      kind: 'error',
      text: err instanceof Error ? err.message : fallback,
    });
  };

  const uploadFile = async (file: File) => {
    setStatus({ kind: 'working' });
    try {
      const form = new FormData();
      form.append('file', file);
      // Let the server note the upload in the active thread so immediate
      // follow-ups ("what is there in the pdf?") have the context.
      if (threadId) form.append('threadId', threadId);
      const res = await api.post<{ filename?: string; chunksIndexed?: number }>(
        '/notes/upload',
        form,
        { headers: { 'Content-Type': 'multipart/form-data' } },
      );
      const filename = res.data.filename ?? file.name;
      const chunks = res.data.chunksIndexed ?? 0;
      setStatus({ kind: 'done', text: `Indexed ${filename} — ${chunks} chunk(s) added to your knowledge base.` });
      onImported?.(
        `📎 Imported “${filename}” into your knowledge base (${chunks} chunk(s) indexed). Ask me about it with /ask …`,
      );
    } catch (err) {
      fail(err, 'Upload failed. Please try a .pdf, .txt, .md, or .csv file under 10 MB.');
    }
  };

  const learnFromUrl = async (event: FormEvent) => {
    event.preventDefault();
    const target = url.trim();
    if (!target) return;
    setStatus({ kind: 'working' });
    try {
      const res = await api.post<{ title?: string; url?: string; chunksIndexed?: number }>(
        '/notes/ingest-url',
        { url: target },
      );
      const title = res.data.title ?? target;
      const learnedUrl = res.data.url ?? target;
      const chunks = res.data.chunksIndexed ?? 0;
      setStatus({ kind: 'done', text: `Learned “${title}” — ${chunks} chunk(s) indexed.` });
      onImported?.(
        `📎 Learned “${title}” from ${learnedUrl} — ${chunks} chunk(s) indexed in your knowledge base. Ask me about it with /ask …`,
      );
    } catch (err) {
      fail(err, 'Could not learn from that URL. Please try again.');
    }
  };

  return (
    <div ref={containerRef} className="relative shrink-0 self-end pb-1.5">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="Import knowledge"
        title="Import knowledge (file or URL)"
        className={cn(
          'flex h-8 w-8 items-center justify-center rounded-lg text-muted transition-colors hover:bg-subtle hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
          open && 'bg-subtle text-ink',
        )}
      >
        <Paperclip className="h-4 w-4" aria-hidden="true" />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Import knowledge"
          className="absolute bottom-full left-0 z-50 mb-2 w-80 rounded-xl border border-line bg-elevated p-4 shadow-elevated"
        >
          <div className="flex items-center gap-2">
            <p className="text-xs font-semibold text-ink">Import knowledge</p>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close import"
              className="ml-auto rounded p-1 text-muted hover:bg-subtle hover:text-ink"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          <div className="mt-3 flex rounded-lg bg-subtle p-0.5" role="tablist" aria-label="Import source">
            {(
              [
                { value: 'upload', label: 'Upload File' },
                { value: 'url', label: 'Learn from URL' },
              ] as Array<{ value: Tab; label: string }>
            ).map((t) => (
              <button
                key={t.value}
                type="button"
                role="tab"
                aria-selected={tab === t.value}
                onClick={() => setTab(t.value)}
                className={cn(
                  'flex-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors',
                  tab === t.value ? 'bg-surface text-ink shadow-card' : 'text-muted hover:text-ink',
                )}
              >
                {t.label}
              </button>
            ))}
          </div>

          {tab === 'upload' ? (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                const file = e.dataTransfer.files?.[0];
                if (file) void uploadFile(file);
              }}
              className={cn(
                'mt-3 rounded-xl border border-dashed p-4 text-center transition-colors',
                dragOver ? 'border-accent bg-accentsoft' : 'border-linestrong',
              )}
            >
              <UploadCloud className="mx-auto h-5 w-5 text-muted" aria-hidden="true" />
              <p className="mt-1.5 text-xs text-ink2">Drag a file here, or</p>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="mt-2 rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-white hover:opacity-90"
              >
                Choose file
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept={ACCEPTED}
                aria-label="Choose file to upload"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void uploadFile(file);
                  e.target.value = '';
                }}
              />
              <p className="mt-2 text-[10px] text-muted">.pdf, .txt, .md, .csv — up to 10 MB</p>
            </div>
          ) : (
            <form onSubmit={(e) => void learnFromUrl(e)} className="mt-3">
              <label htmlFor="knowledge-import-url" className="sr-only">
                URL to learn from
              </label>
              <div className="flex items-center gap-1.5">
                <Globe className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
                <input
                  id="knowledge-import-url"
                  type="url"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://example.com/article"
                  className="h-8 min-w-0 flex-1 rounded-md border border-linestrong bg-surface px-2 text-xs text-ink placeholder:text-muted focus:border-accent focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={status.kind === 'working' || !url.trim()}
                  className="h-8 shrink-0 rounded-md bg-accent px-2.5 text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-50"
                >
                  Learn
                </button>
              </div>
              <p className="mt-2 text-[10px] text-muted">
                Public http/https pages only — private/local addresses are blocked.
              </p>
            </form>
          )}

          {status.kind === 'working' && (
            <p role="status" className="mt-3 flex items-center gap-1.5 text-[11px] text-muted">
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              Indexing into your knowledge base…
            </p>
          )}
          {status.kind === 'done' && (
            <p role="status" className="mt-3 text-[11px] font-medium text-emerald-600">
              {status.text}
            </p>
          )}
          {status.kind === 'error' && (
            <p role="alert" className="mt-3 text-[11px] text-red-600">
              {status.text}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

export default KnowledgeImport;
