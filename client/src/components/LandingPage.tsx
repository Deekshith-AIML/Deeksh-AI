/**
 * src/components/LandingPage.tsx
 * ------------------------------
 * Public product landing page for unauthenticated visitors at `/`.
 * Static, token-styled, zero data fetching: navbar (DEEKSH AI monogram,
 * anchor links, theme switcher, Sign In / Get Started), hero with a
 * decorative workspace preview, a 6-card features grid, a 3-step
 * "How It Works" strip, an architecture section, and a footer.
 *
 * Authenticated users never see this — page.tsx renders the workspace
 * for them instead.
 */

'use client';

import Link from 'next/link';
import {
  ArrowRight,
  BookOpen,
  Brain,
  Command,
  Globe,
  ListTodo,
  Mail,
  Play,
  Sparkles,
} from 'lucide-react';
import LogoMark from '@/components/LogoMark';
import ThemeSwitcher from '@/components/ThemeSwitcher';

const FEATURES: Array<{ Icon: typeof Brain; title: string; description: string }> = [
  {
    Icon: Brain,
    title: 'Persistent AI Chat & Memory',
    description:
      'Rolling thread context and long-term memory recall, so the assistant remembers across reloads and long sessions.',
  },
  {
    Icon: BookOpen,
    title: 'Local Document & Note RAG',
    description:
      'Save notes with /note and ask with /ask — grounded [N#] answers from your own knowledge base, embedded locally at 768-d.',
  },
  {
    Icon: ListTodo,
    title: 'Smart Kanban & Pomodoro Focus Studio',
    description:
      'A reactive board synced with chat, daily briefings, and a 25-minute focus timer tied directly to task cards.',
  },
  {
    Icon: Mail,
    title: 'Automated Email Reminders',
    description:
      'Chat-native reminders delivered by email with retries, rescheduling, and one-click cleanup.',
  },
  {
    Icon: Globe,
    title: 'Keyless Web Search & YouTube Player',
    description:
      'Live web answers with [S#] citations and an embedded mini-player — no API keys, no cost.',
  },
  {
    Icon: Command,
    title: 'Command Palette (Ctrl+K)',
    description:
      'Jump to any task, thread, or quick action from your keyboard in milliseconds.',
  },
];

const STEPS: Array<{ title: string; description: string }> = [
  {
    title: 'Create Your Workspace',
    description: 'Sign up in seconds and land in your private command center — no credit card, no cloud bill.',
  },
  {
    title: 'Add Notes, Tasks & Reminders',
    description: 'Drop in tasks, notes, and text files. Everything stays local-first on your own Postgres + pgvector stack.',
  },
  {
    title: 'Command Everything via Chat or Ctrl+K',
    description: 'Ask questions, play music, search the web, or open the palette — the assistant orchestrates it all.',
  },
];

const ARCHITECTURE: Array<{ title: string; description: string }> = [
  {
    title: 'Next.js + React Client',
    description: 'Executive workspace UI: chat, Kanban, knowledge drawer, command palette, and focus studio.',
  },
  {
    title: 'Express API + Supervised Worker',
    description: 'Tool-calling chat, slash-command fast paths, reminder/extraction schedulers with heartbeats.',
  },
  {
    title: 'PostgreSQL + pgvector',
    description: 'Threads, tasks, memories, documents, and notes — Row Level Security on every user table.',
  },
  {
    title: 'Local Ollama AI',
    description: '768-d embeddings and chat via mistral/embeddinggemma on your machine. $0 per token.',
  },
];

