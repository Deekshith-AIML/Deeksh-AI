/**
 * services/notes-import.service.ts
 * --------------------------------
 * Knowledge import for the chat composer: local file upload and web URL
 * ingestion into the existing RAG knowledge store
 * (`knowledge_docs`/`knowledge_chunks` via knowledge.service).
 *
 * Uploads: `.pdf` (pdf-parse), `.txt`/`.md`/`.csv` (UTF-8). Empty or
 * unreadable files are rejected with a typed 400.
 *
 * URL ingestion (`/learn <url>` + modal): http/https only, with an
 * SSRF blocklist for localhost/private/link-local targets, a 10s fetch
 * timeout, and HTML reduced to clean readable text (script/style/tags
 * stripped) before indexing under the page title + URL.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { PDFParse } from 'pdf-parse';
import { ingestDocument, chunkContent } from './knowledge.service.js';

/** Extract text from a PDF buffer via pdf-parse v2 (modern pdfjs). */
async function extractPdfText(buffer: Buffer): Promise<string> {
  const parser = new PDFParse({ data: buffer });
  try {
    const result = await parser.getText();
    return result.text ?? '';
  } finally {
    await parser.destroy().catch(() => undefined);
  }
}

export class NotesImportError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 400,
  ) {
    super(message);
    this.name = 'NotesImportError';
  }
}

export const SUPPORTED_UPLOAD_EXTENSIONS = ['.pdf', '.txt', '.md', '.csv'] as const;

/** Lowercase file extension (with dot) or '' when absent. */
export function fileExtension(filename: string): string {
  const idx = filename.lastIndexOf('.');
  return idx >= 0 ? filename.slice(idx).toLowerCase() : '';
}

/**
 * Extract plain text from an uploaded file buffer.
 * PDF → pdf-parse; .txt/.md/.csv → UTF-8 decode. Throws NotesImportError
 * (400) for unsupported types, corrupt PDFs, or empty results.
 */
export async function extractUploadText(
  filename: string,
  buffer: Buffer,
): Promise<string> {
  const ext = fileExtension(filename);
  if (!(SUPPORTED_UPLOAD_EXTENSIONS as readonly string[]).includes(ext)) {
    throw new NotesImportError(
      `Unsupported file type "${ext || '(none)'}". Upload a .pdf, .txt, .md, or .csv file.`,
    );
  }
  if (!buffer || buffer.length === 0) {
    throw new NotesImportError('The file is empty.');
  }

  let text: string;
  if (ext === '.pdf') {
    try {
      text = await extractPdfText(buffer);
    } catch {
      throw new NotesImportError('Could not read that PDF. It may be corrupt or scanned images only.');
    }
  } else {
    text = buffer.toString('utf8');
  }

  const cleaned = text.replace(/\r\n/g, '\n').trim();
  if (!cleaned) {
    throw new NotesImportError('No readable text found in that file.');
  }
  return cleaned;
}

// ---------------------------------------------------------------------------
// SSRF guard + HTML reduction
// ---------------------------------------------------------------------------

const PRIVATE_IPV4_RE =
  /^(127\.\d{1,3}\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|169\.254\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}|0\.0\.0\.0)$/;

/**
 * True when a hostname targets this machine or a private/link-local
 * network. Blocks localhost, *.local, loopback/private/link-local IPv4
 * ranges, and ::1. (DNS-rebinding to a public name resolving inward is
 * out of scope for this local-first app; the fetch also sends no cookies
 * or credentials.)
 */
export function isBlockedHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host === '::1' || host.endsWith('.local') || host.endsWith('.localhost')) {
    return true;
  }
  return PRIVATE_IPV4_RE.test(host);
}

/** Validate + parse a user-supplied URL for ingestion. Throws 400s. */
export function parseIngestUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new NotesImportError(`"${raw}" is not a valid URL.`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new NotesImportError('Only http:// and https:// URLs can be learned.');
  }
  if (isBlockedHost(url.hostname)) {
    throw new NotesImportError('That URL points to a private or local address and is blocked.');
  }
  return url;
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, code: string) => {
      const n = Number(code);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ' ';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, code: string) => {
      const n = parseInt(code, 16);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ' ';
    });
}

/** <title> text (entity-decoded, whitespace-collapsed) or ''. */
export function extractHtmlTitle(html: string): string {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  if (!m?.[1]) return '';
  return decodeHtmlEntities(m[1].replace(/\s+/g, ' ').trim());
}

/** Reduce HTML to clean readable text: drop script/style, then all tags. */
export function stripHtmlToText(html: string): string {
  const withoutBlocks = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');
  const text = withoutBlocks
    .replace(/<[^>]+>/g, ' ');
  return decodeHtmlEntities(text).replace(/\s+/g, ' ').trim();
}

