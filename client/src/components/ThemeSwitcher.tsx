/**
 * src/components/ThemeSwitcher.tsx
 * --------------------------------
 * Sleek segmented Light / Dark / Midnight control for the workspace
 * header (next to the Ctrl+K pill). State lives in useThemeStore;
 * selection is exposed via aria-pressed for accessibility and tests.
 */

'use client';

import { Moon, Sparkles, Sun } from 'lucide-react';
import { useThemeStore, type ThemeName } from '@/store/useThemeStore';
import { cn } from '@/lib/utils';

const THEMES: Array<{ id: ThemeName; label: string; Icon: typeof Sun }> = [
  { id: 'light', label: 'Light', Icon: Sun },
  { id: 'dark', label: 'Dark', Icon: Moon },
  { id: 'midnight', label: 'Midnight', Icon: Sparkles },
];

export function ThemeSwitcher() {
  const theme = useThemeStore((state) => state.theme);
  const setTheme = useThemeStore((state) => state.setTheme);

  return (
    <div
      role="group"
      aria-label="Theme"
      className="inline-flex items-center gap-0.5 rounded-full border border-line bg-subtle p-0.5"
    >
      {THEMES.map(({ id, label, Icon }) => {
        const active = theme === id;
        return (
          <button
            key={id}
            type="button"
            aria-label={`${label} theme`}
            aria-pressed={active}
            onClick={() => setTheme(id)}
            className={cn(
              'inline-flex h-6 w-6 items-center justify-center rounded-full transition-colors',
              active
                ? 'bg-accent text-white shadow-glow'
                : 'text-muted hover:text-ink2',
            )}
          >
            <Icon className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        );
      })}
    </div>
  );
}

export default ThemeSwitcher;
