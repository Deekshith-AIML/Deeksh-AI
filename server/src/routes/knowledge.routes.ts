/**
 * routes/knowledge.routes.ts
 * --------------------------
 * Route definitions for /api/knowledge (Personal Knowledge Base).
 * `requireAuth` gates the whole router; handlers scope every query to
 * the verified user.
 */

import { Router } from 'express';
import { requireAuth } from '../middleware/auth.middleware.js';
import {
  listKnowledgeHandler,
  createKnowledgeHandler,
  deleteKnowledgeHandler,
} from '../controllers/knowledge.controller.js';

const router = Router();

router.use(requireAuth);

router.get('/', listKnowledgeHandler);
router.post('/', createKnowledgeHandler);
router.delete('/:id', deleteKnowledgeHandler);

export default router;
