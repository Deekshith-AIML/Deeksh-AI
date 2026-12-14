/**
 * client/src/__tests__/LandingPage.test.tsx
 * -----------------------------------------
 * Public landing page tests (unauthenticated `/`):
 *   - navbar: DEEKSH AI brand, anchor links, Sign In + Get Started Free
 *   - hero headline + CTA
 *   - 6 feature cards, 3-step How It Works, footer links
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
    expect(screen.getByText(/local-first 768-d RAG/i)).toBeInTheDocument();
  });

  it('renders all six feature cards', () => {
    render(<LandingPage />);

    for (const title of [
      'Persistent AI Chat & Memory',
      'Local Document & Note RAG',
      'Smart Kanban & Pomodoro Focus Studio',
      'Automated Email Reminders',
      'Keyless Web Search & YouTube Player',
      'Command Palette (Ctrl+K)',
    ]) {
      expect(screen.getByText(title)).toBeInTheDocument();
    }
  });

  it('renders the 3-step How It Works strip', () => {
    render(<LandingPage />);

    expect(screen.getByText('Create Your Workspace')).toBeInTheDocument();
    expect(screen.getByText('Add Notes, Tasks & Reminders')).toBeInTheDocument();
    expect(screen.getByText('Command Everything via Chat or Ctrl+K')).toBeInTheDocument();
  });
});
