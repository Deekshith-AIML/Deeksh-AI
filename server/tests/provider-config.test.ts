/**
 * tests/provider-config.test.ts
 * -----------------------------
 * P6 provider decoupling + P4 failure classification regression tests.
 *
 * Covers:
 * - `LLM_PROVIDER` / `EMAIL_PROVIDER` / `EMBEDDING_PROVIDER` resolution:
 *   `auto` (and unset) preserves the historical NODE_ENV-based behaviour,
 *   while explicit values ALWAYS override NODE_ENV — that decoupling is
 *   the whole point of the flags.
 * - `LLM_PROVIDER=ollama` never wastes a Gemini attempt (no ~5s wait on a
 *   broken key), `LLM_PROVIDER=gemini` never falls back, and `auto` keeps
 *   the historical Gemini → Ollama fallback.
 * - P4 fast-fail: non-retryable 400/401/403/404 provider errors make NO
 *   pointless retry loops (chat and background extraction), while
 *   transient 429/5xx errors keep their bounded retries.
 * - Failure-kind tagging (`[config]` / `[transient]` / `[permanent]`) on
 *   failed extraction jobs and the `requeueFailedExtractionJobs()` recovery
 *   helper for stranded jobs.
 *
 * The Gemini endpoint (OpenAI-compatible) is mocked via `vi.mock('openai')`
 * — no API calls or charges. Supabase is the in-memory fake.
 */

import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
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

import {
  resolveLlmProvider,
  createCompletionWithFallback,
  lastUsedProvider,
} from '../src/services/ai.service.js';
import { clearAllResolvedGeminiModelsForTests } from '../src/services/byok.service.js';
import {
  resolveEmailProviderChoice,
  getEmailProvider,
  setEmailProvider,
  MockEmailProvider,
  ResendEmailProvider,
} from '../src/services/email/index.js';
import {
  resolveEmbeddingProviderChoice,
  resolveEmbeddingConfig,
  getActiveSpace,
  embed,
} from '../src/services/embedding.service.js';
import { classifyProviderFailure } from '../src/services/provider-errors.js';
import {
  extractFacts,
  ExtractionError,
  MAX_EXTRACTION_ATTEMPTS,
} from '../src/services/extraction.service.js';
import * as extractionWorker from '../src/workers/extraction.worker.js';
import * as memoryService from '../src/services/memory.service.js';
import { assistantReply } from './helpers/geminiMocks.js';
import {
  fakeCreateUserScopedClient,
  registerUser,
  resetFakeSupabase,
  fakeDb,
} from './helpers/fakeSupabase.js';

// Silence (and capture) diagnostics for the whole file — several tests
// ASSERT on these warnings (unknown flag, missing Resend config).
const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

afterAll(() => {
  warnSpy.mockRestore();
  errorSpy.mockRestore();
  logSpy.mockRestore();
});

const TOKEN = 'headerT.payloadT.signatureT';
const USER = '11111111-1111-4111-8111-111111111111';

const CHAT_PARAMS = {
  model: 'test-model',
  messages: [{ role: 'user' as const, content: 'hi' }],
};

beforeEach(() => {
  openaiCreate.mockReset();
  resetFakeSupabase();
  registerUser(TOKEN, USER, 'a@example.com');
});

afterEach(() => {
  vi.unstubAllEnvs();
  // The email factory caches its provider process-wide — clear it so each
  // test resolves from its own environment.
  setEmailProvider(null);
});

// ---------------------------------------------------------------------------
// LLM_PROVIDER
// ---------------------------------------------------------------------------

