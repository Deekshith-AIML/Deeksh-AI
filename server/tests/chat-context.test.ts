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
  heuristicThreadTitle,
  RECENT_MESSAGE_LIMIT,
} from '../src/services/context.service.js';
import { getMemorySettings } from '../src/services/memory.service.js';
import { assistantReply } from './helpers/geminiMocks.js';
import {
  isConversationalFollowUp,
  hasExplicitActionCue,
  shouldGateToolsForFollowUp,
  isFactualFollowUp,
  buildContextualSearchQuery,
} from '../src/services/intent.service.js';
import { buildSystemPrompt } from '../src/prompts/system.prompt.js';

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
    // Tavily-shaped stub for the /search slash turn + follow-up search.
    const fetchSpy = vi.fn(async (url: string, _init?: RequestInit) => {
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
    });
    vi.stubGlobal('fetch', fetchSpy);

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
      tools?: unknown;
      messages: Array<{ role: string; content: string }>;
    };
    const joined = args.messages.map((m) => `${m.role}: ${m.content}`).join('\n');
    expect(joined).toContain('/search top films of Allu Arjun');
    expect(joined).toContain('Pushpa: The Rule');
    // Follow-up gating: NO tools offered on the follow-up turn.
    expect(args.tools).toBeUndefined();
    // Factual follow-up triggered a CONTEXTUALIZED web search (prior topic
    // + follow-up core) and its [S#] results were injected with the
    // cross-check instruction — while task tools stayed gated off.
    const tavilyQueries = fetchSpy.mock.calls
      .filter((c) => String(c[0]).includes('api.tavily.com'))
      .map((c) => {
        const init = c[1] as RequestInit | undefined;
        return String((JSON.parse(String(init?.body ?? '{}')) as { query?: string }).query ?? '');
      });
    expect(
      tavilyQueries.some((q) => /allu arjun/i.test(q) && /sukumar/i.test(q)),
    ).toBe(true);
    expect(joined).toContain('Cross-check the items from the previous assistant message');
    expect(joined).toContain('[S1] Pushpa: The Rule');
    // No hallucinated few-shot/demo task titles anywhere in the prompt.
    for (const fake of ['Water the plants', 'Call the dentist', 'Buy groceries', 'Call Sukumar']) {
      expect(joined).not.toContain(fake);
    }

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

describe('intent.service — follow-up detection', () => {
  it.each([
    'which of those were directed by Sukumar?',
    'which ones are the highest rated?',
    'out of these, pick the comedy',
    'tell me more about #3',
    'who directed it?',
    'number 2 please',
    'what about the first one?',
  ])('detects follow-up: %s', (message) => {
    expect(isConversationalFollowUp(message)).toBe(true);
  });

  it.each([
    'add a task to buy milk',
    'search for allu arjun films',
    'create a reminder for tomorrow',
    'play lofi beats',
    'what is the zebra launch code from my notes?',
  ])('does not flag fresh requests as follow-ups: %s', (message) => {
    expect(isConversationalFollowUp(message)).toBe(false);
  });

  it('gates follow-ups only when no explicit action cue is present', () => {
    expect(shouldGateToolsForFollowUp('which of those were directed by Sukumar?')).toBe(true);
    expect(shouldGateToolsForFollowUp('tell me more about #3')).toBe(true);
    // Explicit tasks/search cue re-enables normal routing.
    expect(hasExplicitActionCue('which of those tasks is urgent?')).toBe(true);
    expect(shouldGateToolsForFollowUp('which of those tasks is urgent?')).toBe(false);
    expect(shouldGateToolsForFollowUp('search which of those films won awards')).toBe(false);
  });

  it.each([
    'which of those were directed by Sukumar?',
    'which ones won awards?',
    'who directed the first one?',
  ])('detects factual follow-up: %s', (message) => {
    expect(isFactualFollowUp(message)).toBe(true);
  });

  it.each([
    'tell me more about #3',
    'what about the first one?',
    'number 2 please',
  ])('non-factual follow-ups do not trigger web search: %s', (message) => {
    expect(isFactualFollowUp(message)).toBe(false);
  });

  it('builds a contextualized search query from prior topic + follow-up core', () => {
    expect(
      buildContextualSearchQuery(
        'which of those were directed by Sukumar?',
        'search top 10 films of allu arjun',
        'Here are the top films...',
      ),
    ).toBe('top 10 films of allu arjun directed by Sukumar');

    expect(
      buildContextualSearchQuery(
        'which of those was directed by Sukumar?',
        '/search top films of Allu Arjun',
        'Pushpa: The Rule ...',
      ),
    ).toBe('top films of Allu Arjun directed by Sukumar');

    // Falls back to the prior assistant reply when no prior user turn exists.
    const fallback = buildContextualSearchQuery(
      'who directed it?',
      null,
      'Pushpa The Rule Ala Vaikunthapurramuloo list',
    );
    expect(fallback).toContain('Pushpa');
    expect(fallback).toContain('who directed it');
  });
});

