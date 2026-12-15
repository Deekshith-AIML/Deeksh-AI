/**
 * src/store/useThemeStore.ts
 * --------------------------
 * Three-theme set (light | dark | midnight) persisted in localStorage
 * under `deeksh_theme` and applied via `data-theme` on <html> (see the
 * token blocks in globals.css). The inline bootstrap script in
 * layout.tsx restores the same value before first paint.
 */

'use client';

import { create } from 'zustand';

export type ThemeName = 'light' | 'dark' | 'midnight';

const STORAGE_KEY = 'deeksh_theme';

function readStoredTheme(): ThemeName {
  try {
    // First visit (nothing saved): true-black obsidian dark is the flagship default.
    if (typeof window === 'undefined') return 'dark';
    const value = window.localStorage.getItem(STORAGE_KEY);
    return value === 'dark' || value === 'midnight' || value === 'light' ? value : 'dark';
  } catch {
    return 'dark';
  }
}

function applyTheme(theme: ThemeName): void {
  try {
    document.documentElement.dataset.theme = theme;
  } catch {
    // Non-DOM environment (SSR/tests without document) — state still updates.
  }
}

interface ThemeState {
  theme: ThemeName;
  setTheme: (theme: ThemeName) => void;
}

export const useThemeStore = create<ThemeState>((set) => ({
  theme: readStoredTheme(),

  setTheme: (theme) => {
    try {
      window.localStorage.setItem(STORAGE_KEY, theme);
    } catch {
      // Storage unavailable — theme still applies for this session.
    }
    applyTheme(theme);
    set({ theme });
  },
}));

// Apply the stored theme immediately on client store creation.
applyTheme(useThemeStore.getState().theme);
