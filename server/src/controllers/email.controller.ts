/**
 * controllers/email.controller.ts
 * -------------------------------
 * POST /api/email/send — dispatch a CONFIRMED outbound email.
 *
 * This is the only server path that actually sends user-composed email,
 * and it is reached exclusively after the client-side draft confirmation
 * card's "Send Email" click (chat tools/slash commands only ever produce
 * CONFIRM_EMAIL drafts). Authenticated + rate-limited at the router;
 * payload validated with the shared `emailSendSchema`.
 */

import type { Request, Response, NextFunction } from 'express';
import { emailSendSchema } from '../../../shared/schemas.js';
import { sendEmailViaProvider } from '../services/email.service.js';

export async function sendEmailHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const parsed = emailSendSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid email payload', details: parsed.error.flatten() });
      return;
    }

    const outcome = await sendEmailViaProvider(parsed.data);
    res.status(200).json({
      success: true,
      provider: outcome.provider,
      messageId: outcome.messageId,
    });
  } catch (err) {
    next(err);
  }
}
