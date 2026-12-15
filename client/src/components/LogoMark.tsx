/**
 * src/components/LogoMark.tsx
 * ---------------------------
 * DEEKSH AI brand mark: a geometric spark/node glyph (four-point star
 * with node dots at the cardinal tips), tinted by the active theme's
 * accent token (var(--accent)) — bronze in dark, terracotta in light,
 * emerald in midnight. Inline SVG, no assets. Decorative (aria-hidden).
 */

'use client';

interface LogoMarkProps {
  className?: string;
}

export function LogoMark({ className = 'h-8 w-8' }: LogoMarkProps) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="deeksh-spark-g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" style={{ stopColor: 'var(--accent)' }} />
          <stop offset="100%" style={{ stopColor: 'var(--accent)', opacity: 0.72 }} />
        </linearGradient>
      </defs>
      <path
        d="M16 2.5 L19.2 12.8 L29.5 16 L19.2 19.2 L16 29.5 L12.8 19.2 L2.5 16 L12.8 12.8 Z"
        fill="url(#deeksh-spark-g)"
      />
      <circle cx="16" cy="2.5" r="1.6" style={{ fill: 'var(--accent)' }} />
      <circle cx="29.5" cy="16" r="1.6" style={{ fill: 'var(--accent)' }} />
      <circle cx="16" cy="29.5" r="1.6" style={{ fill: 'var(--accent)' }} />
      <circle cx="2.5" cy="16" r="1.6" style={{ fill: 'var(--accent)' }} />
      <circle cx="16" cy="16" r="2.2" style={{ fill: 'var(--bg-canvas)' }} />
    </svg>
  );
}

export default LogoMark;
