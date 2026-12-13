-- ============================================================
-- verify_migrations_0001_0018.sql
-- ------------------------------------------------------------
-- Read-only, idempotent verification that the schema produced by
-- migrations 0001 through 0018 exists exactly as declared:
--
--   * extensions, tables, enum types
--   * vector columns (1536-d and 768-d spaces)
--   * all indexes, incl. the 4 HNSW cosine indexes and the GIN FTS
--   * all functions/RPCs (identity args), incl. proof that the two
--     superseded match_memories overloads were dropped
--   * named + inline CHECK constraints (incl. NOT VALID one-column)
--   * RLS enabled on every public table + all 55 policies
--   * function EXECUTE grants (match_* vs worker-only RPCs)
--   * triggers; storage assertions run only if a storage schema exists
--
-- SAFETY
--   * The whole file runs inside `BEGIN READ ONLY; ... ROLLBACK;`
--     so PostgreSQL itself rejects any accidental write.
--   * No temp objects, no DDL, no DML: purely catalog SELECTs.
--   * Idempotent: running it twice produces identical results.
--
-- FAILURE BEHAVIOUR
--   * Every failed assertion is collected and raised as one explicit
--     `EXCEPTION` listing all failures; with ON_ERROR_STOP the psql
--     process exits non-zero (exit code 3).
--
-- RUN (from the repo root, shell-agnostic):
--   docker cp supabase/local-dev/verify_migrations_0001_0018.sql m61-pg:/tmp/verify_migrations.sql
--   docker exec m61-pg psql -U postgres -d task_assistant -v ON_ERROR_STOP=1 -f /tmp/verify_migrations.sql
--
-- RUN (npm, from server/):
--   npm run verify:migrations
-- ============================================================
\set ON_ERROR_STOP on

\echo '=== verify_migrations_0001_0018: starting (read-only transaction) ==='

BEGIN READ ONLY;

