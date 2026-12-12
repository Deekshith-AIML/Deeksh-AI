import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import * as supabaseService from '../src/services/supabase.service.js';
import {
  computeStaleThresholdMs,
  getSchedulerHealth,
  recordHeartbeat,
} from '../src/services/scheduler-heartbeat.service.js';
import { computeNextBackoffMs } from '../src/worker-supervisor.js';

function createMockHeartbeatClient(rows: Array<Record<string, unknown>>, queryError: string | null = null) {
  const upsertMock = vi.fn().mockResolvedValue({ error: null });
  const selectMock = vi.fn().mockResolvedValue({
    data: queryError ? null : rows,
    error: queryError ? { message: queryError } : null,
  });

  return {
    upsertMock,
    selectMock,
    from: vi.fn().mockReturnValue({
      upsert: upsertMock,
      select: selectMock,
    }),
  };
}

describe('P5 - Scheduler heartbeats & GET /api/health/schedulers', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('returns 200 ok when all expected schedulers have fresh heartbeats', async () => {
    const nowIso = new Date().toISOString();
    const mockClient = createMockHeartbeatClient([
      {
        scheduler_name: 'reminder',
        last_tick_at: nowIso,
        last_status: 'ok',
        last_error: null,
        tick_interval_ms: 60_000,
        worker_pid: 4321,
      },
      {
        scheduler_name: 'memory_extraction',
        last_tick_at: nowIso,
        last_status: 'ok',
        last_error: null,
        tick_interval_ms: 10_000,
        worker_pid: 4321,
      },
      {
        scheduler_name: 'document_processing',
        last_tick_at: nowIso,
        last_status: 'ok',
        last_error: null,
        tick_interval_ms: 5_000,
        worker_pid: 4321,
      },
    ]);

    vi.spyOn(supabaseService, 'createAdminClient').mockReturnValue(mockClient as never);

    const app = createApp();
    const res = await request(app).get('/api/health/schedulers');

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.schedulers).toHaveLength(3);
    expect(res.body.schedulers.every((s: { status: string }) => s.status === 'ok')).toBe(true);
  });

  it('returns 503 degraded when a scheduler heartbeat is stale (dead worker)', async () => {
    const freshIso = new Date().toISOString();
    const staleIso = new Date(Date.now() - 180_000).toISOString(); // 3 min ago (> 150s threshold)
    const mockClient = createMockHeartbeatClient([
      {
        scheduler_name: 'reminder',
        last_tick_at: staleIso,
        last_status: 'ok',
        last_error: null,
        tick_interval_ms: 60_000,
        worker_pid: 4321,
      },
      {
        scheduler_name: 'memory_extraction',
        last_tick_at: freshIso,
        last_status: 'ok',
        last_error: null,
        tick_interval_ms: 10_000,
        worker_pid: 4321,
      },
      {
        scheduler_name: 'document_processing',
        last_tick_at: freshIso,
        last_status: 'ok',
        last_error: null,
        tick_interval_ms: 5_000,
        worker_pid: 4321,
      },
    ]);

    vi.spyOn(supabaseService, 'createAdminClient').mockReturnValue(mockClient as never);

    const app = createApp();
    const res = await request(app).get('/api/health/schedulers');

    expect(res.status).toBe(503);
    expect(res.body.status).toBe('degraded');
    const reminder = res.body.schedulers.find((s: { name: string }) => s.name === 'reminder');
    expect(reminder.status).toBe('stale');
  });

  it('returns 503 degraded when heartbeats are missing or worker is stopped', async () => {
    const freshIso = new Date().toISOString();
    const mockClient = createMockHeartbeatClient([
      {
        scheduler_name: 'reminder',
        last_tick_at: freshIso,
        last_status: 'stopped',
        last_error: null,
        tick_interval_ms: 60_000,
        worker_pid: 4321,
      },
    ]);

    vi.spyOn(supabaseService, 'createAdminClient').mockReturnValue(mockClient as never);

    const app = createApp();
    const res = await request(app).get('/api/health/schedulers');

    expect(res.status).toBe(503);
    expect(res.body.status).toBe('degraded');
    const reminder = res.body.schedulers.find((s: { name: string }) => s.name === 'reminder');
    const extraction = res.body.schedulers.find((s: { name: string }) => s.name === 'memory_extraction');
    expect(reminder.status).toBe('stopped');
    expect(extraction.status).toBe('missing');
  });

  it('returns 503 without leaking internals when the database query fails', async () => {
    const mockClient = createMockHeartbeatClient([], 'connection refused to internal host');
    vi.spyOn(supabaseService, 'createAdminClient').mockReturnValue(mockClient as never);

    const app = createApp();
    const res = await request(app).get('/api/health/schedulers');

    expect(res.status).toBe(503);
    expect(res.body.status).toBe('degraded');
    expect(JSON.stringify(res.body)).not.toContain('internal host');
  });

  it('records heartbeats safely and computes exponential supervisor backoff', async () => {
    const mockClient = createMockHeartbeatClient([]);
    const ok = await recordHeartbeat(mockClient as never, {
      name: 'reminder',
      intervalMs: 60_000,
      status: 'ok',
      workerPid: 999,
    });
    expect(ok).toBe(true);
    expect(mockClient.upsertMock).toHaveBeenCalledOnce();

    expect(computeStaleThresholdMs(60_000)).toBe(150_000);
    expect(computeStaleThresholdMs(5_000)).toBe(30_000);

    expect(computeNextBackoffMs(0, 1000, 15000)).toBe(1000);
    expect(computeNextBackoffMs(1, 1000, 15000)).toBe(2000);
    expect(computeNextBackoffMs(2, 1000, 15000)).toBe(4000);
    expect(computeNextBackoffMs(10, 1000, 15000)).toBe(15000);

    const health = await getSchedulerHealth(mockClient as never);
    expect(health.status).toBe('degraded');
  });
});
