import type { SupabaseClient } from '@supabase/supabase-js';

export interface SchedulerSpec {
  name: string;
  intervalMs: number;
}

export const EXPECTED_SCHEDULERS: readonly SchedulerSpec[] = [
  { name: 'reminder', intervalMs: 60_000 },
  { name: 'memory_extraction', intervalMs: 10_000 },
  { name: 'document_processing', intervalMs: 5_000 },
] as const;

export interface HeartbeatWriteInput {
  name: string;
  intervalMs: number;
  status?: 'ok' | 'error' | 'stopped';
  error?: string | null;
  workerPid?: number;
  metadata?: Record<string, unknown>;
  now?: Date;
}

export interface SchedulerHealthEntry {
  name: string;
  status: 'ok' | 'stale' | 'stopped' | 'missing';
  last_tick_at: string | null;
  age_ms: number | null;
  stale_after_ms: number;
  tick_interval_ms: number;
  worker_pid: number | null;
  last_error: string | null;
}

export interface SchedulerHealthReport {
  status: 'ok' | 'degraded';
  checked_at: string;
  schedulers: SchedulerHealthEntry[];
}

export function computeStaleThresholdMs(intervalMs: number): number {
  return Math.max(Math.round(intervalMs * 2.5), 30_000);
}

/**
 * Best-effort upsert of a scheduler heartbeat row.
 * Never throws so a transient DB hiccup cannot crash a background worker loop.
 */
export async function recordHeartbeat(
  client: SupabaseClient,
  input: HeartbeatWriteInput,
): Promise<boolean> {
  const nowIso = (input.now ?? new Date()).toISOString();
  try {
    const { error } = await client.from('scheduler_heartbeats').upsert(
      {
        scheduler_name: input.name,
        last_tick_at: nowIso,
        last_status: input.status ?? 'ok',
        last_error: input.error ?? null,
        tick_interval_ms: input.intervalMs,
        worker_pid: input.workerPid ?? process.pid,
        metadata: input.metadata ?? {},
        updated_at: nowIso,
      },
      { onConflict: 'scheduler_name' },
    );
    if (error) {
      console.warn(`[heartbeat] failed to record ${input.name}:`, error.message);
      return false;
    }
    return true;
  } catch (err) {
    console.warn(
      `[heartbeat] unexpected error recording ${input.name}:`,
      err instanceof Error ? err.message : err,
    );
    return false;
  }
}

/**
 * Evaluate liveness of all expected background schedulers.
 */
export async function getSchedulerHealth(
  client: SupabaseClient,
  now: Date = new Date(),
  expected: readonly SchedulerSpec[] = EXPECTED_SCHEDULERS,
): Promise<SchedulerHealthReport> {
  const { data, error } = await client
    .from('scheduler_heartbeats')
    .select('scheduler_name, last_tick_at, last_status, last_error, tick_interval_ms, worker_pid');

  if (error) {
    throw new Error(`Failed to query scheduler heartbeats: ${error.message}`);
  }

  const byName = new Map<
    string,
    {
      scheduler_name: string;
      last_tick_at: string;
      last_status: string;
      last_error: string | null;
      tick_interval_ms: number;
      worker_pid: number | null;
    }
  >();

  for (const row of data ?? []) {
    byName.set(String(row.scheduler_name), row);
  }

  const nowMs = now.getTime();
  const entries: SchedulerHealthEntry[] = expected.map((spec) => {
    const row = byName.get(spec.name);
    const intervalMs = row?.tick_interval_ms ?? spec.intervalMs;
    const staleAfterMs = computeStaleThresholdMs(intervalMs);

    if (!row) {
      return {
        name: spec.name,
        status: 'missing',
        last_tick_at: null,
        age_ms: null,
        stale_after_ms: staleAfterMs,
        tick_interval_ms: intervalMs,
        worker_pid: null,
        last_error: null,
      };
    }

    const lastTickMs = Date.parse(row.last_tick_at);
    const ageMs = Number.isNaN(lastTickMs) ? null : Math.max(0, nowMs - lastTickMs);

    let status: SchedulerHealthEntry['status'] = 'ok';
    if (row.last_status === 'stopped') {
      status = 'stopped';
    } else if (ageMs === null || ageMs > staleAfterMs) {
      status = 'stale';
    }

    return {
      name: spec.name,
      status,
      last_tick_at: row.last_tick_at,
      age_ms: ageMs,
      stale_after_ms: staleAfterMs,
      tick_interval_ms: intervalMs,
      worker_pid: row.worker_pid ?? null,
      last_error: row.last_error ?? null,
    };
  });

  const allOk = entries.every((e) => e.status === 'ok');
  return {
    status: allOk ? 'ok' : 'degraded',
    checked_at: now.toISOString(),
    schedulers: entries,
  };
}
