/**
 * tests/chat-threads.test.ts
 * --------------------------
 * Thread switcher backend (list + delete):
 *   - GET /api/chat/threads lists only the caller's threads, newest first
 *   - DELETE /api/chat/threads/:id removes own thread (+ messages cascade)
 *   - cross-user delete yields 404 and leaves the thread intact
 *   - unauthenticated requests are rejected (401)
 *
 * HTTP-level (supertest) with the fake Supabase — no network.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from 'supertest';

const { openaiCreate } = vi.hoisted(() => ({ openaiCreate: vi.fn() }));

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
import { registerUser, resetFakeSupabase, fakeDb } from './helpers/fakeSupabase.js';
import { assistantReply } from './helpers/geminiMocks.js';

const TOKEN_A = 'headerA.payloadA.signatureA';
const TOKEN_B = 'headerB.payloadB.signatureB';
const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const authA = () => ({ Authorization: `Bearer ${TOKEN_A}` });
const authB = () => ({ Authorization: `Bearer ${TOKEN_B}` });

function seedThread(userId: string, id: string, updatedAt: string, title: string | null = null) {
  const thread = {
    id,
    user_id: userId,
    title,
    rolling_summary: null,
    summarized_through_id: null,
    created_at: '2026-12-13T00:00:00.000Z',
    updated_at: updatedAt,
  };
  fakeDb.chat_threads.push(thread);
  return thread;
}

describe('chat threads list/delete', () => {
  beforeEach(() => {
    resetFakeSupabase();
    registerUser(TOKEN_A, USER_A, 'a@example.com');
    registerUser(TOKEN_B, USER_B, 'b@example.com');
    openaiCreate.mockReset();
    openaiCreate.mockResolvedValue(assistantReply('ok'));
  });

  it('GET /threads returns only the caller\'s threads, newest first', async () => {
    seedThread(USER_A, 'a-old', '2026-12-13T01:00:00.000Z', 'Old chat');
    seedThread(USER_A, 'a-new', '2026-12-13T05:00:00.000Z', 'New chat');
    seedThread(USER_B, 'b-1', '2026-12-13T09:00:00.000Z', 'Foreign');

    const res = await request(app).get('/api/chat/threads').set(authA());

    expect(res.status).toBe(200);
    expect(res.body.threads.map((t: { id: string }) => t.id)).toEqual(['a-new', 'a-old']);
    expect(res.body.threads[0]).toMatchObject({ title: 'New chat' });
  });

  it('DELETE removes the thread and its messages', async () => {
    const thread = seedThread(USER_A, 'del-me', '2026-12-13T05:00:00.000Z');
    fakeDb.chat_messages.push({
      id: 'm-del',
      thread_id: thread.id,
      user_id: USER_A,
      role: 'user',
      content: 'delete me',
      client_actions: null,
      sources: null,
      created_at: '2026-12-13T05:00:00.000Z',
    });

    const res = await request(app).delete('/api/chat/threads/del-me').set(authA());

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(fakeDb.chat_threads.find((t) => t.id === 'del-me')).toBeUndefined();
    // Messages cascaded away (FK ON DELETE CASCADE, emulated in the fake).
    expect(fakeDb.chat_messages.find((m) => m.thread_id === 'del-me')).toBeUndefined();
  });

  it('DELETE on another user\'s thread → 404 and thread intact (isolation)', async () => {
    seedThread(USER_B, 'b-thread', '2026-12-13T05:00:00.000Z');

    const res = await request(app).delete('/api/chat/threads/b-thread').set(authA());

    expect(res.status).toBe(404);
    expect(fakeDb.chat_threads.find((t) => t.id === 'b-thread')).toBeDefined();
  });

  it('DELETE on a nonexistent thread → 404', async () => {
    const res = await request(app).delete('/api/chat/threads/nope').set(authA());
    expect(res.status).toBe(404);
  });

  it('requires authentication', async () => {
    expect((await request(app).get('/api/chat/threads')).status).toBe(401);
    expect((await request(app).delete('/api/chat/threads/x')).status).toBe(401);
  });
});
