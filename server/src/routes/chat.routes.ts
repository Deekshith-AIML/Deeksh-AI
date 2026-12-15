/**
 * routes/chat.routes.ts
 * ---------------------
 * Route definitions for /api/chat.
 *
 * SECURITY: requires a verified bearer token; the authenticated identity
 * (not the request body) determines which user's messages/tasks are used.
 */

import { Router } from 'express';
import { requireAuth } from '../middleware/auth.middleware.js';
import {
  chatHandler,
  chatStreamHandler,
  getChatHistoryHandler,
  createThreadHandler,
  listThreadsHandler,
  deleteThreadHandler,
} from '../controllers/chat.controller.js';

const router = Router();

// Chat requires authentication.
router.use(requireAuth);

router.get('/history', getChatHistoryHandler);
router.post('/threads', createThreadHandler);
router.get('/threads', listThreadsHandler);
router.delete('/threads/:id', deleteThreadHandler);
router.post('/', chatHandler);
router.post('/stream', chatStreamHandler);

export default router;
