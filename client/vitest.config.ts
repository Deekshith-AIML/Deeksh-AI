/**
 * client/vitest.config.ts
 * -----------------------
 * Vitest configuration for the client unit/component test suite.
 *
 * - jsdom environment (DOM APIs, window/location, React rendering).
 * - `@` alias mirrors the tsconfig path mapping (`@/*` → `./src/*`).
 * - setup.ts installs @testing-library/jest-dom matchers, forces React
 *   act-environment, auto-cleans the DOM between tests and polyfills
 *   `scrollIntoView` (not implemented by jsdom).
 *
 * Run with:  npm test   (vitest run)
 */

import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  // ChatBubble imports shared/citation-link from outside client/ — allow
  // vite to read files above the project root.
  server: {
    fs: {
      allow: [fileURLToPath(new URL('..', import.meta.url))],
    },
  },
  test: {
    environment: 'jsdom',
    globals: false,
    include: ['src/**/*.{test,spec}.{ts,tsx}', 'tests/**/*.{test,spec}.{ts,tsx}'],
    setupFiles: ['./src/__tests__/setup.ts'],
    // Heavy first-render tests (whole-page jsdom renders) intermittently
    // exceed the 5s default under full-suite parallel load.
    testTimeout: 15_000,
  },
});
