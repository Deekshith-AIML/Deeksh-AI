/**
 * routes/email.routes.ts
 * ----------------------
 * Route definitions for /api/email (safe outbound email dispatch).
 *
 * SECURITY: `requireAuth` gates the whole router and a per-user rate
 * limiter caps confirmed sends (10/minute) — drafts are free to create
 * in chat, but actual dispatch is deliberate and throttled.
 */

import { Router } from 'express';
import { requireAuth } from '../middleware/auth.middleware.js';
import { createRateLimiter } from '../middleware/rate-limit.middleware.js';
import { sendEmailHandler } from '../controllers/email.controller.js';

const router = Router();

router.use(requireAuth);

const emailSendRateLimiter = createRateLimiter({
  name: 'email-send',
  max: () => 10,
  windowMs: 60_000,
});

router.post('/send', emailSendRateLimiter, sendEmailHandler);

export default router;
