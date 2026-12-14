/**
 * src/lib/byok.ts
 * ---------------
 * Bring-Your-Own-Key (BYOK) storage for the user's own Gemini API key.
 *
 * The key lives ONLY in this browser's localStorage
 * (`deeksh_gemini_api_key`) — it is never sent anywhere except as the
 * `X-Gemini-Api-Key` header to our own backend, which uses it for that
 * request's Gemini calls and discards it (never persisted server-side).
 * Clearing removes it from the device entirely.
 *
 * All access is guarded (SSR / private-mode storage failures degrade to
 * "no BYOK key" instead of throwing).
 */

/** localStorage key for the user's Gemini API key. */
export const GEMINI_API_KEY_STORAGE_KEY = 'deeksh_gemini_api_key';

/** Header the backend reads the per-request BYOK key from. */
export const GEMINI_API_KEY_HEADER = 'X-Gemini-Api-Key';

/** Read the stored BYOK key (trimmed), or null when absent/unavailable. */
export function getStoredGeminiApiKey(): string | null {
  try {
    if (typeof window === 'undefined') return null;
    const value = window.localStorage.getItem(GEMINI_API_KEY_STORAGE_KEY)?.trim();
    return value ? value : null;
  } catch {
    return null;
  }
}

/** True when a BYOK key is stored on this device. */
export function hasStoredGeminiApiKey(): boolean {
  return getStoredGeminiApiKey() !== null;
}

/** Persist a (verified) BYOK key on this device. Blank input clears. */
export function setStoredGeminiApiKey(apiKey: string): void {
  try {
    if (typeof window === 'undefined') return;
    const trimmed = apiKey.trim();
    if (trimmed) {
      window.localStorage.setItem(GEMINI_API_KEY_STORAGE_KEY, trimmed);
    } else {
      window.localStorage.removeItem(GEMINI_API_KEY_STORAGE_KEY);
    }
  } catch {
    // Storage unavailable (private mode/quota): key simply won't persist.
  }
}

/** Remove the stored BYOK key from this device. */
export function clearStoredGeminiApiKey(): void {
  try {
    if (typeof window === 'undefined') return;
    window.localStorage.removeItem(GEMINI_API_KEY_STORAGE_KEY);
  } catch {
    // Best effort — nothing else to do.
  }
}
