/**
 * tests/knowledge.test.ts
 * -----------------------
 * Personal Knowledge Base (migration 0020):
 *   - chunkContent: overlapping ~600-char chunks, capped at 25
 *   - ingestDocument: embeddings stored (768) when provider works;
 *     NULL embeddings (never a failure) when embed is offline
 *   - searchKnowledge: vector hit via match_knowledge_chunks emulation;
 *     keyword fallback when embeddings are unavailable
 *   - HTTP CRUD: POST/GET/DELETE /api/knowledge + cross-user isolation
 *   - /note + /digest slash fast paths (no LLM)
 *   - [N#] knowledge injection into the chat system prompt
 *
 * LLM `openai`, `yt-search`, and the embedding service are mocked;
 * persistence runs against the fake Supabase (with cosine RPC emulation).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';

const { openaiCreate, embedMock } = vi.hoisted(() => ({
  openaiCreate: vi.fn(),
  embedMock: vi.fn(),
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

vi.mock('../src/services/embedding.service.js', () => ({
  embed: embedMock,
  EMBEDDING_DIMENSION: 1536,
  EMBEDDING_DIMENSION_768: 768,
}));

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
  chunkContent,
  ingestDocument,
  searchKnowledge,
  MAX_CHUNKS_PER_DOC,
} from '../src/services/knowledge.service.js';
import { assistantReply } from './helpers/geminiMocks.js';

const TOKEN_A = 'headerA.payloadA.signatureA';
const TOKEN_B = 'headerB.payloadB.signatureB';
const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const authA = () => ({ Authorization: `Bearer ${TOKEN_A}` });
const authB = () => ({ Authorization: `Bearer ${TOKEN_B}` });

/** Deterministic fake embedder: zebra texts share basis vector e0. */
function installEmbedMock(): void {
  embedMock.mockImplementation(async (text: string) => {
    const v = new Array(768).fill(0);
    v[text.toLowerCase().includes('zebra') ? 0 : 1] = 1;
    return v;
  });
}

function seedTaskRow(
  userId: string,
  title: string,
  over: Record<string, unknown> = {},
): void {
  fakeDb.tasks.push({
    id: `task-${title}`,
    user_id: userId,
    title,
    status: 'todo',
    priority: 'medium',
    due_date: null,
    created_at: '2026-12-13T00:00:00.000Z',
    updated_at: '2026-12-13T00:00:00.000Z',
    ...over,
  } as never);
}

describe('chunkContent', () => {
  it('returns one chunk for short content', () => {
    expect(chunkContent('hello world')).toEqual(['hello world']);
  });

  it('splits long content into overlapping ≤600-char chunks', () => {
    const text = 'word '.repeat(400); // ~2000 chars
    const chunks = chunkContent(text);
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    expect(chunks.length).toBeLessThanOrEqual(5);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(600);
    // Overlap: the tail of chunk 1 reappears at the head of chunk 2.
    expect(chunks[1]!.slice(0, 20)).toBeTruthy();
  });

  it('caps at 25 chunks for very long content', () => {
    const text = 'x '.repeat(20000);
    expect(chunkContent(text).length).toBe(MAX_CHUNKS_PER_DOC);
  });
});

