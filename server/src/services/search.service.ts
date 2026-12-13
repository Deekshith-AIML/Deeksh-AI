/**
 * services/search.service.ts
 * --------------------------
 * Zero-cost live web search for the chat (`web_search` tool + `/search`
 * slash command).
 *
 * Provider chain (every step free at $0 cost):
 *   1. Tavily `POST https://api.tavily.com/search`
 *      - `TAVILY_API_KEY` set   → `Authorization: Bearer <key>`
 *      - otherwise              → `X-Tavily-Access-Mode: keyless`
 *        (Tavily's official zero-key mode)
 *   2. DuckDuckGo HTML results parser (zero-key) — used whenever Tavily
 *      fails, times out (6s), or rate-limits, so search never breaks.
 *
 * Results are cached in-memory for 15 minutes under a normalized
 * (lowercase, trimmed, whitespace-collapsed) query key, so repeated
 * identical questions cost nothing and answer in milliseconds.
 *
 * SECURITY: the Tavily key (when configured) is sent only to Tavily's API
 * over HTTPS and is never logged or returned to clients.
 */

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
}

const CACHE_TTL_MS = 15 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 6000;
const TAVILY_URL = 'https://api.tavily.com/search';
const DDG_HTML_URL = 'https://html.duckduckgo.com/html/';

interface CacheEntry {
  expiresAt: number;
  results: WebSearchResult[];
}

const cache = new Map<string, CacheEntry>();

function normalizeQueryKey(query: string): string {
  return query.trim().toLowerCase().replace(/\s+/g, ' ');
}

/** Fetch with a hard timeout (AbortController — version-proof). */
async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** Decode the small set of HTML entities DDG/Tavily snippets contain. */
function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
}

// ---------------------------------------------------------------------------
// Provider 1: Tavily (keyed or keyless)
// ---------------------------------------------------------------------------

async function tavilySearch(query: string, maxResults: number): Promise<WebSearchResult[]> {
  const apiKey = process.env.TAVILY_API_KEY?.trim();
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  } else {
    headers['X-Tavily-Access-Mode'] = 'keyless';
  }

  const res = await fetchWithTimeout(
    TAVILY_URL,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({ query, max_results: maxResults, search_depth: 'basic' }),
    },
    REQUEST_TIMEOUT_MS,
  );
  if (!res.ok) {
    throw new Error(`Tavily search failed with HTTP ${res.status}`);
  }

  const data = (await res.json()) as {
    results?: Array<{ title?: unknown; url?: unknown; content?: unknown; snippet?: unknown }>;
  };
  const rows = Array.isArray(data?.results) ? data.results : [];
  return rows
    .slice(0, maxResults)
    .map((r) => ({
      title: typeof r?.title === 'string' ? r.title : '',
      url: typeof r?.url === 'string' ? r.url : '',
      snippet:
        typeof r?.content === 'string'
          ? r.content
          : typeof r?.snippet === 'string'
            ? r.snippet
            : '',
    }))
    .filter((r) => r.url.length > 0);
}

// ---------------------------------------------------------------------------
// Provider 2: DuckDuckGo HTML (zero-key fallback)
// ---------------------------------------------------------------------------

/** Resolve a DDG redirect href (`/l/?uddg=…`) to the real destination URL. */
function resolveDdgUrl(href: string): string {
  try {
    const absolute = href.startsWith('//') ? `https:${href}` : href;
    const url = new URL(absolute, DDG_HTML_URL);
    const uddg = url.searchParams.get('uddg');
    if (uddg) {
      try {
        return decodeURIComponent(uddg);
      } catch {
        return uddg;
      }
    }
    return url.toString();
  } catch {
    return href;
  }
}

async function duckDuckGoSearch(query: string, maxResults: number): Promise<WebSearchResult[]> {
  const res = await fetchWithTimeout(
    `${DDG_HTML_URL}?q=${encodeURIComponent(query)}`,
    {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml',
      },
    },
    REQUEST_TIMEOUT_MS,
  );
  if (!res.ok) {
    throw new Error(`DuckDuckGo search failed with HTTP ${res.status}`);
  }
  const html = await res.text();

  const titleRe = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
  const snippetRe = /<a[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/g;

  const titles: Array<{ url: string; title: string }> = [];
  let m: RegExpExecArray | null;
  while ((m = titleRe.exec(html)) !== null) {
    titles.push({ url: resolveDdgUrl(m[1]!), title: stripTags(m[2]!) });
  }
  const snippets: string[] = [];
  while ((m = snippetRe.exec(html)) !== null) {
    snippets.push(stripTags(m[1]!));
  }

  return titles.slice(0, maxResults).map((t, i) => ({
    title: t.title,
    url: t.url,
    snippet: snippets[i] ?? '',
  }));
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Search the web for `query`, returning up to `maxResults` normalized
 * results. Cached 15 minutes per normalized query. Never throws — on
 * total provider failure it returns an empty array so chat stays alive.
 */
export async function searchWeb(
  query: string,
  maxResults = 5,
): Promise<WebSearchResult[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const key = normalizeQueryKey(trimmed);
  const hit = cache.get(key);
  if (hit && hit.expiresAt > Date.now()) {
    return hit.results.slice(0, maxResults);
  }

  let results: WebSearchResult[] = [];
  try {
    results = await tavilySearch(trimmed, maxResults);
  } catch (err) {
    console.warn(
      '[search] Tavily failed, falling back to DuckDuckGo:',
      err instanceof Error ? err.message : String(err),
    );
  }

  if (results.length === 0) {
    try {
      const ddg = await duckDuckGoSearch(trimmed, maxResults);
      if (ddg.length > 0) results = ddg;
    } catch (err) {
      console.warn(
        '[search] DuckDuckGo fallback failed:',
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  // Only cache non-empty results — a transient outage must not poison the
  // cache for 15 minutes.
  if (results.length > 0) {
    cache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, results });
  }
  return results;
}

/** Test hook: clear the in-memory cache between cases. */
export function clearSearchCacheForTests(): void {
  cache.clear();
}
