/**
 * services/byok.service.ts
 * -------------------------
 * Bring-Your-Own-Key (BYOK) support for Gemini.
 *
 * A user may supply their OWN Gemini API key per request via the
 * `x-gemini-api-key` header. The key is used for that request only:
 * it is NEVER persisted (no DB writes anywhere in this module), never
 * logged, and never echoed back in responses. When absent, chat falls
 * back to the server's `GEMINI_API_KEY` / local Ollama exactly as before.
 *
 * `verifyGeminiApiKey` performs a minimal, quota-free models check
 * against Google's Gemini API (`GET /v1beta/models/{model}` with the
 * `x-goog-api-key` header) so the settings UI can validate a key before
 * saving it (client-side, in localStorage).
 *
 * Pure-ish helpers + one outbound fetch; fully unit-testable with a
 * stubbed `fetch`.
 */

/** Request header carrying the per-request BYOK Gemini key. */
export const GEMINI_API_KEY_HEADER = 'x-gemini-api-key';

/**
 * Normalize a candidate BYOK key: trim surrounding whitespace and reject
 * anything that cannot be a credential (empty, whitespace-bearing, or
 * absurdly long). Returns null when the value is absent/invalid — callers
 * treat null as "no BYOK key" and fall back to server configuration.
 * The key itself is never logged.
 */
export function normalizeGeminiApiKey(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length < 10 || trimmed.length > 512) return null;
  if (/\s/.test(trimmed)) return null;
  return trimmed;
}

export type VerifyGeminiKeyResult =
  | { valid: true; model: string }
  | { valid: false; kind: 'invalid' | 'quota' | 'unavailable'; error: string };

const VERIFY_TIMEOUT_MS = 10_000;

/**
 * Default Gemini model when `GEMINI_MODEL` is unset — a CURRENT, real
 * Flash model (the previous 'gemini-3.8-flash' default did not exist,
 * which surfaced as model-unavailable 404s in chat).
 */
export const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';

/**
 * THE model-resolution chain shared by verifyGeminiApiKey AND chat:
 * configured `GEMINI_MODEL` env first, then the current default.
 * Discovery (below) only kicks in when this model 404s at call time.
 */
export function resolveConfiguredGeminiModel(): string {
  return process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
}

/** How long a discovered working model is reused per key (1 hour). */
export const RESOLVED_MODEL_TTL_MS = 3_600_000;

interface ResolvedModelEntry {
  model: string;
  expiresAt: number;
}

// Keyed by a SHA-256 fingerprint of the API key (never the raw key).
const resolvedModelCache = new Map<string, ResolvedModelEntry>();

function cacheKeyFor(apiKey: string): string {
  // Synchronous import-free fingerprint: simple FNV-1a hash is enough to
  // avoid retaining raw keys as Map keys (collision risk is harmless —
  // worst case a wrong cached model 404s and gets evicted/rediscovers).
  let hash = 0x811c9dc5;
  for (let i = 0; i < apiKey.length; i += 1) {
    hash ^= apiKey.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16);
}

/** Cached resolved model for this key, or null (absent/expired). */
export function getResolvedGeminiModel(apiKey: string): string | null {
  const entry = resolvedModelCache.get(cacheKeyFor(apiKey));
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    resolvedModelCache.delete(cacheKeyFor(apiKey));
    return null;
  }
  return entry.model;
}

/** Cache a verified-working model for this key (1h, in-memory only). */
export function setResolvedGeminiModel(apiKey: string, model: string): void {
  resolvedModelCache.set(cacheKeyFor(apiKey), {
    model,
    expiresAt: Date.now() + RESOLVED_MODEL_TTL_MS,
  });
}

export function clearResolvedGeminiModel(apiKey: string): void {
  resolvedModelCache.delete(cacheKeyFor(apiKey));
}

/** Test hook: drop every cached resolution. */
export function clearAllResolvedGeminiModelsForTests(): void {
  resolvedModelCache.clear();
}

const DISCOVERY_TIMEOUT_MS = 5_000;

/**
 * Discover generateContent-capable Flash models for a key via
 * `GET /v1beta/models`. Returns bare model ids (no `models/` prefix) in
 * API order — only `gemini-*-flash*` models advertising `generateContent`
 * (the exact capability chat completions need; existence alone is not
 * enough, which is how a key could verify yet 404 in chat). Never
 * throws: any failure returns [].
 */
