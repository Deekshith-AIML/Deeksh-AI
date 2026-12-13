/**
 * tests/embedding-dimension.test.ts
 * ---------------------------------
 * Dimension-scoped embedding support (migration 0018): the 768-dim Ollama
 * `embeddinggemma` space coexists with the original 1536-dim Gemini index.
 *
 * Covered:
 * - `resolveIndexDimension` routing + validation (768 / 1536 / legacy).
 * - `memoryMatchRpc` / `documentMatchRpc` dimension-scoped name selection.
 * - `embeddingColumnsFor` write routing (exactly one column populated).
 * - `retrieveMemories` / `searchDocumentChunks` call the dimension-matched
 *   RPC and never cross spaces (routing is proven by recording the call).
 * - Write path: a 768 vector lands in `embedding_768` (`embedding` NULL,
 *   `embedding_dimensions` 768); a 1536 vector lands in `embedding`.
 * - HTTP: `/api/memories/search` routes a 768 query to `match_memories_768`
 *   and rejects a cross-space vector with 400 SPACE_MISMATCH, while legacy
 *   empty-vector search stays 200.
 *
 * The regression suite NEVER performs live API calls: the 768 write path
 * stubs `fetch` with a canned Ollama `/api/embed` response.
 *
 * SQL-level isolation (`embedding_768 IS NOT NULL`, dual `user_id` filters,
 * both-set CHECK rejection) is verified against a real pgvector database by
 * applying `supabase/migrations/0018_embedding_dimension_support.sql`.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';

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

import app from '../src/app.js';
import {
  registerUser,
  resetFakeSupabase,
  fakeDb,
  rpcCalls,
  fakeCreateUserScopedClient,
} from './helpers/fakeSupabase.js';
import {
  resolveIndexDimension,
  memoryMatchRpc,
  documentMatchRpc,
  embeddingColumnsFor,
  EMBEDDING_DIMENSION,
  EMBEDDING_DIMENSION_768,
  OLLAMA_EMBED_DIMENSION,
  EmbeddingServiceError,
  type EmbeddingSpace,
} from '../src/services/embedding.service.js';
import { retrieveMemories, createMemory } from '../src/services/memory.service.js';
import { searchDocumentChunks } from '../src/services/documents/retrieval.service.js';
import type { SupabaseClient } from '@supabase/supabase-js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const TOKEN = 'headerA.payloadA.signatureA';
const USER_A = '11111111-1111-4111-8111-111111111111';
const authA = () => ({ Authorization: `Bearer ${TOKEN}` });

const SPACE_768: EmbeddingSpace = { provider: 'ollama', model: 'embeddinggemma', dimension: 768 };
const SPACE_1536: EmbeddingSpace = { provider: 'gemini', model: 'gemini-embedding-2', dimension: 1536 };

function vec(n: number, fill = 0.1): number[] {
  return new Array(n).fill(fill);
}

/**
 * Minimal Supabase stand-in that records every RPC function name and returns
 * an empty result set — used to prove WHICH dimension-scoped function a
 * service calls, without any pgvector or HTTP involved.
 */
function recordingClient(): { client: SupabaseClient; calls: string[] } {
  const calls: string[] = [];
  const client = {
    rpc: async (fn: string) => {
      calls.push(fn);
      return { data: [], error: null };
    },
  } as unknown as SupabaseClient;
  return { client, calls };
}

/** Seed an active memory row directly (bypasses the API for setup). */
function seedMemory(userId: string, overrides: Record<string, unknown> = {}): void {
  const row = {
    id: randomUUID(),
    user_id: userId,
    content: 'I prefer Python for scripting.',
    content_summary: 'I prefer Python for scripting.',
    category: 'user_preference',
    embedding_provider: 'ollama',
    embedding_model_version: 'embeddinggemma',
    embedding_dimensions: EMBEDDING_DIMENSION_768,
    source_message_id: null,
    source_evidence: null,
    confidence: 'medium',
    status: 'active',
    superseded_by: null,
    supersession_confirmed_by_user: false,
    conflict_with: null,
    sensitivity: 'normal',
    extraction_timestamp: new Date().toISOString(),
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    last_accessed_at: null,
    expired_at: null,
    ...overrides,
  };
  fakeDb.memories.push(row as never);
}

function registerFixture(): void {
  resetFakeSupabase();
  registerUser(TOKEN, USER_A, 'a@example.com');
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  openaiCreate.mockReset();
});

// ---------------------------------------------------------------------------
// Pure routing helpers
// ---------------------------------------------------------------------------

