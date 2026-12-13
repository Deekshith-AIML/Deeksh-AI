/**
 * src/components/KnowledgePanel.tsx
 * ---------------------------------
 * "Notes & Docs" card for the right workspace panel (Pass: knowledge base).
 *
 * - Quick-add a note (Title + Content) → POST /api/knowledge.
 * - Upload a .txt/.md file via the browser FileReader (zero backend
 *   multipart dependencies) → same ingest endpoint as sourceType 'file'.
 * - Lists saved docs with chunk counts and timestamps; delete per row.
 *
 * Ingested content is chunked + embedded server-side (768-d) and later
 * injected into chat as [N#] grounded reference notes.
 */

'use client';

import { useEffect, useRef, useState } from 'react';
import { format } from 'date-fns';
import { BookOpen, FileText, StickyNote, Trash2, Upload } from 'lucide-react';
import api from '@/lib/api';
import { useWorkspaceStore } from '@/store/useWorkspaceStore';

interface KnowledgePanelDoc {
  id: string;
  title: string;
  source_type: 'note' | 'file';
  chunk_count: number;
  created_at: string;
}

function readFileAsText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('Could not read file'));
    reader.readAsText(file);
  });
}

const FIELD_CLASS =
  'w-full rounded-lg border border-line bg-subtle px-2.5 py-1.5 text-sm text-ink outline-none focus:border-slate-400 focus:bg-elevated disabled:opacity-60';

export function KnowledgePanel() {
  const [docs, setDocs] = useState<KnowledgePanelDoc[]>([]);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const loadDocs = async () => {
    try {
      const { data } = await api.get<{ documents: KnowledgePanelDoc[] }>('/knowledge');
      setDocs(data.documents ?? []);
    } catch {
      // Best-effort: the panel simply shows what it has.
    }
  };

  useEffect(() => {
    void loadDocs();
  }, []);

  // Report the live doc count to the workspace tab badge.
  useEffect(() => {
    useWorkspaceStore.getState().setNotesCount(docs.length);
  }, [docs.length]);

  const saveNote = async () => {
    if (!title.trim() || !content.trim() || saving) return;
    setSaving(true);
    setError(null);
    try {
      const { data } = await api.post<{ document: KnowledgePanelDoc }>('/knowledge', {
        title: title.trim(),
        content: content.trim(),
        sourceType: 'note',
      });
      setDocs((prev) => [data.document, ...prev]);
      setTitle('');
      setContent('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save note');
    } finally {
      setSaving(false);
    }
  };

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    setSaving(true);
    setError(null);
    try {
      const text = await readFileAsText(file);
      if (!text.trim()) {
        setError('That file appears to be empty.');
        return;
      }
      const derivedTitle =
        file.name.replace(/\.(txt|md)$/i, '').trim() || 'Untitled file';
      const { data } = await api.post<{ document: KnowledgePanelDoc }>('/knowledge', {
        title: derivedTitle,
        content: text,
        sourceType: 'file',
      });
      setDocs((prev) => [data.document, ...prev]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to upload file');
    } finally {
      setSaving(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await api.delete(`/knowledge/${id}`);
      setDocs((prev) => prev.filter((d) => d.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete');
    }
  };

  return (
    <section
      aria-label="Notes and documents"
      className="mb-4 rounded-xl border border-line bg-elevated p-4 shadow-card"
    >
      <div className="flex items-center gap-2">
        <BookOpen className="h-4 w-4 text-ink2" aria-hidden="true" />
        <h3 className="text-sm font-semibold text-ink">Notes &amp; Docs</h3>
        <span className="text-xs text-muted">your personal knowledge base</span>
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={saving}
          className="ml-auto inline-flex items-center gap-1 rounded-lg bg-subtle px-2 py-1 text-xs font-medium text-ink2 hover:bg-slate-200 disabled:opacity-60"
        >
          <Upload className="h-3.5 w-3.5" aria-hidden="true" />
          Upload .txt/.md
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".txt,.md,text/plain,text/markdown"
          className="hidden"
          aria-label="Upload text or markdown file"
          onChange={(e) => void handleFile(e.target.files?.[0])}
        />
      </div>

      {/* Quick-add note */}
      <div className="mt-3 space-y-2">
        <input
          aria-label="Note title"
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Note title"
          disabled={saving}
          className={FIELD_CLASS}
        />
        <textarea
          aria-label="Note content"
          value={content}
          onChange={(e) => setContent(e.target.value)}
          placeholder="Write a note the assistant can recall later…"
          disabled={saving}
          rows={3}
          className={FIELD_CLASS}
        />
        <button
          type="button"
          onClick={() => void saveNote()}
          disabled={saving || !title.trim() || !content.trim()}
          className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-700 disabled:opacity-60"
        >
          {saving ? 'Saving…' : 'Save Note'}
        </button>
      </div>

      {error && (
        <p role="alert" className="mt-2 rounded-lg bg-red-50 px-2.5 py-1.5 text-xs font-medium text-red-700">
          {error}
        </p>
      )}

      {/* Saved docs */}
      {docs.length > 0 && (
        <ul className="mt-3 divide-y divide-line">
          {docs.map((doc) => (
            <li key={doc.id} className="group flex items-center gap-2 py-2">
              {doc.source_type === 'file' ? (
                <FileText className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
              ) : (
                <StickyNote className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
              )}
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-slate-800">{doc.title}</p>
                <p className="text-[11px] text-muted">
                  {doc.chunk_count} chunk{doc.chunk_count === 1 ? '' : 's'} ·{' '}
                  {format(new Date(doc.created_at), 'MMM d, h:mm a')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleDelete(doc.id)}
                aria-label={`Delete "${doc.title}"`}
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-slate-300 opacity-0 hover:bg-red-50 hover:text-red-600 focus-visible:opacity-100 group-hover:opacity-100"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export default KnowledgePanel;
