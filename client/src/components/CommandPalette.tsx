/**
 * src/components/CommandPalette.tsx
 * ---------------------------------
 * Global Ctrl+K / Cmd+K command palette (Pass: power-user navigation).
 *
 * Instant, zero-API filtering across three sections sourced from the
 * client stores that are already loaded:
 *   - Quick Actions  — New Chat + slash-command pre-fills (/todo, /play,
 *                      /search, /open, /email) written into the composer
 *   - Open Tasks     — selecting one starts a 25-minute Focus session
 *   - Recent Chats   — selecting one switches the active thread
 *
 * Keyboard: Ctrl/Cmd+K toggles, ↑/↓ move, Enter executes, Esc closes.
 * Open state lives in `useChatStore.paletteOpen` so the header trigger
 * pill (page.tsx) and the global shortcut share one source of truth.
 */

'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { CornerDownLeft, Search } from 'lucide-react';
import { useChatStore } from '@/store/useChatStore';
import { useTaskStore } from '@/store/useTaskStore';
import { useFocusStore } from '@/store/useFocusStore';
import { useWorkspaceStore } from '@/store/useWorkspaceStore';
import { cn } from '@/lib/utils';
import type { Task } from '@/types';

interface PaletteItem {
  id: string;
  label: string;
  hint?: string;
  run: () => void | Promise<void>;
}

interface PaletteSection {
  title: string;
  items: PaletteItem[];
}

function focusChatComposer(): void {
  const input = document.querySelector<HTMLInputElement>('input[aria-label="Chat message"]');
  input?.focus();
}

