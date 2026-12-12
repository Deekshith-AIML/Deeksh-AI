/**
 * workers/extraction.worker.ts
 * -----------------------------
 * Durable memory extraction outbox (Milestone 4 — instruction 9),
 * reworked for Milestone 4.1 Task C (structured extraction).
 *
 * Uses the PostgreSQL-backed job table (`memory_extraction_jobs`) with an
 * ATOMIC claim through the `claim_memory_extraction_jobs()` SQL function
 * (FOR UPDATE SKIP LOCKED) — two concurrent workers can never claim the
 * same job, and interrupted ("stale") claims are recovered automatically.
 *
 * Per-job pipeline (order matters):
 *   1. resolve the source message (permanent failure when missing),
 *   2. CONSENT re-check — `automatic_memory_extraction` must be ON at
 *      processing time (opting out after enqueue still prevents work),
 *   3. USER-AUTHORED ONLY — `role === 'user'`; assistant turns complete
 *      with zero memories (never extracted),
 *   4. structured extraction (Zod-validated, bounded LLM attempts),
 *   5. store high-confidence facts as `active`, medium as `needs_review`;
 *      credentials/low-confidence were already dropped by the service,
 *   6. complete the job with the created memory ids (or [] on no-op).
 *
 * - Prevents duplicate processing (atomic claim).
 * - Retries transient failures (job returns to `pending` until attempts
 *   reach MAX_ATTEMPTS, then flips to `failed` with the error recorded).
 * - FAILS FAST on provider configuration errors (P4): a 400/401/403/404
 *   Gemini failure is non-retryable, so the job is marked `failed`
 *   immediately without burning the attempt budget on a pointless loop.
 * - Every `failed` row records a failure-kind tag in `error_message`
 *   (`[config]` | `[transient]` | `[permanent]`) so operators — and
 *   `requeueFailedExtractionJobs()` — can tell "provider was down / key
 *   was wrong" from "this job can never succeed".
 * - Never blocks normal chat: this runs in the background; chat only
 *   enqueues jobs (consent-gated) and responds immediately.
 * - No Redis required — PostgreSQL is the durable outbox.
 */

import * as MemoryService from '../services/memory.service.js';
import { extractFacts, ExtractionError } from '../services/extraction.service.js';

const MAX_ATTEMPTS = 3;

/** Shape of a row returned by `claim_memory_extraction_jobs()`. */
interface ClaimedJob {
  id: string;
  user_id: string;
  message_id: string | null;
  status: string;
  attempts: number;
  [key: string]: unknown;
}

/**
 * Claim up to `limit` pending jobs atomically and process each one.
 * Returns how many were completed and how many failed permanently.
 *
 * @param client Service-role Supabase client (worker context — the claim
 *               function is granted to `service_role` only).
 */
