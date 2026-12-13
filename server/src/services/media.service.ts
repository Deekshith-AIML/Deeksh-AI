/**
 * services/media.service.ts
 * -------------------------
 * Zero-cost media resolver for the chat (`play_media` tool + `/play`
 * slash command).
 *
 * YouTube (default): fetches the public search-results page and extracts
 * the first playable `videoId` + title from `ytInitialData`, skipping ad
 * slots and Shorts renderers. No API key, no OAuth, no cost.
 *
 * Spotify / any failure: returns a clean search-page URL with
 * `embedId: null` — the client opens it in a new tab instead of embedding.
 *
 * SECURITY: this only ever constructs public youtube.com / spotify.com
 * URLs from a server-extracted 11-char video id (charset-validated) and
 * the user's own query text (URL-encoded). Nothing user-supplied reaches
 * an iframe `src` unencoded.
 */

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

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(
      `https://www.youtube.com/results?search_query=${encodeURIComponent(trimmed)}`,
      {
        headers: {
          'User-Agent': USER_AGENT,
          'Accept-Language': 'en-US,en;q=0.9',
        },
        signal: controller.signal,
      },
    );
    if (!res.ok) return fallbackTrack(trimmed, platform);

    const html = await res.text();
    const extracted = extractFirstPlayableVideo(html);
    if (!extracted) return fallbackTrack(trimmed, platform);

    return {
      title: extracted.title,
      url: `https://www.youtube.com/watch?v=${extracted.videoId}`,
      embedId: extracted.videoId,
      platform: 'youtube',
    };
  } catch (err) {
    console.warn(
      '[media] YouTube lookup failed, using search-page fallback:',
      err instanceof Error ? err.message : String(err),
    );
    return fallbackTrack(trimmed, platform);
  } finally {
    clearTimeout(timer);
  }
}