describe('LLM_PROVIDER resolution (P6)', () => {
  it('auto under NODE_ENV=test resolves to mock', () => {
    vi.stubEnv('LLM_PROVIDER', 'auto');
    expect(resolveLlmProvider()).toBe('mock');
  });

  it('unset behaves exactly like auto (test env → mock)', () => {
    expect(process.env.LLM_PROVIDER).toBeUndefined();
    expect(resolveLlmProvider()).toBe('mock');
  });

  it('auto outside test resolves to gemini (live default)', () => {
    vi.stubEnv('LLM_PROVIDER', 'auto');
    vi.stubEnv('NODE_ENV', 'development');
    expect(resolveLlmProvider()).toBe('gemini');
  });

  it('explicit values override NODE_ENV=test', () => {
    vi.stubEnv('LLM_PROVIDER', 'gemini');
    expect(resolveLlmProvider()).toBe('gemini');
    vi.stubEnv('LLM_PROVIDER', 'ollama');
    expect(resolveLlmProvider()).toBe('ollama');
    vi.stubEnv('LLM_PROVIDER', 'mock');
    expect(resolveLlmProvider()).toBe('mock');
  });

  it('rejects an unknown value with a typed 500 that never exposes details', () => {
    vi.stubEnv('LLM_PROVIDER', 'vertex');
    expect(() => resolveLlmProvider()).toThrowError(
      expect.objectContaining({
        name: 'AiServiceError',
        statusCode: 500,
        expose: false,
      }),
    );
  });
});

describe('createCompletionWithFallback routing (P6)', () => {
  it('LLM_PROVIDER=ollama succeeds with a single provider call', async () => {
    vi.stubEnv('LLM_PROVIDER', 'ollama');
    openaiCreate.mockResolvedValue(assistantReply('local reply'));

    const out = await createCompletionWithFallback(CHAT_PARAMS);

    expect(openaiCreate).toHaveBeenCalledTimes(1);
    expect(lastUsedProvider).toBe('ollama');
    expect(out.choices[0]?.message?.content).toBe('local reply');
  });

  it('LLM_PROVIDER=ollama skips Gemini completely (auto would have fallen back)', async () => {
    vi.stubEnv('LLM_PROVIDER', 'ollama');
    // Call 1 fails; under `auto` the fallback would issue a SECOND call to
    // Ollama and SUCCEED. With explicit ollama the failure surfaces after
    // exactly one call — Gemini was never attempted.
    openaiCreate
      .mockRejectedValueOnce(Object.assign(new Error('gemini down'), { status: 503 }))
      .mockResolvedValueOnce(assistantReply('would-be fallback'));

    await expect(createCompletionWithFallback(CHAT_PARAMS)).rejects.toMatchObject({
      name: 'AiServiceError',
    });
    expect(openaiCreate).toHaveBeenCalledTimes(1);
  });

  it('LLM_PROVIDER=gemini never falls back to Ollama', async () => {
    vi.stubEnv('LLM_PROVIDER', 'gemini');
    openaiCreate.mockRejectedValue(Object.assign(new Error('upstream 503'), { status: 503 }));

    await expect(createCompletionWithFallback(CHAT_PARAMS)).rejects.toMatchObject({
      name: 'AiServiceError',
      statusCode: 502,
    });
    expect(openaiCreate).toHaveBeenCalledTimes(1);
  });

  it('auto keeps the historical Gemini → Ollama fallback (2 calls on 5xx)', async () => {
    vi.stubEnv('LLM_PROVIDER', 'auto');
    openaiCreate.mockRejectedValue(Object.assign(new Error('upstream 503'), { status: 503 }));

    await expect(createCompletionWithFallback(CHAT_PARAMS)).rejects.toMatchObject({
      name: 'AiServiceError',
      statusCode: 502,
    });
    expect(openaiCreate).toHaveBeenCalledTimes(2);
  });

  it('auto in a LIVE env (NODE_ENV=development) still falls back to Ollama on a Gemini 400', async () => {
    // Regression: resolveLlmProvider() collapses auto → 'gemini' outside
    // tests, so deriving fallback eligibility from the RESOLVED provider
    // silently disabled fallback in production — an invalid Gemini key then
    // surfaced to users as 502 "AI service is currently unavailable" even
    // though local Ollama was healthy. The fallback decision must come from
    // the raw LLM_PROVIDER flag.
    vi.stubEnv('LLM_PROVIDER', 'auto');
    vi.stubEnv('NODE_ENV', 'development');
    openaiCreate
      .mockRejectedValueOnce(
        Object.assign(new Error('400 status code (no body)'), { status: 400 }),
      )
      .mockResolvedValueOnce(assistantReply('local reply'));

    const out = await createCompletionWithFallback(CHAT_PARAMS);

    expect(openaiCreate).toHaveBeenCalledTimes(2);
    expect(lastUsedProvider).toBe('ollama');
    expect(out.choices[0]?.message?.content).toBe('local reply');
  });

  it('ollama calls carry keep_alive=30m and a bounded max_tokens (warm model)', async () => {
    vi.stubEnv('LLM_PROVIDER', 'auto');
    vi.stubEnv('NODE_ENV', 'development');
    openaiCreate
      .mockRejectedValueOnce(
        Object.assign(new Error('400 status code (no body)'), { status: 400 }),
      )
      .mockResolvedValueOnce(assistantReply('local reply'));

    await createCompletionWithFallback(CHAT_PARAMS);

    // Second call is the Ollama fallback.
    const ollamaParams = openaiCreate.mock.calls[1]![0] as Record<string, unknown>;
    expect(ollamaParams.keep_alive).toBe('30m');
    expect(ollamaParams.max_tokens).toBe(1024);
  });

  it('LLM_PROVIDER=mock outside test performs no provider call at all', async () => {
    vi.stubEnv('LLM_PROVIDER', 'mock');
    vi.stubEnv('NODE_ENV', 'development');

    const out = await createCompletionWithFallback(CHAT_PARAMS);

    expect(openaiCreate).not.toHaveBeenCalled();
    expect(lastUsedProvider).toBe('mock');
    expect(out.choices[0]?.message?.content).toContain('LLM_PROVIDER=mock');
  });
});

