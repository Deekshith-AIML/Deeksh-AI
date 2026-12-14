-- ============================================================
-- Migration: 0021_memory_pinned_and_extraction_categories.sql
-- Description: Editable Memory Manager + automatic fact extraction.
--
--   1. Adds `pinned boolean NOT NULL DEFAULT false` to memories:
--      pinned memories sort first in manager lists and receive a small
--      boost in hybrid retrieval scoring.
--   2. Adds the auto-extraction categories to the memory_category enum:
--      'preference', 'fact', 'commitment', 'deadline'.
--   3. Index for the manager's default ordering
--      (user_id, pinned DESC, updated_at DESC).
--
-- NOTE: ALTER TYPE ... ADD VALUE cannot run inside a transaction block,
-- so the enum additions intentionally sit OUTSIDE the BEGIN/COMMIT.
-- Idempotent: IF NOT EXISTS / IF NOT EXISTS guards throughout.
-- Requires: 0005. Safe to re-run.
-- ============================================================

ALTER TYPE public.memory_category ADD VALUE IF NOT EXISTS 'preference';
ALTER TYPE public.memory_category ADD VALUE IF NOT EXISTS 'fact';
ALTER TYPE public.memory_category ADD VALUE IF NOT EXISTS 'commitment';
ALTER TYPE public.memory_category ADD VALUE IF NOT EXISTS 'deadline';

BEGIN;

ALTER TABLE public.memories
  ADD COLUMN IF NOT EXISTS pinned boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_memories_user_pinned_updated
  ON public.memories (user_id, pinned DESC, updated_at DESC);

COMMENT ON COLUMN public.memories.pinned IS
  'Pinned memories sort first in the Memory Manager and get a small hybrid-retrieval boost.';

COMMIT;
