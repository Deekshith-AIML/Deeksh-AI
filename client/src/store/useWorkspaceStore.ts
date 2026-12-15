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

/** localStorage key for the persisted voice-reply (auto-speak) preference. */
export const VOICE_REPLY_STORAGE_KEY = 'deeksh_voice_reply_enabled';

/** Read the persisted voice-reply preference (default off). */
export function loadVoiceReplyPreference(): boolean {
  try {
    return (
      typeof window !== 'undefined' &&
      window.localStorage.getItem(VOICE_REPLY_STORAGE_KEY) === '1'
    );
  } catch {
    return false;
  }
}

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
  /** Auto-speak assistant replies aloud (🔊 header toggle; persisted). */
  voiceReplyEnabled: boolean;
  setVoiceReplyEnabled: (enabled: boolean) => void;
}

export const useWorkspaceStore = create<WorkspaceState>((set) => ({
  tab: 'chat',
  setTab: (tab) => set({ tab }),
  notesCount: 0,
  setNotesCount: (notesCount) => set({ notesCount }),
  sidebarCollapsed: false,
  setSidebarCollapsed: (sidebarCollapsed) => set({ sidebarCollapsed }),
  toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
  voiceReplyEnabled: loadVoiceReplyPreference(),
  setVoiceReplyEnabled: (enabled) => {
    try {
      window.localStorage.setItem(VOICE_REPLY_STORAGE_KEY, enabled ? '1' : '0');
    } catch {
      // Storage unavailable — preference simply won't persist.
    }
    set({ voiceReplyEnabled: enabled });
  },
}));