// ---------------------------------------------------------------------------
// EMAIL_PROVIDER
// ---------------------------------------------------------------------------

describe('EMAIL_PROVIDER resolution (P6)', () => {
  it('auto under NODE_ENV=test resolves to mock', () => {
    vi.stubEnv('EMAIL_PROVIDER', 'auto');
    expect(resolveEmailProviderChoice()).toBe('mock');
  });

  it('auto outside test with Resend creds resolves to resend', () => {
    vi.stubEnv('EMAIL_PROVIDER', 'auto');
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('RESEND_API_KEY', 're_test_key_not_a_secret');
    vi.stubEnv('RESEND_FROM_EMAIL', 'sender@example.com');
    expect(resolveEmailProviderChoice()).toBe('resend');
  });

  it('auto outside test without Resend creds degrades to mock with a warning', () => {
    vi.stubEnv('EMAIL_PROVIDER', 'auto');
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('RESEND_API_KEY', '');
    vi.stubEnv('RESEND_FROM_EMAIL', '');
    warnSpy.mockClear();

    expect(resolveEmailProviderChoice()).toBe('mock');
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('NO emails'));
  });

  it('explicit resend overrides NODE_ENV=test when creds exist', () => {
    vi.stubEnv('EMAIL_PROVIDER', 'resend');
    vi.stubEnv('RESEND_API_KEY', 're_test_key_not_a_secret');
    vi.stubEnv('RESEND_FROM_EMAIL', 'sender@example.com');
    expect(resolveEmailProviderChoice()).toBe('resend');
  });

  it('explicit resend without creds warns and degrades to mock (never throws)', () => {
    vi.stubEnv('EMAIL_PROVIDER', 'resend');
    vi.stubEnv('RESEND_API_KEY', '');
    vi.stubEnv('RESEND_FROM_EMAIL', '');
    warnSpy.mockClear();

    expect(resolveEmailProviderChoice()).toBe('mock');
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('EMAIL_PROVIDER=resend'));
  });

  it('explicit mock beats Resend creds outside test mode', () => {
    vi.stubEnv('EMAIL_PROVIDER', 'mock');
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('RESEND_API_KEY', 're_test_key_not_a_secret');
    vi.stubEnv('RESEND_FROM_EMAIL', 'sender@example.com');
    expect(resolveEmailProviderChoice()).toBe('mock');
  });

  it('an unknown value warns and falls back to auto selection (never throws)', () => {
    vi.stubEnv('EMAIL_PROVIDER', 'sendgrid');
    warnSpy.mockClear();

    // Never throws: this factory runs during worker STARTUP, where a throw
    // would take every scheduler down instead of just disabling email.
    expect(resolveEmailProviderChoice()).toBe('mock'); // auto + test env
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Unknown EMAIL_PROVIDER'));
  });

  it('getEmailProvider builds the provider the flag selected', () => {
    vi.stubEnv('EMAIL_PROVIDER', 'mock');
    expect(getEmailProvider()).toBeInstanceOf(MockEmailProvider);

    setEmailProvider(null);
    vi.stubEnv('EMAIL_PROVIDER', 'resend');
    vi.stubEnv('RESEND_API_KEY', 're_test_key_not_a_secret');
    vi.stubEnv('RESEND_FROM_EMAIL', 'sender@example.com');
    expect(getEmailProvider()).toBeInstanceOf(ResendEmailProvider);
  });
});

