/**
 * src/components/chat/ThreadSwitcher.tsx
 * --------------------------------------
 * Past-conversations switcher popover (Pass: thread switcher).
 *
 * Sits next to "New Chat" in the chat toolbar. Lists the user's saved
 * threads (title + relative last-active time), highlights the active
 * one, switches on click, and deletes via a subtle × per row. All data
 * comes from the chat store (`threads`, populated by `loadThreads()`),
 * so the list is always fresh; deleting the ACTIVE thread falls back to
 * the next thread (or a fresh one) inside the store action.
 */

'use client';

import { useEffect, useState } from 'react';
import { formatDistanceToNow } from 'date-fns';
import { History, X } from 'lucide-react';
import { useChatStore } from '@/store/useChatStore';
import { cn } from '@/lib/utils';

export function ThreadSwitcher() {
  const [open, setOpen] = useState(false);
  const threads = useChatStore((state) => state.threads);
  const threadId = useChatStore((state) => state.threadId);
  const loadThreads = useChatStore((state) => state.loadThreads);
  const switchThread = useChatStore((state) => state.switchThread);
  const deleteThread = useChatStore((state) => state.deleteThread);

  // Refresh the list every time the popover opens.
  useEffect(() => {
    if (open) {
      void loadThreads();
    }
  }, [open, loadThreads]);

  const handleSwitch = (id: string) => {
    setOpen(false);
    void switchThread(id);
  };

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900"
      >
        <History className="h-3.5 w-3.5" aria-hidden="true" />
        History
      </button>

      {open && (
        <>
          {/* Click-away backdrop */}
          <div
            className="fixed inset-0 z-40"
            onClick={() => setOpen(false)}
            aria-hidden="true"
          />
          <div
            role="menu"
            aria-label="Past conversations"
            className="absolute right-0 z-50 mt-1 w-72 max-w-[80vw] rounded-xl border border-slate-200 bg-white py-1 shadow-lg"
          >
            {threads.length === 0 ? (
              <p className="px-3 py-2 text-xs text-slate-400">No saved conversations yet</p>
            ) : (
              threads.map((thread) => {
                const active = thread.id === threadId;
                const label = thread.title?.trim() ? thread.title : 'Untitled chat';
                return (
                  <div
                    key={thread.id}
                    className={cn(
                      'group flex items-center gap-1 px-2 py-1',
                      active && 'bg-slate-100',
                    )}
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => handleSwitch(thread.id)}
                      aria-current={active ? 'true' : undefined}
                      className="min-w-0 flex-1 rounded-md px-1.5 py-1 text-left hover:bg-slate-50"
                    >
                      <span className="block truncate text-xs font-medium text-slate-800">
                        {label}
                      </span>
                      <span className="block text-[11px] text-slate-400">
                        {formatDistanceToNow(new Date(thread.updated_at), { addSuffix: true })}
                      </span>
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete chat "${label}"`}
                      onClick={(e) => {
                        e.stopPropagation();
                        void deleteThread(thread.id);
                      }}
                      className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-slate-300 hover:bg-red-50 hover:text-red-600"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </>
      )}
    </div>
  );
}

export default ThreadSwitcher;
