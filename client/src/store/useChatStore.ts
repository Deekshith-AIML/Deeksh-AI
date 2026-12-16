/**
 * src/store/useChatStore.ts
 * -------------------------
 * Zustand store managing chat messages and the POST /chat flow.
 *
 * Key behaviors:
 * 1. On send, an optimistic user bubble is appended immediately.
 * 2. A temporary assistant bubble with `isLoading: true` is shown so the
 *    user sees a "typing" indicator while the AI provider (Gemini) processes the request.
 * 3. When the backend responds, the temporary bubble is replaced with the
 *    real assistant reply.
 * 4. After a successful response, `useTaskStore.getState().refreshTasks()`
 *    bumps the board's refresh trigger (KanbanBoard re-fetches and the
 *    columns update without a page reload) and
 *    `useReminderStore.getState().fetchReminders()` refreshes the reminder
 *    panel — covering both AI tool calls and /todo /done slash commands.
 *
 * SECURITY: the request body carries ONLY `{ message }`. The hard-coded
 * demo `user_id` has been removed — the backend derives identity from the
 * `Authorization` header attached by the Axios interceptor.
 */

'use client';

import { create } from 'zustand';
import api from '@/lib/api';
import { useTaskStore } from './useTaskStore';
import { useReminderStore } from './useReminderStore';
import { useDocumentStore } from './useDocumentStore';
import { useMemoryStore } from './useMemoryStore';
import { useWorkspaceStore } from './useWorkspaceStore';
import { speakText, stopSpeaking } from '@/lib/speech';
import type {
  ChatMessage,
  ChatResponse,
  ChatThreadSummary,
  OpenUrlAction,
  PlayMediaAction,
} from '@/types';

// ---------------------------------------------------------------------------
// Store shape
// ---------------------------------------------------------------------------

interface ChatState {
  /** Full conversation, oldest → newest. */
  messages: ChatMessage[];
  /** True while waiting for the assistant reply. */
  isLoading: boolean;
  /**
   * Active conversation thread id (persistent chat context). Hydrated
   * from localStorage on load and sent with every chat turn so a page
   * reload continues the same server-side thread.
   */
  threadId: string | null;
  /**
   * Progressive execution stage shown while a chat turn is in flight:
   *   analyzing  — request sent, waiting for the model to start
   *   tools      — model is (likely) running tools / composing the reply
   *   finalizing — reply received; board refresh + bubble swap in progress
   * null when idle. ChatContainer renders it as a stage badge.
   */
  chatStage: ChatStage | null;
  /**
   * The track currently loaded in the MediaPlayerBar (set when a chat
   * response carries a PLAY_MEDIA client action; null when dismissed/idle).
   */
  activeMedia: PlayMediaAction | null;
  /**
   * The most recent OPEN_URL target (set when a chat response carries an
   * OPEN_URL action). The ActionBanner pill shows it as the fallback link
   * in case popup blockers stopped the automatic tab open.
   */
  openedUrl: { label: string; url: string } | null;
  /** Saved conversation threads (thread switcher / command palette). */
  threads: ChatThreadSummary[];
  /** Chat composer text (lifted so the command palette can pre-fill it). */
  composerText: string;
  /** Command palette visibility (Ctrl/Cmd+K). */
  paletteOpen: boolean;
  /** Last error message, if any. */
  error: string | null;

  /** Send a user message, run the AI tool-calling loop, refresh tasks. */
  sendMessage: (content: string) => Promise<void>;
  /**
   * Hydrate the visible conversation from GET /api/chat/history for the
   * active thread (page-reload restore). No-op when messages already
   * exist or a turn is in flight.
   */
  hydrateHistory: () => Promise<void>;
  /** Start a fresh thread ("New Chat"): POST /chat/threads + clear window. */
  startNewThread: () => Promise<void>;
  /** Refresh the saved-threads list from GET /api/chat/threads. */
  loadThreads: () => Promise<void>;
  /** Switch the visible conversation to another thread (loads its history). */
  switchThread: (threadId: string) => Promise<void>;
  /** Delete a saved thread; if it was active, move to the next/fresh one. */
  deleteThread: (threadId: string) => Promise<void>;
  /** Set the chat composer text (user typing, voice, palette pre-fill). */
  setComposerText: (text: string) => void;
  /**
   * Append a LOCAL assistant message (not sent to/persisted by the
   * server) — used for capability banners like knowledge-import
   * confirmations so feedback appears in-chat instantly.
   */
  addLocalAssistantMessage: (content: string) => void;
  /** Open/close the Ctrl+K command palette. */
  setPaletteOpen: (open: boolean) => void;
  /** Dismiss the media player bar. */
  clearMedia: () => void;
  /** Dismiss the "Opened …" pill. */
  clearOpenedUrl: () => void;
  /** Reset the error banner. */
  clearError: () => void;
}