// ---------------------------------------------------------------------------
// EMBEDDING_PROVIDER
// ---------------------------------------------------------------------------

describe('EMBEDDING_PROVIDER resolution (P6)', () => {
  it('auto under NODE_ENV=test resolves to mock', () => {
    vi.stubEnv('EMBEDDING_PROVIDER', 'auto');
    expect(resolveEmbeddingProviderChoice()).toBe('mock');
  });

  it('unset behaves exactly like auto (test env → mock)', () => {
    expect(process.env.EMBEDDING_PROVIDER).toBeUndefined();
    expect(resolveEmbeddingProviderChoice()).toBe('mock');
  });

  it('auto outside test resolves to the live default (gemini)', () => {
    vi.stubEnv('EMBEDDING_PROVIDER', 'auto');
    vi.stubEnv('NODE_ENV', 'development');
    expect(resolveEmbeddingProviderChoice()).toBe('gemini');
  });

  it('explicit gemini/ollama override NODE_ENV=test', () => {
    vi.stubEnv('EMBEDDING_PROVIDER', 'gemini');
    expect(resolveEmbeddingProviderChoice()).toBe('gemini');
    vi.stubEnv('EMBEDDING_PROVIDER', 'ollama');
    expect(resolveEmbeddingProviderChoice()).toBe('ollama');
  });

  it('explicit mock works outside test mode too', () => {
    vi.stubEnv('EMBEDDING_PROVIDER', 'mock');
    vi.stubEnv('NODE_ENV', 'development');
    expect(resolveEmbeddingProviderChoice()).toBe('mock');
  });

  it('rejects an unknown value with a typed UNKNOWN_PROVIDER error', () => {
    vi.stubEnv('EMBEDDING_PROVIDER', 'cohere');
    expect(() => resolveEmbeddingConfig()).toThrowError(
      expect.objectContaining({ name: 'EmbeddingServiceError', code: 'UNKNOWN_PROVIDER' }),
    );
  });

  it('mock still reports the gemini/1536 searchable index space', () => {
    vi.stubEnv('EMBEDDING_PROVIDER', 'auto'); // test env → mock
    expect(resolveEmbeddingConfig().provider).toBe('gemini');
    expect(getActiveSpace()).toEqual({
      provider: 'gemini',
      model: 'gemini-embedding-2',
      dimension: 1536,
    });
  });

  it('explicit ollama reports its native isolated space', () => {
    vi.stubEnv('EMBEDDING_PROVIDER', 'ollama');
    expect(getActiveSpace()).toEqual({
      provider: 'ollama',
      model: 'embeddinggemma',
      dimension: 768,
    });
  });

  it('embed() stays offline under auto + test (deterministic 1536-dim mock)', async () => {
    vi.stubEnv('EMBEDDING_PROVIDER', 'auto');
    const a = await embed('same input');
    const b = await embed('same input');
    expect(a).toHaveLength(1536);
    expect(a).toEqual(b);
  });
});