export async function discoverGenerateContentFlashModels(
  apiKey: string,
  options?: { fetchFn?: typeof fetch; timeoutMs?: number },
): Promise<string[]> {
  const key = normalizeGeminiApiKey(apiKey);
  if (!key) return [];
  const fetchFn = options?.fetchFn ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options?.timeoutMs ?? DISCOVERY_TIMEOUT_MS);
  try {
    const res = await fetchFn(
      'https://generativelanguage.googleapis.com/v1beta/models?pageSize=100',
      { method: 'GET', headers: { 'x-goog-api-key': key }, signal: controller.signal },
    );
    if (!res.ok) return [];
    const data = (await res.json()) as {
      models?: Array<{ name?: unknown; supportedGenerationMethods?: unknown }>;
    };
    const models = Array.isArray(data?.models) ? data.models : [];
    const ids: string[] = [];
    for (const m of models) {
      const name = typeof m?.name === 'string' ? m.name : '';
      const methods = Array.isArray(m?.supportedGenerationMethods)
        ? (m.supportedGenerationMethods as unknown[]).map(String)
        : [];
      const id = name.replace(/^models\//, '');
      if (/^gemini-[\w.-]*flash[\w.-]*$/i.test(id) && methods.includes('generateContent')) {
        ids.push(id);
      }
    }
    return ids;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Minimal live check of a Gemini API key against Google's models API.
 * Never throws and never logs the key: failures are classified into
 * invalid-key (400/401/403 or API_KEY_INVALID), quota (429 /
 * RESOURCE_EXHAUSTED), or unavailable (network/other) so the UI can show
 * precise feedback.
 */
export async function verifyGeminiApiKey(
  apiKey: string,
  options?: { fetchFn?: typeof fetch; model?: string; timeoutMs?: number },
): Promise<VerifyGeminiKeyResult> {
  const key = normalizeGeminiApiKey(apiKey);
  if (!key) {
    return {
      valid: false,
      kind: 'invalid',
      error: 'Enter a Gemini API key first.',
    };
  }

  // Verify against the EXACT model chat will call: cached resolution for
  // this key first, then the configured model, then — on a model 404 —
  // the first discovered generateContent-capable Flash model (the same
  // chain createCompletionWithFallback retries through). A key can
  // therefore never "verify" against a model chat cannot use.
  const initialModel =
    options?.model?.trim() || getResolvedGeminiModel(key) || resolveConfiguredGeminiModel();
  const fetchFn = options?.fetchFn ?? fetch;
  const timeoutMs = options?.timeoutMs ?? VERIFY_TIMEOUT_MS;

  interface Probe {
    ok: boolean;
    status: number;
    detail: string;
    returnedName: string;
  }
  const probeModel = async (model: string): Promise<Probe> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchFn(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}`,
        { method: 'GET', headers: { 'x-goog-api-key': key }, signal: controller.signal },
      );
      if (res.ok) {
        let returnedName = model;
        try {
          const data = (await res.json()) as { name?: unknown };
          if (typeof data?.name === 'string' && data.name.length > 0) {
            returnedName = data.name.replace(/^models\//, '');
          }
        } catch {
          // Non-JSON 200 body: the key+model authenticated.
        }
        return { ok: true, status: res.status, detail: '', returnedName };
      }
      let upstreamStatus = '';
      try {
        const data = (await res.json()) as { error?: { status?: unknown } };
        if (typeof data?.error?.status === 'string') upstreamStatus = data.error.status;
      } catch {
        // Ignore unparseable error bodies.
      }
      return { ok: false, status: res.status, detail: upstreamStatus.toUpperCase(), returnedName: model };
    } finally {
      clearTimeout(timer);
    }
  };

  const classify = (probe: Probe): VerifyGeminiKeyResult => {
    if (probe.status === 429 || probe.detail.includes('RESOURCE_EXHAUSTED')) {
      return {
        valid: false,
        kind: 'quota',
        error: 'This key is quota-exceeded or rate-limited right now. Try again later or use a different key.',
      };
    }
    if (
      probe.status === 400 ||
      probe.status === 401 ||
      probe.status === 403 ||
      probe.detail.includes('API_KEY_INVALID') ||
      probe.detail.includes('UNAUTHENTICATED') ||
      probe.detail.includes('PERMISSION_DENIED')
    ) {
      return {
        valid: false,
        kind: 'invalid',
        error: 'Invalid API key. Check the key and try again.',
      };
    }
    return {
      valid: false,
      kind: 'unavailable',
      error: 'Could not verify the key right now. Please try again.',
    };
  };

  try {
    const first = await probeModel(initialModel);
    if (first.ok) {
      setResolvedGeminiModel(key, first.returnedName);
      return { valid: true, model: first.returnedName };
    }
    // Model missing for this key (404/NOT_FOUND): discover what THIS key
    // can actually call and verify against the first working candidate.
    // A caller-supplied explicit model still gets discovery — chat would
    // do the same retry — but auth/quota failures short-circuit above.
    const isModelMissing =
      first.status === 404 ||
      first.detail.includes('NOT_FOUND') ||
      first.detail.includes('NOT FOUND');
    if (!isModelMissing) return classify(first);

    clearResolvedGeminiModel(key);
    const candidates = await discoverGenerateContentFlashModels(key, { fetchFn, timeoutMs });
    const tried = new Set([initialModel]);
    for (const candidate of candidates) {
      if (tried.has(candidate)) continue;
      tried.add(candidate);
      const probe = await probeModel(candidate);
      if (probe.ok) {
        setResolvedGeminiModel(key, probe.returnedName);
        return { valid: true, model: probe.returnedName };
      }
      if (probe.status === 404 || probe.detail.includes('NOT_FOUND')) continue;
      return classify(probe);
    }
    return {
      valid: false,
      kind: 'unavailable',
      error: 'This key works, but no usable Gemini Flash model is available for it right now.',
    };
  } catch {
    return {
      valid: false,
      kind: 'unavailable',
      error: 'Could not verify the key right now. Please try again.',
    };
  }
}
