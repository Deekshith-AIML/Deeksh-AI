import { Router, type Request, type Response } from 'express';
import { createAdminClient } from '../services/supabase.service.js';
import { getSchedulerHealth } from '../services/scheduler-heartbeat.service.js';

const router = Router();

/**
 * GET /api/health/schedulers
 * Unauthenticated operational probe (returns zero user data).
 * Returns 200 when all background schedulers have ticked within threshold,
 * or 503 when any scheduler is missing, stopped, or stale.
 */
router.get('/schedulers', async (_req: Request, res: Response) => {
  try {
    const client = createAdminClient();
    const report = await getSchedulerHealth(client);
    const httpStatus = report.status === 'ok' ? 200 : 503;
    res.status(httpStatus).json(report);
  } catch (err) {
    console.error(
      '[health.schedulers] probe failed:',
      err instanceof Error ? err.message : err,
    );
    res.status(503).json({
      status: 'degraded',
      checked_at: new Date().toISOString(),
      error: 'Unable to verify scheduler heartbeats.',
      schedulers: [],
    });
  }
});

export default router;
