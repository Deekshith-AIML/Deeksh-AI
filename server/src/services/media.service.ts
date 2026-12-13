/**
 * services/media.service.ts
 * -------------------------
 * Zero-cost media resolver for the chat (`play_media` tool + `/play`
 * slash command + natural-language "play …" fast path).
 *
 * YouTube (default) resolves through three tiers, all free:
 *   Tier 1: `yt-search` — structured top-video lookup (no HTML scraping).
 *   Tier 2: `youtube.com/results` ytInitialData scraper (backup).
 *   Tier 3: results-page URL with `embedId: null` (client opens a tab).
 *
 * Spotify short-circuits straight to its search-page URL.
 *
 * SECURITY: this only ever constructs public youtube.com / spotify.com
 * URLs from a server-extracted 11-char video id (charset-validated) and
 * the user's own query text (URL-encoded). Nothing user-supplied reaches
 * an iframe `src` unencoded.
 */

import yts from 'yt-search';

export type MediaPlatform = 'youtube' | 'spotify';

export interface ResolvedTrack {
  title: string;
  url: string;
  embedId: string | null;
  platform: MediaPlatform;
}

const REQUEST_TIMEOUT_MS = 6000;
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

function fallbackTrack(query: string, platform: MediaPlatform): ResolvedTrack {
  return {
    title: query,
    url:
      platform === 'spotify'
        ? `https://open.spotify.com/search/${encodeURIComponent(query)}`
        : `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`,
    embedId: null,
    platform,
  };
}

/** Unescape a JSON string fragment captured from ytInitialData. */
function unescapeJsonString(raw: string): string {
  try {
    return JSON.parse(`"${raw}"`) as string;
  } catch {
    return raw
      .replace(/\\u([0-9a-fA-F]{4})/g, (_m, hex: string) =>
        String.fromCharCode(parseInt(hex, 16)),
      )
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\');
  }
}

const VIDEO_ID_RE = /"videoId":"([A-Za-z0-9_-]{11})"/g;
const TITLE_RUNS_RE = /"title":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"/;
const TITLE_PLAIN_RE = /"title":"((?:[^"\\]|\\.)*)"/;

/**
 * Extract the first playable (non-ad, non-Short) video from a YouTube
 * search-results page's `ytInitialData` blob.
 *
 * Heuristics (best-effort — any miss yields the caller's fallback):
 *  - The renderer owning a `videoId` is the LAST renderer marker
 *    (`videoRenderer` / `adSlotRenderer` / `reelItemRenderer`) appearing
 *    before it (since the previous candidate). Ad slots and Shorts are
 *    skipped — this avoids false-skipping a real video that merely sits
 *    shortly after an ad in the compact JSON.
 *  - The title is the first `"title":{"runs":[{"text":…}]}` (or plain
 *    `"title":"…"`) shortly AFTER the videoId, inside the same renderer.
 */
function extractFirstPlayableVideo(html: string): { videoId: string; title: string } | null {
  if (!html.includes('ytInitialData')) return null;

  const seen = new Set<string>();
  let prevEnd = 0;
  let match: RegExpExecArray | null;
  VIDEO_ID_RE.lastIndex = 0;
  while ((match = VIDEO_ID_RE.exec(html)) !== null) {
    const videoId = match[1]!;
    const matchEnd = match.index + match[0].length;
    if (seen.has(videoId)) {
      prevEnd = matchEnd;
      continue;
    }
    seen.add(videoId);

    // Owning renderer = last renderer marker since the previous candidate.
    const context = html.slice(prevEnd, match.index);
    const lastOf = (needle: string) => context.lastIndexOf(needle);
    const rendererIdx = Math.max(
      lastOf('videoRenderer'),
      lastOf('adSlotRenderer'),
      lastOf('reelItemRenderer'),
    );
    const renderer =
      rendererIdx === -1
        ? ''
        : context.slice(rendererIdx).startsWith('adSlotRenderer')
          ? 'ad'
          : context.slice(rendererIdx).startsWith('reelItemRenderer')
            ? 'short'
            : 'video';
    prevEnd = matchEnd;
    if (renderer === 'ad' || renderer === 'short') {
      continue;
    }

    const after = html.slice(match.index, match.index + 3000);
    const titleMatch = TITLE_RUNS_RE.exec(after) ?? TITLE_PLAIN_RE.exec(after);
    if (!titleMatch) continue;

    const title = unescapeJsonString(titleMatch[1]!).trim();
    if (!title) continue;

    return { videoId, title };
  }
  return null;
}

