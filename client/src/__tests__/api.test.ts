/**
 * client/src/__tests__/api.test.ts
 * --------------------------------
 * Tests for `src/lib/api.ts` (requirement a):
 *   1. Bearer token attachment from the current Supabase session.
 *   2. Error sanitization (backend `{ error }` envelope, generic fallback).
 *   3. 401 handling (sign-out + redirect) and the login-page loop guard.
 *
 * The Supabase client is mocked and the HTTP round-trip is replaced with a
 * deterministic in-process Axios adapter, so no network call, real session
 * or backend is involved.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AxiosError, type InternalAxiosRequestConfig, type AxiosResponse } from 'axios';

const { getSessionMock, signOutMock } = vi.hoisted(() => ({
  getSessionMock: vi.fn(),
  signOutMock: vi.fn(),
}));

vi.mock('@/lib/supabase', () => ({
  getSupabase: () => ({
    auth: {
      getSession: getSessionMock,
      signOut: signOutMock,
    },
  }),
}));

import api, { API_BASE_URL } from '@/lib/api';

// ---------------------------------------------------------------------------
// Deterministic in-process adapter
// ---------------------------------------------------------------------------

let captured: InternalAxiosRequestConfig | undefined;
let nextError: unknown;
let nextData: unknown;

/** Build an AxiosError carrying a backend response (as a real adapter would). */
function httpError(status: number, data: unknown): AxiosError {
  const config = {} as InternalAxiosRequestConfig;
  const response = {
    data,
    status,
    statusText: 'Error',
    headers: {},
    config,
  } as AxiosResponse;
  return new AxiosError(
    `Request failed with status code ${status}`,
    'ERR_BAD_REQUEST',
    config,
    undefined,
    response,
  );
}

function installAdapter(): void {
  api.defaults.adapter = async (config) => {
    captured = config;
    if (nextError !== undefined) throw nextError;
    return {
      data: nextData,
      status: 200,
      statusText: 'OK',
      headers: {},
      config,
    } as AxiosResponse;
  };
}

