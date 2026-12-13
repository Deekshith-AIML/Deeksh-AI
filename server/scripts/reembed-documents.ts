/**
 * scripts/reembed-documents.ts
 * ----------------------------
 * Controlled re-embedding migration for the dimension-scoped vector indexes
 * (migration `0018_embedding_dimension_support.sql`).
 *
 * WHY THIS EXISTS
 * ---------------
 * The 768-dim (Ollama `embeddinggemma`) and 1536-dim (Gemini
 * `gemini-embedding-2`) spaces are DIFFERENT vector spaces and never share a
 * column or an index. When the active space changes (`EMBEDDING_PROVIDER`),
 * rows already stored in the other space stop being retrievable by the
 * active RPC. This script re-embeds stored text with the ACTIVE provider and
 * writes each vector to its dimension-matched column (`embedding` or
 * `embedding_768`), so every row lands in exactly one space — enforced in the
 * database by the `*_one_embedding_column` CHECK.
 *
 * NON-DESTRUCTIVE BY CONSTRUCTION
 *   - It only UPDATEs the four embedding columns
 *     (`embedding`, `embedding_768`, `embedding_provider`,
 *      `embedding_model_version`, `embedding_dimensions`).
 *   - It never INSERTs, DELETEs, TRUNCATEs or DROPs anything: no row, no
 *     document, no memory, no agent-run is ever removed or created.
 *   - Rows already stored in the active space are SKIPPED (idempotent:
 *     running it twice costs nothing the second time).
 *   - `--dry-run` reports what would change and performs NO embedding calls
 *     and NO writes.
 *
 * USAGE (from `server/`)
 *   npm run reembed -- --user <uuid> [--include-memories] [--dry-run]
 *   npm run reembed -- --all         [--include-memories] [--dry-run]
 *
 *   PowerShell 5.1 note: quote the separator, otherwise it is dropped before
 *   npm sees it — `npm run reembed '--' --user <uuid> --dry-run`. cmd.exe and
 *   git-bash accept the plain `--` form shown above.
 *
 *   --user <uuid>        re-embed only that user's rows
 *   --all                re-embed every user's rows (exactly one of the two)
 *   --include-memories   also re-embed `memories` (default: chunks only)
 *   --dry-run            count only — no provider calls, no writes
 *   --batch-size <n>     rows fetched per page (default 100)
 *   --help               print this help
 *
 * REQUIRED ENVIRONMENT (values are never printed)
 *   SUPABASE_URL
 *   SUPABASE_SERVICE_ROLE_KEY   service role: RLS is bypassed on purpose so
 *                               every user's rows are reachable; the script
 *                               still filters by `user_id` when `--user` is
 *                               given, and it never prints row contents.
 *   EMBEDDING_PROVIDER          selects the TARGET space (auto|gemini|ollama).
 *                               The default (`auto` → gemini) targets 1536;
 *                               `EMBEDDING_PROVIDER=ollama` targets 768.
 *
 * NOT part of `npm test` — it performs real provider calls and real writes
 * when invoked. Output contains counts, ids and redacted errors only: never
 * API keys, never `.env` contents, never raw vectors, never row text.
 */

import 'dotenv/config';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

import {
  embedWithMeta,
  getActiveSpace,
  assertStorableInIndex,
  embeddingColumnsFor,
  resolveEmbeddingProviderChoice,
  SUPPORTED_INDEX_DIMENSIONS,
  redactSecrets,
  type EmbeddingSpace,
} from '../src/services/embedding.service.js';

// ---------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------

interface Options {
  userId: string | null;
  all: boolean;
  includeMemories: boolean;
  dryRun: boolean;
  batchSize: number;
  help: boolean;
}

function argValue(name: string): string | null {
  const eq = process.argv.indexOf(`--${name}=`);
  if (eq !== -1) return process.argv[eq + 1] ?? null;
  const idx = process.argv.indexOf(`--${name}`);
  if (idx === -1) return null;
  const next = process.argv[idx + 1];
  return next && !next.startsWith('--') ? next : '';
}

function hasFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

function parseArgs(): Options {
  const rawBatch = argValue('batch-size');
  const batchSize = rawBatch === null ? 100 : Number.parseInt(rawBatch, 10);
  return {
    userId: argValue('user'),
    all: hasFlag('all'),
    includeMemories: hasFlag('include-memories'),
    dryRun: hasFlag('dry-run'),
    batchSize: Number.isFinite(batchSize) && batchSize > 0 ? Math.min(batchSize, 500) : 100,
    help: hasFlag('help') || hasFlag('h'),
  };
}

const USAGE = `reembed-documents — re-embed stored text into the ACTIVE embedding space

  npm run reembed -- --user <uuid> [--include-memories] [--dry-run]
  npm run reembed -- --all         [--include-memories] [--dry-run]
  (PowerShell: quote the separator — npm run reembed '--' --all --dry-run)

  --user <uuid>        only this user's rows
  --all                every user's rows (exactly one of --user / --all)
  --include-memories   also re-embed memories (default: document_chunks only)
  --dry-run            report only: no provider calls, no writes
  --batch-size <n>     page size (default 100, max 500)
  --help               this text

Target space comes from EMBEDDING_PROVIDER (auto|gemini|ollama).
Only the embedding columns are ever updated; nothing is deleted.`;