/** Decorative workspace preview (pure CSS mock — no data, aria-hidden). */
function WorkspacePreview() {
  return (
    <div
      aria-hidden="true"
      className="overflow-hidden rounded-2xl border border-line bg-elevated text-left shadow-elevated"
    >
      <div className="flex items-center gap-1.5 border-b border-line px-4 py-2.5">
        <span className="h-2.5 w-2.5 rounded-full bg-rose-400" />
        <span className="h-2.5 w-2.5 rounded-full bg-amber-400" />
        <span className="h-2.5 w-2.5 rounded-full bg-emerald-400" />
        <span className="ml-3 text-[11px] font-medium text-muted">DEEKSH AI — Workspace</span>
      </div>
      <div className="grid grid-cols-[110px_1fr] gap-0">
        <div className="space-y-2 border-r border-line bg-surface p-3">
          <div className="h-2 w-16 rounded bg-accentsoft" />
          <div className="h-2 w-20 rounded bg-subtle" />
          <div className="h-2 w-14 rounded bg-subtle" />
          <div className="h-2 w-18 rounded bg-subtle" />
          <div className="mt-3 h-px bg-line" />
          <div className="h-2 w-16 rounded bg-subtle" />
          <div className="h-2 w-12 rounded bg-subtle" />
        </div>
        <div className="space-y-3 p-4">
          <div className="ml-auto w-3/4 rounded-2xl rounded-br-md bg-accentsoft p-2.5">
            <div className="h-2 w-3/4 rounded bg-accent/40" />
            <div className="mt-1.5 h-2 w-1/2 rounded bg-accent/40" />
          </div>
          <div className="w-4/5 rounded-2xl rounded-bl-md border border-line bg-surface p-2.5">
            <div className="h-2 w-2/3 rounded bg-subtle" />
            <div className="mt-1.5 h-2 w-1/2 rounded bg-subtle" />
            <div className="mt-2 inline-flex items-center gap-1 rounded-full bg-accent px-2 py-0.5 text-[9px] font-semibold text-white">
              <Play className="h-2.5 w-2.5" /> PLAY_MEDIA
            </div>
          </div>
          <div className="grid grid-cols-3 gap-2 pt-1">
            <div className="rounded-lg border border-line bg-surface p-2">
              <div className="mb-1.5 h-1.5 w-8 rounded bg-rose-400" />
              <div className="h-6 rounded bg-subtle" />
            </div>
            <div className="rounded-lg border border-line bg-surface p-2">
              <div className="mb-1.5 h-1.5 w-8 rounded bg-amber-400" />
              <div className="h-6 rounded bg-subtle" />
            </div>
            <div className="rounded-lg border border-line bg-surface p-2">
              <div className="mb-1.5 h-1.5 w-8 rounded bg-emerald-400" />
              <div className="h-6 rounded bg-subtle" />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function LandingPage() {
  return (
    <div className="min-h-dvh bg-canvas text-ink">
      {/* ---------------------------------------------------------- Navbar */}
      <header className="sticky top-0 z-40 border-b border-line bg-surface/80 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center gap-3 px-4 py-3 sm:px-6">
          <Link href="/" className="flex items-center gap-2.5">
            <LogoMark className="h-8 w-8" />
            <span className="text-sm font-semibold tracking-tight">DEEKSH AI</span>
          </Link>
          <nav className="ml-6 hidden items-center gap-5 text-sm font-medium text-ink2 md:flex" aria-label="Landing">
            <a href="#features" className="hover:text-ink">Features</a>
            <a href="#how-it-works" className="hover:text-ink">How It Works</a>
            <a href="#architecture" className="hover:text-ink">Architecture</a>
          </nav>
          <div className="ml-auto flex items-center gap-2">
            <ThemeSwitcher />
            <Link
              href="/login"
              className="rounded-lg px-3 py-1.5 text-sm font-medium text-ink2 hover:bg-subtle hover:text-ink"
            >
              Sign In
            </Link>
            <Link
              href="/register"
              className="inline-flex items-center gap-1 rounded-lg bg-accent px-3 py-1.5 text-sm font-semibold text-white shadow-glow hover:opacity-90"
            >
              Get Started Free
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </div>
        </div>
      </header>

      <main>
        {/* ------------------------------------------------------------ Hero */}
        <section className="mx-auto max-w-6xl px-4 pb-16 pt-16 text-center sm:px-6 sm:pt-24">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-elevated px-3 py-1 text-xs font-medium text-ink2">
            <Sparkles className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            Local • $0 Cost • No API keys required
          </span>
          <h1 className="mx-auto mt-6 max-w-3xl text-4xl font-bold leading-tight tracking-tight sm:text-5xl">
            Your Private, Zero-Cost AI Command Center
          </h1>
          <p className="mx-auto mt-4 max-w-2xl text-base leading-relaxed text-ink2">
            DEEKSH AI turns your notes, tasks, and documents into a living workspace:
            local-first 768-d RAG, smart task orchestration, and automated email
            reminders — all running on your own machine.
          </p>
          <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
            <Link
              href="/register"
              className="inline-flex items-center gap-2 rounded-xl bg-accent px-5 py-3 text-sm font-semibold text-white shadow-glow hover:opacity-90"
            >
              Get Started Free
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
            <Link
              href="/login"
              className="rounded-xl border border-line bg-elevated px-5 py-3 text-sm font-semibold text-ink2 hover:bg-subtle hover:text-ink"
            >
              Sign In
            </Link>
          </div>
          <div className="mx-auto mt-12 max-w-3xl">
            <WorkspacePreview />
          </div>
        </section>

        {/* -------------------------------------------------------- Features */}
        <section id="features" className="border-t border-line bg-surface/50">
          <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6">
            <h2 className="text-center text-2xl font-bold tracking-tight">Everything in one workspace</h2>
            <p className="mx-auto mt-2 max-w-xl text-center text-sm text-ink2">
              Chat, tasks, notes, reminders, memory, and media — orchestrated by one assistant.
            </p>
            <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {FEATURES.map(({ Icon, title, description }) => (
                <article
                  key={title}
                  className="rounded-2xl border border-line bg-elevated p-5 shadow-card transition-all hover:-translate-y-0.5 hover:shadow-elevated"
                >
                  <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-accentsoft text-accent">
                    <Icon className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <h3 className="mt-3 text-sm font-semibold">{title}</h3>
                  <p className="mt-1 text-sm leading-relaxed text-ink2">{description}</p>
                </article>
              ))}
            </div>
          </div>
        </section>

        {/* ---------------------------------------------------- How It Works */}
        <section id="how-it-works" className="mx-auto max-w-6xl px-4 py-16 sm:px-6">
          <h2 className="text-center text-2xl font-bold tracking-tight">How It Works</h2>
          <div className="mt-10 grid gap-4 md:grid-cols-3">
            {STEPS.map((step, i) => (
              <article
                key={step.title}
                className="rounded-2xl border border-line bg-elevated p-5 shadow-card"
              >
                <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-accent font-mono text-sm font-bold text-white shadow-glow tabular-nums">
                  {i + 1}
                </span>
                <h3 className="mt-3 text-sm font-semibold">{step.title}</h3>
                <p className="mt-1 text-sm leading-relaxed text-ink2">{step.description}</p>
              </article>
            ))}
          </div>
        </section>

        {/* ---------------------------------------------------- Architecture */}
        <section id="architecture" className="border-t border-line bg-surface/50">
          <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6">
            <h2 className="text-center text-2xl font-bold tracking-tight">Architecture</h2>
            <p className="mx-auto mt-2 max-w-xl text-center text-sm text-ink2">
              Local-first and private by design — your data never leaves your machine.
            </p>
            <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {ARCHITECTURE.map((item) => (
                <article key={item.title} className="rounded-2xl border border-line bg-elevated p-5 shadow-card">
                  <h3 className="text-sm font-semibold">{item.title}</h3>
                  <p className="mt-1 text-sm leading-relaxed text-ink2">{item.description}</p>
                </article>
              ))}
            </div>
          </div>
        </section>
      </main>

      {/* ------------------------------------------------------------ Footer */}
      <footer className="border-t border-line">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-3 px-4 py-6 sm:px-6">
          <span className="flex items-center gap-2">
            <LogoMark className="h-6 w-6" />
            <span className="text-sm font-semibold">DEEKSH AI</span>
          </span>
          <span className="text-xs text-muted">Local • $0 Cost</span>
          <nav className="ml-auto flex items-center gap-4 text-sm font-medium text-ink2" aria-label="Footer">
            <Link href="/login" className="hover:text-ink">Sign In</Link>
            <Link href="/register" className="hover:text-ink">Get Started Free</Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}

export default LandingPage;