export async function claimAndProcess(
  client: any,
  userId?: string,
): Promise<{ processed: number; failed: number }> {
  // Atomic claim: single SQL statement with FOR UPDATE SKIP LOCKED.
  // Also recovers stale claims (claimed > 5 min ago) before claiming.
  let jobs: ClaimedJob[] = [];
  try {
    const { data, error } = await client.rpc('claim_memory_extraction_jobs', { p_limit: 5 });
    if (error) {
      console.warn('[extraction.claim] RPC failed (is 0005 applied?):', error.message);
      return { processed: 0, failed: 0 };
    }
    jobs = Array.isArray(data) ? (data as ClaimedJob[]) : [];
  } catch (err) {
    console.warn('[extraction.claim] claim failed:', err instanceof Error ? err.message : err);
    return { processed: 0, failed: 0 };
  }

  let processed = 0;
  let failed = 0;

  for (const job of jobs) {
    try {
      // 1. Resolve the source user-authored message (provenance).
      const messageId = job.message_id;
      if (!messageId) {
        await markFailed(client, job.id, 'No source message.', 'permanent');
        failed++;
        continue;
      }

      const { data: msgData } = await client
        .from('messages')
        .select('content, role')
        .eq('id', messageId)
        .single();
      if (!msgData || !msgData.content) {
        await markFailed(client, job.id, 'Message not found.', 'permanent');
        failed++;
        continue;
      }

      const content = String(msgData.content).trim();
      if (content.length < 3) {
        // Nothing extractable — not a failure.
        await completeWith(client, job.id, []);
        processed++;
        continue;
      }

      // 2. Ownership: job.user_id is authoritative; the optional userId
      //    argument must never disagree with it.
      const userIdActual = typeof job.user_id === 'string' && job.user_id ? job.user_id : userId;
      if (!userIdActual) {
        await markFailed(client, job.id, 'No user id on job.', 'permanent');
        failed++;
        continue;
      }

      // 3. CONSENT re-check at processing time (defense in depth): with
      //    automatic extraction OFF — the default — the job completes with
      //    zero memories and the message is never sent to the LLM.
      const settings = (await MemoryService.getMemorySettings(client, userIdActual)) as
        | { automatic_memory_extraction?: boolean }
        | null;
      if (!settings || settings.automatic_memory_extraction !== true) {
        await completeWith(client, job.id, []);
        processed++;
        continue;
      }

      // 4. USER-AUTHORED ONLY: assistant/system turns are never extracted.
      if (String(msgData.role ?? '') !== 'user') {
        await completeWith(client, job.id, []);
        processed++;
        continue;
      }

      // 5. Structured extraction (Task C): Zod-validated LLM output with
      //    bounded attempts; credential/low-confidence facts are dropped
      //    inside the service and never reach storage.
      const candidates = await extractFacts(content);

      // 6. Store candidates with confidence-driven status:
      //    high → active (auto-stored, consent already verified above),
      //    medium → needs_review (user confirms in the dashboard).
      const memoryIds: string[] = [];
      for (const candidate of candidates) {
        try {
          const stored = await MemoryService.createMemory(client, userIdActual, {
            content: candidate.content,
            category: candidate.category,
            sourceMessageId: messageId,
            evidence: candidate.evidence ?? undefined,
            confidence: candidate.confidence,
            sensitivity: candidate.sensitivity,
            status: candidate.confidence === 'high' ? 'active' : 'needs_review',
          });
          memoryIds.push(stored.memory.id);
        } catch (err) {
          // Last-line credential guard (service-level auto-guard) — skip
          // the fact rather than failing the whole job.
          if (err instanceof MemoryService.MemoryServiceError && err.code === 'CREDENTIAL_BLOCKED') {
            console.warn('[extraction] credential-shaped fact skipped — never stored.');
            continue;
          }
          throw err; // real storage failure → job-level retry handling below
        }
      }

      await completeWith(client, job.id, memoryIds);
      processed++;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);

      // P4 FAST-FAIL: provider configuration errors (400/401/403/404,
      // invalid key, retired model) can never succeed on a retry — burn no
      // attempts and do not requeue. An operator fixes the configuration,
      // then requeueFailedExtractionJobs() picks the job back up.
      if (err instanceof ExtractionError && !err.retryable) {
        const kind = err.code === 'CONFIG' || err.code === 'NO_KEY' ? 'config' : 'permanent';
        await markFailed(client, job.id, msg, kind);
        failed++;
        continue;
      }

      const attempts = Number(job.attempts ?? 0);
      if (attempts >= MAX_ATTEMPTS) {
        // Exhausted retries → failed. Tag by cause so the requeue helper
        // can distinguish retryable provider trouble (`transient`) from
        // structural problems (`permanent`).
        const kind: FailureKind = isRetryableCause(err) ? 'transient' : 'permanent';
        await markFailed(client, job.id, msg, kind);
        failed++;
      } else {
        // Transient → return to pending; the next tick retries it.
        await client
          .from('memory_extraction_jobs')
          .update({
            status: 'pending',
            claimed_at: null,
            error_message: `[transient] ${msg}`,
          })
          .eq('id', job.id);
        processed++;
      }
    }
  }

  return { processed, failed };
}

/** Failure-kind tags recorded on `failed` extraction jobs. */
export type FailureKind = 'config' | 'transient' | 'permanent';

/**
 * True when the failure could plausibly succeed on a retry without an
 * operator changing anything (transient provider/storage trouble).
 * Unknown errors are treated as retryable — attempts stay bounded.
 */
function isRetryableCause(err: unknown): boolean {
  return !(err instanceof ExtractionError) || err.retryable;
}

