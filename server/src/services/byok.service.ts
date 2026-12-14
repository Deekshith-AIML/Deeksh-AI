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

/** Configured model to probe (mirrors ai.service's default). */
function verifyModel(): string {
  return process.env.GEMINI_MODEL?.trim() || 'gemini-3.8-flash';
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

  const model = options?.model?.trim() || verifyModel();
  const fetchFn = options?.fetchFn ?? fetch;
  const timeoutMs = options?.timeoutMs ?? VERIFY_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetchFn(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}`,
      {
        method: 'GET',
        headers: { 'x-goog-api-key': key },
        signal: controller.signal,
      },
    );

    if (res.ok) {
      let returnedName = model;
      try {
        const data = (await res.json()) as { name?: unknown };
        if (typeof data?.name === 'string' && data.name.length > 0) {
          returnedName = data.name;
        }
      } catch {
        // Non-JSON 200 body: the key authenticated, which is what matters.
      }
      return { valid: true, model: returnedName.replace(/^models\//, '') };
    }

    // Failure: inspect status (+ Google's error status string when present).
    let upstreamStatus = '';
    try {
      const data = (await res.json()) as { error?: { status?: unknown; message?: unknown } };
      if (typeof data?.error?.status === 'string') upstreamStatus = data.error.status;
    } catch {
      // Ignore unparseable error bodies.
    }
    const detail = upstreamStatus.toUpperCase();

    if (res.status === 429 || detail.includes('RESOURCE_EXHAUSTED')) {
      return {
        valid: false,
        kind: 'quota',
        error: 'This key is quota-exceeded or rate-limited right now. Try again later or use a different key.',
      };
    }
    if (
      res.status === 400 ||
      res.status === 401 ||
      res.status === 403 ||
      detail.includes('API_KEY_INVALID') ||
      detail.includes('UNAUTHENTICATED') ||
      detail.includes('PERMISSION_DENIED')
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
  } catch {
    return {
      valid: false,
      kind: 'unavailable',
      error: 'Could not verify the key right now. Please try again.',
    };
  } finally {
    clearTimeout(timer);
  }
}