// ---------------------------------------------------------------------------
// P4 — shared failure classification
// ---------------------------------------------------------------------------

describe('classifyProviderFailure (P4)', () => {
  it.each([400, 401, 403, 404])('classifies %i as non-retryable config', (status) => {
    expect(classifyProviderFailure({ status })).toEqual({ kind: 'config', retryable: false });
  });

  it.each([409, 422])('classifies other 4xx %i as non-retryable config', (status) => {
    expect(classifyProviderFailure({ status })).toEqual({ kind: 'config', retryable: false });
  });

  it.each([408, 429, 500, 503])('classifies %i as retryable transient', (status) => {
    expect(classifyProviderFailure({ status })).toEqual({ kind: 'transient', retryable: true });
  });

  it('classifies credential-shaped details without a status as config', () => {
    expect(classifyProviderFailure({ message: 'API key not valid. Please pass a valid API key.' })).toEqual({
      kind: 'config',
      retryable: false,
    });
  });

  it('classifies timeout/network details without a status as transient', () => {
    expect(classifyProviderFailure({ message: 'Request timed out after 30000ms' })).toEqual({
      kind: 'transient',
      retryable: true,
    });
    expect(classifyProviderFailure({ message: 'fetch failed' })).toEqual({
      kind: 'transient',
      retryable: true,
    });
  });

  it('treats an unrecognised failure as retryable-unknown (callers bound attempts)', () => {
    expect(classifyProviderFailure({})).toEqual({ kind: 'unknown', retryable: true });
  });
});

// ---------------------------------------------------------------------------
// P4 — chat-side error mapping (retryable flag)
// ---------------------------------------------------------------------------