// ---------------------------------------------------------------------------
// Ingestion entry points
// ---------------------------------------------------------------------------

export interface UploadImportResult {
  filename: string;
  chunksIndexed: number;
  preview: string;
}

/** Index an uploaded file's text into the knowledge store. */
export async function importUploadedFile(
  client: SupabaseClient,
  userId: string,
  input: { filename: string; buffer: Buffer },
): Promise<UploadImportResult> {
  const text = await extractUploadText(input.filename, input.buffer);
  const chunksIndexed = chunkContent(text).length;
  await ingestDocument(client, userId, {
    title: input.filename,
    content: text,
    sourceType: 'file',
  });
  return {
    filename: input.filename,
    chunksIndexed,
    preview: text.replace(/\s+/g, ' ').trim().slice(0, 240),
  };
}

export interface UrlImportResult {
  title: string;
  url: string;
  chunksIndexed: number;
  /** knowledge_docs id of the ingested document (for immediate grounding). */
  docId: string;
}

/** Find http(s) URLs mentioned in a chat message (trailing punctuation trimmed). */
export function findUrlsInMessage(message: string): string[] {
  const found = message.match(/https?:\/\/[^\s<>"'`]+/gi) ?? [];
  return found
    .map((u) => u.replace(/[.,;:!?)\]]+$/g, ''))
    .filter((u) => u.length > 8);
}

// ---------------------------------------------------------------------------
// YouTube ingestion (oEmbed metadata + caption tracks)
// ---------------------------------------------------------------------------

const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com']);

/** Video id for youtube.com/watch|shorts|live|embed and youtu.be links. */
export function extractYouTubeVideoId(url: URL): string | null {
  const host = url.hostname.toLowerCase();
  if (host === 'youtu.be') {
    const id = url.pathname.split('/').filter(Boolean)[0];
    return id && /^[\w-]{6,}$/.test(id) ? id : null;
  }
  if (!YOUTUBE_HOSTS.has(host)) return null;
  if (url.pathname === '/watch') {
    const v = url.searchParams.get('v');
    return v && /^[\w-]{6,}$/.test(v) ? v : null;
  }
  const m = /^\/(?:shorts|live|embed)\/([\w-]{6,})/.exec(url.pathname);
  return m?.[1] ?? null;
}

export function isYouTubeUrl(url: URL): boolean {
  return extractYouTubeVideoId(url) !== null;
}

export interface CaptionTrackInfo {
  baseUrl: string;
  languageCode?: string;
  kind?: string;
}

/** Parse captionTracks JSON out of a YouTube watch page HTML. */
export function parseCaptionTracks(html: string): CaptionTrackInfo[] {
  const m = /"captionTracks"\s*:\s*(\[[\s\S]*?\])/.exec(html);
  if (!m?.[1]) return [];
  try {
    const parsed = JSON.parse(m[1]) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((t): t is Record<string, unknown> => !!t && typeof t === 'object')
      .map((t) => ({
        baseUrl: typeof t.baseUrl === 'string' ? t.baseUrl : '',
        languageCode: typeof t.languageCode === 'string' ? t.languageCode : undefined,
        kind: typeof t.kind === 'string' ? t.kind : undefined,
      }))
      .filter((t) => t.baseUrl.length > 0);
  } catch {
    return [];
  }
}

/** Reduce a timedtext XML payload to clean plain caption text. */
export function timedTextToPlainText(xml: string): string {
  return decodeHtmlEntities(xml.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

interface FetchedText {
  ok: boolean;
  status: number;
  text: string;
}

async function fetchTextWithTimeout(
  url: string,
  fetchFn: typeof fetch,
  timeoutMs: number,
): Promise<FetchedText> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, {
      method: 'GET',
      headers: {
        Accept: 'text/html,application/json,text/xml;q=0.9,*/*;q=0.8',
        'User-Agent': 'Mozilla/5.0 DEEKSH-AI knowledge importer',
      },
      signal: controller.signal,
      redirect: 'follow',
    });
    const text = res.ok ? (await res.text()).slice(0, URL_MAX_BYTES) : '';
    return { ok: res.ok, status: res.status, text };
  } catch {
    return { ok: false, status: 0, text: '' };
  } finally {
    clearTimeout(timer);
  }
}

function metaDescription(html: string): string {
  const m =
    /<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i.exec(html) ??
    /<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']*)["']/i.exec(html);
  return m?.[1] ? decodeHtmlEntities(m[1]).trim() : '';
}

