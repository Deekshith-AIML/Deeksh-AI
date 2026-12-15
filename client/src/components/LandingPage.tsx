/**
 * src/components/LandingPage.tsx
 * ------------------------------
 * Public product landing page for unauthenticated visitors at `/`.
 * Static, token-styled ([data-theme] palette), zero data fetching:
 * editorial hero (classy headline + CTAs + realistic Context Retention
 * vignette on .brief-surface), a symmetric 6-card Bento grid mirroring
 * the real system, a 3-step "How It Works" strip, architecture, footer.
 * The navbar's Sign In / Get Started actions stay hidden while the hero
 * is in view (IntersectionObserver) and reveal once scrolled past it.
 *
 * Authenticated users never see this — page.tsx renders the workspace
 * for them instead.
 */

'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  BookOpen,
  Brain,
  Check,
  KeyRound,
  ListTodo,
  Mic,
  Sparkles,
  Sun,
} from 'lucide-react';
import LogoMark from '@/components/LogoMark';
import ThemeSwitcher from '@/components/ThemeSwitcher';

const FEATURES: Array<{ Icon: typeof Brain; title: string; description: string }> = [
  {
    Icon: Brain,
    title: 'Continuous Memory',
    description:
      'Automatically extracts facts, preferences, and deadlines from natural dialogue — and updates outdated context when things change.',
  },
  {
    Icon: BookOpen,
    title: 'Hybrid RAG Retrieval',
    description:
      'Upload PDFs, Markdown, CSVs, web URLs, or YouTube links, then query them with combined semantic vector + BM25 keyword precision.',
  },
  {
    Icon: Sun,
    title: 'Proactive Daily Brief',
    description:
      'Surfaces due tasks, upcoming deadlines, and contextual memory nudges the moment you open a new thread.',
  },
  {
    Icon: KeyRound,
    title: 'Bring Your Own Key',
    description:
      'Connect your own Gemini API key encrypted in your browser, with automatic local Ollama model fallback.',
  },
  {
    Icon: ListTodo,
    title: 'Tasks & Scheduled Reminders',
    description:
      'Turn natural requests into prioritized tasks and automated reminders, managed from one calm board.',
  },
  {
    Icon: Mic,
    title: 'Two-Way Voice & Multi-Turn Reasoning',
    description:
      'Speak hands-free with auto-send, listen to spoken replies aloud, and ask multi-step follow-ups grounded in your history.',
  },
];

const STEPS: Array<{ title: string; description: string }> = [
  {
    title: 'Create Your Workspace',
    description: 'Sign up free and land in your command center — chat, tasks, notes, and memory in one place.',
  },
  {
    title: 'Import & Remember',
    description:
      'Upload files with 📎, paste any webpage or YouTube link in chat, or just talk — durable facts are extracted automatically.',
  },
  {
    title: "Start With Today's Brief",
    description:
      'Your Bento brief surfaces due tasks and memory nudges — tap a chip, type, or speak hands-free with 🎤.',
  },
];

const ARCHITECTURE: Array<{ title: string; description: string }> = [
  {
    title: 'Next.js + React Client',
    description:
      'Workspace UI: two-way voice chat (🎤 / 🔊), Kanban tasks, Bento Today’s Brief, Memory Manager, and knowledge import.',
  },
  {
    title: 'Express API + Worker',
    description:
      'Tool-calling chat, auto-URL/YouTube ingestion, slash fast paths (/learn, /ask, /todo, /digest), and supervised reminder schedulers.',
  },
  {
    title: 'SQLite / PostgreSQL + pgvector',
    description:
      'Threads, tasks, memories, and knowledge — hybrid Vector + BM25 retrieval with per-user isolation on every table.',
  },
  {
    title: 'Gemini BYOK + Local Ollama',
    description:
      'Your free Gemini key stays encrypted with AES-256; without one, local Ollama serves chat + embeddings offline.',
  },
];

/** Example items shown in the showcase's Living Memory pane. */
const SHOWCASE_ITEMS: Array<{ icon: string; text: string }> = [
  { icon: '📌', text: 'GATE 2027 revision plan — Daily 8 PM' },
  { icon: '📌', text: 'Project Review — Jan 4' },
  { icon: '📄', text: 'Resume_2027.pdf (14 chunks indexed)' },
  { icon: '🎥', text: 'RAG Architecture Lecture (YouTube indexed)' },
];

/**
 * Framed macOS-style app-window showcase: what DEEKSH AI remembers (left
 * pane) and a grounded contextual reply referencing those exact memories
 * (right pane, with citation pills + a created-task confirmation card).
 * Static illustrative content, token-styled like the product.
 */
