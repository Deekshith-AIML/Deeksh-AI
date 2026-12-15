/**
 * controllers/notes.controller.ts
 * -------------------------------
 * Knowledge import endpoints:
 *   POST /api/notes/upload      multipart file (.pdf/.txt/.md/.csv, ≤10MB)
 *   POST /api/notes/ingest-url  { url } → SSRF-guarded web ingestion
 *
 * Identity comes from getAuth(req); imported content lands in the
 * caller's own knowledge base (knowledge_docs/chunks).
 */

import type { Request, Response, NextFunction } from 'express';
import { getAuth, getDb } from '../middleware/auth.middleware.js';
import {
  importUploadedFile,
  importFromUrl,
  NotesImportError,
} from '../services/notes-import.service.js';
import { appendSystemNote } from '../services/context.service.js';

function sendImportError(res: Response, err: unknown): void {
  if (err instanceof NotesImportError) {
    res.status(err.statusCode).json({ error: err.message });
    return;
  }
  res.status(500).json({ error: 'Import failed. Please try again.' });
}

export async function uploadNoteHandler(req: Request, res: Response): Promise<void> {
  try {
    const { userId } = getAuth(req);
    const db = getDb(req);
    const file = (req as Request & { file?: Express.Multer.File }).file;
    if (!file) {
      res.status(400).json({ error: 'No file received. Choose a .pdf, .txt, .md, or .csv file.' });
      return;
    }
    const result = await importUploadedFile(db, userId, {
      filename: file.originalname,
      buffer: file.buffer,
    });

    // Optional thread note: when the composer supplies its active
    // threadId, persist a lightweight note so immediate follow-ups
    // ("what is there in the pdf?") know what was just uploaded here.
    // Best-effort — import success never depends on it.
    let threadNoted = false;
    const threadId = (req.body as { threadId?: unknown } | undefined)?.threadId;
    if (typeof threadId === 'string' && threadId.trim()) {
      try {
        threadNoted = await appendSystemNote(
          db,
          threadId.trim(),
          userId,
          `📎 Uploaded "${result.filename}" — ${result.chunksIndexed} chunk(s) indexed in your knowledge base.`,
        );
      } catch (err) {
        console.warn(
          '[notes] thread note skipped (non-fatal):',
          err instanceof Error ? err.message : err,
        );
      }
    }

    res.status(201).json({ ok: true, ...result, ...(threadNoted ? { threadNoted: true } : {}) });
  } catch (err) {
    sendImportError(res, err);
  }
}

export async function ingestUrlHandler(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { userId } = getAuth(req);
    const db = getDb(req);
    const rawUrl = (req.body as { url?: unknown } | undefined)?.url;
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
      res.status(400).json({ error: 'Provide a URL to learn from.' });
      return;
    }
    const result = await importFromUrl(db, userId, rawUrl);

    // Optional thread note (composer 🔗 button passes the active thread):
    // follow-up turns in this conversation immediately know the link.
    let threadNoted = false;
    const urlThreadId = (req.body as { threadId?: unknown } | undefined)?.threadId;
    if (typeof urlThreadId === 'string' && urlThreadId.trim()) {
      try {
        threadNoted = await appendSystemNote(
          db,
          urlThreadId.trim(),
          userId,
          `🔗 Indexed “${result.title}” — ${result.chunksIndexed} chunk(s) indexed.`,
        );
      } catch (err) {
        console.warn(
          '[notes] ingest thread note skipped (non-fatal):',
          err instanceof Error ? err.message : err,
        );
      }
    }

    res.status(201).json({ ok: true, ...result, ...(threadNoted ? { threadNoted: true } : {}) });
  } catch (err) {
    if (err instanceof NotesImportError) {
      sendImportError(res, err);
      return;
    }
    next(err);
  }
}
