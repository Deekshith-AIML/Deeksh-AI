/**
 * src/components/SidebarThreadList.tsx
 * ------------------------------------
 * Inline, scrollable "Recent Conversations" list for the app sidebar:
 * locally searchable (filter input), one-click switching, hover Trash
 * delete per row, and relative last-active timestamps. Data comes from
 * the chat store (`threads`, refreshed via `loadThreads()` on mount);
 * deleting the active thread falls back inside the store action.
 *
 * The compact History popover (ThreadSwitcher) remains available in the
 * chat toolbar for narrow layouts and existing flows.
 */

'use client';

import { useEffect, useState } from 'react';
import { formatDistanceToNow } from 'date-fns';
import { MessageSquare, Search, Trash2 } from 'lucide-react';
import { useChatStore } from '@/store/useChatStore';
import { useWorkspaceStore } from '@/store/useWorkspaceStore';
import { cn } from '@/lib/utils';

/**
 * Sync the `?c=<threadId>` URL param (replaceState, no navigation):
 * set on conversation selection, cleared by "+ New Chat" (page.tsx).
 */
export function syncConversationUrlParam(threadId: string | null): void {
  try {
    const url = new URL(window.location.href);
    if (threadId) url.searchParams.set('c', threadId);
    else url.searchParams.delete('c');
    window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
  } catch {
    // Non-browser environment — URL sync is best-effort only.
  }
}

export interface SidebarThreadListProps {
  /**
   * Conversation-selection callback supplied by the dashboard (page.tsx).
   * The list always switches the workspace to Chat + syncs `?c=` itself
   * first, so selection works even when mounted standalone.
   */
  onSelectConversation?: (threadId: string) => void;
}

export function SidebarThreadList({ onSelectConversation }: SidebarThreadListProps = {}) {
  const threads = useChatStore((state) => state.threads);
  const threadId = useChatStore((state) => state.threadId);
  const loadThreads = useChatStore((state) => state.loadThreads);
  const switchThread = useChatStore((state) => state.switchThread);
  const deleteThread = useChatStore((state) => state.deleteThread);
  const setTab = useWorkspaceStore((state) => state.setTab);
  const [filter, setFilter] = useState('');

  /**
   * Selecting a conversation ALWAYS lands on the Chat view — from Tasks,
   * Reminders, Notes & Docs or Memory too — then loads the thread and
   * syncs `?c=<id>`. (Previously only the thread switched underneath,
   * leaving the dashboard stuck on whatever tab was active.)
   *
   * With a dashboard callback we delegate entirely: page.tsx awaits the
   * thread load BEFORE flipping the tab, so the remounting ChatContainer
   * hydration cannot overwrite the freshly switched conversation.
   * Standalone (no callback) we set the tab ourselves.
   */
  const handleSelectConversation = (id: string) => {
    if (onSelectConversation) {
      onSelectConversation(id);
      return;
    }
    setTab('chat');
    syncConversationUrlParam(id);
    void switchThread(id);
  };

  useEffect(() => {
    void loadThreads();
  }, [loadThreads]);

  const q = filter.trim().toLowerCase();
  const visible = q
    ? threads.filter((t) => (t.title ?? '').toLowerCase().includes(q))
    : threads;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-1.5 px-1 pb-1.5 pt-3">
        <MessageSquare className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
        <h2 className="text-[11px] font-semibold uppercase tracking-wide text-muted">
          Recent Conversations
        </h2>
      </div>

      <label className="relative mb-1.5 block">
        <Search
          className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted"
          aria-hidden="true"
        />
        <input
          type="search"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Search conversations…"
          aria-label="Search conversations"
          className="w-full rounded-lg border border-line bg-subtle py-1.5 pl-8 pr-2 text-xs text-ink outline-none placeholder:text-muted focus:border-accent"
        />
      </label>

      <div className="min-h-0 flex-1 overflow-y-auto" role="list" aria-label="Recent conversations">
        {visible.length === 0 ? (
          <p className="px-2 py-3 text-xs text-muted">
            {q ? 'No conversations match.' : 'No saved conversations yet'}
          </p>
        ) : (
          visible.map((thread) => {
            const active = thread.id === threadId;
            const label = thread.title?.trim() ? thread.title : 'Untitled chat';
            return (
              <div
                key={thread.id}
                role="listitem"
                onClick={(e) => {
                  // Row-padding clicks (outside the inner button) select too;
                  // inner-button clicks handle themselves without bubbling.
                  if (e.target === e.currentTarget) handleSelectConversation(thread.id);
                }}
                className={cn(
                  'group flex cursor-pointer items-start gap-1 rounded-lg px-1 py-0.5',
                  active && 'bg-accentsoft',
                )}
              >
                <button
                  type="button"
                  onClick={() => handleSelectConversation(thread.id)}
                  aria-current={active ? 'true' : undefined}
                  className="min-w-0 flex-1 rounded-md px-2 py-1.5 text-left hover:bg-subtle"
                >
                  <span className="block truncate text-xs font-medium text-ink">{label}</span>
                  <span className="block text-[10px] tabular-nums text-muted">
                    {formatDistanceToNow(new Date(thread.updated_at), { addSuffix: true })}
                  </span>
                </button>
                <button
                  type="button"
                  aria-label={`Delete chat "${label}"`}
                  onClick={(e) => {
                    // Deleting must never select/switch views.
                    e.stopPropagation();
                    void deleteThread(thread.id);
                  }}
                  className="mt-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted opacity-0 transition-opacity hover:bg-red-500/10 hover:text-red-500 focus-visible:opacity-100 group-hover:opacity-100"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

export default SidebarThreadList;