DO $$
DECLARE
  v_failures text[] := ARRAY[]::text[];
  v_checks   integer := 0;
  v_before   integer;
  v_sec      integer;
  v_n        integer;
  v_actual   text;
  rec        record;

  -- ----------------------------------------------------------
  -- Expected schema objects (union of migrations 0001..0018)
  -- ----------------------------------------------------------

  -- 17 public tables
  -- (name)
  c_tables CONSTANT text[] := ARRAY[
    'users', 'tasks', 'messages', 'reminders', 'integration_grants',
    'memories', 'memory_settings', 'memory_extraction_jobs',
    'memory_dedupe_audit', 'documents', 'document_chunks',
    'document_processing_jobs', 'agent_runs', 'agent_run_steps',
    'agent_approvals', 'agent_audit_events', 'scheduler_heartbeats'
  ];

  -- 5 enum types (0001, 0003, 0005)
  c_enums CONSTANT text[] := ARRAY[
    'task_status', 'task_priority', 'message_role',
    'reminder_status', 'memory_category'
  ];

  -- (table, column, exact type) vector columns (0005, 0011, 0018)
  -- stored as 'table|column|type' triples
  c_vectors CONSTANT text[] := ARRAY[
    'memories|embedding|vector(1536)',
    'memories|embedding_768|vector(768)',
    'document_chunks|embedding|vector(1536)',
    'document_chunks|embedding_768|vector(768)'
  ];

  -- (index, access method, definition fragment) non-btree indexes
  -- stored as 'index|am|fragment'
  c_special_indexes CONSTANT text[] := ARRAY[
    'idx_memories_embedding_cosine|hnsw|(embedding vector_cosine_ops)',
    'idx_memories_embedding_768_cosine|hnsw|(embedding_768 vector_cosine_ops)',
    'idx_chunks_embedding_cosine|hnsw|(embedding vector_cosine_ops)',
    'idx_chunks_embedding_768_cosine|hnsw|(embedding_768 vector_cosine_ops)',
    'idx_memories_content_fts|gin|to_tsvector'
  ];

  -- (index, table, unique?) btree / unique indexes (0001..0017)
  -- stored as 'index|table|t' (t = must be unique)
  c_btree_indexes CONSTANT text[] := ARRAY[
    'tasks_user_id_created_at_idx|tasks|f',
    'messages_user_id_created_at_idx|messages|f',
    'reminders_due_claim_idx|reminders|f',
    'reminders_stale_claim_idx|reminders|f',
    'reminders_user_idx|reminders|f',
    'reminders_task_idx|reminders|f',
    'reminders_idempotency_uidx|reminders|t',
    'memories_user_content_unique_idx|memories|t',
    'idx_memories_user_category_active|memories|f',
    'idx_memories_source_message|memories|f',
    'idx_memories_conflict_with|memories|f',
    'idx_extraction_jobs_claim|memory_extraction_jobs|f',
    'idx_extraction_jobs_user_pending|memory_extraction_jobs|f',
    'idx_documents_user_created|documents|f',
    'idx_documents_user_status|documents|f',
    'idx_documents_user_hash|documents|f',
    'idx_documents_deleting|documents|f',
    'documents_user_hash_unique|documents|t',
    'idx_chunks_document|document_chunks|f',
    'idx_chunks_user_document|document_chunks|f',
    'document_chunks_unique_index|document_chunks|t',
    'idx_doc_jobs_claim|document_processing_jobs|f',
    'idx_doc_jobs_user|document_processing_jobs|f',
    'doc_jobs_one_active|document_processing_jobs|t',
    'idx_agent_runs_user_created|agent_runs|f',
    'idx_agent_runs_user_status|agent_runs|f',
    'idx_agent_runs_claimed|agent_runs|f',
    'agent_runs_user_idempotency_unique|agent_runs|t',
    'idx_agent_run_steps_run|agent_run_steps|f',
    'idx_agent_run_steps_user_status|agent_run_steps|f',
    'idx_agent_run_steps_claimed_at|agent_run_steps|f',
    'idx_agent_run_steps_retry_due|agent_run_steps|f',
    'agent_run_steps_run_step_key_unique|agent_run_steps|t',
    'idx_agent_approvals_user_status|agent_approvals|f',
    'idx_agent_approvals_run|agent_approvals|f',
    'agent_approvals_step_pending_unique|agent_approvals|t',
    'idx_agent_audit_events_user|agent_audit_events|f',
    'idx_agent_audit_events_run|agent_audit_events|f'
  ];

  -- (function, identity args) final function signatures
  -- stored as 'name|identity args'
  c_functions CONSTANT text[] := ARRAY[
    'handle_new_user|()',
    'set_updated_at|()',
    'handle_auth_user_updated|()',
    'claim_due_reminders|(integer)',
    'recover_stale_reminders|(integer)',
    'claim_memory_extraction_jobs|(integer)',
    'recover_stale_extraction_jobs|(integer)',
    'match_memories|(vector, uuid, double precision, integer, text, text)',
    'match_document_chunks|(vector, uuid, double precision, integer, uuid[])',
    'claim_document_processing_jobs|(integer)',
    'recover_stale_document_jobs|(integer)',
    'enforce_agent_step_owner|()',
    'enforce_agent_approval_owner|()',
    'recover_stale_agent_runs|(integer)',
    'atomic_step_claim|(uuid, integer)',
    'match_memories_768|(vector, uuid, double precision, integer, text, text)',
    'match_document_chunks_768|(vector, uuid, double precision, integer, uuid[])'
  ];

  -- dimension-scoped RPC semantics (0005/0009/0011/0018)
  c_match_rpcs CONSTANT text[] := ARRAY[
    'match_memories|(vector, uuid, double precision, integer, text, text)',
    'match_memories_768|(vector, uuid, double precision, integer, text, text)',
    'match_document_chunks|(vector, uuid, double precision, integer, uuid[])',
    'match_document_chunks_768|(vector, uuid, double precision, integer, uuid[])'
  ];

  -- worker-only RPCs: EXECUTE must NOT reach anon/authenticated
  -- (they must be service_role-only after REVOKE FROM PUBLIC)
  c_worker_rpcs CONSTANT text[] := ARRAY[
    'claim_due_reminders|(integer)',
    'recover_stale_reminders|(integer)',
    'claim_memory_extraction_jobs|(integer)',
    'recover_stale_extraction_jobs|(integer)',
    'claim_document_processing_jobs|(integer)',
    'recover_stale_document_jobs|(integer)',
    'recover_stale_agent_runs|(integer)',
    'atomic_step_claim|(uuid, integer)'
  ];

  -- (table, constraint, definition fragment, must be NOT VALID)
  -- stored as 'table|constraint|fragment|t/f'
  c_named_checks CONSTANT text[] := ARRAY[
    'users|users_provider_check|provider|f',
    'memories|memory_embedding_dim|embedding_dimensions|f',
    'memories|memories_one_embedding_column|embedding IS NULL) OR (embedding_768 IS NULL|t',
    'document_chunks|document_chunks_embedding_dimensions_check|embedding_dimensions|f',
    'document_chunks|document_chunks_one_embedding_column|embedding IS NULL) OR (embedding_768 IS NULL|t',
    'documents|documents_filename_len|original_filename|f',
    'documents|documents_storage_path_owned|storage_path ~~|f',
    'documents|documents_storage_filename_safe|storage_filename|f',
    'document_chunks|document_chunks_page_order|page_end >= page_start|f',
    'document_chunks|document_chunks_char_order|char_end >= char_start|f'
  ];

  -- (table, definition fragment) inline/unnamed CHECK constraints
  -- stored as 'table|fragment' (matched as an exact substring of
  -- pg_get_constraintdef, so auto-generated names do not matter)
  c_inline_checks CONSTANT text[] := ARRAY[
    -- 0003 reminders
    'reminders|length(btrim(title)) > 0',
    'reminders|attempts >= 0',
    'reminders|max_attempts >= 1',
    -- 0004 integration_grants
    'integration_grants|google',
    'integration_grants|<@',
    -- 0005 memories / memory_settings / memory_extraction_jobs
    'memories|confidence = ANY',
    'memories|status = ANY',
    'memories|sensitivity = ANY',
    'memory_settings|similarity_threshold',
    'memory_settings|max_memory_context_chars',
    'memory_extraction_jobs|status = ANY',
    'memory_extraction_jobs|attempts >= 0',
    -- 0011 documents / document_chunks / document_processing_jobs
    'documents|extension = ANY',
    'documents|mime_type = ANY',
    'documents|file_size > 0',
    'documents|length(content_hash)',
    'documents|status = ANY',
    'documents|chunk_count >= 0',
    'documents|deletion_attempts >= 0',
    'document_chunks|chunk_index >= 0',
    'document_chunks|length(btrim(content))',
    'document_chunks|page_start IS NULL) OR (page_start >= 1',
    'document_chunks|page_end IS NULL) OR (page_end >= 1',
    'document_chunks|paragraph_start IS NULL) OR (paragraph_start >= 0',
    'document_chunks|paragraph_end IS NULL) OR (paragraph_end >= 0',
    'document_chunks|char_start IS NULL) OR (char_start >= 0',
    'document_chunks|char_end IS NULL) OR (char_end >= 0',
    'document_chunks|token_estimate IS NULL) OR (token_estimate >= 0',
    'document_processing_jobs|status = ANY',
    'document_processing_jobs|attempts >= 0',
    'document_processing_jobs|max_attempts >= 1',
    -- 0013 agent workflow tables
    'agent_runs|length(btrim(objective))',
    'agent_runs|status = ANY',
    'agent_runs|length(final_response) <= 20000',
    'agent_runs|length(error_message) <= 1000',
    'agent_run_steps|length(step_key) <= 64',
    'agent_run_steps|agent_name = ANY',
    'agent_run_steps|length(operation) <= 64',
    'agent_run_steps|status = ANY',
    'agent_run_steps|retry_count >= 0',
    'agent_run_steps|length(error_message) <= 1000',
    'agent_approvals|length(btrim(action_description)) <= 1000',
    'agent_approvals|payload_hash',
    'agent_approvals|status = ANY',
    'agent_audit_events|length(btrim(event)) <= 64',
    'agent_audit_events|outcome = ANY'
  ];

  -- (table, policy) RLS policies (0001..0013; 55 in public)
  -- stored as 'table|policy'
  c_policies CONSTANT text[] := ARRAY[
    'users|users_select_own', 'users|users_update_own', 'users|users_insert_own',
    'tasks|tasks_select_own', 'tasks|tasks_insert_own', 'tasks|tasks_update_own', 'tasks|tasks_delete_own',
    'messages|messages_select_own', 'messages|messages_insert_own',
    'reminders|reminders_select_own', 'reminders|reminders_insert_own', 'reminders|reminders_update_own', 'reminders|reminders_delete_own',
    'integration_grants|integration_grants_select_own', 'integration_grants|integration_grants_insert_own', 'integration_grants|integration_grants_update_own', 'integration_grants|integration_grants_delete_own',
    'memories|memories_select_own', 'memories|memories_insert_own', 'memories|memories_update_own', 'memories|memories_delete_own',
    'memory_extraction_jobs|extraction_select_own', 'memory_extraction_jobs|extraction_insert_own', 'memory_extraction_jobs|extraction_update_own', 'memory_extraction_jobs|extraction_delete_own',
    'memory_settings|memory_settings_select_own', 'memory_settings|memory_settings_insert_own', 'memory_settings|memory_settings_update_own', 'memory_settings|memory_settings_delete_own',
    'documents|documents_select_own', 'documents|documents_insert_own', 'documents|documents_update_own', 'documents|documents_delete_own',
    'document_chunks|document_chunks_select_own', 'document_chunks|document_chunks_insert_own', 'document_chunks|document_chunks_update_own', 'document_chunks|document_chunks_delete_own',
    'document_processing_jobs|doc_jobs_select_own', 'document_processing_jobs|doc_jobs_insert_own', 'document_processing_jobs|doc_jobs_update_own', 'document_processing_jobs|doc_jobs_delete_own',
    'agent_runs|agent_runs_select_own', 'agent_runs|agent_runs_insert_own', 'agent_runs|agent_runs_update_own', 'agent_runs|agent_runs_delete_own',
    'agent_run_steps|agent_run_steps_select_own', 'agent_run_steps|agent_run_steps_insert_own', 'agent_run_steps|agent_run_steps_update_own', 'agent_run_steps|agent_run_steps_delete_own',
    'agent_approvals|agent_approvals_select_own', 'agent_approvals|agent_approvals_insert_own', 'agent_approvals|agent_approvals_update_own', 'agent_approvals|agent_approvals_delete_own',
    'agent_audit_events|agent_audit_events_select_own', 'agent_audit_events|agent_audit_events_insert_own'
  ];

  -- (table, trigger) triggers on public tables (0001, 0003..0013)
  -- stored as 'table|trigger'
  c_triggers CONSTANT text[] := ARRAY[
    'users|users_set_updated_at',
    'reminders|reminders_set_updated_at',
    'integration_grants|integration_grants_set_updated_at',
    'memories|memories_set_updated_at',
    'memory_extraction_jobs|extraction_set_updated_at',
    'memory_settings|memory_settings_set_updated_at',
    'documents|documents_set_updated_at',
    'document_processing_jobs|document_jobs_set_updated_at',
    'agent_runs|agent_runs_set_updated_at',
    'agent_run_steps|agent_run_steps_set_updated_at',
    'agent_run_steps|agent_run_steps_enforce_owner',
    'agent_approvals|agent_approvals_set_updated_at',
    'agent_approvals|agent_approvals_enforce_owner'
  ];

  -- (trigger) triggers on auth.users (0001, 0004) -- guarded by auth schema
  c_auth_triggers CONSTANT text[] := ARRAY[
    'on_auth_user_created', 'on_auth_user_updated'
  ];

  -- Superseded overloads that MUST be gone (dropped by 0008 and 0009)
  c_dropped_functions CONSTANT text[] := ARRAY[
    'match_memories|(vector, uuid, double precision, integer)',
    'match_memories|(vector, uuid, double precision, integer, text)'
  ];
