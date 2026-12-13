/**
 * src/store/useWorkspaceStore.ts
 * ------------------------------
 * Right-workspace tab state (Pass: executive frontend). The segmented
 * tab bar and the command palette both read/write this store; the notes
 * badge count is reported up by KnowledgePanel as docs change.
 */

'use client';

import { create } from 'zustand';

export type WorkspaceTab = 'tasks' | 'notes' | 'memory';

interface WorkspaceState {
  tab: WorkspaceTab;
  setTab: (tab: WorkspaceTab) => void;
  /** Saved knowledge-documents count (reported by KnowledgePanel). */
  notesCount: number;
  setNotesCount: (count: number) => void;
}

export const useWorkspaceStore = create<WorkspaceState>((set) => ({
  tab: 'tasks',
  setTab: (tab) => set({ tab }),
  notesCount: 0,
  setNotesCount: (notesCount) => set({ notesCount }),
}));
