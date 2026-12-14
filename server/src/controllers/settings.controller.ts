/**
 * controllers/settings.controller.ts
 * ----------------------------------
 * POST /api/settings/verify-gemini-key — validate a BYOK Gemini key
 * against Google's models API before the client saves it locally.
 *
 * SECURITY:
 * - Authenticated (requireAuth at the router): identity comes from the
 *   verified bearer token, so this cannot be used as an open proxy.
 * - The candidate key (JSON body `apiKey`, preferred, or the
 *   `x-gemini-api-key` header) is used for the upstream check ONLY:
 *   never logged, never persisted, never echoed in the response.
 * - Responses are `{ valid: true, model }` (200) or
 *   `{ valid: false, error }` with a status that distinguishes an
 *   invalid key (400), quota/rate-limit (429), and upstream/network
 *   failure (502) so the UI can show precise feedback.
 */

import type { Request, Response, NextFunction } from 'express';
import {
  GEMINI_API_KEY_HEADER,
  normalizeGeminiApiKey,
  verifyGeminiApiKey,
} from '../services/byok.service.js';

export async function verifyGeminiKeyHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const bodyKey =
      req.body && typeof req.body === 'object' && !Array.isArray(req.body)
        ? (req.body as { apiKey?: unknown }).apiKey
        : undefined;
    const apiKey = normalizeGeminiApiKey(bodyKey ?? req.get(GEMINI_API_KEY_HEADER));

    if (!apiKey) {
      res.status(400).json({
        valid: false,
        error: 'Enter a Gemini API key to verify.',
      });
      return;
    }

    const result = await verifyGeminiApiKey(apiKey);
    if (result.valid) {
      res.status(200).json({ valid: true, model: result.model });
      return;
    }

    const status = result.kind === 'quota' ? 429 : result.kind === 'unavailable' ? 502 : 400;
    res.status(status).json({ valid: false, error: result.error });
  } catch (err) {
    next(err);
  }
}
