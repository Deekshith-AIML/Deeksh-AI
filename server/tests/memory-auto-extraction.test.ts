/**
 * tests/memory-auto-extraction.test.ts
 * -------------------------------------
 * Automatic fact extraction with contradiction resolution, the Memory
 * Manager CRUD surface, and hybrid (vector + keyword + pinned) ranking:
 *   - shouldAutoExtract gate (greetings/searches/questions/tasks skip)
 *   - parseExtractedFacts filtering (confidence >= 0.75, categories,
 *     credentials, dedupe)
 *   - HTTP chat: durable facts extracted + saved, response carries
 *     `memoriesSaved`; BYOK header forwarded to the extraction call;
 *     secret never logged/persisted
 *   - duplicate skip (>= 0.92, no new detail) vs contradiction update
 *     (>= 0.78, incl. >= 0.92 WITH new detail)
 *   - GET /api/memories pinned-first ordering + ?q=/?category= filters
 *   - PATCH /api/memories/:id re-embedding + pin toggle; DELETE
 *   - hybridScore/keywordScore units + retrieveMemories re-ranking
 *
 * OpenAI SDK + global fetch are fakes; Supabase is the in-memory fake.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';

const { openaiCreate, ctorOptions } = vi.hoisted(() => ({
  openaiCreate: vi.fn(),
  ctorOptions: [] as Array<Record<string, unknown>>,
}));

vi.mock('openai', () => {
  class APIConnectionTimeoutError extends Error {}
  class APIError extends Error {}
  class FakeOpenAI {
    chat = { completions: { create: openaiCreate } };
    static APIConnectionTimeoutError = APIConnectionTimeoutError;
    static APIError = APIError;
    constructor(options?: Record<string, unknown>) {
      ctorOptions.push(options ?? {});
    }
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

import app from '../src/app.js';
import {
  shouldAutoExtract,
  parseExtractedFacts,
  heuristicExtractFacts,
  autoExtractAndSave,
} from '../src/services/auto-extraction.service.js';
import { retrieveMemories, updateMemorySettings } from '../src/services/memory.service.js';
import { keywordScore, hybridScore, tokenize } from '../src/services/hybrid-search.js';
import { assistantReply } from './helpers/geminiMocks.js';
import {
  fakeCreateUserScopedClient,
  registerUser,
  resetFakeSupabase,
  fakeDb,
  forceMatchSimilarity,
} from './helpers/fakeSupabase.js';

const TOKEN = 'headerM.payloadM.signatureM';
const USER = '33333333-3333-4333-8333-333333333333';
const SECRET = 'AIzaBYOKtestSECRETkey1234567890';
const auth = () => ({ Authorization: `Bearer ${TOKEN}` });

const FACTS_JSON = JSON.stringify([
  { fact: 'User lives in Hyderabad.', category: 'fact', confidence: 0.95 },
  { fact: 'User exam is on 20 December and roll number is 77429.', category: 'deadline', confidence: 0.9 },
  { fact: 'User prefers Python for scripting.', category: 'preference', confidence: 0.6 },
]);

function seedMemory(overrides: Record<string, unknown> = {}) {
  const row = {
    id: `mem-${fakeDb.memories.length + 1}`,
    user_id: USER,
    content: 'User lives in Hyderabad.',
    content_summary: 'User lives in Hyderabad.',
    category: 'fact',
    status: 'active',
    sensitivity: 'normal',
    pinned: false,
    superseded_by: null,
    expired_at: null,
    source_message_id: null,
    source_evidence: null,
    confidence: 'high',
    conflict_with: null,
    embedding_provider: 'gemini',
    embedding_model_version: 'gemini-test',
    embedding_dimensions: 1536,
    embedding: [9, 9, 9],
    embedding_768: null,
    extraction_timestamp: '2026-01-01T00:00:00.000Z',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    last_accessed_at: null,
    ...overrides,
  };
  fakeDb.memories.push(row as never);
  return row;
}

/** First LLM call = chat reply; second = extraction JSON. */
function mockChatThenExtraction(factsJson: string = FACTS_JSON): void {
  openaiCreate
    .mockReset()
    .mockResolvedValueOnce(assistantReply('Got it!'))
    .mockResolvedValue(assistantReply(factsJson));
}

