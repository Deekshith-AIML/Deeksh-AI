/**
 * tests/byok.test.ts
 * ------------------
 * BYOK (Bring Your Own Key) for Gemini:
 *   - `normalizeGeminiApiKey` trims/rejects malformed candidates.
 *   - Per-request `x-gemini-api-key` header overrides the server
 *     `GEMINI_API_KEY` for chat completions (fresh client per request),
 *     including when LLM_PROVIDER=ollama, and falls back to the shared
 *     server client when absent/malformed.
 *   - The BYOK key is NEVER logged and NEVER persisted (DB + responses
 *     are scanned for the secret).
 *   - POST /api/settings/verify-gemini-key: valid (200), invalid (400),
 *     quota (429), unavailable (502), missing key (400, no upstream
 *     call), header-only variant, and 401 when unauthenticated. The
 *     upstream check sends the key only as `x-goog-api-key`.
 *
 * The OpenAI SDK is replaced by a constructor-capturing fake; Google's
 * models API is replaced by a stubbed global fetch. No network.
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
  createCompletionWithFallback,
  getGeminiClient,
} from '../src/services/ai.service.js';
import {
  GEMINI_API_KEY_HEADER,
  normalizeGeminiApiKey,
  verifyGeminiApiKey,
  getResolvedGeminiModel,
  clearAllResolvedGeminiModelsForTests,
} from '../src/services/byok.service.js';
import { assistantReply } from './helpers/geminiMocks.js';
import {
  registerUser,
  resetFakeSupabase,
  fakeDb,
} from './helpers/fakeSupabase.js';

const TOKEN = 'headerB.payloadB.signatureB';
const USER = '22222222-2222-4222-8222-222222222222';
const auth = () => ({ Authorization: `Bearer ${TOKEN}` });
const SECRET = 'AIzaBYOKtestSECRETkey1234567890';
const CHAT_PARAMS = {
  model: 'test-model',
  messages: [{ role: 'user' as const, content: 'hi' }],
};

let logLines: string[] = [];
const spies: ReturnType<typeof vi.spyOn>[] = [];

function captureLogs(): void {
  logLines = [];
  for (const level of ['log', 'warn', 'error'] as const) {
    spies.push(
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logLines.push(args.map((a) => (a instanceof Error ? a.message : String(a))).join(' '));
      }),
    );
  }
}

function stubFetchOk(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({}),
      text: async () => '',
    })),
  );
}

beforeEach(() => {
  resetFakeSupabase();
  registerUser(TOKEN, USER, 'byok@example.com');
  openaiCreate.mockReset();
  openaiCreate.mockResolvedValue(assistantReply('hello from gemini'));
  ctorOptions.length = 0;
  captureLogs();
  stubFetchOk();
});

afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

// ---------------------------------------------------------------------------
// Normalization
// ---------------------------------------------------------------------------

describe('normalizeGeminiApiKey', () => {
  it('trims surrounding whitespace and accepts a plausible key', () => {
    expect(normalizeGeminiApiKey(`  ${SECRET}  `)).toBe(SECRET);
  });

  it.each([undefined, null, 42, {}, '', '   ', 'short', 'has spaces in it ok'])(
    'rejects invalid candidate: %s',
    (value) => {
      expect(normalizeGeminiApiKey(value)).toBeNull();
    },
  );
});

// ---------------------------------------------------------------------------
// Per-request override in the completion path
// ---------------------------------------------------------------------------

describe('BYOK client selection', () => {
  it('getGeminiClient returns a fresh BYOK client, shared server client otherwise', () => {
    const shared1 = getGeminiClient();
    const shared2 = getGeminiClient(undefined);
    expect(shared2).toBe(shared1);

    const byok = getGeminiClient(SECRET);
    expect(byok).not.toBe(shared1);
    expect(ctorOptions.some((o) => o.apiKey === SECRET)).toBe(true);
  });

  it('BYOK overrides the env key (and even LLM_PROVIDER=ollama) per request', async () => {
    vi.stubEnv('LLM_PROVIDER', 'ollama');
    ctorOptions.length = 0;

    const out = await createCompletionWithFallback(CHAT_PARAMS, { geminiApiKey: SECRET });

    expect(out.choices[0]?.message?.content).toBe('hello from gemini');
    // Exactly one client construction for the call: the BYOK Gemini one
    // (no shared server client, no dummy-key Ollama client).
    expect(ctorOptions.map((o) => o.apiKey)).toEqual([SECRET]);
  });

  it('without a BYOK key the shared server client is reused (no new construction)', async () => {
    vi.stubEnv('LLM_PROVIDER', 'gemini');
    ctorOptions.length = 0;

    await createCompletionWithFallback(CHAT_PARAMS);

    expect(ctorOptions).toHaveLength(0);
    expect(openaiCreate).toHaveBeenCalledTimes(1);
  });

  it('a malformed BYOK value is ignored (server path)', async () => {
    vi.stubEnv('LLM_PROVIDER', 'gemini');
    ctorOptions.length = 0;

    await createCompletionWithFallback(CHAT_PARAMS, { geminiApiKey: 'nope' });

    expect(ctorOptions).toHaveLength(0);
    expect(openaiCreate).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// HTTP: POST /api/chat with x-gemini-api-key
// ---------------------------------------------------------------------------

describe('POST /api/chat BYOK header (HTTP)', () => {
  it('uses the header key for the Gemini call and never logs/persists it', async () => {
    const res = await request(app)
      .post('/api/chat')
      .set(auth())
      .set(GEMINI_API_KEY_HEADER, SECRET)
      .send({ message: 'hello byok' });

    expect(res.status).toBe(200);
    expect(res.body.reply).toBe('hello from gemini');
    // The completion ran through a client built with the BYOK key.
    expect(ctorOptions.some((o) => o.apiKey === SECRET)).toBe(true);

    // Never logged…
    expect(logLines.join('\n')).not.toContain(SECRET);
    // …never persisted (messages, threads, and everything else)…
    expect(JSON.stringify(fakeDb)).not.toContain(SECRET);
    // …and never echoed to the client.
    expect(JSON.stringify(res.body)).not.toContain(SECRET);
  });

  it('without the header, chat still works via the server path (no BYOK client)', async () => {
    const res = await request(app)
      .post('/api/chat')
      .set(auth())
      .send({ message: 'hello plain' });

    expect(res.status).toBe(200);
    expect(res.body.reply).toBe('hello from gemini');
    expect(ctorOptions.some((o) => o.apiKey === SECRET)).toBe(false);
    expect(JSON.stringify(fakeDb)).not.toContain(SECRET);
  });

  it('a malformed header value falls back cleanly (200, no crash)', async () => {
    const res = await request(app)
      .post('/api/chat')
      .set(auth())
      .set(GEMINI_API_KEY_HEADER, 'x')
      .send({ message: 'hello malformed' });

    expect(res.status).toBe(200);
    expect(ctorOptions.some((o) => o.apiKey === 'x')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Key verification
// ---------------------------------------------------------------------------

describe('verifyGeminiApiKey (service)', () => {
  it('sends x-goog-api-key to the models endpoint and maps 200 → valid', async () => {
    const fetchFn = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ name: 'models/gemini-test' }),
    })) as unknown as typeof fetch;

    const result = await verifyGeminiApiKey(SECRET, { fetchFn });

    expect(result).toEqual({ valid: true, model: 'gemini-test' });
    const [url, init] = (fetchFn as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [
      string,
      RequestInit,
    ];
    expect(url).toContain('generativelanguage.googleapis.com/v1beta/models/gemini-test');
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe(SECRET);
  });

  it('configured-model 404 → discovers and verifies the exact resolved Flash model (cached)', async () => {
    clearAllResolvedGeminiModelsForTests();
    const fetchFn = vi.fn(async (url: string) => {
      const u = String(url);
      if (u.includes('/v1beta/models?')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            models: [
              { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
              { name: 'models/gemini-2.5-pro', supportedGenerationMethods: ['generateContent'] },
            ],
          }),
        };
      }
      if (u.includes('gemini-2.5-flash')) {
        return { ok: true, status: 200, json: async () => ({ name: 'models/gemini-2.5-flash' }) };
      }
      return {
        ok: false,
        status: 404,
        json: async () => ({ error: { status: 'NOT_FOUND', message: 'model not found' } }),
      };
    }) as unknown as typeof fetch;

    const result = await verifyGeminiApiKey(SECRET, {
      fetchFn,
      model: 'gemini-nonexistent-model',
    });

    // Verified against the DISCOVERED model chat will actually call —
    // never a false pass for a model generation cannot use.
    expect(result).toEqual({ valid: true, model: 'gemini-2.5-flash' });
    expect(getResolvedGeminiModel(SECRET)).toBe('gemini-2.5-flash');
    clearAllResolvedGeminiModelsForTests();
  });

  it('configured-model 404 with no discoverable Flash model → unavailable (not false-valid)', async () => {
    clearAllResolvedGeminiModelsForTests();
    const fetchFn = vi.fn(async (url: string) => {
      if (String(url).includes('/v1beta/models?')) {
        return { ok: true, status: 200, json: async () => ({ models: [] }) };
      }
      return {
        ok: false,
        status: 404,
        json: async () => ({ error: { status: 'NOT_FOUND', message: 'model not found' } }),
      };
    }) as unknown as typeof fetch;

    const result = await verifyGeminiApiKey(SECRET, {
      fetchFn,
      model: 'gemini-nonexistent-model',
    });
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.kind).toBe('unavailable');
  });
});

describe('POST /api/settings/verify-gemini-key (HTTP)', () => {
  function stubGoogle(response: { status: number; body: unknown }): ReturnType<typeof vi.fn> {
    const fetchFn = vi.fn(async () => ({
      ok: response.status >= 200 && response.status < 300,
      status: response.status,
      json: async () => response.body,
      text: async () => JSON.stringify(response.body),
    }));
    vi.stubGlobal('fetch', fetchFn);
    return fetchFn;
  }

  it('valid key → 200 { valid: true, model }', async () => {
    stubGoogle({ status: 200, body: { name: 'models/gemini-test' } });

    const res = await request(app)
      .post('/api/settings/verify-gemini-key')
      .set(auth())
      .send({ apiKey: SECRET });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ valid: true, model: 'gemini-test' });
    expect(JSON.stringify(res.body)).not.toContain(SECRET);
    expect(logLines.join('\n')).not.toContain(SECRET);
  });

  it('accepts the key via header when the body has none', async () => {
    stubGoogle({ status: 200, body: { name: 'models/gemini-test' } });

    const res = await request(app)
      .post('/api/settings/verify-gemini-key')
      .set(auth())
      .set(GEMINI_API_KEY_HEADER, SECRET)
      .send({});

    expect(res.status).toBe(200);
    expect(res.body.valid).toBe(true);
  });

  it('invalid key → 400 { valid: false, error } without leaking the key', async () => {
    stubGoogle({
      status: 400,
      body: { error: { status: 'API_KEY_INVALID', message: 'API key not valid.' } },
    });

    const res = await request(app)
      .post('/api/settings/verify-gemini-key')
      .set(auth())
      .send({ apiKey: SECRET });

    expect(res.status).toBe(400);
    expect(res.body.valid).toBe(false);
    expect(res.body.error).toMatch(/invalid api key/i);
    expect(JSON.stringify(res.body)).not.toContain(SECRET);
    expect(logLines.join('\n')).not.toContain(SECRET);
    expect(JSON.stringify(fakeDb)).not.toContain(SECRET);
  });

  it('quota exceeded → 429 with a quota-specific message', async () => {
    stubGoogle({
      status: 429,
      body: { error: { status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded.' } },
    });

    const res = await request(app)
      .post('/api/settings/verify-gemini-key')
      .set(auth())
      .send({ apiKey: SECRET });

    expect(res.status).toBe(429);
    expect(res.body.valid).toBe(false);
    expect(res.body.error).toMatch(/quota/i);
  });

  it('missing key → 400 and NO upstream call is made', async () => {
    const fetchFn = stubGoogle({ status: 200, body: { name: 'models/gemini-test' } });

    const res = await request(app)
      .post('/api/settings/verify-gemini-key')
      .set(auth())
      .send({});

    expect(res.status).toBe(400);
    expect(res.body.valid).toBe(false);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('network failure → 502 { valid: false } (key never leaked)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('fetch failed');
      }),
    );

    const res = await request(app)
      .post('/api/settings/verify-gemini-key')
      .set(auth())
      .send({ apiKey: SECRET });

    expect(res.status).toBe(502);
    expect(res.body.valid).toBe(false);
    expect(JSON.stringify(res.body)).not.toContain(SECRET);
  });

  it('requires authentication (401 without a bearer token, no upstream call)', async () => {
    const fetchFn = stubGoogle({ status: 200, body: { name: 'models/gemini-test' } });

    const res = await request(app)
      .post('/api/settings/verify-gemini-key')
      .send({ apiKey: SECRET });

    expect(res.status).toBe(401);
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