export type ChatStage = 'analyzing' | 'tools' | 'finalizing';

/** How long to stay on "Analyzing request…" before advancing to tools. */
const ANALYZING_STAGE_MS = 1500;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Generate a stable-enough local id for optimistic messages. */
function localId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

const THREAD_STORAGE_KEY = 'activeThreadId';

function readStoredThreadId(): string | null {
  try {
    if (typeof window === 'undefined') return null;
    const value = window.localStorage.getItem(THREAD_STORAGE_KEY);
    return value && value.trim() ? value : null;
  } catch {
    return null;
  }
}

function persistThreadId(threadId: string | null): void {
  try {
    if (typeof window === 'undefined') return;
    if (threadId) window.localStorage.setItem(THREAD_STORAGE_KEY, threadId);
    else window.localStorage.removeItem(THREAD_STORAGE_KEY);
  } catch {
    // Storage unavailable (private mode etc.) — thread still works in-memory.
  }
}

// ---------------------------------------------------------------------------
// History fetch helpers (shared by hydrate + thread switching)
// ---------------------------------------------------------------------------

interface ThreadHistoryResponse {
  thread: { id: string };
  messages: Array<{
    id: string;
    role: 'user' | 'assistant';
    content: string;
    created_at?: string;
    client_actions?: ChatMessage['client_actions'];
    sources?: ChatMessage['sources'];
  }>;
}

function mapHistoryMessages(
  rows: ThreadHistoryResponse['messages'],
  existing: ChatMessage[] = [],
): ChatMessage[] {
  // savedMemories only exist client-side (returned on the live turn, not
  // persisted on chat_messages rows) — carry them over by role+content so
  // the "Remembered:" pill survives thread switches/hydration in-session.
  const rememberedByKey = new Map<string, NonNullable<ChatMessage['memoriesSaved']>>();
  for (const m of existing) {
    if (m.memoriesSaved?.length) {
      rememberedByKey.set(`${m.role}:${m.content}`, m.memoriesSaved);
    }
  }
  return rows.map((m) => ({
    id: m.id,
    role: m.role,
    content: m.content,
    created_at: m.created_at,
    sources: m.sources ?? undefined,
    client_actions: m.client_actions ?? undefined,
    memoriesSaved: rememberedByKey.get(`${m.role}:${m.content}`),
  }));
}

async function fetchThreadHistory(threadId: string | null): Promise<ThreadHistoryResponse> {
  const { data } = await api.get<ThreadHistoryResponse>(
    `/chat/history${threadId ? `?threadId=${encodeURIComponent(threadId)}` : ''}`,
  );
  return data;
}

// ---------------------------------------------------------------------------
// Store implementation
// ---------------------------------------------------------------------------