describe('chat error mapping exposes the retryable flag (P4)', () => {
  it('maps a Gemini 400 to a non-retryable AiServiceError', async () => {
    vi.stubEnv('LLM_PROVIDER', 'gemini');
    openaiCreate.mockRejectedValue(Object.assign(new Error('bad request'), { status: 400 }));

    await expect(createCompletionWithFallback(CHAT_PARAMS)).rejects.toMatchObject({
      name: 'AiServiceError',
      statusCode: 502,
      retryable: false,
    });
    expect(openaiCreate).toHaveBeenCalledTimes(1);
  });

  it('maps a Gemini 401 to a non-retryable AiServiceError', async () => {
    vi.stubEnv('LLM_PROVIDER', 'gemini');
    openaiCreate.mockRejectedValue(Object.assign(new Error('invalid api key'), { status: 401 }));

    await expect(createCompletionWithFallback(CHAT_PARAMS)).rejects.toMatchObject({
      name: 'AiServiceError',
      retryable: false,
    });
  });

  it('auto falls back to Ollama on a SERVER-key Gemini 404 (model/auth hardening)', async () => {
    vi.stubEnv('LLM_PROVIDER', 'auto');
    vi.stubEnv('NODE_ENV', 'development');
    openaiCreate
      .mockRejectedValueOnce(
        Object.assign(new Error('The model `gemini-x` was not found.'), {
          status: 404,
          code: 'model_not_found',
        }),
      )
      .mockResolvedValueOnce(assistantReply('local reply'));

    const out = await createCompletionWithFallback(CHAT_PARAMS);

    expect(openaiCreate).toHaveBeenCalledTimes(2);
    expect(lastUsedProvider).toBe('ollama');
    expect(out.choices[0]?.message?.content).toBe('local reply');
  });

  it('BYOK 404 on the configured model discovers a working Flash model and succeeds (cached 1h)', async () => {
    vi.stubEnv('LLM_PROVIDER', 'auto');
    vi.stubEnv('NODE_ENV', 'development');
    clearAllResolvedGeminiModelsForTests();
    const KEY = 'AIzaByokUserKeyForTest123456';
    const fetchSpy = vi.fn(async (url: string) => {
      if (String(url).includes('/v1beta/models?')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            models: [
              { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
              { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
            ],
          }),
          text: async () => '',
        };
      }
      return { ok: true, status: 200, json: async () => ({}), text: async () => '' };
    });
    vi.stubGlobal('fetch', fetchSpy);
    try {
      openaiCreate
        .mockReset()
        .mockRejectedValueOnce(
          Object.assign(new Error('The model `gemini-test` was not found.'), { status: 404 }),
        )
        .mockResolvedValue(assistantReply('via discovered model'));

      const out = await createCompletionWithFallback(CHAT_PARAMS, { geminiApiKey: KEY });

      expect(out.choices[0]?.message?.content).toBe('via discovered model');
      expect(openaiCreate).toHaveBeenCalledTimes(2);
      const retryParams = openaiCreate.mock.calls[1]![0] as { model?: string };
      expect(retryParams.model).toBe('gemini-2.5-flash');

      // Cached: the next call goes straight to the discovered model with
      // zero additional discovery fetches.
      openaiCreate.mockClear();
      fetchSpy.mockClear();
      await createCompletionWithFallback(CHAT_PARAMS, { geminiApiKey: KEY });
      const cachedParams = openaiCreate.mock.calls[0]![0] as { model?: string };
      expect(cachedParams.model).toBe('gemini-2.5-flash');
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      clearAllResolvedGeminiModelsForTests();
    }
  });

  it('BYOK 404 with discovery exhausted falls back to Ollama under auto (never dead-ends)', async () => {
    vi.stubEnv('LLM_PROVIDER', 'auto');
    vi.stubEnv('NODE_ENV', 'development');
    clearAllResolvedGeminiModelsForTests();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ models: [] }),
        text: async () => '',
      })),
    );
    try {
      openaiCreate
        .mockReset()
        .mockRejectedValueOnce(Object.assign(new Error('model not found'), { status: 404 }))
        .mockResolvedValueOnce(assistantReply('local reply'));

      const out = await createCompletionWithFallback(CHAT_PARAMS, {
        geminiApiKey: 'AIzaByokUserKeyForTest123456',
      });

      expect(out.choices[0]?.message?.content).toBe('local reply');
      expect(lastUsedProvider).toBe('ollama');
      expect(openaiCreate).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
      clearAllResolvedGeminiModelsForTests();
    }
  });

  it('explicit LLM_PROVIDER=gemini never falls back on 404', async () => {
    vi.stubEnv('LLM_PROVIDER', 'gemini');
    openaiCreate.mockRejectedValue(Object.assign(new Error('model not found'), { status: 404 }));

    await expect(createCompletionWithFallback(CHAT_PARAMS)).rejects.toMatchObject({
      name: 'AiServiceError',
      statusCode: 502,
    });
    expect(openaiCreate).toHaveBeenCalledTimes(1);
  });

  it('maps a transient Gemini 503 to a retryable AiServiceError', async () => {
    vi.stubEnv('LLM_PROVIDER', 'gemini');
    openaiCreate.mockRejectedValue(Object.assign(new Error('upstream exploded'), { status: 503 }));

    await expect(createCompletionWithFallback(CHAT_PARAMS)).rejects.toMatchObject({
      name: 'AiServiceError',
      statusCode: 502,
      retryable: true,
    });
  });
});

// ---------------------------------------------------------------------------
// P4 — background memory extraction: fast-fail vs bounded retry
// ---------------------------------------------------------------------------