/** Index a YouTube link: oEmbed title/author + meta description + captions. */
async function importYouTube(
  client: SupabaseClient,
  userId: string,
  url: URL,
  fetchFn: typeof fetch,
): Promise<UrlImportResult> {
  const videoId = extractYouTubeVideoId(url);
  if (!videoId) throw new NotesImportError('That YouTube link has no video id.');

  // Metadata via oEmbed (fixed youtube.com host — no SSRF surface).
  let title = '';
  let author = '';
  const oembed = await fetchTextWithTimeout(
    `https://www.youtube.com/oembed?url=${encodeURIComponent(url.toString())}&format=json`,
    fetchFn,
    URL_FETCH_TIMEOUT_MS,
  );
  if (oembed.ok) {
    try {
      const data = JSON.parse(oembed.text) as { title?: unknown; author_name?: unknown };
      if (typeof data.title === 'string') title = data.title;
      if (typeof data.author_name === 'string') author = data.author_name;
    } catch {
      // Fall through to watch-page metadata.
    }
  }

  // Watch page: description + caption tracks.
  const watch = await fetchTextWithTimeout(url.toString(), fetchFn, URL_FETCH_TIMEOUT_MS);
  const html = watch.ok ? watch.text : '';
  if (!html && !title) {
    throw new NotesImportError('Could not read that YouTube link. It may be private or removed.', 502);
  }
  if (!title) title = extractHtmlTitle(html);
  const description = metaDescription(html);

  let captions = '';
  if (html) {
    const tracks = parseCaptionTracks(html);
    const track =
      tracks.find((t) => t.languageCode?.startsWith('en') && t.kind !== 'asr') ??
      tracks.find((t) => t.languageCode?.startsWith('en')) ??
      tracks[0];
    if (track) {
      try {
        const trackUrl = new URL(track.baseUrl);
        const hostOk =
          trackUrl.protocol === 'https:' &&
          (trackUrl.hostname.endsWith('youtube.com') || trackUrl.hostname.endsWith('googlevideo.com'));
        if (hostOk) {
          const cap = await fetchTextWithTimeout(track.baseUrl, fetchFn, URL_FETCH_TIMEOUT_MS);
          if (cap.ok) captions = timedTextToPlainText(cap.text);
        }
      } catch {
        captions = '';
      }
    }
  }

  const parts = [
    `Source: ${url.toString()}`,
    title ? `Title: ${title}` : '',
    author ? `Author: ${author}` : '',
    description ? `Description: ${description}` : '',
    captions ? `Captions:\n${captions}` : '',
  ].filter(Boolean);
  const content = parts.join('\n\n');
  if (!title && !captions && !description) {
    throw new NotesImportError('Could not read that YouTube link. It may be private or removed.', 502);
  }

  const chunksIndexed = chunkContent(content).length;
  const doc = await ingestDocument(client, userId, {
    title: title || url.hostname,
    content,
    sourceType: 'note',
  });
  return { title: title || url.hostname, url: url.toString(), chunksIndexed, docId: doc.id };
}

const URL_FETCH_TIMEOUT_MS = 10_000;
const URL_MAX_BYTES = 2_000_000;

/**
 * Fetch a public web page, reduce it to text, and index it under its
 * title + URL. The indexed content is prefixed with the source URL so
 * citations/snippets carry provenance.
 */
export async function importFromUrl(
  client: SupabaseClient,
  userId: string,
  rawUrl: string,
  options?: { fetchFn?: typeof fetch },
): Promise<UrlImportResult> {
  const url = parseIngestUrl(rawUrl);
  const fetchFn = options?.fetchFn ?? fetch;
  if (isYouTubeUrl(url)) {
    return importYouTube(client, userId, url, fetchFn);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), URL_FETCH_TIMEOUT_MS);

  let html: string;
  try {
    const res = await fetchFn(url.toString(), {
      method: 'GET',
      headers: {
        Accept: 'text/html,application/xhtml+xml,text/plain;q=0.8',
        'User-Agent': 'Mozilla/5.0 DEEKSH-AI knowledge importer',
      },
      signal: controller.signal,
      redirect: 'follow',
    });
    if (!res.ok) {
      throw new NotesImportError(`That page returned HTTP ${res.status}.`, 502);
    }
    const full = await res.text();
    html = full.slice(0, URL_MAX_BYTES);
  } catch (err) {
    if (err instanceof NotesImportError) throw err;
    throw new NotesImportError('Could not fetch that URL. Check the address and try again.', 502);
  } finally {
    clearTimeout(timer);
  }

  const title = extractHtmlTitle(html) || url.hostname;
  const text = stripHtmlToText(html);
  if (!text) {
    throw new NotesImportError('No readable text found at that URL.');
  }

  const content = `Source: ${url.toString()}\n\n${text}`;
  const chunksIndexed = chunkContent(content).length;
  const doc = await ingestDocument(client, userId, { title, content, sourceType: 'note' });
  return { title, url: url.toString(), chunksIndexed, docId: doc.id };
}
