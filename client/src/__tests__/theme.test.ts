/**
 * client/src/__tests__/theme.test.ts
 * ----------------------------------
 * Theme-system coverage: the editorial palette lives in CSS variables
 * switched by [data-theme] on <html> (light/dark/midnight). These tests
 * pin the token values so the blue+grey palette cannot silently creep
 * back, and assert the spec alias variables exist for every theme.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const css = readFileSync(join(process.cwd(), 'src/app/globals.css'), 'utf8');

function themeBlock(theme: string): string {
  const marker = `[data-theme='${theme}']`;
  const start = css.indexOf(marker);
  if (start === -1) throw new Error(`theme block not found: ${theme}`);
  const next = css.indexOf('[data-theme=', start + marker.length);
  return next === -1 ? css.slice(start) : css.slice(start, next);
}

describe('theme tokens (globals.css)', () => {
  it('light is warm alabaster/stone with terracotta accent', () => {
    const light = themeBlock('light');
    expect(light).toContain('--bg-canvas: #f8f6f1');
    expect(light).toContain('--bg-surface: #f1ede4');
    expect(light).toContain('--bg-elevated: #fdfbf7');
    expect(light).toContain('--border-subtle: #e2ddd2');
    expect(light).toContain('--text-primary: #1c1917');
    expect(light).toContain('--accent-primary: #b45309');
  });

  it('dark is true-black obsidian with champagne-bronze accent', () => {
    const dark = themeBlock('dark');
    expect(dark).toContain('--bg-canvas: #050505');
    expect(dark).toContain('--bg-surface: #0f0f12');
    expect(dark).toContain('--bg-elevated: #16161a');
    expect(dark).toContain('rgba(255, 255, 255, 0.08)');
    expect(dark).toContain('--text-primary: #f5f5f7');
    expect(dark).toContain('--text-muted: #8e8e93');
    expect(dark).toContain('--accent-primary: #c08a2d');
  });

  it('midnight is deep carbon with emerald accent', () => {
    const midnight = themeBlock('midnight');
    expect(midnight).toContain('--bg-canvas: #08090a');
    expect(midnight).toContain('--bg-surface: #111215');
    expect(midnight).toContain('rgba(255, 255, 255, 0.07)');
    expect(midnight).toContain('--accent-primary: #2e9e77');
  });

  it('every theme defines the spec alias variables', () => {
    for (const theme of ['light', 'dark', 'midnight']) {
      const block = themeBlock(theme);
      expect(block).toContain('--bg-primary: var(--bg-canvas)');
      expect(block).toContain('--accent: var(--accent-primary)');
      expect(block).toContain('--border-line: var(--border-subtle)');
    }
  });

  it('no legacy blue/grey token values remain', () => {
    expect(css).not.toContain('#4f46e5');
    expect(css).not.toContain('#6366f1');
    expect(css).not.toContain('#818cf8');
    expect(css).not.toContain('#0f1117');
    expect(css).toContain('.brief-surface');
  });
});
