/**
 * client/src/__tests__/LandingPage.test.tsx
 * -----------------------------------------
 * Public landing page tests (unauthenticated `/`), editorial redesign:
 *   - stale status pill + PLAY_MEDIA wireframe mock fully removed
 *   - classy hero copy (headline/subtitle/CTAs) + Context Vignette
 *     (Living Memory items + grounded Contextual Reply)
 *   - navbar Sign In / Get Started hidden at top (IntersectionObserver
 *     on the hero), revealed once scrolled past the hero
 *   - 6 symmetric Bento feature cards, 3-step How It Works, architecture
 *   - renders under light/dark/midnight [data-theme] (.brief-surface)
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';

import LandingPage from '@/components/LandingPage';

type IOCallback = (entries: Array<{ isIntersecting: boolean; boundingClientRect: { top: number } }>) => void;

let ioCallback: IOCallback | null = null;

class MockIntersectionObserver {
  constructor(callback: IOCallback) {
    ioCallback = callback;
  }
  observe() {}
  unobserve() {}
  disconnect() {}
}

/** Simulate scrolling past the hero (hero no longer intersecting, above viewport). */
function scrollPastHero() {
  act(() => {
    ioCallback?.([{ isIntersecting: false, boundingClientRect: { top: -400 } }]);
  });
}

beforeEach(() => {
  ioCallback = null;
  vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute('data-theme');
});

describe('LandingPage (public /)', () => {
  it('renders brand and anchor links; nav auth actions hidden at top, revealed after hero', () => {
    const { container } = render(<LandingPage />);

    expect(screen.getAllByText('DEEKSH AI').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole('link', { name: 'Features' })).toHaveAttribute('href', '#features');
    expect(screen.getByRole('link', { name: 'How It Works' })).toHaveAttribute('href', '#how-it-works');
    expect(screen.getByRole('link', { name: 'Architecture' })).toHaveAttribute('href', '#architecture');

    // At the top: navbar actions are hidden (aria-hidden container) —
    // only hero + footer CTAs are accessible (2 each, nav excluded).
    expect(container.querySelector('header div[aria-hidden="true"].pointer-events-none')).not.toBeNull();
    expect(screen.getAllByRole('link', { name: 'Sign In' })).toHaveLength(2);
    expect(screen.getAllByRole('link', { name: /Get Started Free/ })).toHaveLength(2);

    // Scrolled past the hero: navbar actions reveal smoothly (+1 each).
    scrollPastHero();
    expect(container.querySelector('header div[aria-hidden="true"].pointer-events-none')).toBeNull();
    expect(screen.getAllByRole('link', { name: 'Sign In' })).toHaveLength(3);
    const ctas = screen.getAllByRole('link', { name: /Get Started Free/ });
    expect(ctas.length).toBe(3);
    expect(ctas[0]).toHaveAttribute('href', '/register');
  });

  it('renders the classy hero copy and CTAs, with stale pill/mock removed', () => {
    render(<LandingPage />);

    expect(
      screen.getByRole('heading', { name: /A Personal Assistant That Never Loses Your Context\./ }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/remembers your conversations, documents, and commitments across every session/),
    ).toBeInTheDocument();
    expect(screen.getByText(/connecting what you said last week with what matters today/)).toBeInTheDocument();

    // Removed entirely: the old status pill (both generations) + wireframe mock.
    expect(screen.queryByText(/Local • \$0 Cost • No API keys required/)).not.toBeInTheDocument();
    expect(screen.queryByText(/BYOK Gemini · Local Ollama fallback · Free to start/)).not.toBeInTheDocument();
    expect(screen.queryByText(/PLAY_MEDIA/)).not.toBeInTheDocument();
    expect(screen.queryByText(/mistral/i)).not.toBeInTheDocument();
  });

  it('renders the Context Retention vignette (Living Memory → Contextual Reply)', () => {
    render(<LandingPage />);

    expect(screen.getByText('Living Memory')).toBeInTheDocument();
    expect(screen.getByText('GATE 2027 revision plan')).toBeInTheDocument();
    expect(screen.getByText('Resume & project notes indexed')).toBeInTheDocument();
    expect(screen.getByText('Concise morning brief at 8 AM')).toBeInTheDocument();
    expect(screen.getByText('Deadline')).toBeInTheDocument();
    expect(screen.getByText('Document')).toBeInTheDocument();
    expect(screen.getByText('Preference')).toBeInTheDocument();

    expect(screen.getByText('Contextual Reply')).toBeInTheDocument();
    expect(screen.getByText('What should I focus on before Friday?')).toBeInTheDocument();
    // Grounded response references the remembered GATE plan + 8 AM brief.
    expect(screen.getAllByText(/GATE 2027 revision plan/).length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText(/8 AM/).length).toBeGreaterThanOrEqual(2);
  });

  it('renders all six Bento feature cards with current-system copy', () => {
    render(<LandingPage />);

    for (const title of [
      'Continuous Memory',
      'Hybrid RAG Retrieval',
      'Proactive Daily Brief',
      'Bring Your Own Key',
      'Tasks & Scheduled Reminders',
      'Voice & Multi-Turn Reasoning',
    ]) {
      expect(screen.getByText(title)).toBeInTheDocument();
    }
    expect(screen.getByText(/updates outdated context/)).toBeInTheDocument();
    expect(screen.getAllByText(/Vector \+ BM25|vector \+ BM25/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/moment you open a new thread/)).toBeInTheDocument();
    expect(screen.getByText(/directly in your browser/)).toBeInTheDocument();
    expect(screen.getByText(/multi-step follow-up/)).toBeInTheDocument();
  });

  it('renders the 3-step How It Works strip', () => {
    render(<LandingPage />);

    expect(screen.getByText('Create Your Workspace')).toBeInTheDocument();
    expect(screen.getByText('Import & Remember')).toBeInTheDocument();
    expect(screen.getByText("Start With Today's Brief")).toBeInTheDocument();
  });

  it.each(['light', 'dark', 'midnight'])(
    'renders cohesively under the %s theme (.brief-surface present)',
    (theme) => {
      document.documentElement.setAttribute('data-theme', theme);
      try {
        const { container } = render(<LandingPage />);
        expect(
          screen.getByRole('heading', { name: /Never Loses Your Context/ }),
        ).toBeInTheDocument();
        expect(container.querySelector('.brief-surface')).not.toBeNull();
        expect(screen.getByText('Continuous Memory')).toBeInTheDocument();
        expect(screen.getByText('Living Memory')).toBeInTheDocument();
      } finally {
        document.documentElement.removeAttribute('data-theme');
      }
    },
  );
});