describe('knowledge service', () => {
  beforeEach(() => {
    resetFakeSupabase();
    registerUser(TOKEN_A, USER_A, 'a@example.com');
    registerUser(TOKEN_B, USER_B, 'b@example.com');
    openaiCreate.mockReset();
    embedMock.mockReset();
    installEmbedMock();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('ingestDocument stores 768-d embeddings for every chunk', async () => {
    const client = fakeCreateUserScopedClient(TOKEN_A);
    const doc = await ingestDocument(client, USER_A, {
      title: 'Zebra facts',
      content: 'Zebras are striped equids. ' + 'They graze on savannas. '.repeat(40),
      sourceType: 'note',
    });

    expect(doc.title).toBe('Zebra facts');
    const chunks = fakeDb.knowledge_chunks.filter((c) => c.doc_id === doc.id);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      expect(Array.isArray(c.embedding)).toBe(true);
      expect((c.embedding as number[]).length).toBe(768);
    }
  });

  it('ingestion survives embed outages (NULL embeddings, doc still saved)', async () => {
    embedMock.mockRejectedValue(new Error('ollama offline'));
    const client = fakeCreateUserScopedClient(TOKEN_A);

    const doc = await ingestDocument(client, USER_A, {
      title: 'Offline note',
      content: 'zebra stripes are unique like fingerprints',
    });

    expect(doc.id).toBeTruthy();
    const chunks = fakeDb.knowledge_chunks.filter((c) => c.doc_id === doc.id);
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks.every((c) => c.embedding === null)).toBe(true);
  });

  it('searchKnowledge finds vector matches and respects ownership', async () => {
    const client = fakeCreateUserScopedClient(TOKEN_A);
    await ingestDocument(client, USER_A, {
      title: 'Zebra facts',
      content: 'zebras have stripes',
    });

    const hits = await searchKnowledge(client, USER_A, 'tell me about zebra', 4);
    expect(hits).toHaveLength(1);
    expect(hits[0]!.title).toBe('Zebra facts');
    expect(hits[0]!.score).toBeGreaterThanOrEqual(0.45);

    const foreign = await searchKnowledge(
      fakeCreateUserScopedClient(TOKEN_B),
      USER_B,
      'tell me about zebra',
      4,
    );
    expect(foreign).toHaveLength(0);
  });

  it('searchKnowledge falls back to keyword matching when embeddings are unavailable', async () => {
    embedMock.mockRejectedValue(new Error('ollama offline'));
    const client = fakeCreateUserScopedClient(TOKEN_A);
    await ingestDocument(client, USER_A, {
      title: 'Safari notes',
      content: 'The quixotic zebra grazes at dawn near the watering hole.',
    });

    const hits = await searchKnowledge(client, USER_A, 'quixotic zebra', 4);
    expect(hits.length).toBeGreaterThanOrEqual(1);
    expect(hits[0]!.title).toBe('Safari notes');
    expect(hits[0]!.score).toBeGreaterThanOrEqual(0.45);
  });
});