/** Read a request header case-insensitively (AxiosHeaders or plain object). */
function getHeader(config: InternalAxiosRequestConfig, name: string): string | undefined {
  const headers = config.headers as unknown as Record<string, unknown> & {
    get?: (n: string) => unknown;
  };
  if (typeof headers.get === 'function') {
    const viaGet = headers.get(name);
    if (viaGet !== undefined && viaGet !== null) return String(viaGet);
  }
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === name.toLowerCase()) {
      return String((headers as Record<string, unknown>)[key]);
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------

describe('api.ts — bearer token attachment', () => {
  beforeEach(() => {
    captured = undefined;
    nextError = undefined;
    nextData = {};
    getSessionMock.mockReset().mockResolvedValue({ data: { session: null }, error: null });
    signOutMock.mockReset().mockResolvedValue(undefined);
    installAdapter();
    window.history.replaceState({}, '', '/dashboard');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('attaches Authorization: Bearer <access_token> from the current session', async () => {
    getSessionMock.mockResolvedValue({
      data: { session: { access_token: 'tok-abc-123' } },
      error: null,
    });

    const res = await api.get('/tasks');

    expect(res.status).toBe(200);
    expect(captured).toBeDefined();
    expect(getHeader(captured!, 'Authorization')).toBe('Bearer tok-abc-123');
    // The legacy demo x-user-id header must stay gone.
    expect(getHeader(captured!, 'x-user-id')).toBeUndefined();
    expect(captured!.baseURL).toBe(API_BASE_URL);
    expect(captured!.url).toBe('/tasks');
    // 180s budget: local LLM cold-starts + web synthesis exceed 60s.
    expect(captured!.timeout).toBe(180_000);
  });

  it('omits Authorization entirely when there is no session', async () => {
    getSessionMock.mockResolvedValue({ data: { session: null }, error: null });

    await api.get('/tasks');

    expect(captured).toBeDefined();
    expect(getHeader(captured!, 'Authorization')).toBeUndefined();
  });

  it('still sends the request (tokenless) when getSession() fails', async () => {
    getSessionMock.mockRejectedValue(new Error('storage unavailable'));

    await expect(api.get('/tasks')).resolves.toMatchObject({ status: 200 });
    expect(captured).toBeDefined();
    expect(getHeader(captured!, 'Authorization')).toBeUndefined();
  });

  it('resolves with the backend payload on success', async () => {
    nextData = { tasks: [{ id: 't1' }] };

    const res = await api.get<{ tasks: unknown[] }>('/tasks');

    expect(res.data.tasks).toHaveLength(1);
  });
});

describe('api.ts — BYOK Gemini header attachment', () => {
  beforeEach(() => {
    captured = undefined;
    nextError = undefined;
    nextData = {};
    getSessionMock.mockReset().mockResolvedValue({ data: { session: null }, error: null });
    signOutMock.mockReset().mockResolvedValue(undefined);
    installAdapter();
    window.localStorage.removeItem('deeksh_gemini_api_key');
  });

  afterEach(() => {
    window.localStorage.removeItem('deeksh_gemini_api_key');
    vi.restoreAllMocks();
  });

  it('attaches X-Gemini-Api-Key when a BYOK key is stored', async () => {
    window.localStorage.setItem('deeksh_gemini_api_key', 'AIzaStoredKey1234567890');

    await api.post('/chat', { message: 'hi' });

    expect(getHeader(captured!, 'X-Gemini-Api-Key')).toBe('AIzaStoredKey1234567890');
  });

  it('omits the header when no BYOK key is stored', async () => {
    await api.post('/chat', { message: 'hi' });

    expect(getHeader(captured!, 'X-Gemini-Api-Key')).toBeUndefined();
  });

  it('reflects clearing immediately (read per-request, not cached)', async () => {
    window.localStorage.setItem('deeksh_gemini_api_key', 'AIzaStoredKey1234567890');
    await api.post('/chat', { message: 'one' });
    expect(getHeader(captured!, 'X-Gemini-Api-Key')).toBeDefined();

    captured = undefined;
    window.localStorage.removeItem('deeksh_gemini_api_key');
    await api.post('/chat', { message: 'two' });
    expect(getHeader(captured!, 'X-Gemini-Api-Key')).toBeUndefined();
  });
});

describe('api.ts — error sanitization', () => {
  beforeEach(() => {
    captured = undefined;
    nextError = undefined;
    nextData = {};
    getSessionMock.mockReset().mockResolvedValue({ data: { session: null }, error: null });
    signOutMock.mockReset().mockResolvedValue(undefined);
    installAdapter();
    window.history.replaceState({}, '', '/dashboard');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('surfaces the backend { error } envelope as a plain Error', async () => {
    nextError = httpError(500, { error: 'Database exploded' });

    const err = await api.get('/tasks').then(
      () => null,
      (e: unknown) => e,
    );

    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe('Database exploded');
    // Sanitized: no raw AxiosError / response details leak downstream.
    expect(err).not.toBeInstanceOf(AxiosError);
    expect((err as Error & { response?: unknown }).response).toBeUndefined();
    expect((err as Error & { config?: unknown }).config).toBeUndefined();
  });

  it('falls back to the axios message when the backend sends no envelope', async () => {
    nextError = httpError(502, '<html>Bad gateway</html>');

    await expect(api.get('/tasks')).rejects.toThrow(
      'Request failed with status code 502',
    );
  });

  it('maps non-Axios failures to a generic message', async () => {
    nextError = new TypeError('fetch failed');

    await expect(api.get('/tasks')).rejects.toThrow('An unexpected error occurred');
  });
});

describe('api.ts — 401 handling', () => {
  /** Original jsdom descriptor so later suites get the real location back. */
  const originalLocation = Object.getOwnPropertyDescriptor(window, 'location');

  /**
   * jsdom's Location methods are unforgeable (non-configurable own props),
   * so they cannot be spied on — but the `window.location` property itself
   * is a configurable getter, which lets us swap in a recording fake.
   */
  function stubLocation(pathname: string) {
    const fake = { pathname, assign: vi.fn(), replace: vi.fn() };
    Object.defineProperty(window, 'location', {
      value: fake,
      configurable: true,
      writable: true,
    });
    return fake;
  }

  beforeEach(() => {
    captured = undefined;
    nextError = undefined;
    nextData = {};
    getSessionMock.mockReset().mockResolvedValue({ data: { session: null }, error: null });
    signOutMock.mockReset().mockResolvedValue(undefined);
    installAdapter();
    window.history.replaceState({}, '', '/dashboard');
  });

  afterEach(() => {
    if (originalLocation) {
      Object.defineProperty(window, 'location', originalLocation);
    }
    vi.restoreAllMocks();
  });

  it('clears the session and redirects to /login?reason=session_expired', async () => {
    const location = stubLocation('/dashboard');
    nextError = httpError(401, { error: 'JWT expired' });

    let settled = false;
    const req = api.get('/tasks');
    req.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );

    await vi.waitFor(() =>
      expect(location.assign).toHaveBeenCalledWith('/login?reason=session_expired'),
    );
    expect(signOutMock).toHaveBeenCalledTimes(1);

    // The interceptor parks the promise so downstream handlers never run.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);
  });

  it('does not loop when already on the login page', async () => {
    const location = stubLocation('/login');
    nextError = httpError(401, { error: 'JWT expired' });

    await expect(api.get('/tasks')).rejects.toThrow('JWT expired');
    expect(signOutMock).not.toHaveBeenCalled();
    expect(location.assign).not.toHaveBeenCalled();
  });
});