/**
 * Resolve a search query to a playable track on the requested platform.
 * Never throws — failures degrade to the platform's search page.
 *
 * YouTube tiers: (1) yt-search structured lookup, (2) ytInitialData
 * scraper, (3) results-page fallback URL. Spotify goes straight to tier 3.
 */
export async function resolveMediaTrack(
  query: string,
  platform: MediaPlatform = 'youtube',
): Promise<ResolvedTrack> {
  const trimmed = query.trim();
  if (!trimmed) {
    return fallbackTrack(query, platform);
  }
  if (platform !== 'youtube') {
    return fallbackTrack(trimmed, platform);
  }

  // Tier 1: yt-search structured lookup (robust for regional tracks like
  // "Chuttamalle"/"Sahiba" where HTML scraping is unreliable).
  const tier1 = await searchViaYtSearch(trimmed).catch(() => null);
  if (tier1) {
    return {
      title: tier1.title,
      url: `https://www.youtube.com/watch?v=${tier1.videoId}`,
      embedId: tier1.videoId,
      platform: 'youtube',
    };
  }

  // Tier 2: youtube.com/results ytInitialData scraper (backup).
  const tier2 = await scrapeYouTubeResults(trimmed).catch(() => null);
  if (tier2) {
    return {
      title: tier2.title,
      url: `https://www.youtube.com/watch?v=${tier2.videoId}`,
      embedId: tier2.videoId,
      platform: 'youtube',
    };
  }

  // Tier 3: search-page fallback (client opens results in a tab).
  return fallbackTrack(trimmed, platform);
}

const VIDEO_ID_VALID_RE = /^[A-Za-z0-9_-]{11}$/;

/**
 * Tier 1 — yt-search. Prefers the first result that looks like a full
 * track (duration ≥ 45s, skipping Shorts) among the top few; falls back
 * to the very first result. 6s hard timeout (yt-search has none built in).
 */
async function searchViaYtSearch(
  query: string,
): Promise<{ videoId: string; title: string } | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('yt-search timed out')), REQUEST_TIMEOUT_MS);
  });

  let result: Awaited<ReturnType<typeof yts>>;
  try {
    result = await Promise.race([yts(query), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }

  const videos = Array.isArray(result?.videos) ? result.videos : [];
  const usable = videos
    .filter((v) => typeof v?.videoId === 'string' && VIDEO_ID_VALID_RE.test(v.videoId))
    .slice(0, 5);
  if (usable.length === 0) return null;

  const fullTrack =
    usable.find((v) => typeof v.duration?.seconds === 'number' && v.duration.seconds >= 45) ??
    usable[0]!;

  return {
    videoId: fullTrack.videoId,
    title: typeof fullTrack.title === 'string' && fullTrack.title.trim() ? fullTrack.title : query,
  };
}

/** Tier 2 — fetch youtube.com/results and scrape ytInitialData. */
async function scrapeYouTubeResults(
  query: string,
): Promise<{ videoId: string; title: string } | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(
      `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`,
      {
        headers: {
          'User-Agent': USER_AGENT,
          'Accept-Language': 'en-US,en;q=0.9',
        },
        signal: controller.signal,
      },
    );
    if (!res.ok) return null;

    const html = await res.text();
    const extracted = extractFirstPlayableVideo(html);
    if (!extracted) return null;

    return { videoId: extracted.videoId, title: extracted.title };
  } catch (err) {
    console.warn(
      '[media] YouTube scrape failed (tier 2):',
      err instanceof Error ? err.message : String(err),
    );
    return null;
  } finally {
    clearTimeout(timer);
  }
}
