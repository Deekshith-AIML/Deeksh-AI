-- ============================================================
-- Migration: 0018_embedding_dimension_support.sql
-- Description: Non-destructive 768-dimension support alongside the
--   existing 1536-dimension vector columns.
--
--   Local development embeds with Ollama `embeddinggemma` (native 768
--   dims) while production embeds with Gemini `gemini-embedding-2`
--   (1536 dims). These are DIFFERENT vector spaces and can never share
--   a column or an index. This migration adds a second, parallel vector
--   space so both can coexist without mixing:
--
--     1. `embedding_768 vector(768)` added to `public.memories` and
--        `public.document_chunks` (existing `embedding vector(1536)`
--        columns are left completely untouched).
--     2. The two `embedding_dimensions = 1536` CHECK constraints are
--        relaxed to `IN (1536, 768)` so honest per-row dimension
--        metadata can be stored. Existing rows (all 1536) stay valid.
--     3. New `NOT VALID` CHECKs guarantee a row can populate AT MOST ONE
--        of `embedding` / `embedding_768` (a row never carries vectors
--        from two different spaces).
--     4. HNSW cosine indexes on the new 768 columns, mirroring the
--        existing 1536 indexes (HNSW was chosen over IVFFlat after live
--        evaluation documented in 0005; IVFFlat has low recall on small
--        tables, so the same choice is made here).
--     5. Dimension-scoped retrieval RPCs `match_memories_768` and
--        `match_document_chunks_768` with IDENTICAL RLS / `p_user_id`
--        isolation semantics, status filters and grants as their 1536
--        counterparts.
--
--   NON-DESTRUCTIVE + IDEMPOTENT:
--     - No existing column, index, RPC, policy or row is dropped or
--       modified beyond relaxing the two dimension CHECKs (which only
--       widens what is accepted; it never rejects an existing row).
--     - Zero rows are lost: existing 1536 rows keep their `embedding`
--       value and their `embedding_768` stays NULL.
--     - Every statement is re-runnable (IF NOT EXISTS / DROP IF EXISTS
--       / conditional DO blocks).
--
--   Requires: pgvector (enabled by 0005) and roles `authenticated` /
--   `service_role` (created by Supabase).
-- ============================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS vector;

-- ------------------------------------------------------------
-- 1. New 768-dimension columns (additive; NULL on every existing row).
-- ------------------------------------------------------------
ALTER TABLE public.memories
  ADD COLUMN IF NOT EXISTS embedding_768 vector(768);

ALTER TABLE public.document_chunks
  ADD COLUMN IF NOT EXISTS embedding_768 vector(768);

COMMENT ON COLUMN public.memories.embedding_768 IS
  '768-dimension embedding for the isolated Ollama/embeddinggemma space. Mutually exclusive with `embedding` (1536): a row stores vectors from exactly one space. NULL for rows embedded in the 1536 space.';
COMMENT ON COLUMN public.document_chunks.embedding_768 IS
  '768-dimension embedding for the isolated Ollama/embeddinggemma space. Mutually exclusive with `embedding` (1536): a row stores vectors from exactly one space. NULL for rows embedded in the 1536 space.';

-- ------------------------------------------------------------
-- 2. Relax the `embedding_dimensions = 1536` CHECKs to IN (1536, 768).
--
--    memories: named constraint `memory_embedding_dim` (from 0005).
--    document_chunks: inline UNNAMED constraint (from 0011) - located
--    through pg_constraint by its definition so it can be replaced with
--    a named, idempotent constraint.
--
--    Widening a CHECK can never reject an existing row (all existing
--    rows satisfy embedding_dimensions = 1536, which is in the new set).
-- ------------------------------------------------------------
ALTER TABLE public.memories
  DROP CONSTRAINT IF EXISTS memory_embedding_dim;

ALTER TABLE public.memories
  ADD CONSTRAINT memory_embedding_dim
  CHECK (embedding_dimensions IN (1536, 768));

-- Replace the inline unnamed `CHECK (embedding_dimensions = 1536)` on
-- document_chunks. Matched by definition (not by name) so the original
-- auto-generated name does not matter. The LIKE pattern matches ONLY the
-- original `= 1536` form: after this migration the constraint is stored
-- as `= ANY (ARRAY[1536, 768])`, which the pattern does not match, so a
-- second run finds nothing to drop here (idempotent).
DO $$
DECLARE
  con RECORD;
BEGIN
  FOR con IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
      AND t.relname = 'document_chunks'
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) LIKE '%embedding_dimensions = 1536%'
  LOOP
    EXECUTE format('ALTER TABLE public.document_chunks DROP CONSTRAINT %I', con.conname);
  END LOOP;
