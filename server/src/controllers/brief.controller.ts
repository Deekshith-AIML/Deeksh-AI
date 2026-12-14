/**
 * controllers/brief.controller.ts
 * -------------------------------
 * GET /api/brief/today — the "Today's Brief" command-center payload,
 * derived from the authenticated user's tasks + memories. Identity
 * comes from getAuth(req); nothing client-supplied is trusted.
 */

import type { Request, Response, NextFunction } from 'express';
import { getAuth, getDb } from '../middleware/auth.middleware.js';
import { getTodayBrief } from '../services/brief.service.js';

export async function getTodayBriefHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const { userId } = getAuth(req);
    const db = getDb(req);
    const brief = await getTodayBrief(db, userId);
    res.json(brief);
  } catch (err) {
    next(err);
  }
}