describe('dimension routing helpers', () => {
  it('exposes both supported index dimensions (1536 primary, 768 isolated)', () => {
    expect(EMBEDDING_DIMENSION).toBe(1536);
    expect(EMBEDDING_DIMENSION_768).toBe(768);
    expect(OLLAMA_EMBED_DIMENSION).toBe(768);
  });

  it('memoryMatchRpc / documentMatchRpc pick the dimension-scoped function', () => {
    expect(memoryMatchRpc(768)).toBe('match_memories_768');
    expect(memoryMatchRpc(1536)).toBe('match_memories');
    expect(memoryMatchRpc(0)).toBe('match_memories');
    expect(documentMatchRpc(768)).toBe('match_document_chunks_768');
    expect(documentMatchRpc(1536)).toBe('match_document_chunks');
  });

  it('resolveIndexDimension routes by the actual vector length', () => {
    expect(resolveIndexDimension(768, SPACE_768)).toBe(768);
    expect(resolveIndexDimension(1536, SPACE_1536)).toBe(1536);
  });

  it('resolveIndexDimension falls back to the active space for legacy/empty vectors', () => {
    expect(resolveIndexDimension(0, SPACE_1536)).toBe(1536);
    expect(resolveIndexDimension(1, SPACE_1536)).toBe(1536);
    expect(resolveIndexDimension(512, SPACE_1536)).toBe(1536);
    expect(resolveIndexDimension(0, SPACE_768)).toBe(768);
    expect(resolveIndexDimension(1, SPACE_768)).toBe(768);
  });

  it('resolveIndexDimension refuses a cross-space vector with SPACE_MISMATCH (400)', () => {
    expect(() => resolveIndexDimension(768, SPACE_1536)).toThrowError(
      expect.objectContaining({ name: 'EmbeddingServiceError', code: 'SPACE_MISMATCH', statusCode: 400 }),
    );
    expect(() => resolveIndexDimension(1536, SPACE_768)).toThrowError(
      expect.objectContaining({ code: 'SPACE_MISMATCH', statusCode: 400 }),
    );
    // The message keeps the never-pad/truncate guarantee.
    let thrown: unknown;
    try {
      resolveIndexDimension(768, SPACE_1536);
    } catch (err) {
      thrown = err;
    }
    expect((thrown as EmbeddingServiceError).message).toMatch(/never padded or truncated/i);
  });

  it('embeddingColumnsFor populates exactly one column per vector', () => {
    const v768 = vec(768);
    const v1536 = vec(1536);
    expect(embeddingColumnsFor(v768)).toEqual({
      embedding: null,
      embedding_768: v768,
      embedding_dimensions: 768,
    });
    expect(embeddingColumnsFor(v1536)).toEqual({
      embedding: v1536,
      embedding_768: null,
      embedding_dimensions: 1536,
    });
  });
});

// ---------------------------------------------------------------------------
// Retrieval routing (which RPC is called, and the cross-space guard)
// ---------------------------------------------------------------------------

describe('retrieveMemories dimension routing', () => {
  it('routes a 768 query to match_memories_768 under an active 768 space', async () => {
    vi.stubEnv('EMBEDDING_PROVIDER', 'ollama');
    const { client, calls } = recordingClient();
    await retrieveMemories(client, USER_A, vec(768), {});
    expect(calls).toEqual(['match_memories_768']);
  });

  it('routes a 1536 query to match_memories under the active 1536 space', async () => {
    const { client, calls } = recordingClient();
    await retrieveMemories(client, USER_A, vec(1536), {});
    expect(calls).toEqual(['match_memories']);
  });

  it('routes legacy/empty vectors to the active 1536 space without rejecting', async () => {
    const { client, calls } = recordingClient();
    await retrieveMemories(client, USER_A, [], {});
    await retrieveMemories(client, USER_A, [0.1], {});
    expect(calls).toEqual(['match_memories', 'match_memories']);
  });

  it('routes an empty vector to the active 768 space when Ollama is active', async () => {
    vi.stubEnv('EMBEDDING_PROVIDER', 'ollama');
    const { client, calls } = recordingClient();
    await retrieveMemories(client, USER_A, [], {});
    expect(calls).toEqual(['match_memories_768']);
  });

  it('refuses a 768 query against a 1536 space BEFORE touching pgvector', async () => {
    const { client, calls } = recordingClient();
    await expect(retrieveMemories(client, USER_A, vec(768), {})).rejects.toMatchObject({
      name: 'EmbeddingServiceError',
      code: 'SPACE_MISMATCH',
      statusCode: 400,
    });
    expect(calls).toEqual([]);
  });

  it('refuses a 1536 query against a 768 space BEFORE touching pgvector', async () => {
    vi.stubEnv('EMBEDDING_PROVIDER', 'ollama');
    const { client, calls } = recordingClient();
    await expect(retrieveMemories(client, USER_A, vec(1536), {})).rejects.toMatchObject({
      code: 'SPACE_MISMATCH',
    });
    expect(calls).toEqual([]);
  });
});