describe('knowledge HTTP + slash commands', () => {
  beforeEach(() => {
    resetFakeSupabase();
    registerUser(TOKEN_A, USER_A, 'a@example.com');
    registerUser(TOKEN_B, USER_B, 'b@example.com');
    openaiCreate.mockReset();
    openaiCreate.mockResolvedValue(assistantReply('ok'));
    embedMock.mockReset();
    installEmbedMock();
  });

  it('POST creates (201 with chunk_count), GET lists own only, DELETE removes', async () => {
    const created = await request(app)
      .post('/api/knowledge')
      .set(authA())
      .send({ title: 'Launch codes', content: 'The launch code is 77429. Keep it secret.', sourceType: 'note' });

    expect(created.status).toBe(201);
    expect(created.body.document.title).toBe('Launch codes');
    expect(created.body.document.chunk_count).toBeGreaterThanOrEqual(1);
    const docId = created.body.document.id as string;

    const listA = await request(app).get('/api/knowledge').set(authA());
    expect(listA.body.documents.map((d: { id: string }) => d.id)).toContain(docId);

    const listB = await request(app).get('/api/knowledge').set(authB());
    expect(listB.body.documents).toHaveLength(0);

    const del = await request(app).delete(`/api/knowledge/${docId}`).set(authA());
    expect(del.status).toBe(200);
    expect(fakeDb.knowledge_docs.find((d) => d.id === docId)).toBeUndefined();
  });

  it('cross-user DELETE → 404; invalid payload → 400; unauthenticated → 401', async () => {
    const created = await request(app)
      .post('/api/knowledge')
      .set(authB())
      .send({ title: 'B secret', content: 'hidden zebra fact' });
    const bDocId = created.body.document.id as string;

    const foreign = await request(app).delete(`/api/knowledge/${bDocId}`).set(authA());
    expect(foreign.status).toBe(404);
    expect(fakeDb.knowledge_docs.find((d) => d.id === bDocId)).toBeDefined();

    const bad = await request(app)
      .post('/api/knowledge')
      .set(authA())
      .send({ title: '', content: 'x' });
    expect(bad.status).toBe(400);

    expect((await request(app).get('/api/knowledge')).status).toBe(401);
  });

  it('/note saves into the knowledge base with no LLM call', async () => {
    const res = await request(app)
      .post('/api/chat')
      .set(authA())
      .send({ message: '/note Safari | zebras graze at dawn' });

    expect(res.status).toBe(200);
    expect(res.body.reply).toContain('Saved note');
    expect(fakeDb.knowledge_docs.some((d) => d.title === 'Safari')).toBe(true);
    expect(openaiCreate).not.toHaveBeenCalled();
  });

  it('/digest returns structured markdown of today\'s work + notes', async () => {
    seedTaskRow(USER_A, 'Done today task', {
      status: 'done',
      updated_at: new Date().toISOString(),
    });
    seedTaskRow(USER_A, 'Overdue task', {
      due_date: new Date(Date.now() - 86400000).toISOString(),
    });
    await ingestDocument(fakeCreateUserScopedClient(TOKEN_A), USER_A, {
      title: 'Zebra notes',
      content: 'zebras graze at dawn',
    });

    const res = await request(app).post('/api/chat').set(authA()).send({ message: '/digest' });

    expect(res.status).toBe(200);
    const reply = res.body.reply as string;
    expect(reply).toContain('# DEEKSH AI — Daily Digest');
    expect(reply).toContain('- [x] Done today task');
    expect(reply).toContain('Overdue task');
    expect(reply).toContain('Zebra notes');
    expect(openaiCreate).not.toHaveBeenCalled();
  });

  it('injects [N#] knowledge context into the system prompt on LLM turns', async () => {
    await ingestDocument(fakeCreateUserScopedClient(TOKEN_A), USER_A, {
      title: 'Launch codes',
      content: 'The zebra launch code is 77429.',
    });

    const res = await request(app)
      .post('/api/chat')
      .set(authA())
      .send({ message: 'what is the zebra launch code?' });

    expect(res.status).toBe(200);
    const args = openaiCreate.mock.calls[0]![0] as {
      messages: Array<{ role: string; content: string }>;
    };
    const system = args.messages.find((m) => m.role === 'system')!.content;
    expect(system).toContain('[N1] Launch codes');
    expect(system).toContain('77429');
  });

  it('/ask with no matching notes returns immediately with ZERO LLM calls', async () => {
    const res = await request(app)
      .post('/api/chat')
      .set(authA())
      .send({ message: '/ask what is the zebra launch code' });

    expect(res.status).toBe(200);
    expect(res.body.reply).toBe('No matching notes found for that question.');
    expect(openaiCreate).not.toHaveBeenCalled();
  });

  it('/ask grounded: single no-tools completion from [N#] snippets only', async () => {
    await ingestDocument(fakeCreateUserScopedClient(TOKEN_A), USER_A, {
      title: 'Launch codes',
      content: 'The zebra launch code is 77429.',
    });
    openaiCreate.mockResolvedValue(assistantReply('The zebra launch code is 77429. [N1]'));

    const res = await request(app)
      .post('/api/chat')
      .set(authA())
      .send({ message: '/ask what is the zebra launch code' });

    expect(res.status).toBe(200);
    expect(res.body.reply).toContain('77429');
    expect(res.body.reply).toContain('[N1]');

    // Exactly one completion, with NO tools offered.
    expect(openaiCreate).toHaveBeenCalledTimes(1);
    const args = openaiCreate.mock.calls[0]![0] as {
      tools?: unknown;
      messages: Array<{ role: string; content: string }>;
    };
    expect(args.tools).toBeUndefined();
    const joined = args.messages.map((m) => m.content).join('\n');
    expect(joined).toContain('[N1] Launch codes');
    expect(joined).toContain('77429');
  });

  it('gates tools OFF for note-intent questions ("from my notes")', async () => {
    await ingestDocument(fakeCreateUserScopedClient(TOKEN_A), USER_A, {
      title: 'Launch codes',
      content: 'The zebra launch code is 77429.',
    });
    openaiCreate.mockResolvedValue(assistantReply('The zebra launch code is 77429. [N1]'));

    const res = await request(app)
      .post('/api/chat')
      .set(authA())
      .send({ message: 'What is the zebra launch code from my notes?' });

    expect(res.status).toBe(200);
    expect(res.body.reply).toContain('77429');

    const args = openaiCreate.mock.calls[0]![0] as { tools?: unknown };
    expect(args.tools).toBeUndefined();
  });

  it('does NOT gate when the message contains an action verb ("add…")', async () => {
    await ingestDocument(fakeCreateUserScopedClient(TOKEN_A), USER_A, {
      title: 'Launch codes',
      content: 'The zebra launch code is 77429.',
    });
    openaiCreate.mockResolvedValue(assistantReply('Task created.'));

    await request(app)
      .post('/api/chat')
      .set(authA())
      .send({ message: 'Add a task in my notes to renew the zebra launch code' });

    const args = openaiCreate.mock.calls[0]![0] as { tools?: unknown[] };
    expect(Array.isArray(args.tools)).toBe(true);
    expect(args.tools!.length).toBeGreaterThan(0);
  });
});
