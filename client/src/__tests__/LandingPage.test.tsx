/**
 * client/src/__tests__/LandingPage.test.tsx
 * -----------------------------------------
 * Public landing page tests (unauthenticated `/`):
 *   - navbar: DEEKSH AI brand, anchor links, Sign In + Get Started Free
 *   - hero headline + BYOK pill + CTA (no stale "no API keys" claims)
 *   - 4 symmetric capability cards mirroring the real system
 *     (auto-memory, hybrid RAG, BYOK/local fallback, brief + voice)
 *   - 3-step How It Works, architecture, footer links
 *   - renders under light/dark/midnight [data-theme] with .brief-surface
 */

import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';

import LandingPage from '@/components/LandingPage';

describe('LandingPage (public /)', () => {
  it('renders brand, nav anchors, and auth CTAs', () => {
    render(<LandingPage />);

    expect(screen.getAllByText('DEEKSH AI').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole('link', { name: 'Features' })).toHaveAttribute('href', '#features');
    expect(screen.getByRole('link', { name: 'How It Works' })).toHaveAttribute('href', '#how-it-works');
    expect(screen.getByRole('link', { name: 'Architecture' })).toHaveAttribute('href', '#architecture');

    const signIns = screen.getAllByRole('link', { name: 'Sign In' });
    expect(signIns.length).toBeGreaterThanOrEqual(1);
    expect(signIns[0]).toHaveAttribute('href', '/login');

    const ctas = screen.getAllByRole('link', { name: /Get Started Free/ });
    expect(ctas.length).toBeGreaterThanOrEqual(2);
    expect(ctas[0]).toHaveAttribute('href', '/register');
  });

  it('renders the hero headline and subheadline', () => {
    render(<LandingPage />);

    expect(
      screen.getByRole('heading', { name: /Your Private, Zero-Cost AI Command Center/ }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Chat that remembers, notes it can quote/i)).toBeInTheDocument();
    // BYOK is a current, first-class capability — the old stale claims go.
    expect(screen.getByText(/BYOK Gemini · Local Ollama fallback · Free to start/)).toBeInTheDocument();
    expect(screen.queryByText(/No API keys required/)).not.toBeInTheDocument();
    expect(screen.queryByText(/mistral/i)).not.toBeInTheDocument();
  });

  it('renders the four symmetric capability cards with current-system copy', () => {
    render(<LandingPage />);

    for (const title of [
      'Memory That Learns',
      'Hybrid Knowledge RAG',
      'Your Key, Local Fallback',
      'Daily Brief & Voice',
    ]) {
      expect(screen.getByText(title)).toBeInTheDocument();
    }
    expect(screen.getAllByText(/Memory Manager/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/Vector \+ BM25/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/\/learn a URL/)).toBeInTheDocument();
    expect(screen.getByText(/local Ollama fallback/)).toBeInTheDocument();
    expect(screen.getByText(/voice input/)).toBeInTheDocument();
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
          screen.getByRole('heading', { name: /Your Private, Zero-Cost AI Command Center/ }),
        ).toBeInTheDocument();
        expect(container.querySelector('.brief-surface')).not.toBeNull();
        expect(screen.getByText('Memory That Learns')).toBeInTheDocument();
      } finally {
        document.documentElement.removeAttribute('data-theme');
      }
    },
  );
});
