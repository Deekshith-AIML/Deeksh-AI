/**
 * src/app/page.tsx
 * ----------------
 * App shell (executive frontend pass):
 * - Unauthenticated visitors at `/` see the public LandingPage.
 * - Authenticated users get the workspace: collapsible left sidebar
 *   (brand, + New Chat, view navigation with live badges, inline recent
 *   conversations), a top header bar (view title, contextual Export
 *   actions, Ctrl+K pill, ThemeSwitcher, AccountMenu), and one large
 *   centered view at a time — Chat / Tasks Board / Reminders /
 *   Notes & Docs / Memory.
 */

'use client';

import { useEffect } from 'react';
import { Download, PanelLeft, Plus } from 'lucide-react';
import ChatContainer, { buildChatExportMarkdown } from '@/components/chat/ChatContainer';
import ChatInput from '@/components/chat/ChatInput';
import KanbanBoard from '@/components/tasks/KanbanBoard';
import ReminderPanel from '@/components/reminders/ReminderPanel';
import IncomingCallModal from '@/components/reminders/IncomingCallModal';
import MemoryPanel from '@/components/memory/MemoryPanel';
import KnowledgeBasePanel from '@/components/documents/KnowledgeBasePanel';
import KnowledgePanel from '@/components/KnowledgePanel';
import AuthGate from '@/components/auth/AuthGate';
import AccountMenu from '@/components/auth/AccountMenu';
import { useChatStore } from '@/store/useChatStore';
import { useWorkspaceStore } from '@/store/useWorkspaceStore';
import { useTaskStore } from '@/store/useTaskStore';
import { useReminderStore } from '@/store/useReminderStore';
import { useMemoryStore } from '@/store/useMemoryStore';
import { useAuthStore } from '@/store/useAuthStore';
import MediaPlayerBar from '@/components/MediaPlayerBar';
import ActionBanner from '@/components/ActionBanner';
import CommandPalette from '@/components/CommandPalette';
import DailyBriefingBar from '@/components/DailyBriefingBar';
import FocusTimerBanner from '@/components/FocusTimerBanner';
import LogoMark from '@/components/LogoMark';
import ThemeSwitcher from '@/components/ThemeSwitcher';
import VoiceReplyToggle from '@/components/VoiceReplyToggle';
import WorkspaceTabs from '@/components/WorkspaceTabs';
import SidebarThreadList, { syncConversationUrlParam } from '@/components/SidebarThreadList';
import ApiKeySettings from '@/components/ApiKeySettings';
import LandingPage from '@/components/LandingPage';
import { buildDigestMarkdown, digestFileName, selectDigestMemories } from '@/lib/digest';
import { cn } from '@/lib/utils';

