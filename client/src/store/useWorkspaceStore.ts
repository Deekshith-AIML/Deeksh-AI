/**
 * src/store/useWorkspaceStore.ts
 * ------------------------------
 * App-shell navigation state (executive frontend pass): the active
 * workspace view (Chat / Tasks Board / Reminders / Notes & Docs /
 * Memory), sidebar collapsed state, and the notes doc-count badge
 * (reported up by KnowledgePanel). The sidebar nav and the Ctrl+K
 * palette's tab-switch entries both read/write this store.
 */

'use client';

import { create } from 'zustand';

export type WorkspaceTab = 'chat' | 'tasks' | 'reminders' | 'notes' | 'memory';

interface WorkspaceState {
  tab: WorkspaceTab;
  setTab: (tab: WorkspaceTab) => void;
  /** Saved knowledge-documents count (reported by KnowledgePanel). */
  notesCount: number;
  setNotesCount: (count: number) => void;
  /** Icon-rail collapsed sidebar. */
  sidebarCollapsed: boolean;
  setSidebarCollapsed: (collapsed: boolean) => void;
  toggleSidebar: () => void;
}

export const useWorkspaceStore = create<WorkspaceState>((set) => ({
  tab: 'chat',
  setTab: (tab) => set({ tab }),
  notesCount: 0,
  setNotesCount: (notesCount) => set({ notesCount }),
  sidebarCollapsed: false,
  setSidebarCollapsed: (sidebarCollapsed) => set({ sidebarCollapsed }),
  toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
}));
