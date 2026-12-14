/**
 * src/components/MemoryManager.tsx
 * --------------------------------
 * Editable "Memory" manager: a sidebar trigger (with live count badge)
 * opening a slide-over drawer for long-term memories.
 *
 * Drawer features: category filter chips (All / Preferences / Deadlines
 * / Facts / Commitments), text search, pin/unpin, inline edit of the
 * fact text, and delete — all against `/api/memories`
 * (GET pinned-first, PATCH {fact|pinned}, DELETE).
 *
 * SECURITY: identity comes from the bearer token (lib/api interceptor);
 * no user id is ever sent. The backend re-embeds edited facts and
 * rejects credential-class content.
 */

'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Brain, Loader2, Pencil, Pin, PinOff, Search, Trash2, X } from 'lucide-react';
import api from '@/lib/api';
import type { Memory } from '@/types';
import { cn } from '@/lib/utils';

const FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'preference', label: 'Preferences' },
  { value: 'deadline', label: 'Deadlines' },
  { value: 'fact', label: 'Facts' },
  { value: 'commitment', label: 'Commitments' },
] as const;

type FilterValue = (typeof FILTERS)[number]['value'];

const CATEGORY_LABELS: Record<string, string> = {
  preference: 'Preference',
  fact: 'Fact',
  commitment: 'Commitment',
  deadline: 'Deadline',
  personal_fact: 'Personal fact',
  user_preference: 'Preference',
  career_goal: 'Career goal',
  project: 'Project',
  important_event: 'Event',
  learning_preference: 'Learning',
  work_info: 'Work',
  recurring_info: 'Recurring',
  other: 'Other',
};

interface MemoryManagerProps {
  /** Icon-rail collapsed sidebar: trigger shows only the icon + badge. */
  collapsed?: boolean;
}

