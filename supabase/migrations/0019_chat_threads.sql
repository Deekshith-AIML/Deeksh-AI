-- ============================================================
-- Migration: 0019_chat_threads.sql
-- Description: Persistent conversation context (threaded chat).
--
--   ADDITIVE migration. Creates the durable conversation store:
--
--     1. `public.chat_threads`  — one row per conversation thread,
--        carrying a rolling summary of older turns plus a watermark
--        (`summarized_through_id`) marking how far summarization got.
--     2. `public.chat_messages` — every user/assistant turn in a thread,
--        including fast-path slash-command turns, with the turn's
--        `client_actions` and document `sources` preserved as JSONB so
--        a page reload can rehydrate the exact conversation (media
--        players, email draft cards, citations).
--
--   Plus:
--     - RLS ("auth.uid() = user_id") on both tables: a user can only
--       ever see and mutate their own threads/messages.
--     - Composite indexes `(user_id, updated_at DESC)` (find the
--       active thread) and `(thread_id, created_at ASC)` (rebuild a
--       thread's transcript in order).
--     - `set_updated_at()` trigger on chat_threads (helper from 0003).
--
--   No existing table, policy, index or function is modified. The
--   legacy `public.messages` table remains the provenance backing
--   store for memory extraction; chat_threads/chat_messages are the
--   conversation-context store read by the chat pipeline.
-- ============================================================

-- ------------------------------------------------------------
-- 0. updated_at helper (no-op if 0003 already created it).
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- ------------------------------------------------------------
-- 1. chat_threads — one conversation per row.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.chat_threads (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id                 uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  title                   text,
  rolling_summary         text,
  summarized_through_id   uuid,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS chat_threads_user_updated_idx
  ON public.chat_threads (user_id, updated_at DESC);

ALTER TABLE public.chat_threads ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS chat_threads_select_own ON public.chat_threads;
CREATE POLICY chat_threads_select_own ON public.chat_threads
  FOR SELECT USING (auth.uid() = user_id);

DROP POLICY IF EXISTS chat_threads_insert_own ON public.chat_threads;
CREATE POLICY chat_threads_insert_own ON public.chat_threads
  FOR INSERT WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS chat_threads_update_own ON public.chat_threads;
CREATE POLICY chat_threads_update_own ON public.chat_threads
  FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS chat_threads_delete_own ON public.chat_threads;
CREATE POLICY chat_threads_delete_own ON public.chat_threads
  FOR DELETE USING (auth.uid() = user_id);

DROP TRIGGER IF EXISTS chat_threads_set_updated_at ON public.chat_threads;
CREATE TRIGGER chat_threads_set_updated_at
  BEFORE UPDATE ON public.chat_threads
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ------------------------------------------------------------
-- 2. chat_messages — every turn of every thread.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.chat_messages (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id       uuid NOT NULL REFERENCES public.chat_threads(id) ON DELETE CASCADE,
  user_id         uuid NOT NULL,
  role            text NOT NULL CHECK (role IN ('user', 'assistant')),
  content         text NOT NULL,
  client_actions  jsonb,
  sources         jsonb,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS chat_messages_thread_created_idx
  ON public.chat_messages (thread_id, created_at ASC);

ALTER TABLE public.chat_messages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS chat_messages_select_own ON public.chat_messages;
CREATE POLICY chat_messages_select_own ON public.chat_messages
  FOR SELECT USING (auth.uid() = user_id);

DROP POLICY IF EXISTS chat_messages_insert_own ON public.chat_messages;
CREATE POLICY chat_messages_insert_own ON public.chat_messages
  FOR INSERT WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS chat_messages_update_own ON public.chat_messages;
CREATE POLICY chat_messages_update_own ON public.chat_messages
  FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS chat_messages_delete_own ON public.chat_messages;
CREATE POLICY chat_messages_delete_own ON public.chat_messages
  FOR DELETE USING (auth.uid() = user_id);
