-- 0017_scheduler_heartbeats.sql
-- Tracks liveness heartbeats from the background worker process so
-- GET /api/health/schedulers can detect a dead or stalled worker.

CREATE TABLE IF NOT EXISTS public.scheduler_heartbeats (
  scheduler_name   text PRIMARY KEY,
  last_tick_at     timestamptz NOT NULL DEFAULT now(),
  last_status      text NOT NULL DEFAULT 'ok',
  last_error       text,
  tick_interval_ms integer NOT NULL,
  worker_pid       integer,
  metadata         jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at       timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.scheduler_heartbeats ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.scheduler_heartbeats TO service_role;
