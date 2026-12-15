/**
 * src/components/WorkspaceTabs.tsx
 * --------------------------------
 * App-shell sidebar navigation (executive frontend pass; evolved from
 * the segmented tab bar): Chat · Tasks Board · Reminders · Notes & Docs
 * · Memory, each with a live count badge where applicable. Tab state
 * lives in useWorkspaceStore (shared with the Ctrl+K palette entries).
 * When the sidebar is collapsed, labels/counts hide and icons remain.
 */

'use client';

import { useEffect } from 'react';
import { Bell, BookOpen, Brain, ListTodo, MessageSquare } from 'lucide-react';
import { useWorkspaceStore, type WorkspaceTab } from '@/store/useWorkspaceStore';
import { useTaskStore } from '@/store/useTaskStore';
import { useReminderStore } from '@/store/useReminderStore';
import { useMemoryStore } from '@/store/useMemoryStore';
import { cn } from '@/lib/utils';

export function WorkspaceTabs() {
  const tab = useWorkspaceStore((state) => state.tab);
  const setTab = useWorkspaceStore((state) => state.setTab);
  const notesCount = useWorkspaceStore((state) => state.notesCount);
  const sidebarCollapsed = useWorkspaceStore((state) => state.sidebarCollapsed);
  const tasks = useTaskStore((state) => state.tasks);
  const reminders = useReminderStore((state) => state.reminders);
  const memories = useMemoryStore((state) => state.memories);
  const fetchMemories = useMemoryStore((state) => state.fetchMemories);

  // Load memories on app mount so the Memory badge is accurate from the
  // first paint (chat saves also refetch immediately — see useChatStore).
  useEffect(() => {
    void fetchMemories();
  }, [fetchMemories]);

  const openTaskCount = tasks.filter((t) => t.status !== 'done').length;
  const pendingReminderCount = reminders.filter(
    (r) => r.status === 'pending' || r.status === 'claimed',
  ).length;
  const activeMemoryCount = memories.filter((m) => m.status === 'active').length;

  const tabs: Array<{
    id: WorkspaceTab;
    label: string;
    Icon: typeof MessageSquare;
    count: number | null;
  }> = [
    { id: 'chat', label: 'Chat', Icon: MessageSquare, count: null },
    { id: 'tasks', label: 'Tasks Board', Icon: ListTodo, count: openTaskCount },
    { id: 'reminders', label: 'Reminders', Icon: Bell, count: pendingReminderCount },
    { id: 'notes', label: 'Notes & Docs', Icon: BookOpen, count: notesCount },
    { id: 'memory', label: 'Memory', Icon: Brain, count: activeMemoryCount },
  ];

  return (
    <nav aria-label="Workspace views" className="flex flex-col gap-1" role="tablist">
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
            title={sidebarCollapsed ? label : undefined}
            className={cn(
              'flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium transition-colors',
              sidebarCollapsed && 'justify-center px-0',
              active
                ? 'bg-accent text-white shadow-glow'
                : 'text-ink2 hover:bg-subtle hover:text-ink',
            )}
          >
            <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
            {!sidebarCollapsed && <span className="flex-1 text-left">{label}</span>}
            {!sidebarCollapsed && count !== null && (
              <span
                className={cn(
                  'rounded-full px-1.5 py-px font-mono text-[10px] leading-4 tabular-nums',
                  active ? 'bg-white/20 text-white' : 'bg-subtle text-muted',
                )}
              >
                {count}
              </span>
            )}
          </button>
        );
      })}
    </nav>
  );
}

export default WorkspaceTabs;
