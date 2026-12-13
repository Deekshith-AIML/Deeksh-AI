/**
 * services/url.service.ts
 * -----------------------
 * Universal website/app launcher resolver (Pass: open_url).
 *
 * Resolution order (all $0 cost):
 *   1. Built-in shortcut dictionary (gmail, github, youtube, …).
 *   2. Explicit http(s) URL or bare domain (`vercel.com`, `github.com/x`)
 *      → normalized absolute URL. Dangerous schemes (`javascript:`,
 *      `data:`, `file:`, …) are NEVER followed — they fall through to
 *      search instead.
 *   3. Zero-cost web search (`searchWeb`) top result.
 *   4. Google search URL as the final fallback.
 *
 * SECURITY: the returned URL is always either a fixed dictionary literal,
 * a parsed http(s) URL (WHATWG URL), a search-result URL from our own
 * search providers, or a google.com search URL built with
 * encodeURIComponent — never raw user text echoed into a navigable URL.
 * The client opens it with `window.open(..., 'noopener')`.
 */

import { searchWeb } from './search.service.js';

export interface ResolvedUrl {
  /** Human-friendly label for UI ("GitHub", hostname, or search title). */
  label: string;
  url: string;
}

const SHORTCUTS: Record<string, ResolvedUrl> = {
  gmail: { label: 'Gmail', url: 'https://mail.google.com' },
  github: { label: 'GitHub', url: 'https://github.com' },
  youtube: { label: 'YouTube', url: 'https://www.youtube.com' },
  spotify: { label: 'Spotify', url: 'https://open.spotify.com' },
  jiosaavn: { label: 'JioSaavn', url: 'https://www.jiosaavn.com' },
  leetcode: { label: 'LeetCode', url: 'https://leetcode.com' },
  linkedin: { label: 'LinkedIn', url: 'https://www.linkedin.com' },
  drive: { label: 'Google Drive', url: 'https://drive.google.com' },
  calendar: { label: 'Google Calendar', url: 'https://calendar.google.com' },
  chatgpt: { label: 'ChatGPT', url: 'https://chatgpt.com' },
  openrouter: { label: 'OpenRouter', url: 'https://openrouter.ai' },
};

/** Schemes that must never be navigated to from user/model text. */
const BLOCKED_SCHEME_RE = /^(javascript|vbscript|data|file|blob|about):/i;
/** Any scheme-like prefix (`mailto:`, `ftp:`…), localhost excluded. */
const ANY_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;

/**
 * Normalize an explicit URL or bare domain to an absolute http(s) URL.
 * Returns null when the input is not URL-shaped (caller falls to search).
 */
function normalizeToUrl(input: string): ResolvedUrl | null {
  const trimmed = input.trim();

  // Already absolute http(s) URL — parse strictly, keep as-is.
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      if (!u.hostname) return null;
      return { label: u.hostname.replace(/^www\./, ''), url: u.toString() };
    } catch {
      return null;
    }
  }

  // Other schemes (mailto:, ftp:, localhost handled below) are not web
  // targets — let search deal with them.
  const isLocalhost = /^localhost(:|\/|$)/i.test(trimmed);
  if (!isLocalhost && ANY_SCHEME_RE.test(trimmed)) return null;

  // Bare domain (must contain a dot) or localhost[:port][/path].
  const looksLikeDomain =
    /^[^\s]+\.[^\s]+$/.test(trimmed) || /^localhost(:\d+)?(\/\S*)?$/.test(trimmed);
  if (!looksLikeDomain) return null;

  try {
    const u = new URL(`https://${trimmed}`);
    if (!u.hostname.includes('.') && u.hostname !== 'localhost') return null;
    return { label: u.hostname.replace(/^www\./, ''), url: u.toString() };
  } catch {
    return null;
  }
}

/**
 * Resolve a free-form target ("github", "vercel.com", "dQw4w9WgXcQ song")
 * to a navigable URL + display label. Never throws.
 */
export async function resolveTargetUrl(target: string): Promise<ResolvedUrl> {
  const trimmed = target.trim();
  if (!trimmed) {
    return { label: trimmed, url: 'https://www.google.com/search?q=' };
  }

  // 1) Shortcut dictionary (exact, case-insensitive).
  const shortcut = SHORTCUTS[trimmed.toLowerCase()];
  if (shortcut) return { ...shortcut };

  // 2) Explicit URL / bare domain (dangerous schemes excluded above).
  if (!BLOCKED_SCHEME_RE.test(trimmed)) {
    const normalized = normalizeToUrl(trimmed);
    if (normalized) return normalized;
  }

  // 3) Zero-cost web search — top result wins.
  try {
    const results = await searchWeb(trimmed, 1);
    const top = results[0];
    if (top?.url) {
      return { label: top.title?.trim() ? top.title : trimmed, url: top.url };
    }
  } catch {
    // Fall through to the Google search URL.
  }

  // 4) Google search fallback.
  return {
    label: trimmed,
    url: `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`,
  };
}
