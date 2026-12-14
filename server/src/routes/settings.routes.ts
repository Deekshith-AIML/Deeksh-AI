/**
 * routes/settings.routes.ts
 * -------------------------
 * Route definitions for /api/settings — BYOK (Bring Your Own Key)
 * verification for Gemini.
 *
 * SECURITY: `requireAuth` is mounted at the router level so every
 * endpoint needs a verified bearer token. Keys are verified against
 * Google and discarded — nothing is stored server-side.
 *
 * Endpoints:
 *   POST /api/settings/verify-gemini-key   { apiKey } or x-gemini-api-key header
 */

import { Router } from 'express';
import { requireAuth } from '../middleware/auth.middleware.js';
import { verifyGeminiKeyHandler } from '../controllers/settings.controller.js';

const router = Router();

// All settings routes require authentication.
router.use(requireAuth);

router.post('/verify-gemini-key', verifyGeminiKeyHandler);

export default router;