describe('searchDocumentChunks dimension routing', () => {
  it('routes a 768 query to match_document_chunks_768', async () => {
    vi.stubEnv('EMBEDDING_PROVIDER', 'ollama');
    const { client, calls } = recordingClient();
    await searchDocumentChunks(client, USER_A, vec(768));
    expect(calls).toEqual(['match_document_chunks_768']);
  });

  it('routes a 1536 query to match_document_chunks', async () => {
    const { client, calls } = recordingClient();
    await searchDocumentChunks(client, USER_A, vec(1536));
    expect(calls).toEqual(['match_document_chunks']);
  });

  it('refuses a cross-space document query BEFORE touching pgvector', async () => {
    const { client, calls } = recordingClient();
    await expect(searchDocumentChunks(client, USER_A, vec(768))).rejects.toMatchObject({
      code: 'SPACE_MISMATCH',
      statusCode: 400,
    });
    expect(calls).toEqual([]);
  });

  it('still returns an empty list for a non-throwing RPC failure', async () => {
    const failing = {
      rpc: async () => ({ data: null, error: { message: 'pgvector missing' } }),
    } as unknown as SupabaseClient;
    await expect(searchDocumentChunks(failing, USER_A, vec(1536))).resolves.toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Write routing (which column is populated)
// ---------------------------------------------------------------------------

describe('write routing — embedding vs embedding_768 columns', () => {
  beforeEach(registerFixture);

  it('stores a 1536-dim vector in `embedding` with embedding_768 NULL', async () => {
    const client = fakeCreateUserScopedClient(TOKEN);
    const { created } = await createMemory(client, USER_A, { content: 'I prefer Python for scripting.' });

    expect(created).toBe(true);
    expect(fakeDb.memories).toHaveLength(1);
    const row = fakeDb.memories[0]!;
    expect(row.embedding).toHaveLength(EMBEDDING_DIMENSION);
    expect(row.embedding_768 ?? null).toBeNull();
    expect(row.embedding_dimensions).toBe(1536);
    expect(row.embedding_provider).toBe('gemini');
    // Retrieval for this row went to the 1536 function.
    expect(rpcCalls()).toContain('match_memories');
    expect(rpcCalls()).not.toContain('match_memories_768');
  });

  it('stores a 768-dim vector in `embedding_768` with embedding NULL', async () => {
    vi.stubEnv('EMBEDDING_PROVIDER', 'ollama');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ model: 'embeddinggemma', embeddings: [vec(768)] }),
        text: async () => '',
      }),
    );

    const client = fakeCreateUserScopedClient(TOKEN);
    const { created } = await createMemory(client, USER_A, { content: 'I prefer Python for scripting.' });

    expect(created).toBe(true);
    expect(fakeDb.memories).toHaveLength(1);
    const row = fakeDb.memories[0]!;
    expect(row.embedding_768).toHaveLength(768);
    expect(row.embedding ?? null).toBeNull();
    expect(row.embedding_dimensions).toBe(768);
    expect(row.embedding_provider).toBe('ollama');
    // Conflict detection for this row went to the 768 function.
    expect(rpcCalls()).toContain('match_memories_768');
    expect(rpcCalls()).not.toContain('match_memories');
  });
});

// ---------------------------------------------------------------------------
// HTTP integration (/api/memories/search)
// ---------------------------------------------------------------------------

describe('HTTP dimension guards (/api/memories/search)', () => {
  beforeEach(registerFixture);

  it('routes a 768 query to match_memories_768 and returns 200 under an active 768 space', async () => {
    vi.stubEnv('EMBEDDING_PROVIDER', 'ollama');
    seedMemory(USER_A);

    const res = await request(app)
      .post('/api/memories/search')
      .set(authA())
      .send({ query_embedding: vec(768), max_results: 5 });

    expect(res.status).toBe(200);
    expect(res.body.count).toBeGreaterThan(0);
    expect(rpcCalls()).toContain('match_memories_768');
    expect(rpcCalls()).not.toContain('match_memories');
  });

  it('rejects a 768 query with 400 SPACE_MISMATCH when the active space is 1536', async () => {
    const res = await request(app)
      .post('/api/memories/search')
      .set(authA())
      .send({ query_embedding: vec(768) });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/never padded or truncated/i);
    // The guard fires before any RPC — pgvector is never queried.
    expect(rpcCalls()).toEqual([]);
  });

  it('keeps legacy empty-vector search at 200 under the 1536 space', async () => {
    const res = await request(app)
      .post('/api/memories/search')
      .set(authA())
      .send({ query_embedding: [], max_results: 5 });

    expect(res.status).toBe(200);
    expect(rpcCalls()).toContain('match_memories');
    expect(rpcCalls()).not.toContain('match_memories_768');
  });
});