describe('extraction fast-fail classification (P4)', () => {
  it.each([400, 401, 403, 404])(
    'fails fast on a %i provider error without burning the attempt loop',
    async (status) => {
      openaiCreate.mockRejectedValue(Object.assign(new Error('provider rejected'), { status }));

      const err = await extractFacts('I enjoy hiking in the mountains.').catch((e: unknown) => e);

      expect(err).toBeInstanceOf(ExtractionError);
      expect(err).toMatchObject({ code: 'CONFIG', retryable: false });
      // THE regression: exactly ONE attempt, not MAX_EXTRACTION_ATTEMPTS.
      expect(openaiCreate).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps bounded retries for transient 5xx failures', async () => {
    openaiCreate.mockRejectedValue(Object.assign(new Error('upstream 503'), { status: 503 }));

    const err = await extractFacts('I enjoy hiking in the mountains.').catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ExtractionError);
    expect((err as ExtractionError).retryable).toBe(true);
    expect((err as ExtractionError).code).not.toBe('CONFIG');
    expect(openaiCreate).toHaveBeenCalledTimes(MAX_EXTRACTION_ATTEMPTS);
  });
});

// ---------------------------------------------------------------------------
// P4 — worker failure tagging + fast-fail
// ---------------------------------------------------------------------------

describe('extraction worker failure tagging (P4)', () => {
  function seedJob(overrides: Record<string, unknown> = {}) {
    const row = {
      id: randomUUID(),
      user_id: USER,
      message_id: randomUUID(),
      status: 'pending',
      claimed_at: null,
      attempts: 0,
      failed_at: null,
      error_message: null,
      result_memory_ids: [] as string[],
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      ...overrides,
    };
    fakeDb.memory_extraction_jobs.push(row as never);
    return row;
  }

  /** Message + consent-ON + pending job, ready for one drain. */
  async function seedFixture() {
    const messageId = randomUUID();
    fakeDb.messages.push({
      id: messageId,
      user_id: USER,
      role: 'user',
      content: 'I love hiking in the mountains on weekends.',
      created_at: new Date().toISOString(),
    });
    const client = fakeCreateUserScopedClient(TOKEN);
    await memoryService.updateMemorySettings(client, USER, {
      automatic_memory_extraction: true,
    });
    const job = seedJob({ message_id: messageId });
    return { job, client };
  }

  it('fails a job fast on a non-retryable 401 (no attempt burn, no retry loop)', async () => {
    const { job, client } = await seedFixture();
    openaiCreate.mockRejectedValue(Object.assign(new Error('invalid api key'), { status: 401 }));

    const first = await extractionWorker.claimAndProcess(client, USER);
    expect(first).toEqual({ processed: 0, failed: 1 });

    expect(job.status).toBe('failed');
    expect(String(job.error_message)).toMatch(/^\[config\]/);
    expect(job.failed_at).toBeTruthy();

    // Terminal: a second drain finds nothing and makes no new LLM call.
    const second = await extractionWorker.claimAndProcess(client, USER);
    expect(second).toEqual({ processed: 0, failed: 0 });
    expect(openaiCreate).toHaveBeenCalledTimes(1);
  });

  it('requeues a transient provider failure to pending with a [transient] tag', async () => {
    const { job, client } = await seedFixture();
    openaiCreate.mockRejectedValue(Object.assign(new Error('upstream 503'), { status: 503 }));

    const result = await extractionWorker.claimAndProcess(client, USER);

    expect(result.failed).toBe(0);
    expect(job.status).toBe('pending');
    expect(job.claimed_at).toBeNull();
    expect(String(job.error_message)).toMatch(/^\[transient\]/);
    expect(String(job.error_message)).toContain('upstream 503');
  });

  it('tags structural failures [permanent]', async () => {
    const job = seedJob({ message_id: null });
    const client = fakeCreateUserScopedClient(TOKEN);

    const result = await extractionWorker.claimAndProcess(client, USER);

    expect(result.failed).toBe(1);
    expect(job.status).toBe('failed');
    expect(String(job.error_message)).toMatch(/^\[permanent\]/);
  });
});

