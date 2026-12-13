/**
 * tests/url.service.test.ts
 * -------------------------
 * Universal launcher resolver (open_url):
 *   - built-in shortcuts resolve without any network call
 *   - bare domains normalize to https; explicit https URLs preserved
 *   - dangerous schemes (javascript:, data:, file:) are never returned
 *     as navigable URLs (fall through to the Google search fallback)
 *   - unknown phrases resolve via searchWeb top result, else Google
 *
 * `fetch` is stubbed — no network.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { resolveTargetUrl } from '../src/services/url.service.js';
import { clearSearchCacheForTests } from '../src/services/search.service.js';

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  clearSearchCacheForTests();
  delete process.env.TAVILY_API_KEY;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('resolveTargetUrl — shortcuts', () => {
  it.each([
    ['gmail', 'https://mail.google.com'],
    ['github', 'https://github.com'],
    ['GitHub', 'https://github.com'],
    ['youtube', 'https://www.youtube.com'],
    ['spotify', 'https://open.spotify.com'],
    ['jiosaavn', 'https://www.jiosaavn.com'],
    ['leetcode', 'https://leetcode.com'],
    ['linkedin', 'https://www.linkedin.com'],
    ['drive', 'https://drive.google.com'],
    ['calendar', 'https://calendar.google.com'],
    ['chatgpt', 'https://chatgpt.com'],
    ['openrouter', 'https://openrouter.ai'],
  ])('resolves "%s" → %s with no network call', async (target, url) => {
    const resolved = await resolveTargetUrl(target);
    expect(resolved.url).toBe(url);
    expect(resolved.label.length).toBeGreaterThan(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('resolveTargetUrl — URLs and domains', () => {
  it('normalizes a bare domain to https', async () => {
    const resolved = await resolveTargetUrl('vercel.com');
    expect(resolved.url).toBe('https://vercel.com/');
    expect(resolved.label).toBe('vercel.com');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('preserves an explicit https URL (with path)', async () => {
    const resolved = await resolveTargetUrl('https://leetcode.com/problems/two-sum/');
    expect(resolved.url).toBe('https://leetcode.com/problems/two-sum/');
    expect(resolved.label).toBe('leetcode.com');
  });

  it('never returns dangerous schemes as navigable URLs', async () => {
    fetchMock.mockRejectedValue(new Error('offline'));
    for (const evil of ['javascript:alert(1)', 'data:text/html,<h1>x</h1>', 'file:///etc/passwd']) {
      const resolved = await resolveTargetUrl(evil);
      expect(resolved.url).not.toMatch(/^(javascript|data|file):/i);
      expect(resolved.url).toContain('google.com/search?q=');
    }
  });
});

describe('resolveTargetUrl — search fallback', () => {
  it('returns the top web-search result when no shortcut/domain matches', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        results: [
          { title: 'Vercel Dashboard', url: 'https://vercel.com/dashboard', content: 'Deploy preview.' },
        ],
      }),
      text: async () => '',
    });

    const resolved = await resolveTargetUrl('vercel dashboard login');

    expect(resolved.url).toBe('https://vercel.com/dashboard');
    expect(resolved.label).toContain('Vercel');
  });

  it('falls back to a Google search URL when search yields nothing', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ results: [] }),
      text: async () => '<html>no results</html>',
    });

    const resolved = await resolveTargetUrl('some obscure thing xyz');

    expect(resolved.url).toBe(
      `https://www.google.com/search?q=${encodeURIComponent('some obscure thing xyz')}`,
    );
  });
});
