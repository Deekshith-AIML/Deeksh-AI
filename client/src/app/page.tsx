/**
 * src/app/page.tsx
 * ----------------
 * Main dashboard — a responsive split-screen layout:
 * - Left pane (~35%): AI chat (ChatContainer + ChatInput)
 * - Right pane (~65%): Kanban board with three task columns
 *
 * On small screens the panes stack vertically (chat on top, board below).
 */

'use client';

import { ListTodo } from 'lucide-react';
import ChatContainer from '@/components/chat/ChatContainer';
import ChatInput from '@/components/chat/ChatInput';
import KanbanBoard from '@/components/tasks/KanbanBoard';
import ReminderPanel from '@/components/reminders/ReminderPanel';
import MemoryPanel from '@/components/memory/MemoryPanel';
import KnowledgeBasePanel from '@/components/documents/KnowledgeBasePanel';
import KnowledgePanel from '@/components/KnowledgePanel';
import AuthGate from '@/components/auth/AuthGate';
import AccountMenu from '@/components/auth/AccountMenu';
import { useChatStore } from '@/store/useChatStore';
import { useWorkspaceStore } from '@/store/useWorkspaceStore';
import MediaPlayerBar from '@/components/MediaPlayerBar';
import ActionBanner from '@/components/ActionBanner';
import CommandPalette from '@/components/CommandPalette';
import DailyBriefingBar from '@/components/DailyBriefingBar';
import FocusTimerBanner from '@/components/FocusTimerBanner';
import LogoMark from '@/components/LogoMark';
import ThemeSwitcher from '@/components/ThemeSwitcher';
import WorkspaceTabs from '@/components/WorkspaceTabs';

/** Chat error banner shown above the input when a send fails. */
function ChatErrorBanner() {
  const error = useChatStore((state) => state.error);
  const clearError = useChatStore((state) => state.clearError);

  if (!error) return null;

  return (
    <div
      role="alert"
      className="flex items-center gap-2 border-t border-red-200 bg-red-50 px-4 py-2 text-xs text-red-700"
    >
      <span className="flex-1">{error}</span>
      <button
        type="button"
        onClick={clearError}
        className="font-medium underline hover:no-underline"
      >
        Dismiss
      </button>
    </div>
  );
}

/**
 * The dashboard itself is unchanged (same split-screen layout); AuthGate
 * wraps it so only signed-in users see it. Backend authorization is
 * independent of this guard.
 */
function Dashboard() {
  const setPaletteOpen = useChatStore((state) => state.setPaletteOpen);
  const workspaceTab = useWorkspaceStore((state) => state.tab);

  const boardTitle =
    workspaceTab === 'notes'
      ? 'Notes & Docs'
      : workspaceTab === 'memory'
        ? 'Memory'
        : 'My Tasks';

  return (
    <main className="h-dvh w-full overflow-hidden bg-canvas text-ink">
      <div className="mx-auto flex h-full max-w-7xl flex-col lg:flex-row">
        {/* ------------------------------------------------------------------
            LEFT PANE — AI Chat (~35% width on large screens)
            ------------------------------------------------------------------ */}
        <section
          aria-label="AI chat"
          className="flex h-[45vh] w-full shrink-0 flex-col border-b border-line bg-surface lg:h-full lg:w-[35%] lg:border-b-0 lg:border-r"
        >
          {/* Chat header — DEEKSH AI brand identity */}
          <header className="flex items-center gap-3 border-b border-line px-4 py-3">
            <LogoMark className="h-9 w-9 shrink-0" />
            <div className="min-w-0">
              <h1 className="truncate text-sm font-semibold tracking-tight text-ink">
                DEEKSH AI
              </h1>
              <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-muted">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" aria-hidden="true" />
                Local • $0 Cost
              </span>
            </div>
            <AccountMenu />
          </header>

          {/* Scrollable message list */}
          <ChatContainer />

          {/* Chat error banner (if any) */}
          <ChatErrorBanner />

          {/* Message composer */}
          <ChatInput />
        </section>

        {/* ------------------------------------------------------------------
            RIGHT PANE — Kanban Board (~65% width on large screens)
            ------------------------------------------------------------------ */}
        <section
          aria-label="Task board"
          className="flex min-h-0 flex-1 flex-col bg-canvas"
        >
          {/* Board header */}
          <header className="flex items-center gap-2 border-b border-line bg-surface px-4 py-3 sm:px-6">
            <ListTodo className="h-5 w-5 text-ink2" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-ink">{boardTitle}</h2>
            <div className="ml-auto flex items-center gap-2">
              <ThemeSwitcher />
              <button
                type="button"
                onClick={() => setPaletteOpen(true)}
                aria-label="Open command palette"
                className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-subtle px-2.5 py-1 text-xs text-muted hover:bg-elevated hover:text-ink2"
              >
                <span>Search or command</span>
                <kbd className="rounded border border-linestrong bg-elevated px-1 font-sans text-[10px] font-semibold">
                  Ctrl
                </kbd>
                <kbd className="rounded border border-linestrong bg-elevated px-1 font-sans text-[10px] font-semibold">
                  K
                </kbd>
              </button>
            </div>
          </header>

          {/* Segmented workspace dock: Tasks / Notes & Docs / Memory */}
          <WorkspaceTabs />

          {workspaceTab === 'tasks' && (
            <>
              {/* Instant daily briefing + filter chips (0 LLM/API calls) */}
              <DailyBriefingBar />

              {/* Pomodoro focus banner (visible only during a session) */}
              <FocusTimerBanner />

              {/* Board content */}
              <div
                role="tabpanel"
                id="panel-tasks"
                aria-labelledby="tab-tasks"
                className="min-h-0 flex-1 overflow-y-auto p-4 md:p-6"
              >
                {/* Email reminders — kept visually separate from due dates. */}
                <ReminderPanel />
                <KanbanBoard />
              </div>
            </>
          )}

          {workspaceTab === 'notes' && (
            <div
              role="tabpanel"
              id="panel-notes"
              aria-labelledby="tab-notes"
              className="min-h-0 flex-1 overflow-y-auto p-4 md:p-6"
            >
              {/* Personal notes & text files (knowledge base, [N#] grounding). */}
              <KnowledgePanel />
              <KnowledgeBasePanel />
            </div>
          )}

          {workspaceTab === 'memory' && (
            <div
              role="tabpanel"
              id="panel-memory"
              aria-labelledby="tab-memory"
              className="min-h-0 flex-1 overflow-y-auto p-4 md:p-6"
            >
              {/* Long-term memory dashboard (Milestone 4). */}
              <MemoryPanel />
            </div>
          )}
        </section>
      </div>

      {/* Media mini-player (opens on PLAY_MEDIA chat actions) */}
      <MediaPlayerBar />

      {/* "Opened <site>" confirmation pill (opens on OPEN_URL actions) */}
      <ActionBanner />

      {/* Global Ctrl/Cmd+K command palette */}
      <CommandPalette />
    </main>
  );
}

/**
 * Route entry: dashboard behind the auth guard. Unauthenticated visitors
 * are redirected to /login; the existing dashboard UI is untouched.
 */
export default function HomePage() {
  return (
    <AuthGate>
      <Dashboard />
    </AuthGate>
  );
}
