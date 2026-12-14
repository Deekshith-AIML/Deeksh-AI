/**
 * routes/brief.routes.ts
 * ----------------------
 * GET /api/brief/today — "Today's Brief" command-center payload.
 * Auth-required (router-level requireAuth); derives everything from
 * the verified user's own tasks and memories.
 */

import { Router } from 'express';
import { requireAuth } from '../middleware/auth.middleware.js';
import { getTodayBriefHandler } from '../controllers/brief.controller.js';

const router = Router();

router.use(requireAuth);

router.get('/today', getTodayBriefHandler);

export default router;
