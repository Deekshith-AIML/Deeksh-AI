-- ============================================================
-- Migration: 0020_knowledge_base.sql
-- Description: Personal Knowledge Base (notes & text/md files).
--
--   ADDITIVE migration. Creates a lightweight, user-scoped knowledge
--   store separate from the Milestone 5 document pipeline:
--
--     1. `public.knowledge_docs`   — one saved note/file per row.
--     2. `public.knowledge_chunks` — overlapping ~600-char chunks with
--        768-d embeddings (the local Ollama `embeddinggemma` space;
--        keyword fallback covers rows whose embedding is NULL).
--
--   Plus:
--     - RLS ("auth.uid() = user_id") on both tables.
--     - Indexes `(user_id, updated_at DESC)` (list view) and
--       `(doc_id, chunk_index ASC)` (ordered chunk reads).
--     - `match_knowledge_chunks()` cosine-similarity RPC mirroring the
--       document/memory match RPC conventions (STABLE, SECURITY
--       INVOKER, EXECUTE for authenticated + service_role).
--     - `set_updated_at()` trigger on knowledge_docs.
--
--   No existing table, policy, index or function is modified.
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

-- pgvector extension (no-op if 0005/0011/0018 already created it).
CREATE EXTENSION IF NOT EXISTS vector;

-- ------------------------------------------------------------
-- 1. knowledge_docs — one saved note/file per row.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.knowledge_docs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  title       text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 300),
  source_type text NOT NULL DEFAULT 'note'
              CHECK (source_type IN ('note', 'file')),
  content     text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS knowledge_docs_user_updated_idx
  ON public.knowledge_docs (user_id, updated_at DESC);

ALTER TABLE public.knowledge_docs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS knowledge_docs_select_own ON public.knowledge_docs;
CREATE POLICY knowledge_docs_select_own ON public.knowledge_docs
  FOR SELECT USING (auth.uid() = user_id);

DROP POLICY IF EXISTS knowledge_docs_insert_own ON public.knowledge_docs;
CREATE POLICY knowledge_docs_insert_own ON public.knowledge_docs
  FOR INSERT WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS knowledge_docs_update_own ON public.knowledge_docs;
CREATE POLICY knowledge_docs_update_own ON public.knowledge_docs
  FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS knowledge_docs_delete_own ON public.knowledge_docs;
CREATE POLICY knowledge_docs_delete_own ON public.knowledge_docs
  FOR DELETE USING (auth.uid() = user_id);

DROP TRIGGER IF EXISTS knowledge_docs_set_updated_at ON public.knowledge_docs;
CREATE TRIGGER knowledge_docs_set_updated_at
  BEFORE UPDATE ON public.knowledge_docs
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ------------------------------------------------------------
-- 2. knowledge_chunks — overlapping chunks w/ 768-d embeddings.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.knowledge_chunks (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  doc_id      uuid NOT NULL REFERENCES public.knowledge_docs(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL,
  chunk_index int NOT NULL CHECK (chunk_index >= 0),
  content     text NOT NULL,
  embedding   vector(768),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (doc_id, chunk_index)
);

CREATE INDEX IF NOT EXISTS knowledge_chunks_doc_index_idx
  ON public.knowledge_chunks (doc_id, chunk_index ASC);

ALTER TABLE public.knowledge_chunks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS knowledge_chunks_select_own ON public.knowledge_chunks;
CREATE POLICY knowledge_chunks_select_own ON public.knowledge_chunks
  FOR SELECT USING (auth.uid() = user_id);

DROP POLICY IF EXISTS knowledge_chunks_insert_own ON public.knowledge_chunks;
CREATE POLICY knowledge_chunks_insert_own ON public.knowledge_chunks
  FOR INSERT WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS knowledge_chunks_update_own ON public.knowledge_chunks;
CREATE POLICY knowledge_chunks_update_own ON public.knowledge_chunks
  FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS knowledge_chunks_delete_own ON public.knowledge_chunks;
CREATE POLICY knowledge_chunks_delete_own ON public.knowledge_chunks
  FOR DELETE USING (auth.uid() = user_id);

-- ------------------------------------------------------------
-- 3. match_knowledge_chunks — cosine similarity over 768-d vectors.
--    Mirrors match_document_chunks_768 (0018) minus doc scoping.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.match_knowledge_chunks(
  query_embedding vector(768),
  p_user_id uuid,
  match_threshold double precision,
  match_count integer
)
RETURNS TABLE (
  id uuid,
  doc_id uuid,
  title text,
  content text,
  chunk_index integer,
  similarity double precision
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT
    c.id,
    c.doc_id,
    d.title,
    c.content,
    c.chunk_index,
    1 - (c.embedding <=> query_embedding) AS similarity
  FROM public.knowledge_chunks c
  JOIN public.knowledge_docs d ON d.id = c.doc_id
  WHERE c.user_id = p_user_id
    AND c.embedding IS NOT NULL
    AND 1 - (c.embedding <=> query_embedding) >= match_threshold
  ORDER BY similarity DESC
  LIMIT match_count;
$$;

REVOKE ALL ON FUNCTION public.match_knowledge_chunks(vector, uuid, double precision, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.match_knowledge_chunks(vector, uuid, double precision, integer)
  TO authenticated, service_role;
