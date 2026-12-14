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
      'Upload PDFs, Markdown, CSVs, or web URLs, then query them with combined semantic vector + BM25 keyword precision.',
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
      'Connect your own Gemini API key directly in your browser, with automatic local model fallback.',
  },
  {
    Icon: ListTodo,
    title: 'Tasks & Scheduled Reminders',
    description:
      'Turn natural requests into prioritized tasks and automated email reminders, managed from one calm board.',
  },
  {
    Icon: Mic,
    title: 'Voice & Multi-Turn Reasoning',
    description:
      'Speak hands-free, or ask multi-step follow-up questions grounded in your personal history.',
  },
];

const STEPS: Array<{ title: string; description: string }> = [
  {
    title: 'Create Your Workspace',
    description: 'Sign up free and land in your command center — chat, tasks, notes, and memory in one place.',
  },
  {
    title: 'Import & Remember',
    description: 'Upload files with 📎, /learn a web page, or just talk — durable facts are extracted automatically.',
  },
  {
    title: "Start With Today's Brief",
    description: 'Your Bento brief surfaces due tasks and memory nudges — tap a chip, type, or speak with 🎤.',
  },
];

const ARCHITECTURE: Array<{ title: string; description: string }> = [
  {
    title: 'Next.js + React Client',
    description: 'Workspace UI: chat with voice 🎤, Kanban, Today’s Brief, Memory Manager, and knowledge import.',
  },
  {
    title: 'Express API + Worker',
    description: 'Tool-calling chat, slash fast paths (/learn, /ask, /todo), and supervised schedulers with heartbeats.',
  },
  {
    title: 'PostgreSQL + pgvector',
    description: 'Threads, tasks, memories, and knowledge — hybrid Vector + BM25 retrieval, RLS on every table.',
  },
  {
    title: 'Gemini BYOK + Local Ollama',
    description: 'Your free Gemini key never leaves the browser; without one, local Ollama serves chat + embeddings.',
  },
];

/** Example memories shown in the vignette's Living Memory panel. */
const VIGNETTE_MEMORIES: Array<{ category: string; text: string }> = [
  { category: 'Deadline', text: 'GATE 2027 revision plan' },
  { category: 'Document', text: 'Resume & project notes indexed' },
  { category: 'Preference', text: 'Concise morning brief at 8 AM' },
];

/**
 * Realistic Context Retention preview: what DEEKSH AI remembers (left)
 * and how it answers a follow-up grounded in exactly that context
 * (right). Static illustrative content, token-styled like the product.
 */
function ContextVignette() {
  return (
    <div className="brief-surface rounded-2xl p-5 text-left shadow-elevated sm:p-6">
      <div className="grid gap-4 md:grid-cols-2">
        {/* Left — Living Memory */}
        <div className="rounded-xl border border-line bg-elevated/70 p-4">
          <h3 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted">
            <Brain className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            Living Memory
          </h3>
          <ul className="mt-3 space-y-2.5">
            {VIGNETTE_MEMORIES.map((item) => (
              <li key={item.text} className="flex items-start gap-2">
                <span className="mt-0.5 inline-flex shrink-0 items-center rounded-full bg-accentsoft px-2 py-0.5 text-[10px] font-medium capitalize text-accent ring-1 ring-line">
                  {item.category}
                </span>
                <span className="text-sm leading-snug text-ink">{item.text}</span>
              </li>
            ))}
          </ul>
        </div>

        {/* Right — Contextual Reply */}
        <div className="rounded-xl border border-line bg-elevated/70 p-4">
          <h3 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted">
            <Sparkles className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            Contextual Reply
          </h3>
          <div className="ml-auto mt-3 w-fit max-w-[85%] rounded-2xl rounded-br-md bg-accentsoft px-3 py-2 text-sm text-ink">
            What should I focus on before Friday?
          </div>
          <div className="mt-2.5 w-fit max-w-[92%] rounded-2xl rounded-bl-md border border-line bg-surface px-3 py-2 text-sm leading-relaxed text-ink shadow-card">
            Based on your GATE 2027 revision plan and your indexed resume notes,
            start with the weakest topic from last week&apos;s plan — your 8 AM
            brief already has today&apos;s due tasks queued, and I can turn the
            revision block into a task.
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
          className="mx-auto max-w-6xl px-4 pb-16 pt-16 text-center sm:px-6 sm:pt-24"
        >
          <h1 className="mx-auto max-w-3xl text-balance text-4xl font-bold leading-[1.08] tracking-tight sm:text-5xl">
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
            <ContextVignette />
          </div>
        </section>

        {/* -------------------------------------------------------- Features */}
        <section id="features" className="border-t border-line bg-surface/50">
          <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6">
            <h2 className="text-center text-2xl font-bold tracking-tight">Everything in one workspace</h2>
            <p className="mx-auto mt-2 max-w-xl text-center text-sm text-ink2">
              Memory, knowledge, your own key, and a proactive brief — one assistant.
            </p>
            <div className="mt-10 grid grid-cols-1 items-stretch gap-4 md:grid-cols-2 lg:grid-cols-3">
              {FEATURES.map(({ Icon, title, description }) => (
                <article
                  key={title}
                  className="flex h-full flex-col rounded-2xl border border-line bg-elevated p-6 shadow-card transition-all hover:-translate-y-0.5 hover:shadow-elevated"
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
          <div className="mt-10 grid items-stretch gap-4 md:grid-cols-3">
            {STEPS.map((step, i) => (
              <article
                key={step.title}
                className="h-full rounded-2xl border border-line bg-elevated p-6 shadow-card"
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
            <div className="mt-10 grid items-stretch gap-4 sm:grid-cols-2 lg:grid-cols-4">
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
            <Link href="/register" className="hover:text-ink">Get Started Free</Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}

export default LandingPage;