export function CommandPalette() {
  const open = useChatStore((state) => state.paletteOpen);
  const setPaletteOpen = useChatStore((state) => state.setPaletteOpen);
  const threads = useChatStore((state) => state.threads);
  const loadThreads = useChatStore((state) => state.loadThreads);
  const switchThread = useChatStore((state) => state.switchThread);
  const startNewThread = useChatStore((state) => state.startNewThread);
  const setComposerText = useChatStore((state) => state.setComposerText);
  const setTab = useWorkspaceStore((state) => state.setTab);
  const tasks = useTaskStore((state) => state.tasks);
  const startFocus = useFocusStore((state) => state.start);

  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  // Global Ctrl/Cmd+K toggle (registered once; reads live state).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const modPressed = event.ctrlKey || event.metaKey;
      if (modPressed && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPaletteOpen(!useChatStore.getState().paletteOpen);
        return;
      }
      if (event.key === 'Escape' && useChatStore.getState().paletteOpen) {
        setPaletteOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [setPaletteOpen]);

  // On open: reset query/selection, refresh threads, focus the input.
  useEffect(() => {
    if (!open) return;
    setQuery('');
    setSelectedIndex(0);
    void loadThreads();
    const raf = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, [open, loadThreads]);

  const sections = useMemo<PaletteSection[]>(() => {
    const q = query.trim().toLowerCase();
    const matches = (text: string) => !q || text.toLowerCase().includes(q);

    const prefill = (prefix: string) => () => {
      setComposerText(prefix);
      focusChatComposer();
    };

    const actions: PaletteItem[] = [
      { id: 'new-chat', label: 'New Chat', run: () => void startNewThread() },
      { id: 'todo', label: 'Create Task', hint: '/todo', run: prefill('/todo ') },
      { id: 'play', label: 'Play Music', hint: '/play', run: prefill('/play ') },
      { id: 'search', label: 'Web Search', hint: '/search', run: prefill('/search ') },
      { id: 'open', label: 'Open Website', hint: '/open', run: prefill('/open ') },
      { id: 'email', label: 'Draft Email', hint: '/email', run: prefill('/email ') },
      { id: 'tab-tasks', label: 'Go to Tasks', run: () => setTab('tasks') },
      { id: 'tab-notes', label: 'Go to Notes & Docs', run: () => setTab('notes') },
      { id: 'tab-memory', label: 'Go to Memory', run: () => setTab('memory') },
      { id: 'tab-chat', label: 'Go to Chat', run: () => setTab('chat') },
      { id: 'tab-reminders', label: 'Go to Reminders', run: () => setTab('reminders') },
    ].filter((a) => matches(a.label) || (a.hint ? matches(a.hint) : false));

    const taskItems: PaletteItem[] = tasks
      .filter((t) => t.status !== 'done' && matches(t.title))
      .map((t: Task) => ({
        id: `task-${t.id}`,
        label: t.title,
        hint: 'Focus 25m',
        run: () => startFocus(t),
      }));

    const threadItems: PaletteItem[] = threads
      .filter((t) => matches(t.title ?? '') || matches('Untitled chat'))
      .map((t) => ({
        id: `thread-${t.id}`,
        label: t.title?.trim() ? t.title : 'Untitled chat',
        run: () => void switchThread(t.id),
      }));

    const result: PaletteSection[] = [];
    if (actions.length) result.push({ title: 'Quick Actions', items: actions });
    if (taskItems.length) result.push({ title: 'Open Tasks', items: taskItems });
    if (threadItems.length) result.push({ title: 'Recent Chats', items: threadItems });
    return result;
  }, [query, tasks, threads, startNewThread, switchThread, startFocus, setComposerText, setTab]);

  const flatItems = useMemo(() => sections.flatMap((s) => s.items), [sections]);
  const clampedIndex =
    flatItems.length === 0 ? 0 : Math.min(selectedIndex, flatItems.length - 1);

  // Keep selection in range whenever the filtered list shrinks.
  useEffect(() => {
    setSelectedIndex((i) => Math.min(i, Math.max(0, flatItems.length - 1)));
  }, [flatItems.length]);

  const execute = (item: PaletteItem) => {
    setPaletteOpen(false);
    void item.run();
  };

  const handleInputKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setSelectedIndex((i) => Math.min(i + 1, Math.max(0, flatItems.length - 1)));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setSelectedIndex((i) => Math.max(0, i - 1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const item = flatItems[clampedIndex];
      if (item) execute(item);
    }
  };

  if (!open) return null;

  let runningIndex = -1;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-start justify-center bg-black/40 px-4 pt-[12vh]"
      onClick={() => setPaletteOpen(false)}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        className="w-full max-w-lg overflow-hidden rounded-2xl border border-line bg-elevated shadow-elevated"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-line px-4">
          <Search className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
            onKeyDown={handleInputKeyDown}
            placeholder="Search tasks, chats, actions…"
            aria-label="Command search"
            className="w-full bg-transparent py-3 text-sm text-ink outline-none placeholder:text-muted"
          />
        </div>

        <div role="listbox" aria-label="Commands" className="max-h-80 overflow-y-auto py-1">
          {flatItems.length === 0 ? (
            <p className="px-4 py-3 text-sm text-muted">No matching commands</p>
          ) : (
            sections.map((section) => (
              <div key={section.title}>
                <p className="px-4 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-muted">
                  {section.title}
                </p>
                {section.items.map((item) => {
                  runningIndex += 1;
                  const idx = runningIndex;
                  const selected = idx === clampedIndex;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onMouseEnter={() => setSelectedIndex(idx)}
                      onClick={() => execute(item)}
                      className={cn(
                        'flex w-full items-center gap-2 px-4 py-2 text-left text-sm',
                        selected ? 'bg-accent text-white shadow-glow' : 'text-ink2 hover:bg-subtle',
                      )}
                    >
                      <span className="min-w-0 flex-1 truncate">{item.label}</span>
                      {item.hint && (
                        <span
                          className={cn(
                            'shrink-0 text-[11px]',
                            selected ? 'text-slate-300' : 'text-muted',
                          )}
                        >
                          {item.hint}
                        </span>
                      )}
                      {selected && (
                        <CornerDownLeft className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      )}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        <div className="flex items-center gap-3 border-t border-line px-4 py-2 text-[11px] text-muted">
          <span>↑↓ navigate</span>
          <span>↵ select</span>
          <span>Esc close</span>
        </div>
      </div>
    </div>
  );
}

export default CommandPalette;