// ---------------------------------------------------------------------------
// Stats (honest, printed verbatim at the end)
// ---------------------------------------------------------------------------

interface Stats {
  scanned: number;
  upToDate: number;
  reEmbedded: number;
  failed: number;
  /** Per-table counters, e.g. `document_chunks` / `memories`. */
  perTable: Map<string, { scanned: number; upToDate: number; reEmbedded: number; failed: number }>;
  failures: Array<{ table: string; id: string; message: string }>;
}

function newStats(): Stats {
  return { scanned: 0, upToDate: 0, reEmbedded: 0, failed: 0, perTable: new Map(), failures: [] };
}

/** Register a table so it always appears in the summary, even with 0 rows. */
function initTable(stats: Stats, table: string): void {
  if (!stats.perTable.has(table)) {
    stats.perTable.set(table, { scanned: 0, upToDate: 0, reEmbedded: 0, failed: 0 });
  }
}

function bump(stats: Stats, table: string, key: 'scanned' | 'upToDate' | 'reEmbedded' | 'failed'): void {
  const entry = stats.perTable.get(table) ?? { scanned: 0, upToDate: 0, reEmbedded: 0, failed: 0 };
  entry[key] += 1;
  stats.perTable.set(table, entry);
}

// ---------------------------------------------------------------------------
// Data access
// ---------------------------------------------------------------------------

/** The only columns this script is allowed to write. */
const EMBEDDING_COLUMNS = [
  'embedding',
  'embedding_768',
  'embedding_provider',
  'embedding_model_version',
  'embedding_dimensions',
] as const;

/**
 * Hard guard on the non-destructive claim: every UPDATE payload must touch
 * ONLY the embedding columns. Anything else (status, user_id, content, …)
 * is a programming error and aborts before it reaches the database.
 */
function assertEmbeddingColumnsOnly(payload: Record<string, unknown>): void {
  const allowed = new Set<string>(EMBEDDING_COLUMNS);
  const extra = Object.keys(payload).filter((key) => !allowed.has(key));
  if (extra.length > 0) {
    throw new Error(`refusing to update non-embedding column(s): ${extra.join(', ')}`);
  }
}

interface EmbeddableRow {
  id: string;
  user_id: string;
  content: string;
  embedding: number[] | null;
  embedding_768: number[] | null;
  embedding_provider: string;
  embedding_model_version: string;
  embedding_dimensions: number;
}

const SELECT_COLUMNS =
  'id, user_id, content, embedding, embedding_768, embedding_provider, embedding_model_version, embedding_dimensions';

async function fetchPage(
  db: SupabaseClient,
  table: string,
  userId: string | null,
  offset: number,
  limit: number,
): Promise<EmbeddableRow[]> {
  let query = db
    .from(table)
    .select(SELECT_COLUMNS)
    .order('id', { ascending: true })
    .range(offset, offset + limit - 1);
  if (userId) query = query.eq('user_id', userId);
  const { data, error } = await query;
  if (error) {
    throw new Error(`${table}: ${redactSecrets(error.message)}`);
  }
  return (data ?? []) as unknown as EmbeddableRow[];
}