/** Chat error banner shown above the input when a send fails. */
function ChatErrorBanner() {
  const error = useChatStore((state) => state.error);
  const clearError = useChatStore((state) => state.clearError);

  if (!error) return null;

  return (
    <div
      role="alert"
      className="mx-3 mb-1 flex items-center gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400"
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

const VIEW_TITLES: Record<string, string> = {
  chat: 'Chat',
  tasks: 'Tasks Board',
  reminders: 'Reminders',
  notes: 'Notes & Docs',
  memory: 'Memory',
};

function downloadMarkdown(markdown: string, filename: string): void {
  const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

/**
 * The dashboard itself; AuthGate wraps it so only signed-in users see it.
 * Backend authorization is independent of this guard.
 */
function Dashboard() {
  const setPaletteOpen = useChatStore((state) => state.setPaletteOpen);
  const startNewThread = useChatStore((state) => state.startNewThread);
  const switchThread = useChatStore((state) => state.switchThread);
  const messages = useChatStore((state) => state.messages);
  const threads = useChatStore((state) => state.threads);
  const threadId = useChatStore((state) => state.threadId);
  const workspaceTab = useWorkspaceStore((state) => state.tab);
  const setTab = useWorkspaceStore((state) => state.setTab);
  const sidebarCollapsed = useWorkspaceStore((state) => state.sidebarCollapsed);
  const toggleSidebar = useWorkspaceStore((state) => state.toggleSidebar);
  const tasks = useTaskStore((state) => state.tasks);
  const reminders = useReminderStore((state) => state.reminders);
  const memories = useMemoryStore((state) => state.memories);

  const handleNewChat = async () => {
    // Load first, flip second: flipping to Chat mounts ChatContainer,
    // whose hydration would otherwise race (and overwrite) the new
    // empty thread with the previously persisted conversation.
    await startNewThread();
    setTab('chat');
    syncConversationUrlParam(null);
  };

  /**
   * Conversation selection from the sidebar: load the thread, then land
   * on Chat and sync `?c=<id>` — identical from every tab (tasks /
   * reminders / notes / memory). Awaiting the load first prevents the
   * remounting ChatContainer hydration from overwriting the switch.
   */
  const handleSelectConversation = async (id: string) => {
    await switchThread(id);
    setTab('chat');
    syncConversationUrlParam(id);
  };

  const handleExportChat = () => {
    const active = threads.find((t) => t.id === threadId);
    const markdown = buildChatExportMarkdown(messages, active?.title ?? null);
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const dateLabel = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    downloadMarkdown(markdown, `deeksh-chat-${dateLabel}.md`);
  };

  const handleExportDigest = () => {
    downloadMarkdown(
      buildDigestMarkdown(tasks, reminders, new Date(), selectDigestMemories(memories)),
      digestFileName(),
    );
  };

  return (
    <main className="flex h-dvh w-full overflow-hidden bg-canvas text-ink">
      {/* ------------------------------------------------ Sidebar */}
      <aside
        aria-label="Primary"
        className={cn(
          'flex shrink-0 flex-col border-r border-line bg-surface transition-all duration-200',
          sidebarCollapsed ? 'w-[72px]' : 'w-[260px]',
        )}
      >
        <div
          className={cn(
            'flex items-center gap-2.5 border-b border-line px-4 py-3',
            sidebarCollapsed && 'justify-center px-2',
          )}
        >
          <LogoMark className="h-8 w-8 shrink-0" />
          {!sidebarCollapsed && (
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold tracking-tight">DEEKSH AI</p>
            </div>
          )}
        </div>

        <div className="px-3 pt-3">
          <button
            type="button"
            onClick={handleNewChat}
            aria-label="New Chat"
            title="New Chat"
            className={cn(
              'flex w-full items-center gap-2 rounded-xl bg-accent px-3 py-2 text-sm font-semibold text-white shadow-glow transition-all hover:opacity-90',
              sidebarCollapsed && 'justify-center px-0',
            )}
          >
            <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
            {!sidebarCollapsed && '+ New Chat'}
          </button>
        </div>

        <div className="px-3 pt-3">
          <WorkspaceTabs />
        </div>

        {!sidebarCollapsed && (
          <div className="flex min-h-0 flex-1 flex-col px-3 pb-3">
            <SidebarThreadList onSelectConversation={handleSelectConversation} />
          </div>
        )}

        <div className="mt-auto border-t border-line p-2">
          <div className="mb-1">
            <ApiKeySettings collapsed={sidebarCollapsed} />
          </div>
          <button
            type="button"
            onClick={toggleSidebar}
            aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className={cn(
              'inline-flex h-8 w-full items-center justify-center gap-2 rounded-lg text-xs font-medium text-muted hover:bg-subtle hover:text-ink',
              !sidebarCollapsed && 'justify-start px-2',
            )}
          >
            <PanelLeft className="h-4 w-4 shrink-0" aria-hidden="true" />
            {!sidebarCollapsed && 'Collapse'}
          </button>
        </div>
      </aside>

      {/* ------------------------------------------------ Main column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top header bar */}
        <header className="flex items-center gap-2 border-b border-line bg-surface px-4 py-3 sm:px-6">
          <h1 className="text-sm font-semibold tracking-tight">{VIEW_TITLES[workspaceTab]}</h1>
          <div className="ml-auto flex items-center gap-2">
            {workspaceTab === 'chat' && (
              <button
                type="button"
                onClick={handleExportChat}
                disabled={messages.length === 0}
                className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-subtle px-2.5 py-1.5 text-xs font-medium text-ink2 hover:bg-elevated hover:text-ink disabled:opacity-40"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                Export Chat
              </button>
            )}
            {workspaceTab === 'tasks' && (
              <button
                type="button"
                onClick={handleExportDigest}
                className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-subtle px-2.5 py-1.5 text-xs font-medium text-ink2 hover:bg-elevated hover:text-ink"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                Export Digest
              </button>
            )}
            {workspaceTab === 'chat' && <VoiceReplyToggle />}
            <ThemeSwitcher />
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              aria-label="Open command palette"
              className="hidden items-center gap-1.5 rounded-lg border border-line bg-subtle px-2.5 py-1.5 text-xs text-muted hover:bg-elevated hover:text-ink2 sm:inline-flex"
            >
              <span>Search or command</span>
              <kbd className="rounded border border-linestrong bg-elevated px-1 font-sans text-[10px] font-semibold">
                Ctrl
              </kbd>
              <kbd className="rounded border border-linestrong bg-elevated px-1 font-sans text-[10px] font-semibold">
                K
              </kbd>
            </button>
            <AccountMenu />
          </div>
        </header>

        {workspaceTab === 'chat' && (
          <div
            role="tabpanel"
            id="panel-chat"
            aria-labelledby="tab-chat"
            className="mx-auto flex min-h-0 w-full max-w-4xl flex-1 flex-col px-2 sm:px-4"
          >
            <ChatContainer />
            <ChatErrorBanner />
            <ChatInput />
          </div>
        )}

        {workspaceTab === 'tasks' && (
          <>
            <DailyBriefingBar />
            <FocusTimerBanner />
            <div
              role="tabpanel"
              id="panel-tasks"
              aria-labelledby="tab-tasks"
              className="min-h-0 flex-1 overflow-y-auto p-4 md:p-6"
            >
              <KanbanBoard />
            </div>
          </>
        )}

        {workspaceTab === 'reminders' && (
          <div
            role="tabpanel"
            id="panel-reminders"
            aria-labelledby="tab-reminders"
            className="mx-auto w-full max-w-3xl min-h-0 flex-1 overflow-y-auto p-4 md:p-6"
          >
            <ReminderPanel />
          </div>
        )}

        {workspaceTab === 'notes' && (
          <div
            role="tabpanel"
            id="panel-notes"
            aria-labelledby="tab-notes"
            className="min-h-0 flex-1 overflow-y-auto p-4 md:p-6"
          >
            <div className="mx-auto w-full max-w-4xl">
              <KnowledgePanel />
              <KnowledgeBasePanel />
            </div>
          </div>
        )}

        {workspaceTab === 'memory' && (
          <div
            role="tabpanel"
            id="panel-memory"
            aria-labelledby="tab-memory"
            className="min-h-0 flex-1 overflow-y-auto p-4 md:p-6"
          >
            <div className="mx-auto w-full max-w-4xl">
              <MemoryPanel />
            </div>
          </div>
        )}
      </div>

      {/* Media mini-player (opens on PLAY_MEDIA chat actions) */}
      <MediaPlayerBar />

      {/* "Opened <site>" confirmation pill (opens on OPEN_URL actions) */}
      <ActionBanner />

      {/* Global Ctrl/Cmd+K command palette */}
      <CommandPalette />

      {/* Incoming-call reminder alerts (rings when a reminder comes due) */}
      <IncomingCallModal />
    </main>
  );
}

/**
 * Route entry: unauthenticated visitors see the public landing page;
 * authenticated users get the workspace behind AuthGate.
 */
export default function HomePage() {
  const status = useAuthStore((state) => state.status);
  const initialize = useAuthStore((state) => state.initialize);

  useEffect(() => {
    void initialize();
  }, [initialize]);

  if (status === 'unauthenticated') {
    return <LandingPage />;
  }

  return (
    <AuthGate>
      <Dashboard />
    </AuthGate>
  );
}
