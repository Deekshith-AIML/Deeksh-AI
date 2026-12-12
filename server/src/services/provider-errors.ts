/**
 * services/provider-errors.ts
 * ---------------------------
 * Shared upstream-provider failure classification (Priority 4).
 *
 * The chat stack (`ai.service.ts`) and the background memory-extraction
 * worker (`extraction.service.ts`) must agree on ONE question:
 *
 *     "Is this failure worth retrying?"
 *
 *   config     400 / 401 / 403 / 404 and API-key or model
 *              misconfiguration. Retrying cannot succeed until a human
 *              fixes the configuration, so callers FAIL FAST instead of
 *              burning an attempt budget on a pointless retry loop.
 *   transient  408 / 429 / 5xx and network failures / timeouts. Worth a
 *              bounded retry — the condition usually clears by itself.
 *   unknown    No usable status. Conservative: treated as retryable, but
 *              every caller still bounds its own attempts, so this can
 *              never become an open-ended loop.
 *
 * This module is deliberately dependency-free (no OpenAI import, no env
 * reads) so the worker can import it without pulling in the chat stack,
 * and so the rules are trivially unit-testable in isolation.
 */

/** Coarse bucket for an upstream failure. */
export type ProviderFailureKind = 'config' | 'transient' | 'unknown';

export interface ProviderFailureClassification {
  kind: ProviderFailureKind;
  /**
   * True when retrying (or falling back) could plausibly succeed without
   * a configuration change. `config` failures are always `false`.
   */
  retryable: boolean;
}

/**
 * Substrings that identify a configuration problem when the provider did
 * not give us a usable HTTP status (SDK wrappers often drop it).
 */
const CONFIG_DETAIL_PATTERNS: readonly string[] = [
  'api_key_invalid',
  'api key not valid',
  'api key is invalid',
  'invalid api key',
  'please pass a valid api key',
  'permission_denied',
  'permission denied',
  'unauthenticated',
  'model_not_found',
  'is not found for api version',
  'unsupported model',
  'invalid_request',
  'invalid api_key',
];

/**
 * Substrings that identify a transient condition when no status is
 * available (connection resets, DNS failures, aborts, etc.).
 */
const TRANSIENT_DETAIL_PATTERNS: readonly string[] = [
  'timeout',
  'timed out',
  'etimedout',
  'econnreset',
  'econnrefused',
  'enotfound',
  'econnaborted',
  'socket hang up',
  'network error',
  'fetch failed',
  'temporarily unavailable',
  'service unavailable',
  'overloaded',
];

/** Status codes that mean "the request itself is wrong" — never retryable. */
function isConfigStatus(status: number): boolean {
  return status === 400 || status === 401 || status === 403 || status === 404;
}

/** Status codes that mean "try again later" — retryable. */
function isTransientStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

/**
 * Classify an upstream provider failure.
 *
 * @param input.status HTTP status when the provider supplied one.
 * @param input.code   Provider error code (e.g. `API_KEY_INVALID`).
 * @param input.message Raw error message (never logged by this module —
 *                      it is only pattern-matched, not propagated).
 */
export function classifyProviderFailure(
  input: { status?: number | null; code?: string | number | null; message?: string } = {},
): ProviderFailureClassification {
  const rawStatus = input.status;
  const status =
    typeof rawStatus === 'number' && Number.isFinite(rawStatus) && rawStatus > 0
      ? rawStatus
      : null;

  if (status !== null) {
    if (isConfigStatus(status)) return { kind: 'config', retryable: false };
    if (isTransientStatus(status)) return { kind: 'transient', retryable: true };
    // Any other 4xx (409, 413, 422, …) is request-shaped: retrying the
    // identical request cannot succeed either.
    if (status >= 400 && status < 500) return { kind: 'config', retryable: false };
    // 2xx/3xx reaching here is a provider contract violation — retryable.
    return { kind: 'unknown', retryable: true };
  }

  // No status: fall back to message/code shape.
  const detail = `${String(input.code ?? '')} ${String(input.message ?? '')}`.toLowerCase();

  if (CONFIG_DETAIL_PATTERNS.some((p) => detail.includes(p))) {
    return { kind: 'config', retryable: false };
  }
  if (TRANSIENT_DETAIL_PATTERNS.some((p) => detail.includes(p))) {
    return { kind: 'transient', retryable: true };
  }
  // Nothing recognisable — conservative: retry (callers bound the attempts).
  return { kind: 'unknown', retryable: true };
}
