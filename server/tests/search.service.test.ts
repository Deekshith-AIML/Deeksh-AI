/**
 * tests/search.service.test.ts
 * ----------------------------
 * Zero-cost web search (Pass 2):
 *   - Tavily called with Bearer key when TAVILY_API_KEY is set, keyless
 *     header otherwise; results normalized to {title, url, snippet}
 *   - 15-minute in-memory cache keyed by normalized query (case/spacing
 *     variants hit the same entry; fetch runs once)
 *   - DuckDuckGo HTML fallback when Tavily fails (error / non-2xx),
 *     with `uddg` redirect URLs resolved to real destinations
 *
 * `fetch` is stubbed per-test — no network, no cost.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { searchWeb, clearSearchCacheForTests } from '../src/services/search.service.js';

const fetchMock = vi.fn();

const DDG_HTML = `
<div class="result results_links">
  <h2 class="result__title">
    <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fts6&amp;rut=abc123">TypeScript 6 Released</a>
  </h2>
  <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fts6&amp;rut=abc123">TS 6 ships faster builds and new <b>infer</b> helpers.</a>
</div>
<div class="result results_links">
  <h2 class="result__title">
    <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fnews&amp;rut=def456">Weekly dev news</a>
  </h2>
  <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fnews&amp;rut=def456">The roadmap is out.</a>
</div>`;

function tavilyOk() {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      results: [
        { title: 'TS 6 Released', url: 'https://example.com/ts6', content: 'Faster builds.' },
        { title: 'Dev News', url: 'https://example.org/news', content: 'Roadmap published.' },
      ],
    }),
    text: async () => '',
  };
}

describe('searchWeb — Tavily primary', () => {
  beforeEach(() => {
    clearSearchCacheForTests();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    delete process.env.TAVILY_API_KEY;
  });

  it('sends Authorization: Bearer when TAVILY_API_KEY is set and normalizes results', async () => {
    vi.stubEnv('TAVILY_API_KEY', 'test-key-123');
    fetchMock.mockResolvedValue(tavilyOk());

    const results = await searchWeb('typescript 6 news');

    expect(results).toEqual([
      { title: 'TS 6 Released', url: 'https://example.com/ts6', snippet: 'Faster builds.' },
      { title: 'Dev News', url: 'https://example.org/news', snippet: 'Roadmap published.' },
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.tavily.com/search');
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer test-key-123');
    expect(headers['X-Tavily-Access-Mode']).toBeUndefined();
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body).toMatchObject({ query: 'typescript 6 news', search_depth: 'basic' });
    expect(body.max_results).toBe(5);
  });

  it('sends the keyless access-mode header when no key is configured', async () => {
    delete process.env.TAVILY_API_KEY;
    fetchMock.mockResolvedValue(tavilyOk());

    await searchWeb('anything');

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers['X-Tavily-Access-Mode']).toBe('keyless');
    expect(headers.Authorization).toBeUndefined();
  });

  it('serves repeat queries from the 15-minute cache (normalized key, single fetch)', async () => {
    fetchMock.mockResolvedValue(tavilyOk());

    const first = await searchWeb('TypeScript 6 News');
    const second = await searchWeb('  typescript   6 news  ');

    expect(second).toEqual(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('searchWeb — DuckDuckGo fallback', () => {
  beforeEach(() => {
    clearSearchCacheForTests();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    delete process.env.TAVILY_API_KEY;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function routeByUrl(tavilyImpl: () => Promise<unknown>) {
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).includes('api.tavily.com')) return tavilyImpl();
      return { ok: true, status: 200, text: async () => DDG_HTML, json: async () => ({}) };
    });
  }

  it('falls back to DuckDuckGo when Tavily rejects, resolving uddg URLs', async () => {
    routeByUrl(() => Promise.reject(new Error('network down')));

    const results = await searchWeb('typescript 6');

    expect(results).toHaveLength(2);
    expect(results[0]).toEqual({
      title: 'TypeScript 6 Released',
      url: 'https://example.com/ts6',
      snippet: 'TS 6 ships faster builds and new infer helpers.',
    });
    expect(results[1]!.url).toBe('https://example.org/news');
  });

  it('falls back to DuckDuckGo on Tavily HTTP errors (e.g. 429 rate limit)', async () => {
    routeByUrl(() =>
      Promise.resolve({ ok: false, status: 429, json: async () => ({}), text: async () => '' }),
    );

    const results = await searchWeb('typescript 6');

    expect(results).toHaveLength(2);
    expect(results[0]!.title).toBe('TypeScript 6 Released');
  });

  it('returns [] (never throws) when every provider fails', async () => {
    fetchMock.mockRejectedValue(new Error('offline'));

    await expect(searchWeb('anything')).resolves.toEqual([]);
  });
});
