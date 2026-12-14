-- ============================================================
-- Migration: 0022_tasks_updated_at.sql
-- Description: Add updated_at to tasks (missing since 0001).
--
-- Today's Brief computes completedToday from updated_at, but the tasks
-- table never had the column — live rows returned no updated_at, so the
-- stat was permanently 0. Adds the column (backfilled from created_at),
-- a now() default for inserts, and the standard set_updated_at trigger
-- (helper from 0003) so completions/edits stamp their real update time.
-- Idempotent. Requires: 0001, 0003. Safe to re-run.
-- ============================================================

BEGIN;

ALTER TABLE public.tasks
  ADD COLUMN IF NOT EXISTS updated_at timestamptz;

UPDATE public.tasks SET updated_at = created_at WHERE updated_at IS NULL;

ALTER TABLE public.tasks
  ALTER COLUMN updated_at SET DEFAULT now(),
  ALTER COLUMN updated_at SET NOT NULL;

DROP TRIGGER IF EXISTS trg_tasks_set_updated_at ON public.tasks;
CREATE TRIGGER trg_tasks_set_updated_at
  BEFORE UPDATE ON public.tasks
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

COMMENT ON COLUMN public.tasks.updated_at IS
  'Last modification time (set_updated_at trigger). Drives Today''s Brief completedToday.';

COMMIT;