// ---------------------------------------------------------------------------
// P4 — stranded-job recovery
// ---------------------------------------------------------------------------

describe('requeueFailedExtractionJobs (P4 recovery)', () => {
  function seedFailedJob(errorMessage: string | null, failedAt: string) {
    const row = {
      id: randomUUID(),
      user_id: USER,
      message_id: randomUUID(),
      status: 'failed',
      claimed_at: null,
      attempts: 3,
      failed_at: failedAt,
      error_message: errorMessage,
      result_memory_ids: [] as string[],
      created_at: failedAt,
      updated_at: failedAt,
    };
    fakeDb.memory_extraction_jobs.push(row as never);
    return row;
  }

  it('requeues config/transient (and legacy untagged) failures but never permanent ones', async () => {
    const configJob = seedFailedJob('[config] Extraction LLM call failed', '2026-01-01T00:00:00.000Z');
    const transientJob = seedFailedJob('[transient] upstream 503', '2026-01-01T00:01:00.000Z');
    const permanentJob = seedFailedJob('[permanent] No source message.', '2026-01-01T00:02:00.000Z');
    const legacyJob = seedFailedJob(null, '2026-01-01T00:03:00.000Z'); // pre-tagging row
    const doneJob = {
      id: randomUUID(),
      user_id: USER,
      message_id: randomUUID(),
      status: 'completed',
      claimed_at: null,
      attempts: 1,
      failed_at: null,
      error_message: null,
      result_memory_ids: [] as string[],
      created_at: '2026-01-01T00:04:00.000Z',
      updated_at: '2026-01-01T00:04:00.000Z',
    };
    fakeDb.memory_extraction_jobs.push(doneJob as never);

    const client = fakeCreateUserScopedClient(TOKEN);
    const requeued = await extractionWorker.requeueFailedExtractionJobs(client);

    expect(requeued).toBe(3);
    for (const row of [configJob, transientJob, legacyJob]) {
      expect(row.status).toBe('pending');
      expect(row.attempts).toBe(0);
      expect(row.claimed_at).toBeNull();
      expect(row.failed_at).toBeNull();
      expect(row.error_message).toBeNull();
    }
    // Structural failures and completed jobs are never touched.
    expect(permanentJob.status).toBe('failed');
    expect(permanentJob.error_message).toBe('[permanent] No source message.');
    expect(doneJob.status).toBe('completed');
  });

  it('honours an explicit kinds filter', async () => {
    const configJob = seedFailedJob('[config] bad key', '2026-01-02T00:00:00.000Z');
    const permanentJob = seedFailedJob('[permanent] No source message.', '2026-01-02T00:01:00.000Z');
    const client = fakeCreateUserScopedClient(TOKEN);

    const requeued = await extractionWorker.requeueFailedExtractionJobs(client, {
      kinds: ['permanent'],
    });

    expect(requeued).toBe(1);
    expect(permanentJob.status).toBe('pending');
    expect(configJob.status).toBe('failed');
  });

  it('bounds each requeue to the requested limit (oldest first)', async () => {
    const oldest = seedFailedJob('[transient] a', '2026-01-03T00:00:00.000Z');
    const middle = seedFailedJob('[transient] b', '2026-01-03T00:01:00.000Z');
    const newest = seedFailedJob('[transient] c', '2026-01-03T00:02:00.000Z');
    const client = fakeCreateUserScopedClient(TOKEN);

    const requeued = await extractionWorker.requeueFailedExtractionJobs(client, { limit: 2 });

    expect(requeued).toBe(2);
    expect(oldest.status).toBe('pending');
    expect(middle.status).toBe('pending');
    expect(newest.status).toBe('failed');
  });

  it('returns 0 when nothing matches', async () => {
    const client = fakeCreateUserScopedClient(TOKEN);
    await expect(extractionWorker.requeueFailedExtractionJobs(client)).resolves.toBe(0);
  });
});
