/**
 * routes/notes.routes.ts
 * ----------------------
 * Knowledge import endpoints (auth-required):
 *   POST /api/notes/upload       multipart .pdf/.txt/.md/.csv (≤10 MB, memory)
 *   POST /api/notes/ingest-url   { url } web-page ingestion (SSRF-guarded)
 *
 * Multer runs in memory (no disk writes); its errors are mapped to a
 * clean 400 here rather than the generic 500 handler.
 */

import { Router } from 'express';
import type { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import { requireAuth } from '../middleware/auth.middleware.js';
import { uploadNoteHandler, ingestUrlHandler } from '../controllers/notes.controller.js';

const router = Router();

router.use(requireAuth);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
});

function singleFile(req: Request, res: Response, next: NextFunction): void {
  upload.single('file')(req, res, (err: unknown) => {
    if (err) {
      const message =
        err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE'
          ? 'That file is larger than 10 MB.'
          : 'Could not read the uploaded file.';
      res.status(400).json({ error: message });
      return;
    }
    next();
  });
}

router.post('/upload', singleFile, uploadNoteHandler);
router.post('/ingest-url', ingestUrlHandler);

export default router;