export const useChatStore = create<ChatState>((set, get) => ({
  messages: [],
  isLoading: false,
  chatStage: null,
  activeMedia: null,
  openedUrl: null,
  threads: [],
  composerText: '',
  paletteOpen: false,
  threadId: readStoredThreadId(),
  error: null,

  sendMessage: async (content: string) => {
    const trimmed = content.trim();
    // Guard against empty sends and double-submits while a reply is pending.
    if (!trimmed || get().isLoading) return;
    // A new message stops any in-flight voice reply immediately.
    stopSpeaking();

    const userMessage: ChatMessage = {
      id: localId('user'),
      role: 'user',
      content: trimmed,
      created_at: new Date().toISOString(),
    };

    const loadingMessage: ChatMessage = {
      id: localId('assistant-loading'),
      role: 'assistant',
      content: '',
      isLoading: true,
    };

    // 1. Append the user's message plus the temporary "typing" bubble.
    set((state) => ({
      messages: [...state.messages, userMessage, loadingMessage],
      isLoading: true,
      chatStage: 'analyzing',
      error: null,
    }));

    // Progressive stage badge: analyzing → tools after a beat (the tools
    // stage then holds until the reply lands, when we flip to finalizing).
    const stageTimer = setTimeout(() => {
      if (get().isLoading && get().chatStage === 'analyzing') {
        set({ chatStage: 'tools' });
      }
    }, ANALYZING_STAGE_MS);

    try {
      // 2. POST /chat — identity comes from the bearer token (attached by
      //    the Axios interceptor); the body contains the message plus any
      //    selected document ids for Knowledge Base scoping.
      const selectedDocIds = useDocumentStore.getState().selectedIds;
      const { data } = await api.post<ChatResponse>(
        '/chat',
        {
          message: trimmed,
          document_ids: selectedDocIds.length > 0 ? selectedDocIds : undefined,
          use_documents: selectedDocIds.length > 0 ? true : undefined,
          threadId: get().threadId ?? undefined,
        },
        // Local LLM turns (cold start + tool rounds) need headroom beyond
        // the shared instance default shape — pin it explicitly here.
        { timeout: 180_000 },
      );

      // 3. Reply received → finalizing stage while we swap the bubble and
      //    refresh the board/reminders, then back to idle.
      clearTimeout(stageTimer);
      set({ chatStage: 'finalizing' });
      // Adopt the server-resolved thread (first turn / stale id recovery)
      // and persist it for reloads; refresh the thread list so the new
      // thread shows up in the sidebar/switcher immediately.
      if (data.threadId) {
        persistThreadId(data.threadId);
        set({ threadId: data.threadId });
        // Smart server-generated title: update the sidebar immediately
        // (loadThreads below reconciles with the server list).
        if (data.threadTitle) {
          const titledId = data.threadId;
          const titledValue = data.threadTitle;
          set((state) => ({
            threads: state.threads.some((t) => t.id === titledId)
              ? state.threads.map((t) =>
                  t.id === titledId ? { ...t, title: titledValue } : t,
                )
              : [
                  {
                    id: titledId,
                    title: titledValue,
                    created_at: new Date().toISOString(),
                    updated_at: new Date().toISOString(),
                  },
                  ...state.threads,
                ],
          }));
        }
        void get().loadThreads();
      }
      set((state) => ({
        messages: state.messages.map((m) =>
          m.id === loadingMessage.id
            ? {
                id: localId('assistant'),
                role: 'assistant' as const,
                content: data.reply,
                created_at: new Date().toISOString(),
                isLoading: false,
                sources: data.sources,
                client_actions: data.client_actions,
                memoriesSaved: data.memoriesSaved ?? data.savedMemories,
              }
            : m,
        ),
        isLoading: false,
      }));

      // Voice reply (🔊): speak the completed reply aloud when enabled,
      // and surface any brief server notice (e.g. a link that couldn't
      // be indexed) as a local banner message.
      if (useWorkspaceStore.getState().voiceReplyEnabled) {
        speakText(data.reply);
      }
      if (data.notice) {
        get().addLocalAssistantMessage(data.notice);
      }
      // Memory saved this turn → refresh the memory store immediately so
      // the sidebar Memory badge reflects the new count without reload.
      if (data.savedMemories?.length || data.memoriesSaved?.length) {
        void useMemoryStore.getState().fetchMemories();
      }

      // Task/reminder/note created by this turn (tool call or deterministic
      // fallback) → refresh both stores NOW so the Tasks Board, Reminders
      // sidebar, and Notes & Docs badge increment without a reload.
      if (data.createdTasks?.length) {
        void useTaskStore.getState().fetchTasks();
      }
      if (data.createdReminders?.length) {
        void useReminderStore.getState().fetchReminders();
      }
      if (data.createdNotes?.length) {
        void useDocumentStore.getState().fetchDocuments();
        const notes = useWorkspaceStore.getState().notesCount ?? 0;
        useWorkspaceStore.getState().setNotesCount(notes + data.createdNotes.length);
      }

      // 4. Client actions: PLAY_MEDIA loads the mini-player; OPEN_URL opens
      //    a new tab (best-effort — popup blockers may stop it, hence the
      //    confirmation pill with a clickable fallback link).
      const playAction = data.client_actions?.find(
        (a): a is PlayMediaAction => a.type === 'PLAY_MEDIA',
      );
      if (playAction) {
        set({ activeMedia: playAction });
      }
      const openAction = data.client_actions?.find(
        (a): a is OpenUrlAction => a.type === 'OPEN_URL',
      );
      if (openAction) {
        try {
          window.open(openAction.url, '_blank', 'noopener,noreferrer');
        } catch {
          // Popup blocked — the pill below remains the fallback.
        }
        set({ openedUrl: { label: openAction.label, url: openAction.url } });
      }

      // 5. CRUCIAL: signal the Kanban board to re-fetch (via the lifted
      //    refresh trigger) AND refresh the reminder panel so any
      //    task/reminder created by the AI's `create_task` tool — or a
      //    /todo /done slash command (`tasks_changed`) — appears without
      //    a manual reload. The reminder refresh failure is non-fatal;
      //    the board refetch is driven by the trigger subscription.
      useTaskStore.getState().refreshTasks();
      try {
        await useReminderStore.getState().fetchReminders();
      } catch {
        // Non-fatal — the chat reply is already shown.
      }
      set({ chatStage: null });
    } catch (err) {
      // On failure, remove the optimistic loading bubble and surface
      // the error so the user can retry.
      clearTimeout(stageTimer);
      set((state) => ({
        messages: state.messages.filter((m) => m.id !== loadingMessage.id),
        isLoading: false,
        chatStage: null,
        error: err instanceof Error ? err.message : 'Failed to send message',
      }));
    }
  },

  hydrateHistory: async () => {
    // Only hydrate a fresh window: never clobber optimistic/live turns.
    if (get().messages.length > 0 || get().isLoading) return;

    try {
      const data = await fetchThreadHistory(get().threadId);
      if (!data?.thread?.id || !Array.isArray(data.messages)) return;

      persistThreadId(data.thread.id);
      set({
        threadId: data.thread.id,
        messages: mapHistoryMessages(data.messages),
      });
    } catch {
      // Best-effort UX: a failed hydration leaves the (empty) composer usable.
    }
  },

  startNewThread: async () => {
    try {
      const { data } = await api.post<{ threadId: string }>('/chat/threads', {});
      if (data?.threadId) {
        persistThreadId(data.threadId);
        set({
          threadId: data.threadId,
          messages: [],
          chatStage: null,
          error: null,
        });
        void get().loadThreads();
        return;
      }
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Failed to start a new chat' });
    }
  },

  loadThreads: async () => {
    try {
      const { data } = await api.get<{ threads: ChatThreadSummary[] }>('/chat/threads');
      if (Array.isArray(data?.threads)) {
        set({ threads: data.threads });
      }
    } catch {
      // Best-effort: the switcher/palette simply show what they have.
    }
  },

  switchThread: async (threadId) => {
    if (get().isLoading) return;
    try {
      const data = await fetchThreadHistory(threadId);
      if (!data?.thread?.id || !Array.isArray(data.messages)) return;
      persistThreadId(data.thread.id);
      set({
        threadId: data.thread.id,
        messages: mapHistoryMessages(data.messages, get().messages),
        chatStage: null,
        error: null,
      });
    } catch {
      // Keep the current window on failure (don't strand the user).
    }
  },

  deleteThread: async (threadId) => {
    const wasActive = get().threadId === threadId;
    try {
      await api.delete(`/chat/threads/${encodeURIComponent(threadId)}`);
    } catch {
      await get().loadThreads().catch(() => undefined);
      return;
    }

    set((state) => ({ threads: state.threads.filter((t) => t.id !== threadId) }));

    if (wasActive) {
      const next = get().threads[0];
      if (next) {
        await get().switchThread(next.id);
      } else {
        await get().startNewThread();
      }
    }
  },

  setComposerText: (text) => set({ composerText: text }),

  addLocalAssistantMessage: (content) =>
    set((state) => ({
      messages: [
        ...state.messages,
        {
          id: localId('assistant'),
          role: 'assistant' as const,
          content,
          created_at: new Date().toISOString(),
          isLoading: false,
        },
      ],
    })),

  setPaletteOpen: (open) => set({ paletteOpen: open }),

  clearMedia: () => set({ activeMedia: null }),

  clearOpenedUrl: () => set({ openedUrl: null }),

  clearError: () => set({ error: null }),
}));