END $$;

ALTER TABLE public.document_chunks
  DROP CONSTRAINT IF EXISTS document_chunks_embedding_dimensions_check;

ALTER TABLE public.document_chunks
  ADD CONSTRAINT document_chunks_embedding_dimensions_check
  CHECK (embedding_dimensions IN (1536, 768));

-- ------------------------------------------------------------
-- 3. At most ONE embedding column per row (NOT VALID).
--
--    `embedding IS NULL OR embedding_768 IS NULL` is true whenever at
--    least one of the two columns is NULL, i.e. it rejects only the
--    both-set case. Existing rows have `embedding_768` NULL, so every
--    one of them satisfies it. NOT VALID skips the upfront scan of an
--    already-consistent table while still enforcing the rule on every
--    future insert/update.
-- ------------------------------------------------------------
ALTER TABLE public.memories
  DROP CONSTRAINT IF EXISTS memories_one_embedding_column;
ALTER TABLE public.memories
  ADD CONSTRAINT memories_one_embedding_column
  CHECK (embedding IS NULL OR embedding_768 IS NULL)
  NOT VALID;

ALTER TABLE public.document_chunks
  DROP CONSTRAINT IF EXISTS document_chunks_one_embedding_column;
ALTER TABLE public.document_chunks
  ADD CONSTRAINT document_chunks_one_embedding_column
  CHECK (embedding IS NULL OR embedding_768 IS NULL)
  NOT VALID;

-- ------------------------------------------------------------
-- 4. HNSW cosine indexes on the 768 columns.
--    Mirrors idx_memories_embedding_cosine / idx_chunks_embedding_cosine
--    (0005 / 0011). Non-partial, same rationale as 0005: pgvector
--    indexes do not support partial predicates; ownership / status /
--    sensitivity filters are applied inside the match_* RPCs.
--    pgvector skips NULL entries, so the mixed 1536/768 table indexes
--    only the rows that actually carry a 768 vector.
-- ------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_memories_embedding_768_cosine
  ON public.memories USING hnsw (embedding_768 vector_cosine_ops);

CREATE INDEX IF NOT EXISTS idx_chunks_embedding_768_cosine
  ON public.document_chunks USING hnsw (embedding_768 vector_cosine_ops);

COMMENT ON INDEX public.idx_memories_embedding_768_cosine IS
  'HNSW cosine index for the 768-dim (Ollama embeddinggemma) memory space; parallel to idx_memories_embedding_cosine (1536).';
COMMENT ON INDEX public.idx_chunks_embedding_768_cosine IS
  'HNSW cosine index for the 768-dim (Ollama embeddinggemma) chunk space; parallel to idx_chunks_embedding_cosine (1536).';