/** Record a permanent failure on a job, tagged with its failure kind. */
async function markFailed(
  client: any,
  jobId: string,
  message: string,
  kind: FailureKind,
): Promise<void> {
  await client
    .from('memory_extraction_jobs')
    .update({
      status: 'failed',
      failed_at: new Date().toISOString(),
      error_message: `[${kind}] ${message}`,
    })
    .eq('id', jobId);
}

/** Complete a job with the ids of the memories it produced ([] on no-op). */
async function completeWith(client: any, jobId: string, memoryIds: string[]): Promise<void> {
  await client
    .from('memory_extraction_jobs')
    .update({ status: 'completed', result_memory_ids: memoryIds })
    .eq('id', jobId);
}

/**
 * Recover jobs stuck in `claimed` for longer than `staleSeconds`
 * (e.g. the worker crashed mid-processing) back to `pending`.
 */
export async function recoverStaleClaims(client: any, staleSeconds = 300): Promise<number> {
  try {
    const { data, error } = await client.rpc('recover_stale_extraction_jobs', {
      p_stale_seconds: staleSeconds,
    });
    if (error) {
      console.warn('[extraction.recover] RPC failed:', error.message);
      return 0;
    }
    return Number(data ?? 0);
  } catch (err) {
    console.warn('[extraction.recover] failed:', err instanceof Error ? err.message : err);
    return 0;
  }
}

/** Options for `requeueFailedExtractionJobs`. */
export interface RequeueFailedJobsOptions {
  /**
   * Failure kinds to requeue. Defaults to the requeueable kinds only —
   * `config` (operator fixed the provider key/model) and `transient`
   * (provider outage, exhausted retries). `permanent` structural
   * failures (missing message/user) are excluded by default because
   * re-running them cannot succeed.
   */
  kinds?: readonly FailureKind[];
  /** Safety bound on rows requeued per call (default 100). */
  limit?: number;
}

/**
 * Requeue stranded `failed` extraction jobs (P4 recovery path).
 *
 * Resets each matched job to `pending` with `attempts = 0` and clears
 * `claimed_at` / `failed_at` / `error_message`, so the normal atomic
 * claim picks it up again on the next scheduler tick. Intended for
 * operator/script use AFTER a provider configuration fix — never called
 * automatically, otherwise a bad key would loop forever.
 *
 * Matching is done on the `[kind]` tag recorded in `error_message`.
 * Rows recorded before tagging existed (no `[kind]` prefix) are treated
 * as `transient` (they were attempt-exhaustion failures).
 *
 * @returns the number of jobs requeued (0 on any failure — this helper
 *          never throws; recovery must not take the caller down).
 */
export async function requeueFailedExtractionJobs(
  client: any,
  opts: RequeueFailedJobsOptions = {},
): Promise<number> {
  const kinds: readonly string[] = opts.kinds ?? ['config', 'transient'];
  const limit = opts.limit ?? 100;

  try {
    const { data, error } = await client
      .from('memory_extraction_jobs')
      .select('id, error_message')
      .eq('status', 'failed')
      .order('failed_at', { ascending: true })
      .limit(limit);
    if (error) {
      console.warn('[extraction.requeue] select failed:', error.message);
      return 0;
    }

    const rows = Array.isArray(data) ? (data as Array<Record<string, unknown>>) : [];
    const ids = rows
      .filter((row) => kinds.includes(failureKindOf(row.error_message)))
      .map((row) => String(row.id));
    if (ids.length === 0) return 0;

    const { error: updateError } = await client
      .from('memory_extraction_jobs')
      .update({
        status: 'pending',
        attempts: 0,
        claimed_at: null,
        failed_at: null,
        error_message: null,
        updated_at: new Date().toISOString(),
      })
      .in('id', ids);
    if (updateError) {
      console.warn('[extraction.requeue] update failed:', updateError.message);
      return 0;
    }
    return ids.length;
  } catch (err) {
    console.warn('[extraction.requeue] failed:', err instanceof Error ? err.message : err);
    return 0;
  }
}

/** Extract the `[kind]` tag from a recorded error message. */
function failureKindOf(message: unknown): FailureKind {
  const text = String(message ?? '');
  if (text.startsWith('[')) {
    const end = text.indexOf(']');
    if (end > 1) {
      const kind = text.slice(1, end);
      if (kind === 'config' || kind === 'transient' || kind === 'permanent') return kind;
    }
  }
  // Untagged legacy row: pre-tagging failures were attempt exhaustion.
  return 'transient';
}
