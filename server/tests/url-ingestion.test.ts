/**
 * tests/url-ingestion.test.ts
 * ---------------------------
 * Seamless URL & YouTube ingestion:
 *   - YouTube helpers (video id, captionTracks parsing, timedtext strip)
 *   - importFromUrl YouTube path: oEmbed title/author + meta description
 *     + caption tracks indexed into knowledge_docs/chunks
 *   - SSRF blocklist still enforced at parseIngestUrl
 *   - Normal chat with a pasted URL auto-indexes it, records the 🔗
 *     thread note, and grounds the reply in the fetched chunks ([N1])
 *   - Chat SSRF attempt degrades to a `notice` without creating docs
 *
 * Google/YouTube/example.com fetches are stubbed; OpenAI SDK + Supabase
 * are the existing fakes. No network.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { openaiCreate } = vi.hoisted(() => ({ openaiCreate: vi.fn() }));

vi.mock('openai', () => {
  class APIConnectionTimeoutError extends Error {}
  class APIError extends Error {}
  class FakeOpenAI {
    chat = { completions: { create: openaiCreate } };
    static APIConnectionTimeoutError = APIConnectionTimeoutError;
    static APIError = APIError;
    constructor(_options?: Record<string, unknown>) {}
  }
  return { default: FakeOpenAI };
});

vi.mock('../src/services/supabase.service.js', async () => {
  const { fakeCreateUserScopedClient } = await import('./helpers/fakeSupabase.js');
  return {
    createUserScopedClient: fakeCreateUserScopedClient,
    createAdminClient: () => {
      throw new Error('admin client unavailable in tests');
    },
  };
});

import request from 'supertest';
import app from '../src/app.js';
import {
  extractYouTubeVideoId,
  parseCaptionTracks,
  timedTextToPlainText,
  findUrlsInMessage,
  parseIngestUrl,
  importFromUrl,
} from '../src/services/notes-import.service.js';
import { assistantReply } from './helpers/geminiMocks.js';
import {
  fakeCreateUserScopedClient,
  registerUser,
  resetFakeSupabase,
  fakeDb,
} from './helpers/fakeSupabase.js';

const TOKEN = 'headerU.payloadU.signatureU';
const USER = '66666666-6666-4666-8666-666666666666';
const auth = () => ({ Authorization: `Bearer ${TOKEN}` });

const WATCH_HTML = [
  '<html><head><title>Deep Dive into React - YouTube</title>',
  '<meta name="description" content="A deep dive into React internals and hooks.">',
  '<script>var ytInitialPlayerResponse = {"captions":{"playerCaptionsTracklistRenderer":{"captionTracks":[{"baseUrl":"https://www.youtube.com/api/timedtext?v=abc123\\u0026lang=en","languageCode":"en"}]}}};</script>',
  '</head><body>watch page</body></html>',
].join('');

const CAPTION_XML =
  '<timedtext format="3"><body><p t="0" d="2000">Hello captions world</p><p t="2000">React makes UIs declarative</p></body></timedtext>';

const ARTICLE_HTML =
  '<html><head><title>Example Article</title></head><body><p>Hyderabad exam timetable details and room allotment.</p></body></html>';

function stubWeb() {
  const fetchFn = vi.fn(async (url: string) => {
    const u = String(url);
    if (u.includes('youtube.com/oembed')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ title: 'Deep Dive into React', author_name: 'Dev Channel' }),
        text: async () => JSON.stringify({ title: 'Deep Dive into React', author_name: 'Dev Channel' }),
      };
    }
    if (u.includes('timedtext')) {
      return { ok: true, status: 200, json: async () => ({}), text: async () => CAPTION_XML };
    }
    if (u.includes('youtube.com/watch')) {
      return { ok: true, status: 200, json: async () => ({}), text: async () => WATCH_HTML };
    }
    if (u.includes('example.com')) {
      return { ok: true, status: 200, json: async () => ({}), text: async () => ARTICLE_HTML };
    }
    return { ok: true, status: 200, json: async () => ({}), text: async () => '' };
  });
  vi.stubGlobal('fetch', fetchFn);
  return fetchFn;
}

beforeEach(() => {
  resetFakeSupabase();
  registerUser(TOKEN, USER, 'url@example.com');
  openaiCreate.mockReset();
  openaiCreate.mockResolvedValue(assistantReply('Grounded reply about the content.'));
  stubWeb();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('YouTube helpers', () => {
  it('extracts video ids from watch/shorts/youtu.be forms', () => {
    expect(extractYouTubeVideoId(new URL('https://www.youtube.com/watch?v=abc123XYZ&t=4'))).toBe('abc123XYZ');
    expect(extractYouTubeVideoId(new URL('https://youtu.be/abc123XYZ?si=xyz'))).toBe('abc123XYZ');
    expect(extractYouTubeVideoId(new URL('https://www.youtube.com/shorts/abc123XYZ'))).toBe('abc123XYZ');
    expect(extractYouTubeVideoId(new URL('https://example.com/watch?v=abc123XYZ'))).toBeNull();
  });

  it('parses captionTracks (with \\u0026 escapes) and strips timedtext XML', () => {
    const tracks = parseCaptionTracks(WATCH_HTML);
    expect(tracks).toHaveLength(1);
    expect(tracks[0]!.languageCode).toBe('en');
    expect(tracks[0]!.baseUrl).toContain('timedtext');
    expect(timedTextToPlainText(CAPTION_XML)).toBe('Hello captions world React makes UIs declarative');
  });

  it('findUrlsInMessage extracts + trims trailing punctuation', () => {
    expect(findUrlsInMessage('summarize this https://example.com/a?x=1.')).toEqual([
      'https://example.com/a?x=1',
    ]);
    expect(findUrlsInMessage('no links here')).toEqual([]);
  });
});

describe('importFromUrl — YouTube', () => {
  it('indexes oEmbed title/author + description + captions', async () => {
    const client = fakeCreateUserScopedClient(TOKEN);
    const fetchFn = (globalThis.fetch as unknown) as typeof fetch;
    const result = await importFromUrl(client, USER, 'https://www.youtube.com/watch?v=abc123XYZ', {
      fetchFn,
    });

    expect(result.title).toBe('Deep Dive into React');
    expect(result.chunksIndexed).toBeGreaterThanOrEqual(1);
    expect(result.docId).toBeTruthy();
    const doc = fakeDb.knowledge_docs.find((d) => d.id === result.docId);
    expect(doc?.title).toBe('Deep Dive into React');
    expect(doc?.content).toContain('Dev Channel');
    expect(doc?.content).toContain('deep dive into React internals');
    expect(doc?.content).toContain('Hello captions world');
    expect(fakeDb.knowledge_chunks.some((c) => c.doc_id === result.docId)).toBe(true);
  });

  it('SSRF: parseIngestUrl still blocks private/local targets', () => {
    for (const bad of [
      'http://127.0.0.1/admin',
      'http://localhost:3001/health',
      'http://10.0.0.5/x',
      'http://192.168.1.1/x',
      'http://[::1]/x',
      'ftp://example.com/x',
    ]) {
      expect(() => parseIngestUrl(bad)).toThrow();
    }
    expect(parseIngestUrl('https://www.youtube.com/watch?v=abc123XYZ').hostname).toBe('www.youtube.com');
  });
});

describe('chat auto-ingest of pasted URLs', () => {
  it('indexes the URL, notes the thread, and grounds the reply', async () => {
    const res = await request(app)
      .post('/api/chat')
      .set(auth())
      .send({ message: 'summarize this link https://example.com/article' });

    expect(res.status).toBe(200);
    expect(fakeDb.knowledge_docs.map((d) => d.title)).toContain('Example Article');

    const threadId = res.body.threadId as string;
    expect(threadId).toBeTruthy();
    const notes = fakeDb.chat_messages.filter(
      (m) => m.thread_id === threadId && String(m.content).includes('Indexed'),
    );
    expect(notes.length).toBeGreaterThanOrEqual(1);

    const args = openaiCreate.mock.calls[0]![0] as {
      messages: Array<{ content: string }>;
    };
    const joined = args.messages.map((m) => m.content).join('\n');
    expect(joined).toContain('[N1] Example Article');
    expect(joined).toContain('Hyderabad exam timetable');
  });

  it('YouTube link in chat indexes metadata+captions and grounds the reply', async () => {
    const res = await request(app)
      .post('/api/chat')
      .set(auth())
      .send({ message: 'summarize this video https://www.youtube.com/watch?v=abc123XYZ' });

    expect(res.status).toBe(200);
    expect(fakeDb.knowledge_docs.map((d) => d.title)).toContain('Deep Dive into React');
    const args = openaiCreate.mock.calls[0]![0] as {
      messages: Array<{ content: string }>;
    };
    const joined = args.messages.map((m) => m.content).join('\n');
    expect(joined).toContain('Hello captions world');
  });

  it('SSRF link in chat degrades to a notice (200, no doc created)', async () => {
    const res = await request(app)
      .post('/api/chat')
      .set(auth())
      .send({ message: 'summarize http://127.0.0.1:3001/health' });

    expect(res.status).toBe(200);
    expect(res.body.notice).toContain("Couldn't index that link");
    expect(fakeDb.knowledge_docs).toHaveLength(0);
  });
});
