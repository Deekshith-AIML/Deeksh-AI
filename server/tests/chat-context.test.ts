/**
 * tests/chat-context.test.ts
 * --------------------------
 * Persistent conversation context (migration 0019 + context.service):
 *   - POST /api/chat returns threadId and persists both turns
 *   - GET /api/chat/history returns the thread + transcript (reload restore)
 *   - POST /api/chat/threads creates a fresh thread ("New Chat")
 *   - slash-command turns are persisted WITH their client_actions
 *   - buildConversationContext windows to the last 14 messages + summary
 *   - maybeSummarize/summarizeThreadNow folds >16 unsummarized turns
 *     into the rolling summary and advances the watermark
 *   - memory settings default: include_memory_in_chat true,
 *     include_sensitive_in_chat false for new users
 *
 * HTTP-level (supertest) like chat-isolation.test.ts; LLM + yt-search +
 * fetch are mocked — no network.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';

const { openaiCreate, ytsMock } = vi.hoisted(() => ({
  openaiCreate: vi.fn(),
  ytsMock: vi.fn(),
}));

vi.mock('openai', () => {
  class APIConnectionTimeoutError extends Error {}
  class APIError extends Error {}
  class FakeOpenAI {
    chat = { completions: { create: openaiCreate } };
    static APIConnectionTimeoutError = APIConnectionTimeoutError;
    static APIError = APIError;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    constructor(_options?: Record<string, unknown>) {}
  }
  return { default: FakeOpenAI };
});

vi.mock('yt-search', () => ({ default: ytsMock }));

vi.mock('../src/services/supabase.service.js', async () => {
  const { fakeCreateUserScopedClient } = await import('./helpers/fakeSupabase.js');
  return {
    createUserScopedClient: fakeCreateUserScopedClient,
    createAdminClient: () => {
      throw new Error('admin client unavailable in tests');
    },
  };
});

import app from '../src/app.js';
import {
  fakeCreateUserScopedClient,
  registerUser,
  resetFakeSupabase,
  fakeDb,
} from './helpers/fakeSupabase.js';
import {
  buildConversationContext,
  summarizeThreadNow,
  RECENT_MESSAGE_LIMIT,
} from '../src/services/context.service.js';
import { getMemorySettings } from '../src/services/memory.service.js';
import { assistantReply } from './helpers/geminiMocks.js';

const TOKEN = 'headerC.payloadC.signatureC';
const USER = '11111111-1111-4111-8111-111111111111';
const auth = () => ({ Authorization: `Bearer ${TOKEN}` });

const YT_HTML =
  '<script>var ytInitialData = {"contents":[{"videoRenderer":{"videoId":"dQw4w9WgXcQ","title":{"runs":[{"text":"Real Song Title"}]}}}]};</script>';

function seedThread(overrides: Partial<(typeof fakeDb.chat_threads)[number]> = {}) {
  const thread = {
    id: 'thread-seed-1',
    user_id: USER,
    title: null,
    rolling_summary: null,
    summarized_through_id: null,
    created_at: '2026-12-13T00:00:00.000Z',
    updated_at: '2026-12-13T00:00:00.000Z',
    ...overrides,
  };
  fakeDb.chat_threads.push(thread);
  return thread;
}

function seedMessage(
  index: number,
  overrides: Partial<(typeof fakeDb.chat_messages)[number]> = {},
) {
  const msg = {
    id: `msg-${index}`,
    thread_id: 'thread-seed-1',
    user_id: USER,
    role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
    content: `message ${index}`,
    client_actions: null,
    sources: null,
    // Strictly increasing ISO timestamps (lexicographic = chronological).
    created_at: new Date(1_700_000_000_000 + index * 1000).toISOString(),
    ...overrides,
  };
  fakeDb.chat_messages.push(msg);
  return msg;
}

describe('persistent chat context (HTTP)', () => {
  beforeEach(() => {
    resetFakeSupabase();
    registerUser(TOKEN, USER, 'a@example.com');
    openaiCreate.mockReset();
    openaiCreate.mockResolvedValue(assistantReply('Hello there!'));
    ytsMock.mockReset();
    ytsMock.mockRejectedValue(new Error('yt-search down'));
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Promise.resolve({
          ok: true,
          status: 200,
          text: async () => YT_HTML,
          json: async () => ({}),
        }),
      ),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('POST /api/chat returns threadId and persists both turns', async () => {
    const res = await request(app).post('/api/chat').set(auth()).send({ message: 'hello' });

    expect(res.status).toBe(200);
    expect(res.body.reply).toBe('Hello there!');
    const threadId = res.body.threadId as string;
    expect(threadId).toBeTruthy();

    const history = await request(app)
      .get('/api/chat/history')
      .query({ threadId })
      .set(auth());

    expect(history.status).toBe(200);
    expect(history.body.thread.id).toBe(threadId);
    expect(history.body.messages).toHaveLength(2);
    expect(history.body.messages[0]).toMatchObject({ role: 'user', content: 'hello' });
    expect(history.body.messages[1]).toMatchObject({ role: 'assistant', content: 'Hello there!' });
  });

  it('continues the same thread when threadId is sent back', async () => {
    const first = await request(app).post('/api/chat').set(auth()).send({ message: 'one' });
    const threadId = first.body.threadId as string;

    const second = await request(app)
      .post('/api/chat')
      .set(auth())
      .send({ message: 'two', threadId });

    expect(second.body.threadId).toBe(threadId);
    expect(fakeDb.chat_messages.filter((m) => m.thread_id === threadId)).toHaveLength(4);
  });

  it('POST /api/chat/threads creates a fresh thread with empty history', async () => {
    const first = await request(app).post('/api/chat').set(auth()).send({ message: 'old' });
    const created = await request(app).post('/api/chat/threads').set(auth()).send({});

    expect(created.status).toBe(201);
    expect(created.body.threadId).toBeTruthy();
    expect(created.body.threadId).not.toBe(first.body.threadId);

    const history = await request(app)
      .get('/api/chat/history')
      .query({ threadId: created.body.threadId })
      .set(auth());
    expect(history.body.messages).toHaveLength(0);
  });

  it('persists slash-command turns WITH their client_actions (play)', async () => {
    const res = await request(app)
      .post('/api/chat')
      .set(auth())
      .send({ message: '/play lofi beats' });

    expect(res.status).toBe(200);
    const threadId = res.body.threadId as string;

    const history = await request(app)
      .get('/api/chat/history')
      .query({ threadId })
      .set(auth());

    const assistant = history.body.messages.find((m: { role: string }) => m.role === 'assistant');
    expect(assistant.content).toContain('Playing');
    expect(assistant.client_actions).toEqual([
      {
        type: 'PLAY_MEDIA',
        title: 'Real Song Title',
        url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        embedId: 'dQw4w9WgXcQ',
        platform: 'youtube',
      },
    ]);
    // The LLM was never consulted for the slash turn.
    expect(openaiCreate).not.toHaveBeenCalled();
  });

  it('requires authentication for history/threads endpoints', async () => {
    expect((await request(app).get('/api/chat/history')).status).toBe(401);
    expect((await request(app).post('/api/chat/threads').send({})).status).toBe(401);
  });

  it('retains context: slash search turn + follow-up question on the same thread', async () => {
    // Tavily-shaped stub for the /search slash turn.
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (String(url).includes('api.tavily.com')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              results: [
                {
                  title: 'Pushpa: The Rule',
                  url: 'https://example.com/pushpa-2',
                  content: 'Allu Arjun returns in Pushpa 2, directed by Sukumar.',
                },
                {
                  title: 'Ala Vaikunthapurramuloo',
                  url: 'https://example.com/ala',
                  content: 'Allu Arjun starrer directed by Trivikram Srinivas.',
                },
              ],
            }),
            text: async () => '',
          };
        }
        return { ok: true, status: 200, json: async () => ({}), text: async () => '' };
      }),
    );

    // Turn 1: slash web-search (no LLM).
    const turn1 = await request(app)
      .post('/api/chat')
      .set(auth())
      .send({ message: '/search top films of Allu Arjun' });
    expect(turn1.status).toBe(200);
    expect(turn1.body.reply).toContain('Pushpa: The Rule');
    const threadId = turn1.body.threadId as string;
    expect(threadId).toBeTruthy();
    expect(openaiCreate).not.toHaveBeenCalled();

    // Turn 2: follow-up referencing turn 1 — the model must RECEIVE turn 1.
    openaiCreate.mockResolvedValue(
      assistantReply('Pushpa: The Rule was directed by Sukumar.'),
    );
    const turn2 = await request(app)
      .post('/api/chat')
      .set(auth())
      .send({ message: 'which of those was directed by Sukumar?', threadId });

    expect(turn2.status).toBe(200);
    expect(turn2.body.threadId).toBe(threadId);
    expect(turn2.body.reply).toContain('Sukumar');
    expect(openaiCreate).toHaveBeenCalledTimes(1);

    const args = openaiCreate.mock.calls[0]![0] as {
      messages: Array<{ role: string; content: string }>;
    };
    const joined = args.messages.map((m) => `${m.role}: ${m.content}`).join('\n');
    expect(joined).toContain('/search top films of Allu Arjun');
    expect(joined).toContain('Pushpa: The Rule');

    // Full transcript persisted under the thread (reload-safe).
    const history = await request(app)
      .get('/api/chat/history')
      .query({ threadId })
      .set(auth());
    expect(history.body.messages).toHaveLength(4);
    expect(history.body.messages[2].content).toBe('which of those was directed by Sukumar?');
    expect(history.body.messages[3].content).toContain('Sukumar');
  });
});

describe('context.service — windowing', () => {
  beforeEach(() => {
    resetFakeSupabase();
    registerUser(TOKEN, USER, 'a@example.com');
    openaiCreate.mockReset();
  });

  it('buildConversationContext returns summary + last 14 messages chronologically', async () => {
    seedThread({ rolling_summary: 'Earlier: user likes tea.' });
    for (let i = 0; i < 20; i += 1) seedMessage(i);

    const ctx = await buildConversationContext(
      fakeCreateUserScopedClient(TOKEN),
      USER,
      'thread-seed-1',
    );

    expect(ctx.rollingSummary).toBe('Earlier: user likes tea.');
    expect(ctx.recentMessages).toHaveLength(RECENT_MESSAGE_LIMIT);
    expect(ctx.recentMessages[0]!.content).toBe('message 8');
    expect(ctx.recentMessages[RECENT_MESSAGE_LIMIT - 1]!.content).toBe('message 19');
  });
});

describe('context.service — rolling summarization', () => {
  beforeEach(() => {
    resetFakeSupabase();
    registerUser(TOKEN, USER, 'a@example.com');
    openaiCreate.mockReset();
    openaiCreate.mockResolvedValue(assistantReply('- User prefers tea\n- Task: buy milk created'));
  });

  it('does nothing at or below 16 unsummarized turns', async () => {
    seedThread();
    for (let i = 0; i < 32; i += 1) seedMessage(i);

    const did = await summarizeThreadNow(fakeCreateUserScopedClient(TOKEN), USER, 'thread-seed-1');
    expect(did).toBe(false);
    expect(openaiCreate).not.toHaveBeenCalled();
  });

  it('folds older messages into the rolling summary and advances the watermark', async () => {
    const thread = seedThread({ rolling_summary: 'Old summary.' });
    for (let i = 0; i < 44; i += 1) seedMessage(i);
    // Watermark already covers the first 6 messages.
    thread.summarized_through_id = 'msg-5';

    const did = await summarizeThreadNow(fakeCreateUserScopedClient(TOKEN), USER, 'thread-seed-1');

    expect(did).toBe(true);
    expect(thread.rolling_summary).toContain('User prefers tea');
    // Summarized everything except the last 12 → watermark at msg-31 (44-12-1).
    expect(thread.summarized_through_id).toBe('msg-31');

    // The summarization prompt merged the previous summary + new messages.
    const args = openaiCreate.mock.calls[0]![0] as { messages: Array<{ content: string }> };
    const userPrompt = args.messages.map((m) => m.content).join('\n');
    expect(userPrompt).toContain('Old summary.');
    expect(userPrompt).toContain('message 6');
  });
});

describe('memory settings defaults', () => {
  beforeEach(() => {
    resetFakeSupabase();
    registerUser(TOKEN, USER, 'a@example.com');
  });

  it('new users default to memory-in-chat ON, sensitive OFF', async () => {
    const settings = (await getMemorySettings(
      fakeCreateUserScopedClient(TOKEN),
      USER,
    )) as unknown as Record<string, unknown>;

    expect(settings.include_memory_in_chat).toBe(true);
    expect(settings.include_sensitive_in_chat).toBe(false);
    expect(settings.automatic_memory_extraction).toBe(false);
  });
});
