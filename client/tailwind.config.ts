import type { Config } from 'tailwindcss';

/**
 * Tailwind CSS configuration.
 * Uses a slate-based neutral palette with semantic color tokens for
 * priority/status badges. Extend here rather than overriding defaults.
 */
const config: Config = {
  content: ['./src/**/*.{js,ts,jsx,tsx,mdx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: [
          'var(--font-inter)',
          'Inter',
          'ui-sans-serif',
          'system-ui',
          '-apple-system',
          'BlinkMacSystemFont',
          'Segoe UI',
          'Roboto',
          'Helvetica Neue',
          'Arial',
          'sans-serif',
        ],
        mono: [
          'var(--font-jetbrains)',
          'JetBrains Mono',
          'ui-monospace',
          'SFMono-Regular',
          'Menlo',
          'Monaco',
          'Consolas',
          'monospace',
        ],
      },
      colors: {
        // Semantic design tokens driven by CSS variables (see globals.css
        // [data-theme] blocks): light / dark / midnight.
        canvas: 'var(--bg-canvas)',
        surface: 'var(--bg-surface)',
        elevated: 'var(--bg-elevated)',
        subtle: 'var(--bg-subtle)',
        line: 'var(--border-subtle)',
        linestrong: 'var(--border-strong)',
        ink: 'var(--text-primary)',
        ink2: 'var(--text-secondary)',
        muted: 'var(--text-muted)',
        accent: 'var(--accent-primary)',
        accentsoft: 'var(--accent-soft)',
        priority: {
          high: '#ef4444',
          medium: '#eab308',
          low: '#22c55e',
        },
        status: {
          todo: '#a8a29e',
          in_progress: '#b45309',
          done: '#10b981',
        },
      },
      boxShadow: {
        card: '0 1px 3px rgba(15,23,42,0.06), 0 1px 2px rgba(15,23,42,0.04)',
        elevated: '0 8px 30px rgba(2,6,23,0.12)',
        glow: '0 0 24px var(--accent-glow)',
      },
      animation: {
        'fade-in': 'fadeIn 0.25s ease-in-out',
        'slide-up': 'slideUp 0.3s ease-out',
      },
      keyframes: {
        fadeIn: {
          '0%': { opacity: '0' },
          '100%': { opacity: '1' },
        },
        slideUp: {
          '0%': { opacity: '0', transform: 'translateY(8px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
      },
    },
  },
  plugins: [],
};

export default config;