beforeEach(() => {
  resetFakeSupabase();
  registerUser(TOKEN, USER, 'auto@example.com');
  openaiCreate.mockReset();
  openaiCreate.mockResolvedValue(assistantReply('Got it!'));
  ctorOptions.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({}),
      text: async () => '',
    })),
  );
});

afterEach(() => {
  forceMatchSimilarity(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Heuristic gate + parser
// ---------------------------------------------------------------------------

describe('shouldAutoExtract gate', () => {
  it.each([
    'hello',
    'thanks!',
    'search top 10 films of allu arjun',
    '/todo buy milk tomorrow morning please',
    'which of those were directed by Sukumar?',
    'add a task to buy milk',
    'play some lofi music please',
    'what is the weather today?',
  ])('skips: %s', (message) => {
    expect(shouldAutoExtract(message)).toBe(false);
  });

  it.each([
    'I live in Hyderabad and my college is near Osmania University.',
    'My exam is on 20 December and my roll number is 77429.',
    'I prefer Python for scripting and I study every evening.',
    'Please remember that I am allergic to peanuts from now on.',
    'Actually my final project demo got moved to December 28, 2026.',
    'My interview got rescheduled to next week.',
    'Hi DEEKSH, my final B.Tech project review is on January 4th and I am preparing for GATE 2027.',
  ])('extracts from: %s', (message) => {
    expect(shouldAutoExtract(message)).toBe(true);
  });
});

describe('parseExtractedFacts', () => {
  it('keeps >= 0.75 confidence facts with valid categories, drops the rest', () => {
    const raw = JSON.stringify([
      { fact: 'User lives in Hyderabad.', category: 'fact', confidence: 0.95 },
      { fact: 'User maybe likes tea.', category: 'preference', confidence: 0.5 },
      { fact: 'User invented a category.', category: 'bogus', confidence: 0.99 },
      { fact: 'User lives in Hyderabad.', category: 'fact', confidence: 0.9 },
      { fact: 'The password is Sup3rSecret99.', category: 'fact', confidence: 0.99 },
    ]);
    const facts = parseExtractedFacts(raw);
    expect(facts).toEqual([{ fact: 'User lives in Hyderabad.', category: 'fact', confidence: 0.95 }]);
  });

  it('returns [] for non-JSON garbage', () => {
    expect(parseExtractedFacts('no json here')).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Hybrid scoring units
// ---------------------------------------------------------------------------

describe('heuristicExtractFacts (deterministic safety net)', () => {
  it('extracts event deadlines from explicit statements', () => {
    const facts = heuristicExtractFacts(
      'Hi DEEKSH, my final B.Tech project review is on January 4th and my semester exam starts on January 6th.',
    );
    expect(facts.some((f) => f.category === 'deadline' && f.fact.includes('January 4'))).toBe(true);
    expect(facts.some((f) => f.category === 'deadline' && f.fact.includes('January 6'))).toBe(true);
  });

  it('extracts studying goals and roll numbers', () => {
    const facts = heuristicExtractFacts(
      'I am preparing for GATE 2027 and my roll number is 23BD1A6601.',
    );
    expect(facts.some((f) => f.category === 'commitment' && f.fact.includes('GATE 2027'))).toBe(true);
    expect(facts.some((f) => f.fact.includes('23BD1A6601'))).toBe(true);
  });

  it('splits compound sentences into distinct facts (review + exam + goal)', () => {
    const facts = heuristicExtractFacts(
      "H, my final B.Tech project review is on January 4th and my semester exam starts on January 6th. I'm also preparing for GATE 2027",
    );
    expect(facts).toHaveLength(3);
    expect(facts.some((f) => f.category === 'deadline' && f.fact.includes('January 4'))).toBe(true);
    expect(facts.some((f) => f.category === 'deadline' && f.fact.includes('January 6'))).toBe(true);
    expect(facts.some((f) => f.category === 'commitment' && f.fact.includes('GATE 2027'))).toBe(true);
  });

  it('returns [] for greetings and generic questions', () => {
    expect(heuristicExtractFacts('hello there, how are you today?')).toEqual([]);
    expect(heuristicExtractFacts('what is the weather today?')).toEqual([]);
  });
});

describe('hybrid search scoring', () => {
  it('keywordScore rewards exact digit-token matches over partial overlap', () => {
    const pool = [tokenize('User roll number is 77429 in the lab record book'), tokenize('User keeps a lab record notebook')];
    const query = tokenize('roll number 77429');
    const exact = keywordScore(query, pool[0]!, pool);
    const partial = keywordScore(query, pool[1]!, pool);
    expect(exact).toBeGreaterThan(partial);
    expect(exact).toBeGreaterThan(0.8);
  });

  it('hybridScore blends 0.65 vector + 0.35 keyword + pinned boost', () => {
    expect(hybridScore(0.8, 1, false)).toBeCloseTo(0.87);
    expect(hybridScore(0.8, 1, true)).toBeCloseTo(0.92);
    expect(hybridScore(0.8, 0, false)).toBeCloseTo(0.52);
  });
});

// ---------------------------------------------------------------------------
// HTTP chat: extraction + memoriesSaved
// ---------------------------------------------------------------------------

describe('auto-extraction over HTTP chat', () => {
  const MESSAGE =
    'I live in Hyderabad and my exam is on 20 December. My roll number is 77429 and I prefer Python for scripting.';

  it('extracts durable facts, filters low confidence, returns memoriesSaved', async () => {
    mockChatThenExtraction();

    const res = await request(app).post('/api/chat').set(auth()).send({ message: MESSAGE });

    expect(res.status).toBe(200);
    expect(res.body.memoriesSaved).toHaveLength(2);
    expect(res.body.memoriesSaved.map((m: { action: string }) => m.action)).toEqual(['created', 'created']);
    expect(res.body.memoriesSaved.map((m: { fact: string }) => m.fact)).toContain('User lives in Hyderabad.');

    expect(fakeDb.memories).toHaveLength(2);
    const categories = fakeDb.memories.map((m) => m.category).sort();
    expect(categories).toEqual(['deadline', 'fact']);
    expect(fakeDb.memories.every((m) => m.content.includes('Python'))).toBe(false);
  });

  it('forwards the BYOK key to BOTH chat and extraction provider calls', async () => {
    mockChatThenExtraction();

    const res = await request(app)
      .post('/api/chat')
      .set(auth())
      .set('x-gemini-api-key', SECRET)
      .send({ message: MESSAGE });

    expect(res.status).toBe(200);
    expect(res.body.memoriesSaved).toHaveLength(2);
    // Chat completion built one BYOK client; extraction built another.
    expect(ctorOptions.filter((o) => o.apiKey === SECRET).length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(fakeDb)).not.toContain(SECRET);
    expect(JSON.stringify(res.body)).not.toContain(SECRET);
  });

  it('conversational milestone+goal: heuristic net persists facts when LLM extraction is empty (BYOK)', async () => {
    // Chat reply, then extraction returns [] (quota/empty simulation),
    // then the thread-title call. The deterministic heuristic must still
    // capture the January 4th review and the GATE 2027 goal.
    openaiCreate.mockReset();
    openaiCreate
      .mockResolvedValueOnce(assistantReply('Noted — January 4th review and GATE prep.'))
      .mockResolvedValueOnce(assistantReply('[]'))
      .mockResolvedValue(assistantReply('B.Tech Review Plan'));
    ctorOptions.length = 0;

    const res = await request(app)
      .post('/api/chat')
      .set(auth())
      .set('x-gemini-api-key', SECRET)
      .send({
        message:
          'Hi DEEKSH, my final B.Tech project review is on January 4th and I am preparing for GATE 2027.',
      });

    expect(res.status).toBe(200);
    const saved: Array<{ fact: string; action: string }> = res.body.savedMemories ?? [];
    expect(saved.length).toBeGreaterThanOrEqual(2);
    expect(saved.some((s) => s.fact.includes('January 4'))).toBe(true);
    expect(saved.some((s) => s.fact.includes('GATE 2027'))).toBe(true);
    // Alias parity: savedMemories mirrors memoriesSaved exactly.
    expect(res.body.savedMemories).toEqual(res.body.memoriesSaved);
    // Persisted + BYOK used for the extraction call (2nd provider call).
    expect(fakeDb.memories.some((m) => m.content.includes('January 4'))).toBe(true);
    expect(fakeDb.memories.some((m) => m.content.includes('GATE 2027'))).toBe(true);
    expect(ctorOptions[1]?.apiKey).toBe(SECRET);
  });

  it('LLM extraction throwing (BYOK + fallback) still saves via heuristic net, rows ACTIVE', async () => {
    openaiCreate.mockReset();
    openaiCreate
      .mockResolvedValueOnce(assistantReply('Noted.'))
      .mockRejectedValueOnce(Object.assign(new Error('400 bad key'), { status: 400 }))
      .mockRejectedValueOnce(Object.assign(new Error('400 bad key'), { status: 400 }))
      .mockResolvedValue(assistantReply('B.Tech Review Plan'));
    ctorOptions.length = 0;

    const res = await request(app)
      .post('/api/chat')
      .set(auth())
      .set('x-gemini-api-key', SECRET)
      .send({
        message:
          "H, my final B.Tech project review is on January 4th and my semester exam starts on January 6th. I'm also preparing for GATE 2027",
      });

    expect(res.status).toBe(200);
    const saved: Array<{ fact: string }> = res.body.savedMemories ?? [];
    expect(saved.length).toBeGreaterThanOrEqual(3);
    expect(fakeDb.memories).toHaveLength(3);
    expect(fakeDb.memories.every((m) => m.status === 'active')).toBe(true);
  });

  it('skips extraction entirely on trivial turns (single LLM call, no memoriesSaved)', async () => {
    openaiCreate.mockReset().mockResolvedValue(assistantReply('Hello!'));
    const res = await request(app).post('/api/chat').set(auth()).send({ message: 'hello' });
    expect(res.status).toBe(200);
    expect(res.body.memoriesSaved).toBeUndefined();
    // No extraction LLM call on trivial turns (a title-generation call on
    // the first turn is a separate feature and may also appear).
    const allPrompts = openaiCreate.mock.calls
      .map((c) => JSON.stringify(c[0]))
      .join('\n');
    expect(allPrompts).not.toContain('extract durable personal facts');
    expect(fakeDb.memories).toHaveLength(0);
  });

  it('skips extraction on pure web-search turns', async () => {
    openaiCreate.mockReset().mockResolvedValue(assistantReply('Here are films.'));
    const res = await request(app)
      .post('/api/chat')
      .set(auth())
      .send({ message: 'search top 10 films of allu arjun' });
    expect(res.status).toBe(200);
    expect(res.body.memoriesSaved).toBeUndefined();
    expect(fakeDb.memories).toHaveLength(0);
  });

  it('active duplicate at >= 0.92 is re-confirmed (touched + confirmed, no dup row)', async () => {
    const seeded = seedMemory({ content: 'User lives in Hyderabad.' });
    forceMatchSimilarity(0.95);
    mockChatThenExtraction(
      JSON.stringify([{ fact: 'User lives in Hyderabad.', category: 'fact', confidence: 0.95 }]),
    );

    const res = await request(app).post('/api/chat').set(auth()).send({ message: MESSAGE });

    expect(res.status).toBe(200);
    expect(res.body.savedMemories).toHaveLength(1);
    expect(res.body.savedMemories[0]).toMatchObject({
      id: seeded.id,
      action: 'updated',
      confirmed: true,
    });
    expect(fakeDb.memories).toHaveLength(1);
    expect(fakeDb.memories[0]!.updated_at).not.toBe('2026-01-01T00:00:00.000Z');
  });

  it('needs_review leftover duplicate is promoted to active and reported confirmed', async () => {
    const { embed } = await import('../src/services/embedding.service.js');
    const fact = 'User final B.Tech project review is on January 4.';
    const vec = await embed(fact, { role: 'document' });
    // PostgREST returns pgvector as a "[...]" string — seed that form to
    // regress the promotion path against real wire encoding.
    const seeded = seedMemory({
      content: fact,
      category: 'deadline',
      status: 'needs_review',
      embedding: vec.length === 768 ? null : `[${vec.join(',')}]`,
      embedding_768: vec.length === 768 ? `[${vec.join(',')}]` : null,
    });
    // Heuristic path (LLM extraction empty) re-states the same fact.
    openaiCreate.mockReset();
    openaiCreate
      .mockResolvedValueOnce(assistantReply('Noted.'))
      .mockResolvedValueOnce(assistantReply('[]'))
      .mockResolvedValue(assistantReply('B.Tech Review Plan'));
    ctorOptions.length = 0;

    const res = await request(app)
      .post('/api/chat')
      .set(auth())
      .send({ message: 'my final B.Tech project review is on January 4th' });

    expect(res.status).toBe(200);
    const saved = (res.body.savedMemories ?? []) as Array<{ id: string; action: string; confirmed?: boolean }>;
    expect(saved.some((s) => s.id === seeded.id && s.confirmed === true)).toBe(true);
    const row = fakeDb.memories.find((m) => m.id === seeded.id);
    expect(row?.status).toBe('active');
    // No duplicate row created for the same fact (promoted, not re-inserted).
    expect(fakeDb.memories).toHaveLength(1);
    expect(row?.content).toContain('January 4');
  });

  it('supersedes in place on contradiction at 0.85 similarity', async () => {
    const existing = seedMemory({
      content: 'User exam is on 20 December.',
      updated_at: '2026-01-01T00:00:00.000Z',
    });
    forceMatchSimilarity(0.85);
    mockChatThenExtraction(
      JSON.stringify([{ fact: 'User exam is on 27 December.', category: 'deadline', confidence: 0.9 }]),
    );

    const res = await request(app).post('/api/chat').set(auth()).send({ message: MESSAGE });

    expect(res.status).toBe(200);
    expect(res.body.memoriesSaved).toEqual([
      { id: existing.id, fact: 'User exam is on 27 December.', action: 'updated' },
    ]);
    expect(fakeDb.memories).toHaveLength(1);
    expect(fakeDb.memories[0]!.content).toBe('User exam is on 27 December.');
    expect(fakeDb.memories[0]!.updated_at).not.toBe('2026-01-01T00:00:00.000Z');
  });

  it('supersedes (not skips) at 0.95 similarity when the detail changed', async () => {
    seedMemory({ content: 'User exam is on 20 December.' });
    forceMatchSimilarity(0.95);
    mockChatThenExtraction(
      JSON.stringify([{ fact: 'User exam is on 27 December.', category: 'deadline', confidence: 0.9 }]),
    );

    const res = await request(app).post('/api/chat').set(auth()).send({ message: MESSAGE });

    expect(res.status).toBe(200);
    expect(res.body.memoriesSaved?.[0]?.action).toBe('updated');
    expect(fakeDb.memories).toHaveLength(1);
  });

  it('service-level: include_memory_in_chat=false does NOT block extraction saves (retrieval-only toggle)', async () => {
    const client = fakeCreateUserScopedClient(TOKEN);
    await updateMemorySettings(client, USER, { include_memory_in_chat: false });
    openaiCreate.mockReset().mockResolvedValue(assistantReply(FACTS_JSON));

    const saved = await autoExtractAndSave(client, USER, MESSAGE, {});
    // Regression: this opt-out previously early-returned [] here, leaving
    // the real user's badge at 0 despite acknowledged dates in chat.
    expect(saved.length).toBeGreaterThanOrEqual(1);
    expect(fakeDb.memories.length).toBeGreaterThanOrEqual(1);
    expect(fakeDb.memories.every((m) => m.status === 'active')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// SSE stream endpoint: done event carries savedMemories; GET returns all 3
// ---------------------------------------------------------------------------

describe('POST /api/chat/stream (SSE done → memories persisted)', () => {
  it('spec sentence extracts 3 memories; done event + GET /api/memories agree', async () => {
    openaiCreate.mockReset();
    openaiCreate
      .mockResolvedValueOnce(assistantReply('Noted — review Jan 4, exam Jan 6, GATE prep.'))
      .mockResolvedValueOnce(assistantReply('[]')) // force heuristic safety net
      .mockResolvedValue(assistantReply('B.Tech Review Plan'));

    const res = await request(app)
      .post('/api/chat/stream')
      .set(auth())
      .send({
        message:
          "H, my final B.Tech project review is on January 4th and my semester exam starts on January 6th. I'm also preparing for GATE 2027",
      });

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/event-stream');
    expect(res.text).toContain('event: done');
    const dataLine = res.text.split('\n').find((l) => l.startsWith('data: '));
    expect(dataLine).toBeTruthy();
    const done = JSON.parse(dataLine!.slice('data: '.length)) as {
      savedMemories?: Array<{ fact: string; action: string }>;
      memoriesSaved?: unknown[];
    };
    expect(done.savedMemories).toHaveLength(3);
    expect(done.memoriesSaved).toEqual(done.savedMemories);
    expect(done.savedMemories!.some((m) => m.fact.includes('January 4'))).toBe(true);
    expect(done.savedMemories!.some((m) => m.fact.includes('January 6'))).toBe(true);
    expect(done.savedMemories!.some((m) => m.fact.includes('GATE 2027'))).toBe(true);

    const list = await request(app).get('/api/memories').set(auth());
    expect(list.status).toBe(200);
    // All 3 must be ACTIVE (badge counts active only) — auto-extraction's
    // own contradiction pass is authoritative; createMemory must not
    // re-park siblings as needs_review.
    const contents = (list.body.memories as Array<{ content: string; status: string }>)
      .filter((m) => m.status === 'active')
      .map((m) => m.content);
    expect(contents).toHaveLength(3);
    expect(contents.some((c) => c.includes('January 4'))).toBe(true);
    expect(contents.some((c) => c.includes('January 6'))).toBe(true);
    expect(contents.some((c) => c.includes('GATE 2027'))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Memory Manager CRUD
// ---------------------------------------------------------------------------

describe('GET /api/memories (manager list)', () => {
  it('sorts pinned first, then updated_at desc', async () => {
    seedMemory({ id: 'old-unpinned', updated_at: '2026-01-03T00:00:00.000Z' });
    seedMemory({ id: 'pinned-old', pinned: true, updated_at: '2026-01-01T00:00:00.000Z' });
    seedMemory({ id: 'mid-unpinned', updated_at: '2026-01-02T00:00:00.000Z' });

    const res = await request(app).get('/api/memories').set(auth());

    expect(res.status).toBe(200);
    expect(res.body.memories.map((m: { id: string }) => m.id)).toEqual([
      'pinned-old',
      'old-unpinned',
      'mid-unpinned',
    ]);
  });

  it('supports ?category= and ?q= filters', async () => {
    seedMemory({ id: 'e1', content: 'User exam is on 20 December.', category: 'deadline' });
    seedMemory({ id: 'f1', content: 'User lives in Hyderabad.', category: 'fact' });

    const byCategory = await request(app).get('/api/memories?category=deadline').set(auth());
    expect(byCategory.body.memories.map((m: { id: string }) => m.id)).toEqual(['e1']);

    const byQuery = await request(app).get('/api/memories?q=Hyderabad').set(auth());
    expect(byQuery.body.memories.map((m: { id: string }) => m.id)).toEqual(['f1']);
  });
});

describe('PATCH / DELETE /api/memories/:id', () => {
  it('PATCH {fact} updates text AND re-embeds', async () => {
    const seeded = seedMemory({ id: 'p1', content: 'User exam is on 20 December.' });

    const res = await request(app)
      .patch('/api/memories/p1')
      .set(auth())
      .send({ fact: 'User exam is on 27 December.' });

    expect(res.status).toBe(200);
    expect(res.body.memory.content).toBe('User exam is on 27 December.');
    const row = fakeDb.memories.find((m) => m.id === 'p1')!;
    expect(row.content).toBe('User exam is on 27 December.');
    // Re-embedded: sentinel [9,9,9] replaced by the mock 1536-dim vector.
    expect(Array.isArray(row.embedding)).toBe(true);
    expect((row.embedding as number[]).length).toBe(1536);
    expect(seeded.updated_at).toBeDefined();
  });

  it('PATCH {pinned:true} toggles pin without touching content', async () => {
    seedMemory({ id: 'p2', content: 'User likes filter coffee.', pinned: false });

    const res = await request(app).patch('/api/memories/p2').set(auth()).send({ pinned: true });

    expect(res.status).toBe(200);
    expect(res.body.memory.pinned).toBe(true);
    expect(res.body.memory.content).toBe('User likes filter coffee.');
  });

  it('PATCH unknown id → 404; DELETE removes the row', async () => {
    seedMemory({ id: 'p3' });

    const missing = await request(app).patch('/api/memories/nope').set(auth()).send({ pinned: true });
    expect(missing.status).toBe(404);

    const del = await request(app).delete('/api/memories/p3').set(auth());
    expect(del.status).toBe(200);
    expect(del.body.deleted).toBe(true);
    expect(fakeDb.memories.find((m) => m.id === 'p3')).toBeUndefined();

    const after = await request(app).get('/api/memories/p3').set(auth());
    expect(after.status).toBe(404);
  });

  it('requires authentication', async () => {
    expect((await request(app).get('/api/memories')).status).toBe(401);
    expect((await request(app).patch('/api/memories/x').send({ pinned: true })).status).toBe(401);
    expect((await request(app).delete('/api/memories/x')).status).toBe(401);
  });
});

// ---------------------------------------------------------------------------
// Hybrid retrieval integration
// ---------------------------------------------------------------------------

describe('retrieveMemories hybrid re-ranking', () => {
  it('exact keyword/date hits and pinned facts outrank merely-similar prose', async () => {
    seedMemory({ id: 'prose', content: 'User keeps a lab record notebook for daily notes.' });
    seedMemory({
      id: 'exact',
      content: 'User roll number is 77429 in the lab record book.',
      pinned: true,
    });

    const client = fakeCreateUserScopedClient(TOKEN);
    const { memories } = await retrieveMemories(client, USER, [], {
      threshold: 0.65,
      maxResults: 2,
      queryText: 'roll number 77429 lab record',
    });

    expect(memories.map((m) => m.id)).toEqual(['exact', 'prose']);
    expect(memories[0]!.pinned).toBe(true);
    expect(memories[0]!.score!).toBeGreaterThan(memories[1]!.score!);
    // Raw cosine preserved alongside the hybrid score.
    expect(memories[0]!.similarity).toBeCloseTo(0.85);
  });

  it('pinned boost breaks ties at equal cosine + keyword scores', async () => {
    seedMemory({ id: 'unpinned-first', content: 'User favourite colour is blue.', pinned: false });
    seedMemory({ id: 'pinned-second', content: 'User favourite colour is blue.', pinned: true });

    const client = fakeCreateUserScopedClient(TOKEN);
    const { memories } = await retrieveMemories(client, USER, [], {
      threshold: 0.65,
      maxResults: 2,
      queryText: 'favourite colour blue',
    });

    expect(memories.map((m) => m.id)).toEqual(['pinned-second', 'unpinned-first']);
  });
});
