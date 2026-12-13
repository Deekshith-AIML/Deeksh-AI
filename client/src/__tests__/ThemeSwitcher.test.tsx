/**
 * client/src/__tests__/ThemeSwitcher.test.tsx
 * -------------------------------------------
 * Theme switching tests (executive frontend pass):
 *   - Light / Dark / Midnight segmented control renders with pressed state
 *   - selecting a theme updates `data-theme` on <html> and persists to
 *     localStorage under `deeksh_theme`
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

import ThemeSwitcher from '@/components/ThemeSwitcher';
import { useThemeStore } from '@/store/useThemeStore';

beforeEach(() => {
  window.localStorage.removeItem('deeksh_theme');
  useThemeStore.getState().setTheme('light');
});

describe('ThemeSwitcher', () => {
  it('renders Light / Dark / Midnight with the active theme pressed', () => {
    render(<ThemeSwitcher />);

    expect(screen.getByRole('button', { name: 'Light theme' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Dark theme' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: 'Midnight theme' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('switching to Dark updates data-theme and persists to localStorage', () => {
    render(<ThemeSwitcher />);

    fireEvent.click(screen.getByRole('button', { name: 'Dark theme' }));

    expect(useThemeStore.getState().theme).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(window.localStorage.getItem('deeksh_theme')).toBe('dark');
    expect(screen.getByRole('button', { name: 'Dark theme' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('switching to Midnight applies the midnight theme', () => {
    render(<ThemeSwitcher />);

    fireEvent.click(screen.getByRole('button', { name: 'Midnight theme' }));

    expect(useThemeStore.getState().theme).toBe('midnight');
    expect(document.documentElement.dataset.theme).toBe('midnight');
    expect(window.localStorage.getItem('deeksh_theme')).toBe('midnight');
  });

  it('switching back to Light restores the light theme', () => {
    render(<ThemeSwitcher />);
    fireEvent.click(screen.getByRole('button', { name: 'Midnight theme' }));
    fireEvent.click(screen.getByRole('button', { name: 'Light theme' }));

    expect(document.documentElement.dataset.theme).toBe('light');
    expect(window.localStorage.getItem('deeksh_theme')).toBe('light');
  });
});
