/**
 * controllers/knowledge.controller.ts
 * -----------------------------------
 * Personal Knowledge Base endpoints (migration 0020):
 *   GET    /api/knowledge       → list the caller's docs (+ chunk counts)
 *   POST   /api/knowledge       → ingest a note/file (201 { document })
 *   DELETE /api/knowledge/:id   → delete own doc (200 / 404)
 *
 * SECURITY: identity comes from `getAuth(req)`; every service call is
 * scoped by the verified userId (+ RLS). Foreign ids read as 404.
 */

import type { Request, Response, NextFunction } from 'express';
import { createKnowledgeDocSchema } from '../../../shared/schemas.js';
import * as knowledgeService from '../services/knowledge.service.js';
import { getAuth, getDb } from '../middleware/auth.middleware.js';

export async function listKnowledgeHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const { userId } = getAuth(req);
    const db = getDb(req);
    const documents = await knowledgeService.listDocuments(db, userId);
    res.status(200).json({ documents });
  } catch (err) {
    next(err);
  }
}

export async function createKnowledgeHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const { userId } = getAuth(req);
    const db = getDb(req);

    const parsed = createKnowledgeDocSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid knowledge payload', details: parsed.error.flatten() });
      return;
    }

    const document = await knowledgeService.ingestDocument(db, userId, {
      title: parsed.data.title,
      content: parsed.data.content,
      sourceType: parsed.data.sourceType,
    });

    // Include the chunk count for immediate UI feedback.
    const withCount = await knowledgeService.listDocuments(db, userId);
    const created = withCount.find((d) => d.id === document.id) ?? { ...document, chunk_count: 0 };
    res.status(201).json({ document: created });
  } catch (err) {
    next(err);
  }
}

export async function deleteKnowledgeHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const { userId } = getAuth(req);
    const db = getDb(req);
    const docId = req.params.id;
    if (!docId) {
      res.status(404).json({ error: 'Document not found' });
      return;
    }

    const deleted = await knowledgeService.deleteDocument(db, userId, docId);
    if (!deleted) {
      res.status(404).json({ error: 'Document not found' });
      return;
    }
    res.status(200).json({ success: true });
  } catch (err) {
    next(err);
  }
}
