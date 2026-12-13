/**
 * src/components/WorkspaceTabs.tsx
 * --------------------------------
 * Segmented tab bar at the top of the right workspace (Pass: executive
 * frontend): Tasks (open count) · Notes & Docs (doc count) · Memory
 * (active count). Tab state lives in useWorkspaceStore (shared with the
 * Ctrl+K palette's tab-switch entries).
 */

'use client';

import { BookOpen, Brain, ListTodo } from 'lucide-react';
import { useWorkspaceStore, type WorkspaceTab } from '@/store/useWorkspaceStore';
import { useTaskStore } from '@/store/useTaskStore';
import { useMemoryStore } from '@/store/useMemoryStore';
import { cn } from '@/lib/utils';

export function WorkspaceTabs() {
  const tab = useWorkspaceStore((state) => state.tab);
  const setTab = useWorkspaceStore((state) => state.setTab);
  const notesCount = useWorkspaceStore((state) => state.notesCount);
  const tasks = useTaskStore((state) => state.tasks);
  const memories = useMemoryStore((state) => state.memories);

  const openTaskCount = tasks.filter((t) => t.status !== 'done').length;
  const activeMemoryCount = memories.filter((m) => m.status === 'active').length;

  const tabs: Array<{ id: WorkspaceTab; label: string; Icon: typeof ListTodo; count: number }> = [
    { id: 'tasks', label: 'Tasks', Icon: ListTodo, count: openTaskCount },
    { id: 'notes', label: 'Notes & Docs', Icon: BookOpen, count: notesCount },
    { id: 'memory', label: 'Memory', Icon: Brain, count: activeMemoryCount },
  ];

  return (
    <div
      role="tablist"
      aria-label="Workspace"
      className="flex items-center gap-1 border-b border-line bg-surface px-4 py-2 sm:px-6"
    >
      {tabs.map(({ id, label, Icon, count }) => {
        const active = tab === id;
        return (
          <button
            key={id}
            type="button"
            role="tab"
            id={`tab-${id}`}
            aria-selected={active}
            aria-controls={`panel-${id}`}
            onClick={() => setTab(id)}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-colors',
              active
                ? 'bg-accent text-white shadow-glow'
                : 'text-ink2 hover:bg-subtle hover:text-ink',
            )}
          >
            <Icon className="h-3.5 w-3.5" aria-hidden="true" />
            {label}
            <span
              className={cn(
                'rounded-full px-1.5 py-px font-mono text-[10px] leading-4 tabular-nums',
                active ? 'bg-white/20 text-white' : 'bg-subtle text-muted',
              )}
            >
              {count}
            </span>
          </button>
        );
      })}
    </div>
  );
}

export default WorkspaceTabs;