describe('system prompt hygiene (no hallucinated examples)', () => {
  it('contains zero hardcoded fake task titles and the anti-invention rule', () => {
    const prompt = buildSystemPrompt('user-1', {
      now: '2026-12-13',
      timezone: 'Asia/Kolkata',
      knowledgeContext: '[N1] Launch codes: the code is 77429',
    });

    for (const fake of ['Buy groceries', 'Call Sukumar', 'Finish project report', 'Water the plants', 'Call the dentist']) {
      expect(prompt).not.toContain(fake);
    }
    expect(prompt).toContain('NEVER invent or copy example tasks');
    expect(prompt).toContain('answer directly from the conversation history');
    expect(prompt).toContain('do NOT call `create_task`');
  });

  it('smart thread title: LLM title on first turn is persisted + returned as threadTitle', async () => {
    resetFakeSupabase();
    registerUser(TOKEN, USER, 'a@example.com');
    const threadRes = await request(app).post('/api/chat/threads').set(auth()).send({});
    openaiCreate.mockReset();
    openaiCreate
      .mockResolvedValueOnce(assistantReply('Got it — noted for December 22.'))
      .mockResolvedValueOnce(assistantReply('[]')) // auto-extraction: no facts
      .mockResolvedValueOnce(assistantReply('Final Project Demo Plan'));

    const res = await request(app)
      .post('/api/chat')
      .set(auth())
      .send({
        message: 'My final project demo is scheduled for December 22, 2026 and my roll number is 23BD1A6601.',
        threadId: threadRes.body.threadId,
      });

    expect(res.status).toBe(200);
    expect(res.body.threadTitle).toBe('Final Project Demo Plan');
    const thread = fakeDb.chat_threads.find((t) => t.id === res.body.threadId);
    expect(thread?.title).toBe('Final Project Demo Plan');
    // Third LLM call is the title prompt.
    const titleCall = openaiCreate.mock.calls[2]![0] as {
      messages: Array<{ content: string }>;
    };
    expect(titleCall.messages.map((m) => m.content).join('\n')).toContain('3-5 words');
  });

  it('smart thread title: heuristic fallback + uniqueness ("· 2") when LLM fails', async () => {
    resetFakeSupabase();
    registerUser(TOKEN, USER, 'a@example.com');
    fakeDb.chat_threads.push({
      id: 'thread-existing',
      user_id: USER,
      title: 'Discussing Quarterly Budget Planning Design',
      rolling_summary: null,
      summarized_through_id: null,
      created_at: '2026-12-01T00:00:00.000Z',
      updated_at: '2026-12-01T00:00:00.000Z',
    });
    openaiCreate.mockReset();
    openaiCreate
      .mockResolvedValueOnce(assistantReply('Sure — here is a planning outline.'))
      .mockRejectedValueOnce(Object.assign(new Error('upstream 503'), { status: 503 }));

    const threadRes = await request(app).post('/api/chat/threads').set(auth()).send({});
    const message = 'Discussing quarterly budget planning for the design team roadmap';
    const res = await request(app)
      .post('/api/chat')
      .set(auth())
      .send({ message, threadId: threadRes.body.threadId });

    expect(res.status).toBe(200);
    expect(heuristicThreadTitle(message)).toBe('Discussing Quarterly Budget Planning Design');
    expect(res.body.threadTitle).toBe('Discussing Quarterly Budget Planning Design · 2');
    const thread = fakeDb.chat_threads.find((t) => t.id === res.body.threadId);
    expect(thread?.title).toBe('Discussing Quarterly Budget Planning Design · 2');
  });

  it('heuristicThreadTitle strips filler and title-cases key words', () => {
    expect(heuristicThreadTitle('hi can you please help me plan my GATE exam preparation')).toBe(
      'Plan GATE Exam Preparation',
    );
    expect(heuristicThreadTitle('hello')).toBe('New Conversation');
    expect(heuristicThreadTitle('/todo Buy milk tomorrow morning')).toBe('Buy Milk Tomorrow Morning');
  });

  it('permanently identifies as DEEKSH, never a generic Assistant/TaskMate', () => {
    const prompt = buildSystemPrompt('user-1', {
      now: '2026-12-13',
      timezone: 'Asia/Kolkata',
    });

    expect(prompt).toContain('You are DEEKSH (DEEKSH AI)');
    expect(prompt).toContain('Your name is always DEEKSH');
    expect(prompt).toContain("never refer to yourself as 'Assistant'");
    expect(prompt).toContain('dedicated personal AI assistant with continuous context retention');
    expect(prompt).not.toContain('TaskMate');
    expect(prompt).not.toContain('My name is Assistant');
    expect(prompt).not.toContain('You are Assistant');
  });
});