-- ------------------------------------------------------------
-- 5. match_memories_768 - dimension-scoped retrieval RPC.
--
--    Byte-for-byte the same body as the hybrid `match_memories` from
--    0009, except the vector column / argument are the 768 space:
--      - SECURITY INVOKER, so RLS (`auth.uid() = user_id`) still applies
--        to the caller, and `m.user_id = p_user_id` is belt-and-braces.
--      - identical status / superseded / expiry / sensitivity filters.
--      - identical hybrid (vector + optional lexical) ranking.
--      - identical bounded LIMIT (1..50).
--      - identical least-privilege grants: authenticated + service_role,
--        never PUBLIC.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.match_memories_768(
  query_embedding vector(768),
  p_user_id uuid,
  match_threshold float DEFAULT 0.65,
  match_count int DEFAULT 8,
  p_category text DEFAULT NULL,
  p_query_text text DEFAULT NULL
)
RETURNS TABLE (
  memory_id uuid,
  user_id uuid,
  content text,
  category text,
  similarity float,
  created_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  WITH filtered AS (
    SELECT
      m.id,
      m.user_id,
      m.content,
      m.category,
      m.created_at,
      m.embedding_768,
      1 - (m.embedding_768 <=> query_embedding) AS cosine
    FROM public.memories m
    WHERE m.user_id = p_user_id
      AND m.status = 'active'
      AND m.superseded_by IS NULL
      AND (m.expired_at IS NULL OR m.expired_at > now())
      AND m.sensitivity <> 'credential'
      AND m.embedding_768 IS NOT NULL
      AND (p_category IS NULL OR m.category::text = p_category)
  ),
  vector_hits AS (
    SELECT f.*, false AS lexical
    FROM filtered f
    WHERE f.cosine >= match_threshold
    ORDER BY f.embedding_768 <=> query_embedding
    LIMIT LEAST(GREATEST(match_count, 1), 50)
  ),
  lexical_hits AS (
    SELECT f.*, true AS lexical
    FROM filtered f
    WHERE p_query_text IS NOT NULL
      AND btrim(p_query_text) <> ''
      AND to_tsvector('english', f.content)
          @@ plainto_tsquery('english', p_query_text)
    ORDER BY f.cosine DESC
    LIMIT LEAST(GREATEST(match_count, 1), 50)
  ),
  combined AS (
    SELECT id, user_id, content, category, created_at, cosine, lexical FROM vector_hits
    UNION ALL
    SELECT id, user_id, content, category, created_at, cosine, lexical FROM lexical_hits
  ),
  dedup AS (
    SELECT
      id,
      user_id,
      content,
      category,
      created_at,
      max(cosine) AS cosine,
      bool_or(lexical) AS lexical
    FROM combined
    GROUP BY id, user_id, content, category, created_at
  )
  SELECT
    d.id AS memory_id,
    d.user_id,
    d.content,
    d.category::text AS category,
    d.cosine::float AS similarity,
    d.created_at
  FROM dedup d
  ORDER BY d.lexical DESC, d.cosine DESC
  LIMIT LEAST(GREATEST(match_count, 1), 50);
$$;

COMMENT ON FUNCTION public.match_memories_768(vector, uuid, float, int, text, text) IS
  '768-dimension twin of match_memories(): identical hybrid, owner-scoped (SECURITY INVOKER + p_user_id) retrieval over the embedding_768 column. Used only when the active embedding space is 768-dim.';

REVOKE ALL ON FUNCTION public.match_memories_768(vector, uuid, float, int, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.match_memories_768(vector, uuid, float, int, text, text)
  TO authenticated, service_role;

-- ------------------------------------------------------------
-- 6. match_document_chunks_768 - dimension-scoped retrieval RPC.
--
--    Byte-for-byte the same body as `match_document_chunks` from 0011,
--    except the vector column / argument are the 768 space. Same
--    SECURITY INVOKER + dual user_id ownership proof, same ready-only
--    filter, same optional document scoping, same limits and grants.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.match_document_chunks_768(
  query_embedding vector(768),
  p_user_id uuid,
  match_threshold float DEFAULT 0.50,
  match_count int DEFAULT 8,
  p_document_ids uuid[] DEFAULT NULL
)
RETURNS TABLE (
  chunk_id uuid,
  document_id uuid,
  user_id uuid,
  content text,
  similarity float,
  chunk_index int,
  page_start int,
  page_end int,
  heading text,
  section_path text,
  char_start int,
  char_end int,
  original_filename text
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT
    c.id            AS chunk_id,
    c.document_id   AS document_id,
    c.user_id       AS user_id,
    c.content       AS content,
    1 - (c.embedding_768 <=> query_embedding) AS similarity,
    c.chunk_index   AS chunk_index,
    c.page_start    AS page_start,
    c.page_end      AS page_end,
    c.heading       AS heading,
    c.section_path  AS section_path,
    c.char_start    AS char_start,
    c.char_end      AS char_end,
    d.original_filename AS original_filename
  FROM public.document_chunks c
  JOIN public.documents d ON d.id = c.document_id
  WHERE c.user_id = p_user_id
    AND d.user_id = p_user_id
    AND d.status = 'ready'
    AND c.embedding_768 IS NOT NULL
    AND (p_document_ids IS NULL OR c.document_id = ANY (p_document_ids))
    AND (1 - (c.embedding_768 <=> query_embedding)) >= match_threshold
  ORDER BY c.embedding_768 <=> query_embedding
  LIMIT LEAST(GREATEST(match_count, 1), 50);
$$;

COMMENT ON FUNCTION public.match_document_chunks_768(vector, uuid, float, int, uuid[]) IS
  '768-dimension twin of match_document_chunks(): identical ready-only, owner-scoped (SECURITY INVOKER + dual user_id) retrieval over the embedding_768 column. Used only when the active embedding space is 768-dim.';

REVOKE ALL ON FUNCTION public.match_document_chunks_768(vector, uuid, float, int, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.match_document_chunks_768(vector, uuid, float, int, uuid[])
  TO authenticated, service_role;

COMMIT;

-- Ask PostgREST to reload its schema cache so the two new RPCs and the
-- new columns are immediately callable over the API.
NOTIFY pgrst, 'reload schema';

-- ============================================================
-- End of 0018_embedding_dimension_support.sql
-- ============================================================