export function MemoryManager({ collapsed = false }: MemoryManagerProps) {
  const [open, setOpen] = useState(false);
  const [memories, setMemories] = useState<Memory[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterValue>('all');
  const [query, setQuery] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');

  const fetchList = useCallback(async (nextFilter: FilterValue, nextQuery: string) => {
    setLoading(true);
    setError(null);
    try {
      const params: Record<string, string> = {};
      if (nextFilter !== 'all') params.category = nextFilter;
      if (nextQuery.trim()) params.q = nextQuery.trim();
      const res = await api.get<{ memories: Memory[] }>('/memories', { params });
      setMemories(res.data.memories ?? []);
      if (nextFilter === 'all' && !nextQuery.trim()) {
        setTotalCount((res.data.memories ?? []).length);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load memories.');
    } finally {
      setLoading(false);
    }
  }, []);

  // Badge count on mount (best-effort; failures just hide the badge).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await api.get<{ memories: Memory[] }>('/memories');
        if (!cancelled) setTotalCount((res.data.memories ?? []).length);
      } catch {
        if (!cancelled) setTotalCount(0);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const openDrawer = () => {
    setOpen(true);
    void fetchList(filter, query);
  };

  const applyFilter = (value: FilterValue) => {
    setFilter(value);
    void fetchList(value, query);
  };

  const handleSearch = (e: FormEvent) => {
    e.preventDefault();
    void fetchList(filter, query);
  };

  const replaceMemory = (updated: Memory) => {
    setMemories((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
  };

  const handleTogglePin = async (memory: Memory) => {
    setError(null);
    try {
      const res = await api.patch<{ memory: Memory }>(`/memories/${memory.id}`, {
        pinned: !memory.pinned,
      });
      replaceMemory(res.data.memory);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update this memory.');
    }
  };

  const handleSaveEdit = async (memory: Memory) => {
    const next = draft.trim();
    if (!next || next === memory.content) {
      setEditingId(null);
      return;
    }
    setError(null);
    try {
      const res = await api.patch<{ memory: Memory }>(`/memories/${memory.id}`, { fact: next });
      replaceMemory(res.data.memory);
      setEditingId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save this memory.');
    }
  };

  const handleDelete = async (memory: Memory) => {
    setError(null);
    try {
      await api.delete(`/memories/${memory.id}`);
      setMemories((prev) => prev.filter((m) => m.id !== memory.id));
      setTotalCount((prev) => Math.max(0, prev - 1));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete this memory.');
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={openDrawer}
        aria-label="Open memory manager"
        title="Memory"
        className={cn(
          'inline-flex h-8 w-full items-center justify-center gap-2 rounded-lg text-xs font-medium text-muted hover:bg-subtle hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
          !collapsed && 'justify-start px-2',
        )}
      >
        <Brain className="h-4 w-4 shrink-0" aria-hidden="true" />
        {!collapsed && <span>Memory</span>}
        {totalCount > 0 && (
          <span className="ml-auto inline-flex min-w-5 items-center justify-center rounded-full bg-indigo-100 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700 ring-1 ring-indigo-200">
            {totalCount}
          </span>
        )}
      </button>

      {open && (
        <>
          <div
            className="fixed inset-0 z-40 bg-black/30"
            onClick={() => setOpen(false)}
            aria-hidden="true"
          />
          <div
            role="dialog"
            aria-label="Memory manager"
            className="fixed inset-y-0 right-0 z-50 flex w-full max-w-md flex-col border-l border-line bg-surface shadow-xl"
          >
            <header className="flex items-center gap-2 border-b border-line px-4 py-3">
              <Brain className="h-5 w-5 text-indigo-600" aria-hidden="true" />
              <h2 className="text-sm font-semibold text-ink">Memory</h2>
              <span className="text-xs text-muted">{totalCount} saved</span>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close memory manager"
                className="ml-auto rounded p-1 text-muted hover:bg-subtle hover:text-ink"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </header>

            <div className="border-b border-line px-4 py-3">
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter memories by category">
                {FILTERS.map((f) => (
                  <button
                    key={f.value}
                    type="button"
                    onClick={() => applyFilter(f.value)}
                    aria-pressed={filter === f.value}
                    className={cn(
                      'rounded-full px-2.5 py-1 text-[11px] font-medium ring-1 transition-colors',
                      filter === f.value
                        ? 'bg-accent text-white ring-accent'
                        : 'bg-subtle text-ink2 ring-line hover:bg-elevated',
                    )}
                  >
                    {f.label}
                  </button>
                ))}
              </div>

              <form onSubmit={handleSearch} className="relative mt-3">
                <Search
                  className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search memories…"
                  aria-label="Search memories"
                  className="w-full rounded-md border border-linestrong bg-elevated py-1.5 pl-7 pr-2 text-xs text-ink placeholder:text-muted focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                />
              </form>

              {error && (
                <p role="alert" className="mt-2 text-[11px] text-red-600">
                  {error}
                </p>
              )}
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
              {loading ? (
                <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted">
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  Loading memories…
                </div>
              ) : memories.length === 0 ? (
                <p className="rounded-lg border border-dashed border-linestrong bg-elevated/60 px-4 py-8 text-center text-xs text-muted">
                  No memories match. Facts you share in chat will appear here.
                </p>
              ) : (
                <ul className="space-y-2">
                  {memories.map((memory) => (
                    <li key={memory.id} className="rounded-lg border border-line bg-elevated p-3">
                      <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
                        <span className="inline-flex items-center rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-700 ring-1 ring-indigo-200">
                          {CATEGORY_LABELS[memory.category] ?? memory.category}
                        </span>
                        {memory.pinned && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-700 ring-1 ring-amber-200">
                            <Pin className="h-3 w-3" aria-hidden="true" />
                            Pinned
                          </span>
                        )}
                        <span className="ml-auto flex shrink-0 gap-1">
                          <button
                            type="button"
                            aria-label={memory.pinned ? 'Unpin memory' : 'Pin memory'}
                            onClick={() => void handleTogglePin(memory)}
                            className="rounded p-1 text-muted hover:bg-subtle hover:text-ink"
                          >
                            {memory.pinned ? (
                              <PinOff className="h-3.5 w-3.5" aria-hidden="true" />
                            ) : (
                              <Pin className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                          </button>
                          <button
                            type="button"
                            aria-label="Edit memory"
                            onClick={() => {
                              setEditingId(memory.id);
                              setDraft(memory.content);
                            }}
                            className="rounded p-1 text-muted hover:bg-subtle hover:text-ink"
                          >
                            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            aria-label="Delete memory"
                            onClick={() => void handleDelete(memory)}
                            className="rounded p-1 text-muted hover:bg-red-50 hover:text-red-600"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </span>
                      </div>

                      {editingId === memory.id ? (
                        <div className="flex items-start gap-2">
                          <textarea
                            value={draft}
                            onChange={(e) => setDraft(e.target.value)}
                            aria-label="Edit fact"
                            rows={2}
                            maxLength={4000}
                            className="min-w-0 flex-1 rounded-md border border-linestrong bg-surface px-2 py-1.5 text-sm text-ink focus:border-indigo-500 focus:outline-none"
                          />
                          <div className="flex shrink-0 flex-col gap-1">
                            <button
                              type="button"
                              onClick={() => void handleSaveEdit(memory)}
                              className="rounded-md bg-accent px-2.5 py-1 text-[11px] font-medium text-white hover:opacity-90"
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingId(null)}
                              className="rounded-md border border-line px-2.5 py-1 text-[11px] font-medium text-ink2 hover:bg-subtle"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : (
                        <p className="whitespace-pre-wrap text-sm text-ink">{memory.content}</p>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </>
      )}
    </>
  );
}

export default MemoryManager;