BEGIN
  -- ==========================================================
  -- 0. extension `vector` (0005 / 0011 / 0018)
  -- ==========================================================
  v_before := COALESCE(array_length(v_failures, 1), 0);
  v_sec := 0;

  v_sec := v_sec + 1; v_checks := v_checks + 1;
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector') THEN
    v_failures := v_failures || 'extension "vector" is missing (0005/0011/0018)';
  END IF;
  RAISE NOTICE 'OK  extension vector: % check(s), % failure(s)', v_sec,
    COALESCE(array_length(v_failures, 1), 0) - v_before;

  -- ==========================================================
  -- 1. tables (17)
  -- ==========================================================
  v_before := COALESCE(array_length(v_failures, 1), 0);
  v_sec := 0;
  FOREACH v_actual IN ARRAY c_tables LOOP
    v_sec := v_sec + 1; v_checks := v_checks + 1;
    IF to_regclass('public.' || v_actual) IS NULL THEN
      v_failures := v_failures || format('missing table public.%s', v_actual);
    END IF;
  END LOOP;
  RAISE NOTICE 'OK  tables: % check(s), % failure(s)', v_sec,
    COALESCE(array_length(v_failures, 1), 0) - v_before;

  -- ==========================================================
  -- 2. enum types (5)
  -- ==========================================================
  v_before := COALESCE(array_length(v_failures, 1), 0);
  v_sec := 0;
  FOREACH v_actual IN ARRAY c_enums LOOP
    v_sec := v_sec + 1; v_checks := v_checks + 1;
    IF NOT EXISTS (
      SELECT 1 FROM pg_type t
      JOIN pg_namespace n ON n.oid = t.typnamespace
      WHERE n.nspname = 'public' AND t.typtype = 'e' AND t.typname = v_actual
    ) THEN
      v_failures := v_failures || format('missing enum type public.%s', v_actual);
    END IF;
  END LOOP;
  RAISE NOTICE 'OK  enum types: % check(s), % failure(s)', v_sec,
    COALESCE(array_length(v_failures, 1), 0) - v_before;

  -- ==========================================================
  -- 3. vector columns with exact dimensions (4)
  -- ==========================================================
  v_before := COALESCE(array_length(v_failures, 1), 0);
  v_sec := 0;
  FOREACH v_actual IN ARRAY c_vectors LOOP
    v_sec := v_sec + 1; v_checks := v_checks + 1;
    DECLARE
      v_tbl text := split_part(v_actual, '|', 1);
      v_col text := split_part(v_actual, '|', 2);
      v_typ text := split_part(v_actual, '|', 3);
      v_got text;
    BEGIN
      SELECT format_type(a.atttypid, a.atttypmod)
        INTO v_got
        FROM pg_attribute a
       WHERE a.attrelid = to_regclass('public.' || v_tbl)
         AND a.attname = v_col
         AND a.attnum > 0
         AND NOT a.attisdropped;
      IF v_got IS DISTINCT FROM v_typ THEN
        v_failures := v_failures || format(
          'public.%s.%s expected %s, found %s',
          v_tbl, v_col, v_typ, COALESCE(v_got, '<missing column>'));
      END IF;
    END;
  END LOOP;
  RAISE NOTICE 'OK  vector columns: % check(s), % failure(s)', v_sec,
    COALESCE(array_length(v_failures, 1), 0) - v_before;

  -- ==========================================================
  -- 4a. HNSW / GIN indexes (5)
  -- ==========================================================
  v_before := COALESCE(array_length(v_failures, 1), 0);
  v_sec := 0;
  FOREACH v_actual IN ARRAY c_special_indexes LOOP
    v_sec := v_sec + 1; v_checks := v_checks + 1;
    DECLARE
      v_idx  text := split_part(v_actual, '|', 1);
      v_am   text := split_part(v_actual, '|', 2);
      v_frag text := split_part(v_actual, '|', 3);
      v_got  text;
      v_def  text;
    BEGIN
      SELECT am.amname, pg_get_indexdef(i.indexrelid)
        INTO v_got, v_def
        FROM pg_index i
        JOIN pg_class ic ON ic.oid = i.indexrelid
        JOIN pg_am am ON am.oid = ic.relam
       WHERE ic.relname = v_idx
         AND ic.relnamespace = 'public'::regnamespace;
      IF v_got IS NULL THEN
        v_failures := v_failures || format('missing index public.%s', v_idx);
      ELSIF v_got <> v_am THEN
        v_failures := v_failures || format('index %s: expected am %s, found %s', v_idx, v_am, v_got);
      ELSIF strpos(v_def, v_frag) = 0 THEN
        v_failures := v_failures || format('index %s: definition lacks %s (got: %s)', v_idx, v_frag, v_def);
      END IF;
    END;
  END LOOP;
  RAISE NOTICE 'OK  HNSW/GIN indexes: % check(s), % failure(s)', v_sec,
    COALESCE(array_length(v_failures, 1), 0) - v_before;

  -- ==========================================================
  -- 4b. btree / unique indexes (38)
  -- ==========================================================
  v_before := COALESCE(array_length(v_failures, 1), 0);
  v_sec := 0;
  FOREACH v_actual IN ARRAY c_btree_indexes LOOP
    v_sec := v_sec + 1; v_checks := v_checks + 1;
    DECLARE
      v_idx   text := split_part(v_actual, '|', 1);
      v_tbl   text := split_part(v_actual, '|', 2);
      v_uniq  text := split_part(v_actual, '|', 3);
      v_owner text;
      v_is_u  boolean;
    BEGIN
      SELECT t.relname, i.indisunique
        INTO v_owner, v_is_u
        FROM pg_index i
        JOIN pg_class ic ON ic.oid = i.indexrelid
        JOIN pg_class t ON t.oid = i.indrelid
       WHERE ic.relname = v_idx
         AND ic.relnamespace = 'public'::regnamespace;
      IF v_owner IS NULL THEN
        v_failures := v_failures || format('missing index public.%s (expected on %s)', v_idx, v_tbl);
      ELSE
        IF v_owner <> v_tbl THEN
          v_failures := v_failures || format('index %s is on %s, expected %s', v_idx, v_owner, v_tbl);
        END IF;
        IF v_uniq = 't' AND NOT v_is_u THEN
          v_failures := v_failures || format('index %s should be UNIQUE but is not', v_idx);
        END IF;
      END IF;
    END;
  END LOOP;
  RAISE NOTICE 'OK  btree/unique indexes: % check(s), % failure(s)', v_sec,
    COALESCE(array_length(v_failures, 1), 0) - v_before;

  -- ==========================================================
  -- 5. functions / RPCs (17 signatures + 2 dropped overloads)
  -- ==========================================================
  v_before := COALESCE(array_length(v_failures, 1), 0);
  v_sec := 0;
  FOREACH v_actual IN ARRAY c_functions LOOP
    v_sec := v_sec + 1; v_checks := v_checks + 1;
    DECLARE
      v_fn   text := split_part(v_actual, '|', 1);
      v_args text := split_part(v_actual, '|', 2);
      v_oid  oid;
    BEGIN
      -- to_regprocedure matches by TYPE LIST (parameter names in
      -- pg_get_function_identity_arguments output are irrelevant here)
      BEGIN
        v_oid := to_regprocedure(format('public.%s%s', v_fn, v_args));
      EXCEPTION WHEN OTHERS THEN
        v_oid := NULL;  -- unresolvable type (e.g. vector extension absent)
      END;
      IF v_oid IS NULL THEN
        v_failures := v_failures || format(
          'missing function public.%s%s (or wrong identity args)', v_fn, v_args);
      END IF;
    END;
  END LOOP;

  -- superseded overloads must be gone
  FOREACH v_actual IN ARRAY c_dropped_functions LOOP
    v_sec := v_sec + 1; v_checks := v_checks + 1;
    DECLARE
      v_fn   text := split_part(v_actual, '|', 1);
      v_args text := split_part(v_actual, '|', 2);
      v_oid  oid;
    BEGIN
      BEGIN
        v_oid := to_regprocedure(format('public.%s%s', v_fn, v_args));
      EXCEPTION WHEN OTHERS THEN
        v_oid := NULL;
      END;
      IF v_oid IS NOT NULL THEN
        v_failures := v_failures || format(
          'superseded overload public.%s%s still exists (should have been dropped)', v_fn, v_args);
      END IF;
    END;
  END LOOP;

  -- exactly ONE match_memories overload must remain (the 6-arg hybrid)
  v_sec := v_sec + 1; v_checks := v_checks + 1;
  SELECT count(*) INTO v_n
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'match_memories';
  IF v_n <> 1 THEN
    v_failures := v_failures || format('expected exactly 1 match_memories overload, found %s', v_n);
  END IF;

  RAISE NOTICE 'OK  functions/RPCs: % check(s), % failure(s)', v_sec,
    COALESCE(array_length(v_failures, 1), 0) - v_before;

  -- ==========================================================
  -- 5b. dimension-scoped RPC semantics (STABLE + INVOKER)
  -- ==========================================================
  v_before := COALESCE(array_length(v_failures, 1), 0);
  v_sec := 0;
  FOREACH v_actual IN ARRAY c_match_rpcs LOOP
    v_sec := v_sec + 1; v_checks := v_checks + 1;
    DECLARE
      v_fn    text := split_part(v_actual, '|', 1);
      v_args  text := split_part(v_actual, '|', 2);
      v_oid   oid;
      v_vol   "char";
      v_secdef boolean;
    BEGIN
      BEGIN
        v_oid := to_regprocedure(format('public.%s%s', v_fn, v_args));
      EXCEPTION WHEN OTHERS THEN
        v_oid := NULL;
      END;
      IF v_oid IS NULL THEN
        v_failures := v_failures || format('RPC public.%s%s not found for semantics check', v_fn, v_args);
      ELSE
        SELECT p.provolatile, p.prosecdef INTO v_vol, v_secdef
          FROM pg_proc p WHERE p.oid = v_oid;
        IF v_vol <> 's' THEN
          v_failures := v_failures || format('RPC %s%s: expected STABLE (provolatile=s), got %s', v_fn, v_args, v_vol);
        END IF;
        IF v_secdef THEN
          v_failures := v_failures || format('RPC %s%s: expected SECURITY INVOKER, got SECURITY DEFINER', v_fn, v_args);
        END IF;
      END IF;
    END;
  END LOOP;
  RAISE NOTICE 'OK  RPC semantics: % check(s), % failure(s)', v_sec,
    COALESCE(array_length(v_failures, 1), 0) - v_before;

  -- ==========================================================
  -- 5c. function EXECUTE grants
  -- ==========================================================
  v_before := COALESCE(array_length(v_failures, 1), 0);
  v_sec := 0;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated')
     AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN

    -- match_* RPCs must be executable by authenticated + service_role
    FOREACH v_actual IN ARRAY c_match_rpcs LOOP
      DECLARE
        v_fn   text := split_part(v_actual, '|', 1);
        v_args text := split_part(v_actual, '|', 2);
        v_sig  text;
      BEGIN
        v_sig := format('public.%s%s', v_fn, v_args);
        v_sec := v_sec + 1; v_checks := v_checks + 1;
        IF NOT has_function_privilege('authenticated', v_sig, 'EXECUTE') THEN
          v_failures := v_failures || format('role authenticated lacks EXECUTE on %s', v_sig);
        END IF;
        v_sec := v_sec + 1; v_checks := v_checks + 1;
        IF NOT has_function_privilege('service_role', v_sig, 'EXECUTE') THEN
          v_failures := v_failures || format('role service_role lacks EXECUTE on %s', v_sig);
        END IF;
      END;
    END LOOP;

    -- worker-only RPCs must NOT be executable by anon/authenticated
    -- (verifies the REVOKE FROM PUBLIC of 0003/0005/0011/0013/0016)
    FOREACH v_actual IN ARRAY c_worker_rpcs LOOP
      DECLARE
        v_fn   text := split_part(v_actual, '|', 1);
        v_args text := split_part(v_actual, '|', 2);
        v_sig  text;
      BEGIN
        v_sig := format('public.%s%s', v_fn, v_args);
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
          v_sec := v_sec + 1; v_checks := v_checks + 1;
          IF has_function_privilege('anon', v_sig, 'EXECUTE') THEN
            v_failures := v_failures || format('role anon must NOT have EXECUTE on worker RPC %s', v_sig);
          END IF;
        END IF;
        v_sec := v_sec + 1; v_checks := v_checks + 1;
        IF has_function_privilege('authenticated', v_sig, 'EXECUTE') THEN
          v_failures := v_failures || format('role authenticated must NOT have EXECUTE on worker RPC %s', v_sig);
        END IF;
      END;
    END LOOP;
  ELSE
    RAISE NOTICE 'SKIP grants: roles authenticated/service_role not present in this database';
  END IF;
  RAISE NOTICE 'OK  function grants: % check(s), % failure(s)', v_sec,
    COALESCE(array_length(v_failures, 1), 0) - v_before;

  -- ==========================================================
  -- 6. named CHECK constraints (10, incl. 2 NOT VALID)
  -- ==========================================================
  v_before := COALESCE(array_length(v_failures, 1), 0);
  v_sec := 0;
  FOREACH v_actual IN ARRAY c_named_checks LOOP
    v_sec := v_sec + 1; v_checks := v_checks + 1;
    DECLARE
      v_tbl    text := split_part(v_actual, '|', 1);
      v_cname  text := split_part(v_actual, '|', 2);
      v_frag   text := split_part(v_actual, '|', 3);
      v_nov    text := split_part(v_actual, '|', 4);
      v_def    text;
      v_valid  boolean;
    BEGIN
      SELECT pg_get_constraintdef(c.oid), c.convalidated
        INTO v_def, v_valid
        FROM pg_constraint c
       WHERE c.conrelid = to_regclass('public.' || v_tbl)
         AND c.conname = v_cname
         AND c.contype = 'c';
      IF v_def IS NULL THEN
        v_failures := v_failures || format('missing CHECK constraint %s on public.%s', v_cname, v_tbl);
      ELSIF strpos(v_def, v_frag) = 0 THEN
        v_failures := v_failures || format('CHECK %s on %s lacks expected expression %s (got: %s)',
                                           v_cname, v_tbl, v_frag, v_def);
      ELSIF v_nov = 't' AND v_valid THEN
        v_failures := v_failures || format('CHECK %s on %s should be NOT VALID (0018)', v_cname, v_tbl);
      END IF;
    END;
  END LOOP;
  RAISE NOTICE 'OK  named CHECKs: % check(s), % failure(s)', v_sec,
    COALESCE(array_length(v_failures, 1), 0) - v_before;

  -- ==========================================================
  -- 6b. inline (auto-named) CHECK constraints (46)
  -- ==========================================================
  v_before := COALESCE(array_length(v_failures, 1), 0);
  v_sec := 0;
  FOREACH v_actual IN ARRAY c_inline_checks LOOP
    v_sec := v_sec + 1; v_checks := v_checks + 1;
    DECLARE
      v_tbl  text := split_part(v_actual, '|', 1);
      v_frag text := split_part(v_actual, '|', 2);
      v_n    integer;
    BEGIN
      SELECT count(*) INTO v_n
        FROM pg_constraint c
       WHERE c.conrelid = to_regclass('public.' || v_tbl)
         AND c.contype = 'c'
         AND strpos(pg_get_constraintdef(c.oid), v_frag) > 0;
      IF v_n = 0 THEN
        v_failures := v_failures || format('no CHECK on public.%s matching: %s', v_tbl, v_frag);
      END IF;
    END;
  END LOOP;
  RAISE NOTICE 'OK  inline CHECKs: % check(s), % failure(s)', v_sec,
    COALESCE(array_length(v_failures, 1), 0) - v_before;

  -- ==========================================================
  -- 6c. 0002 conditional FK users -> auth.users
  -- ==========================================================
  v_before := COALESCE(array_length(v_failures, 1), 0);
  v_sec := 0;
  IF to_regnamespace('auth') IS NOT NULL AND to_regclass('public.users') IS NOT NULL THEN
    v_sec := v_sec + 1; v_checks := v_checks + 1;
    SELECT count(*) INTO v_n
      FROM pg_constraint c
     WHERE c.conname = 'users_id_auth_fkey'
       AND c.contype = 'f'
       AND c.conrelid = 'public.users'::regclass;
    IF v_n = 0 THEN
      v_failures := v_failures || 'missing FK users_id_auth_fkey on public.users (0002)';
    END IF;
  ELSE
    RAISE NOTICE 'SKIP FK check: auth schema not present';
  END IF;
  RAISE NOTICE 'OK  0002 FK: % check(s), % failure(s)', v_sec,
    COALESCE(array_length(v_failures, 1), 0) - v_before;

  -- ==========================================================
  -- 7. RLS enabled on all 17 public tables
  -- ==========================================================
  v_before := COALESCE(array_length(v_failures, 1), 0);
  v_sec := 0;
  FOREACH v_actual IN ARRAY c_tables LOOP
    v_sec := v_sec + 1; v_checks := v_checks + 1;
    DECLARE
      v_rls boolean;
    BEGIN
      SELECT c.relrowsecurity INTO v_rls
        FROM pg_class c
       WHERE c.oid = to_regclass('public.' || v_actual);
      IF NOT COALESCE(v_rls, false) THEN
        v_failures := v_failures || format('RLS not enabled on public.%s', v_actual);
      END IF;
    END;
  END LOOP;
  RAISE NOTICE 'OK  RLS flags: % check(s), % failure(s)', v_sec,
    COALESCE(array_length(v_failures, 1), 0) - v_before;

  -- ==========================================================
  -- 8. RLS policies (55 in public; storage guarded separately)
  -- ==========================================================
  v_before := COALESCE(array_length(v_failures, 1), 0);
  v_sec := 0;
  FOREACH v_actual IN ARRAY c_policies LOOP
    v_sec := v_sec + 1; v_checks := v_checks + 1;
    DECLARE
      v_tbl  text := split_part(v_actual, '|', 1);
      v_pol  text := split_part(v_actual, '|', 2);
      v_n    integer;
    BEGIN
      SELECT count(*) INTO v_n
        FROM pg_policies
       WHERE schemaname = 'public'
         AND tablename = v_tbl
         AND policyname = v_pol;
      IF v_n = 0 THEN
        v_failures := v_failures || format('missing RLS policy %s on public.%s', v_pol, v_tbl);
      END IF;
    END;
  END LOOP;
  RAISE NOTICE 'OK  RLS policies: % check(s), % failure(s)', v_sec,
    COALESCE(array_length(v_failures, 1), 0) - v_before;

  -- ==========================================================
  -- 9. triggers on public tables (13) + auth.users (2, guarded)
  -- ==========================================================
  v_before := COALESCE(array_length(v_failures, 1), 0);
  v_sec := 0;
  FOREACH v_actual IN ARRAY c_triggers LOOP
    v_sec := v_sec + 1; v_checks := v_checks + 1;
    DECLARE
      v_tbl text := split_part(v_actual, '|', 1);
      v_trg text := split_part(v_actual, '|', 2);
      v_n   integer;
    BEGIN
      SELECT count(*) INTO v_n
        FROM pg_trigger t
       WHERE t.tgrelid = to_regclass('public.' || v_tbl)
         AND t.tgname = v_trg
         AND NOT t.tgisinternal;
      IF v_n = 0 THEN
        v_failures := v_failures || format('missing trigger %s on public.%s', v_trg, v_tbl);
      END IF;
    END;
  END LOOP;

  IF to_regclass('auth.users') IS NOT NULL THEN
    FOREACH v_actual IN ARRAY c_auth_triggers LOOP
      v_sec := v_sec + 1; v_checks := v_checks + 1;
      DECLARE
        v_n integer;
      BEGIN
        SELECT count(*) INTO v_n
          FROM pg_trigger t
         WHERE t.tgrelid = 'auth.users'::regclass
           AND t.tgname = v_actual
           AND NOT t.tgisinternal;
        IF v_n = 0 THEN
          v_failures := v_failures || format('missing trigger %s on auth.users', v_actual);
        END IF;
      END;
    END LOOP;
  ELSE
    RAISE NOTICE 'SKIP auth triggers: auth.users not present';
  END IF;
  RAISE NOTICE 'OK  triggers: % check(s), % failure(s)', v_sec,
    COALESCE(array_length(v_failures, 1), 0) - v_before;

  -- ==========================================================
  -- 10. storage (0012) -- only when a storage schema exists
  -- ==========================================================
  v_before := COALESCE(array_length(v_failures, 1), 0);
  v_sec := 0;
  IF to_regnamespace('storage') IS NOT NULL
     AND to_regclass('storage.objects') IS NOT NULL THEN
    v_sec := v_sec + 1; v_checks := v_checks + 1;
    SELECT count(*) INTO v_n FROM storage.buckets WHERE id = 'documents';
    IF v_n = 0 THEN
      v_failures := v_failures || 'missing storage bucket "documents" (0012)';
    END IF;
    FOREACH v_actual IN ARRAY ARRAY[
      'documents_objects_select_own', 'documents_objects_insert_own',
      'documents_objects_update_own', 'documents_objects_delete_own'
    ] LOOP
      v_sec := v_sec + 1; v_checks := v_checks + 1;
      SELECT count(*) INTO v_n
        FROM pg_policies
       WHERE schemaname = 'storage'
         AND tablename = 'objects'
         AND policyname = v_actual;
      IF v_n = 0 THEN
        v_failures := v_failures || format('missing storage policy %s on storage.objects (0012)', v_actual);
      END IF;
    END LOOP;
  ELSE
    RAISE NOTICE 'SKIP storage (0012): no storage schema in this environment (migration is a no-op here)';
  END IF;
  RAISE NOTICE 'OK  storage: % check(s), % failure(s)', v_sec,
    COALESCE(array_length(v_failures, 1), 0) - v_before;

  -- ==========================================================
  -- verdict
  -- ==========================================================
  IF COALESCE(array_length(v_failures, 1), 0) = 0 THEN
    RAISE NOTICE '=== PASS: verify_migrations_0001_0018: % assertions, 0 failures ===', v_checks;
  ELSE
    RAISE EXCEPTION 'FAIL: verify_migrations_0001_0018: % of % assertion(s) failed:%',
      array_length(v_failures, 1), v_checks,
      E'\n  - ' || array_to_string(v_failures, E'\n  - ');
  END IF;
END $$;

ROLLBACK;

\echo '=== verify_migrations_0001_0018: completed with zero failures (transaction rolled back) ==='
