/**
 * client/src/__tests__/setup.ts
 * -----------------------------
 * Shared Vitest setup for the client test suite.
 *
 * - Loads the @testing-library/jest-dom matchers into Vitest's expect.
 * - Enables React's act environment (required by React 19 + RTL).
 * - Cleans up the DOM (unmounts components) after every test.
 * - Polyfills `Element.prototype.scrollIntoView`, which jsdom does not
 *   implement (ChatContainer calls it on every message update).
 */

import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';

// React 19 requires this flag for act()-based rendering warnings to be quiet.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// jsdom does not implement scrollIntoView; ChatBubble/ChatContainer call it.
if (typeof Element !== 'undefined' && typeof Element.prototype.scrollIntoView !== 'function') {
  Element.prototype.scrollIntoView = () => {};
}

afterEach(() => {
  cleanup();
});