function AppWindowShowcase() {
  return (
    <div className="overflow-hidden rounded-2xl border border-line bg-surface text-left shadow-elevated">
      {/* Window chrome */}
      <div className="flex items-center gap-1.5 border-b border-line px-4 py-2.5">
        <span className="h-2.5 w-2.5 rounded-full bg-rose-400" aria-hidden="true" />
        <span className="h-2.5 w-2.5 rounded-full bg-amber-400" aria-hidden="true" />
        <span className="h-2.5 w-2.5 rounded-full bg-emerald-400" aria-hidden="true" />
        <span className="ml-auto inline-flex items-center gap-1.5 rounded-full border border-line bg-elevated px-2.5 py-0.5 text-[11px] font-medium text-ink2">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
          Hybrid Memory Active · Gemini + Ollama
        </span>
      </div>

      <div className="grid md:grid-cols-2">
        {/* Left — Living Memory & Knowledge */}
        <div className="border-b border-line p-5 md:border-b-0 md:border-r">
          <h3 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.18em] text-muted">
            <Brain className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            Living Memory &amp; Knowledge
          </h3>
          <ul className="mt-3.5 space-y-2.5">
            {SHOWCASE_ITEMS.map((item) => (
              <li key={item.text} className="flex items-start gap-2 text-sm leading-snug text-ink">
                <span aria-hidden="true">{item.icon}</span>
                <span>{item.text}</span>
              </li>
            ))}
          </ul>
        </div>

        {/* Right — Contextual Reply */}
        <div className="p-5">
          <h3 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.18em] text-muted">
            <Sparkles className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            Contextual Reply
          </h3>
          <div className="ml-auto mt-3.5 w-fit max-w-[85%] rounded-2xl rounded-br-md bg-accentsoft px-3 py-2 text-sm text-ink">
            What should I focus on before Friday?
          </div>
          <div className="mt-2.5 rounded-2xl rounded-bl-md border border-line bg-elevated px-3.5 py-3 text-sm leading-relaxed text-ink shadow-card">
            Start with your weakest GATE topic from the 8 PM revision block
            <span className="mx-1 inline-flex items-center rounded-full bg-accentsoft px-2 py-0.5 align-middle text-[10px] font-medium text-accent ring-1 ring-line">
              [Memory: GATE 2027]
            </span>
            — your resume projects
            <span className="mx-1 inline-flex items-center rounded-full bg-accentsoft px-2 py-0.5 align-middle text-[10px] font-medium text-accent ring-1 ring-line">
              [Resume_2027.pdf]
            </span>
            anchor the Jan 4 review. I&apos;ve queued the revision block first.
            <div className="mt-2.5 flex items-center gap-1.5 rounded-lg border border-line bg-accentsoft/60 px-2.5 py-1.5 text-xs font-medium text-ink">
              <Check className="h-3.5 w-3.5 shrink-0 text-emerald-500" aria-hidden="true" />
              Created task: Finalize Jan 4 Project PPT
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function LandingPage() {
  const heroRef = useRef<HTMLElement>(null);
  // Navbar auth actions stay hidden while the hero (with its own CTAs) is
  // in view, then reveal smoothly once the user scrolls past it.
  const [showNavActions, setShowNavActions] = useState(false);

  useEffect(() => {
    const hero = heroRef.current;
    if (!hero) return;
    if (typeof IntersectionObserver === 'undefined') {
      const onScroll = () =>
        setShowNavActions(window.scrollY > hero.offsetTop + hero.offsetHeight - 120);
      onScroll();
      window.addEventListener('scroll', onScroll, { passive: true });
      return () => window.removeEventListener('scroll', onScroll);
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        setShowNavActions(!entry.isIntersecting && entry.boundingClientRect.top < 0);
      },
      { threshold: 0 },
    );
    observer.observe(hero);
    return () => observer.disconnect();
  }, []);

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
            <div
              aria-hidden={!showNavActions}
              className={`flex items-center gap-2 transition-all duration-300 ${
                showNavActions
                  ? 'pointer-events-auto translate-y-0 opacity-100'
                  : 'pointer-events-none -translate-y-1 opacity-0'
              }`}
            >
              <Link
                href="/login"
                tabIndex={showNavActions ? undefined : -1}
                className="rounded-lg px-3 py-1.5 text-sm font-medium text-ink2 hover:bg-subtle hover:text-ink"
              >
                Sign In
              </Link>
              <Link
                href="/register"
                tabIndex={showNavActions ? undefined : -1}
                className="inline-flex items-center gap-1 rounded-lg bg-accent px-3 py-1.5 text-sm font-semibold text-white shadow-glow hover:opacity-90"
              >
                Get Started Free
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            </div>
          </div>
        </div>
      </header>

      <main>
        {/* ------------------------------------------------------------ Hero */}
        <section
          ref={heroRef}
          className="relative mx-auto max-w-6xl overflow-hidden px-4 pb-16 pt-16 text-center sm:px-6 sm:pt-24"
        >
          {/* Dot-matrix grid + soft accent glow backdrop */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 opacity-60 [mask-image:radial-gradient(ellipse_65%_55%_at_50%_0%,black,transparent)]"
            style={{
              backgroundImage:
                'radial-gradient(circle, var(--border-strong) 1px, transparent 1px)',
              backgroundSize: '22px 22px',
            }}
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -top-40 left-1/2 h-96 w-[44rem] -translate-x-1/2 rounded-full opacity-70 blur-3xl"
            style={{
              background:
                'radial-gradient(closest-side, var(--accent-glow), transparent)',
            }}
          />
          <div className="relative">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-elevated/80 px-3 py-1 text-[11px] font-semibold tracking-[0.18em] text-muted backdrop-blur">
            <Sparkles className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            LOCAL-FIRST AI ASSISTANT · HYBRID RAG &amp; AUTO-MEMORY
          </span>
          <h1 className="mx-auto mt-6 max-w-3xl text-balance text-4xl font-bold leading-[1.08] tracking-tight sm:text-5xl">
            A Personal Assistant That Never Loses Your Context.
          </h1>
          <p className="mx-auto mt-5 max-w-2xl text-balance text-base leading-relaxed text-ink2">
            DEEKSH AI remembers your conversations, documents, and commitments across
            every session — connecting what you said last week with what matters today.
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
          <div className="mx-auto mt-12 max-w-4xl">
            <AppWindowShowcase />
          </div>
          </div>
        </section>

        {/* -------------------------------------------------------- Features */}
        <section id="features" className="border-t border-line bg-surface/50">
          <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6">
            <p className="text-center text-[11px] font-semibold uppercase tracking-[0.22em] text-accent">
              Capabilities
            </p>
            <h2 className="mx-auto mt-2 max-w-2xl text-balance text-center text-2xl font-bold tracking-tight">
              Memory, knowledge, your own key, and a proactive brief — one assistant.
            </h2>
            <div className="mt-10 grid grid-cols-1 items-stretch gap-4 md:grid-cols-2 lg:grid-cols-3">
              {FEATURES.map(({ Icon, title, description }) => (
                <article
                  key={title}
                  className="flex h-full flex-col rounded-2xl border border-line bg-elevated p-6 shadow-card transition-all hover:-translate-y-0.5 hover:border-linestrong hover:shadow-elevated"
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
          <p className="text-center text-[11px] font-semibold uppercase tracking-[0.22em] text-accent">
            How It Works
          </p>
          <h2 className="mt-2 text-center text-2xl font-bold tracking-tight">How It Works</h2>
          <div className="mt-10 grid items-stretch gap-4 md:grid-cols-3">
            {STEPS.map((step, i) => (
              <article
                key={step.title}
                className="h-full rounded-2xl border border-line bg-elevated p-6 shadow-card"
              >
                <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-accentsoft font-mono text-sm font-bold text-accent ring-1 ring-line tabular-nums">
                  {String(i + 1).padStart(2, '0')}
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
            <p className="text-center text-[11px] font-semibold uppercase tracking-[0.22em] text-accent">
              Architecture
            </p>
            <h2 className="mx-auto mt-2 max-w-2xl text-balance text-center text-2xl font-bold tracking-tight">
              Local-first and private by design — your data stays under your control.
            </h2>
            <div aria-hidden="true" className="mx-auto mt-10 hidden h-px max-w-4xl bg-line md:block" />
            <div className="mt-4 grid items-stretch gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {ARCHITECTURE.map((item) => (
                <article key={item.title} className="h-full rounded-2xl border border-line bg-elevated p-6 shadow-card">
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
          <span className="text-xs text-muted">BYOK Gemini · Local fallback · Private by design</span>
          <nav className="ml-auto flex items-center gap-4 text-sm font-medium text-ink2" aria-label="Footer">
            <Link href="/login" className="hover:text-ink">Sign In</Link>
            <Link href="/register" className="hover:text-ink">Get Started</Link>
            <a href="#architecture" className="hover:text-ink">Architecture</a>
          </nav>
        </div>
      </footer>
    </div>
  );
}

export default LandingPage;