/** Already stored in the active space WITH its vector present? */
function isCurrent(row: EmbeddableRow, target: EmbeddingSpace): boolean {
  if (row.embedding_provider !== target.provider) return false;
  if (row.embedding_model_version !== target.model) return false;
  if (row.embedding_dimensions !== target.dimension) return false;
  return target.dimension === 768 ? row.embedding_768 !== null : row.embedding !== null;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function reembedTable(
  db: SupabaseClient,
  table: string,
  userId: string | null,
  target: EmbeddingSpace,
  opts: Options,
  stats: Stats,
): Promise<void> {
  initTable(stats, table);
  let offset = 0;
  let consecutiveFailures = 0;

  for (;;) {
    const page = await fetchPage(db, table, userId, offset, opts.batchSize);
    if (page.length === 0) break;

    for (const row of page) {
      stats.scanned += 1;
      bump(stats, table, 'scanned');

      if (isCurrent(row, target)) {
        stats.upToDate += 1;
        bump(stats, table, 'upToDate');
        continue;
      }

      if (opts.dryRun) {
        // Report-only: no provider call, no write.
        stats.reEmbedded += 1;
        bump(stats, table, 'reEmbedded');
        continue;
      }

      try {
        if (!row.content || !row.content.trim()) {
          throw new Error('row has empty content');
        }
        // Same role the production writers use, so the vectors are
        // comparable with freshly ingested rows.
        const result = await embedWithMeta(row.content, { role: 'document' });
        // Belt and braces: refuse anything that is not the active space.
        assertStorableInIndex(result, target);
        const columns = embeddingColumnsFor(result.vector);
        const payload: Record<string, unknown> = {
          ...columns,
          embedding_provider: result.provider,
          embedding_model_version: result.model,
        };
        assertEmbeddingColumnsOnly(payload);

        const { error } = await db.from(table).update(payload).eq('id', row.id);
        if (error) {
          throw new Error(redactSecrets(error.message));
        }

        stats.reEmbedded += 1;
        bump(stats, table, 'reEmbedded');
        consecutiveFailures = 0;
      } catch (err) {
        stats.failed += 1;
        bump(stats, table, 'failed');
        consecutiveFailures += 1;
        stats.failures.push({
          table,
          id: row.id,
          message: redactSecrets(err instanceof Error ? err.message : String(err)),
        });
        console.error(`[reembed] ${table}/${row.id} failed: ${redactSecrets(err instanceof Error ? err.message : String(err))}`);
        // The provider is likely down or misconfigured: stop early rather
        // than burn through every row with the same failure.
        if (consecutiveFailures >= 5) {
          console.error(`[reembed] aborting ${table} after ${consecutiveFailures} consecutive failures.`);
          return;
        }
      }
    }

    if (page.length < opts.batchSize) break;
    offset += page.length;
  }
}

async function main(): Promise<number> {
  const opts = parseArgs();
  if (opts.help) {
    console.log(USAGE);
    return 0;
  }

  if (opts.userId === null && !opts.all) {
    console.error('ERROR: choose a scope — --user <uuid> or --all.\n');
    console.error(USAGE);
    return 2;
  }
  if (opts.userId !== null && opts.all) {
    console.error('ERROR: --user and --all are mutually exclusive.\n');
    console.error(USAGE);
    return 2;
  }
  if (opts.userId === '') {
    console.error('ERROR: --user requires a uuid value.\n');
    console.error(USAGE);
    return 2;
  }

  const url = (process.env.SUPABASE_URL ?? '').trim();
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim();
  if (!url || !serviceRoleKey) {
    console.error('ERROR: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are both required (values are never printed).');
    return 2;
  }

  // The mock produces deterministic offline vectors — re-embedding with it
  // would overwrite real vectors with fakes, so it is refused outright.
  const choice = resolveEmbeddingProviderChoice();
  if (choice === 'mock') {
    console.error('ERROR: EMBEDDING_PROVIDER resolves to `mock`; refusing to overwrite real vectors with offline fakes.');
    return 2;
  }

  const target = getActiveSpace();
  if (!SUPPORTED_INDEX_DIMENSIONS.has(target.dimension)) {
    console.error(
      `ERROR: active space ${target.provider}/${target.model} reports dimension ${target.dimension}, ` +
        `which has no column/index in the database (supported: 1536, 768).`,
    );
    return 2;
  }

  const db = createClient(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const tables = opts.includeMemories ? ['document_chunks', 'memories'] : ['document_chunks'];
  const scope = opts.userId ? `user ${opts.userId}` : 'ALL users';

  console.log('[reembed] scope           :', scope);
  console.log('[reembed] target space    :', `${target.provider}/${target.model}/${target.dimension}`);
  console.log('[reembed] tables          :', tables.join(', '));
  console.log('[reembed] mode            :', opts.dryRun ? 'DRY RUN (no provider calls, no writes)' : 'WRITE');
  console.log('[reembed] batch size      :', opts.batchSize);

  const stats = newStats();
  for (const table of tables) {
    await reembedTable(db, table, opts.userId, target, opts, stats);
  }

  console.log('');
  console.log('[reembed] ---- summary ----');
  for (const [table, s] of stats.perTable) {
    console.log(
      `[reembed] ${table.padEnd(18)} scanned=${s.scanned} upToDate=${s.upToDate} ` +
        `${opts.dryRun ? 'wouldReEmbed' : 'reEmbedded'}=${s.reEmbedded} failed=${s.failed}`,
    );
  }
  console.log(
    `[reembed] TOTAL                scanned=${stats.scanned} upToDate=${stats.upToDate} ` +
      `${opts.dryRun ? 'wouldReEmbed' : 'reEmbedded'}=${stats.reEmbedded} failed=${stats.failed}`,
  );
  if (opts.dryRun) {
    console.log('[reembed] dry run: nothing was written.');
  }

  if (stats.failed > 0) {
    console.error(`[reembed] ${stats.failed} row(s) failed (ids and redacted messages only):`);
    for (const f of stats.failures.slice(0, 20)) {
      console.error(`[reembed]   ${f.table}/${f.id}: ${f.message}`);
    }
    if (stats.failures.length > 20) {
      console.error(`[reembed]   ...and ${stats.failures.length - 20} more`);
    }
    return 1;
  }

  console.log('[reembed] OK — every scanned row is stored in the active space.');
  return 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    console.error('[reembed] fatal:', redactSecrets(err instanceof Error ? err.message : String(err)));
    process.exitCode = 1;
  });
