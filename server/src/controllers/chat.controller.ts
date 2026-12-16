/**
 * controllers/chat.controller.ts
 * ------------------------------
 * Handles POST /api/chat (conversational entry point: slash-command fast
 * path OR the OpenAI tool-calling loop), GET /api/chat/history (reload
 * hydration), and POST /api/chat/threads ("New Chat").
 *
 * PERSISTENT CONTEXT: every turn (LLM and fast-path alike) is persisted
 * to `chat_threads`/`chat_messages` via context.service, and the model
 * receives the thread's rolling summary + last 14 turns. The legacy
 * `messages` table writes remain for memory-extraction provenance.
 * Thread resolution is best-effort: if the context store is unavailable,
 * chat degrades to the legacy history path instead of failing.
 *
 * SECURITY:
 * - The user id comes from `getAuth(req)` (verified bearer token), never
 *   from the request body (the body schema has no `user_id` field).
 * - A client-supplied `threadId` is only honored when it belongs to the
 *   verified user (context.service scopes every query by user_id + RLS).
 * - The same user-scoped Supabase client flows into the AI service, so any
 *   `create_task` tool call runs under the authenticated identity + RLS.
 */

import type { Request, Response, NextFunction } from 'express';
import { chatRequestSchema } from '../../../shared/schemas.js';
import * as aiService from '../services/ai.service.js';
import * as MemoryService from '../services/memory.service.js';
import * as contextService from '../services/context.service.js';
import * as knowledgeService from '../services/knowledge.service.js';
import { searchWeb } from '../services/search.service.js';
import {
  shouldGateToolsForFollowUp,
  isFactualFollowUp,
  buildContextualSearchQuery,
  isPureActionIntent,
  isTaskReminderActionIntent,
  ACTION_RAG_SCORE_THRESHOLD,
} from '../services/intent.service.js';
import {
  executeDeterministicTaskReminder,
  buildDeterministicReply,
} from '../services/action-fallback.service.js';
import { GEMINI_API_KEY_HEADER, normalizeGeminiApiKey } from '../services/byok.service.js';
import {
  shouldAutoExtract,
  autoExtractAndSave,
} from '../services/auto-extraction.service.js';
import {
  findUrlsInMessage,
  importFromUrl,
  NotesImportError,
} from '../services/notes-import.service.js';
import {
  parseSlashCommand,
  executeSlashCommand,
  type SlashCommand,
} from '../services/slash-commands.js';
import { getAuth, getDb } from '../middleware/auth.middleware.js';
import type { ChatResponse } from '../../../shared/types.js';

export async function chatHandler(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    // 1. Verified identity + user-scoped DB client (from auth middleware).
    const { userId } = getAuth(req);
    const db = getDb(req);

    // 2. Validate the payload with Zod (strips unknown keys like user_id).
    const parsed = chatRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid chat payload', details: parsed.error.flatten() });
      return;
    }
    const userMessage = parsed.data.message;

    // BYOK: optional per-request Gemini key from the x-gemini-api-key
    // header. Used for this request's Gemini calls ONLY — never logged,
    // never persisted (not in messages/threads/memory). Malformed values
    // normalize to null and the server key / Ollama path applies.
    const byokGeminiApiKey = normalizeGeminiApiKey(req.get(GEMINI_API_KEY_HEADER));

    // 3. Persist the user's message to the legacy store (best-effort;
    //    its id is the provenance anchor for memory extraction/tools).
    const messageId = await aiService.saveMessage(db, userId, 'user', userMessage);

    // 4. Resolve the conversation thread + rolling context (best-effort:
    //    context-store failures degrade to the legacy history path).
    let thread: contextService.ChatThread | null = null;
    let conversationContext: contextService.ConversationContext | null = null;
    try {
      thread = await contextService.getOrCreateActiveThread(db, userId, parsed.data.threadId ?? null);
      conversationContext = await contextService.buildConversationContext(db, userId, thread.id);
    } catch (err) {
      console.error(
        '[chat] thread context unavailable, falling back to legacy history:',
        err instanceof Error ? err.message : err,
      );
      thread = null;
      conversationContext = null;
    }

    // 5a. Slash-command fast path: /todo, /done, /search, /play, /open,
    //     /email, /note, /digest (and NL play/open intents) execute
    //     instantly without an LLM round-trip.
    const slash: SlashCommand | null = parseSlashCommand(userMessage);

    // ---------------------------------------------------------------------------
// Explicit note-creation intent: route directly to create_note even when
// the message contains task/reminder/schedule words (e.g. "Create a note
// titled 'DEEKSH AI Demo Script' with key points: 1) Hybrid RAG, 2)
// task & reminder scheduling").  This guard must precede the pureActionIntent
// / deterministic-task-reminder checks so that note-keywords don't
// incorrectly route to task creation.
// ---------------------------------------------------------------------------
const NOTE_INTENT_RE =
  /\b(create|save|add|write|make|take)\s+(a\s+)?(new\s+)?note\b/i;

/** True when the user message explicitly asks to create/save/write/take a note. */
export function isNoteCreationIntent(message: string): boolean {
  return NOTE_INTENT_RE.test(message);
}

// Pure task/reminder action intent ("add a … task … remind me …",
// no document reference): RAG injection is skipped entirely and the
// deterministic action fallback (below) creates the task/reminder
// without depending on the LLM emitting a tool call.
const pureActionIntent = !slash && isPureActionIntent(userMessage);

// If the user explicitly asks to create a note and used /note, handle it
// via the slash-command fast path.  We ingest the document and then
// continue so the LLM loop can still emit the create_note tool if desired.
if (!slash && isNoteCreationIntent(userMessage)) {
  const parsed = parseSlashCommand(userMessage);
  if (parsed?.kind === 'note' && parsed.title && parsed.content) {
    const db = getDb(req);
    const userId = getAuth(req).userId;
    try {
      await ingestDocument(db, userId, {
        title: parsed.title,
        content: parsed.content,
        sourceType: 'note',
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'unknown error';
      console.warn('[chat] note ingestion failed:', message);
    }
    // Continue so the LLM loop can still emit create_note tool if it chooses.
  }
}

    // 5a-bis. Seamless URL auto-ingest: a URL pasted into a regular chat
    //     message is indexed immediately (YouTube-aware, SSRF-guarded),
    //     noted in the thread, and its chunks ground THIS reply. Failures
    //     (blocked/unreachable) degrade to a brief `notice` — never crash.
    let autoIngestedHits: knowledgeService.KnowledgeSearchHit[] | null = null;
    let autoIngestNotice: string | undefined;
    if (!slash) {
      const pastedUrl = findUrlsInMessage(userMessage)[0];
      if (pastedUrl) {
        try {
          const imported = await importFromUrl(db, userId, pastedUrl);
          autoIngestedHits = await knowledgeService.getDocumentChunksById(
            db,
            userId,
            imported.docId,
            6,
          );
          if (thread) {
            try {
              await contextService.appendSystemNote(
                db,
                thread.id,
                userId,
                `🔗 Indexed “${imported.title}” — ${imported.chunksIndexed} chunk(s) indexed.`,
              );
            } catch {
              // Best-effort thread note.
            }
          }
        } catch (err) {
          autoIngestNotice = `🔗 Couldn't index that link: ${
            err instanceof NotesImportError ? err.message : 'unreachable.'
          }`;
          console.warn(
            '[chat] URL auto-ingest skipped (non-fatal):',
            err instanceof Error ? err.message : err,
          );
        }
      }
    }

    // 5b. Knowledge grounding (LLM turns only): search the user's saved
    //     notes/docs and inject strong hits as [N#] reference notes into
    //     the system context. Best-effort — never blocks or breaks chat.
    //     TOOL-GATING: when the question is clearly a note lookup (strong
    //     match + note phrasing, no action verbs), OR a conversational
    //     follow-up referencing prior turns (no explicit action cue),
    //     disable tools entirely so small local models answer directly
    //     from context/history instead of misfiring a tool call.
    let knowledgeContext: string | null = null;
    let webContext: string | null = null;
    let disableTools = false;
    if (!slash && !pureActionIntent) {
      try {
        const hits = await knowledgeService.searchKnowledge(db, userId, userMessage, 3);
        // Action intents that DO reference a document face the strict
        // 0.62 relevance floor; ordinary questions keep the default.
        const scoreFloor = isTaskReminderActionIntent(userMessage)
          ? ACTION_RAG_SCORE_THRESHOLD
          : knowledgeService.KNOWLEDGE_SCORE_THRESHOLD;
        const relevant = hits.filter((h) => h.score >= scoreFloor);
        if (relevant.length > 0) {
          knowledgeContext = relevant
            .map((h, i) => `[N${i + 1}] ${h.title}: ${h.snippet}`)
            .join('\n');
        }

        const NOTE_INTENT_RE =
          /\b(from my notes?|in my notes?|from my docs?|in my documents?|according to my notes?|what did i write|saved note)\b/i;
        const ACTION_VERB_RE = /\b(add|create|remind|play|open|email|send)\b/i;
        const topScore = hits[0]?.score ?? 0;
        disableTools =
          topScore >= 0.55 &&
          NOTE_INTENT_RE.test(userMessage) &&
          !ACTION_VERB_RE.test(userMessage);

        // Generic document-reference fallback ("what is there in the
        // pdf?", "summarize Deekshith.pdf"): content-free questions fall
        // below vector/keyword thresholds even right after a successful
        // upload. When the message references an uploaded document and
        // nothing stronger matched (or a filename was named), inject the
        // latest/matching document's opening chunks as [N#] context and
        // answer directly (tools gated unless an action verb is present).
        const docCue = knowledgeService.extractDocumentCue(userMessage);
        if (docCue) {
          const cueHits = await knowledgeService.fetchLatestDocumentChunks(db, userId, {
            filename: docCue.filename,
            extension: docCue.extension,
            limit: 6,
          });
          if (cueHits.length > 0 && (docCue.filename !== null || relevant.length === 0)) {
            knowledgeContext = cueHits
              .map((h, i) => `[N${i + 1}] ${h.title}: ${h.snippet}`)
              .join('\n');
            if (!ACTION_VERB_RE.test(userMessage)) {
              disableTools = true;
            }
          }
        }

        // Just-ingested chat URL wins: ground this very reply in its
        // chunks (direct answer unless the user asked for an action).
        if (autoIngestedHits && autoIngestedHits.length > 0) {
          knowledgeContext = autoIngestedHits
            .map((h, i) => `[N${i + 1}] ${h.title}: ${h.snippet}`)
            .join('\n');
          if (!ACTION_VERB_RE.test(userMessage)) {
            disableTools = true;
          }
        }
      } catch (err) {
        console.warn(
          '[chat] knowledge search skipped (non-fatal):',
          err instanceof Error ? err.message : err,
        );
      }

      // Follow-up questions ("which of those…", "tell me more about #3")
      // answer from loaded history — no task routing, no fresh search.
      if (!disableTools && shouldGateToolsForFollowUp(userMessage)) {
        disableTools = true;
      }

      // Factual follow-ups ("which of those were directed by Sukumar?")
      // still need grounding: run a CONTEXTUALIZED web search (prior
      // topic + follow-up core) and inject [S#] results — task tools
      // stay gated off, so the model cross-checks history against fresh
      // sources instead of guessing directors/dates from memory.
      if (disableTools && isFactualFollowUp(userMessage)) {
        try {
          const recent = conversationContext?.recentMessages ?? [];
          const priorAssistant =
            [...recent].reverse().find((m) => m.role === 'assistant')?.content ?? null;
          const priorUser =
            [...recent].reverse().find((m) => m.role === 'user')?.content ?? null;
          const contextualQuery = buildContextualSearchQuery(
            userMessage,
            priorUser,
            priorAssistant,
          );
          if (contextualQuery) {
            const results = await searchWeb(contextualQuery, 5);
            if (results.length > 0) {
              webContext = results
                .map((r, i) => `[S${i + 1}] ${r.title} (${r.url}): ${r.snippet}`)
                .join('\n');
            }
          }
        } catch (err) {
          console.warn(
            '[chat] follow-up web search skipped (non-fatal):',
            err instanceof Error ? err.message : err,
          );
        }
      }
    }

    // 5b-bis. Deterministic action fallback: for pure task/reminder
    //     commands, parse title/priority/due/offset from the user's own
    //     words and persist directly — the LLM tool layer is bypassed, so
    //     a model that fails to emit `create_task` (or stamps a cutoff
    //     year) can no longer leave the user with a hallucinated
    //     confirmation and unchanged counters. Unparseable shapes fall
    //     through to the LLM path below.
    let deterministicResponse: ChatResponse | null = null;
    if (pureActionIntent) {
      try {
        const det = await executeDeterministicTaskReminder(db, userId, userMessage);
        if (det) {
          deterministicResponse = {
            reply: buildDeterministicReply(det),
            model: 'deterministic-action',
            document_context_used: false,
            tasks_changed: true,
            createdTasks: [
              {
                id: det.task.id,
                title: det.task.title,
                priority: det.task.priority,
                status: det.task.status,
                due_date: det.task.due_date,
              },
            ],
            ...(det.reminder
              ? {
                  createdReminders: [
                    {
                      id: det.reminder.id,
                      title: det.reminder.title,
                      reminder_at: det.reminder.reminder_at,
                      status: det.reminder.status,
                      task_id: det.reminder.task_id,
                    },
                  ],
                }
              : {}),
          };
        }
      } catch (err) {
        console.warn(
          '[chat] deterministic action fallback failed (non-fatal, LLM path continues):',
          err instanceof Error ? err.message : err,
        );
      }
    }

    // 5c. Otherwise run the OpenAI chat + tool-calling loop, injecting
    //     the thread's rolling summary (system context) + recent turns.
    const baseResponse: ChatResponse = slash
      ? await executeSlashCommand(db, userId, slash)
      : deterministicResponse ?? (await aiService.chat(db, userId, userMessage, messageId ?? null, {
          documentIds: parsed.data.document_ids,
          useDocuments: parsed.data.use_documents,
          ...(knowledgeContext ? { knowledgeContext } : {}),
          ...(byokGeminiApiKey ? { geminiApiKey: byokGeminiApiKey } : {}),
          ...(webContext ? { webContext } : {}),
          ...(disableTools ? { disableTools: true } : {}),
          ...(thread && conversationContext
            ? {
                threadId: thread.id,
                rollingSummary: conversationContext.rollingSummary,
                // Empty thread (first turn, e.g. right after this rollout):
                // omit recentMessages so chat() falls back to the legacy
                // messages-table history instead of an empty transcript.
                ...(conversationContext.recentMessages.length > 0
                  ? { recentMessages: conversationContext.recentMessages }
                  : {}),
              }
            : {}),
        }));

    // 5d. Inline auto-extraction (LLM turns only): durable personal facts
    //     from substantive user turns are saved (or contradiction-updated)
    //     and reported as `memoriesSaved` for the UI pill. Best-effort —
    //     any failure leaves the response untouched. The BYOK key (when
    //     present) drives the extraction call via the shared provider.
    let memoriesSaved: ChatResponse['memoriesSaved'];
    if (!slash && shouldAutoExtract(userMessage)) {
      try {
        const saved = await autoExtractAndSave(db, userId, userMessage, {
          sourceMessageId: messageId ?? null,
          geminiApiKey: byokGeminiApiKey,
        });
        if (saved.length > 0) memoriesSaved = saved;
      } catch (err) {
        console.warn(
          '[chat] auto-extraction skipped (non-fatal):',
          err instanceof Error ? err.message : err,
        );
      }
    }

    const response: ChatResponse = {
      ...(thread ? { ...baseResponse, threadId: thread.id } : baseResponse),
      ...(memoriesSaved ? { memoriesSaved, savedMemories: memoriesSaved } : {}),
      ...(autoIngestNotice ? { notice: autoIngestNotice } : {}),
    };

    // 6. Persist the assistant's reply (legacy store, best-effort).
    const assistantId = await aiService.saveMessage(db, userId, 'assistant', response.reply);
    void assistantId;

    // 7. Persist the full turn to the thread store (incl. fast-path
    //    turns, so the model knows what actions were just executed) and
    //    kick off background rolling summarization when due. Never
    //    blocks or breaks the response.
    // Capture title state BEFORE appendTurn overwrites the row with its
    // raw first-message placeholder (the snapshot object may alias it).
    const hadTitleBeforeTurn = Boolean(thread?.title);
    if (thread) {
      try {
        await contextService.appendTurn(db, thread.id, userId, userMessage, {
          content: response.reply,
          clientActions: response.client_actions ?? null,
          sources: response.sources ?? null,
        });
        contextService.maybeSummarizeThread(db, userId, thread.id);
      } catch (err) {
        console.error(
          '[chat] failed to persist thread turn (non-fatal):',
          err instanceof Error ? err.message : err,
        );
      }
    }

    // 7b. Smart thread title: on a thread's first exchange (snapshot title
    //     still null), generate a crisp 3–5 word title (fast LLM with
    //     heuristic fallback), persist it over appendTurn's raw-truncation
    //     placeholder, and return it as `threadTitle` for instant sidebar
    //     updates. Best-effort — never blocks or breaks the response.
    let threadTitle: string | undefined;
    if (thread && !hadTitleBeforeTurn && !slash && !deterministicResponse) {
      try {
        const generated = await contextService.generateSmartThreadTitle(
          db,
          userId,
          thread.id,
          userMessage,
          response.reply,
          { geminiApiKey: byokGeminiApiKey },
        );
        if (generated) threadTitle = generated;
      } catch (err) {
        console.warn(
          '[chat] thread title generation skipped (non-fatal):',
          err instanceof Error ? err.message : err,
        );
      }
    }

    // 8. Consent-gated durable extraction (Milestone 4.1 — Task C):
    //    enqueues ONLY when automatic_memory_extraction is ON; never blocks
    //    the response, never runs when consent is off (default).
    if (messageId) {
      void MemoryService.enqueueMemoryExtraction(db, userId, messageId);
    }

    res.status(200).json(threadTitle ? { ...response, threadTitle } : response);
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/chat/stream — SSE transport over the exact same pipeline as
 * POST /api/chat (identity, BYOK, auto-ingest, auto-memory extraction,
 * thread persistence). The shared handler runs to completion and its
 * JSON payload is emitted as a single buffered `event: done` SSE frame
 * (token streaming is not used by the providers today), so stream
 * clients receive `savedMemories`/`threadTitle` exactly like REST.
 * Errors thrown inside the handler still flow through next(err) to the
 * standard error middleware.
 */
export async function chatStreamHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  let statusCode = 200;
  let body: unknown = null;
  const captureRes = {
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(payload: unknown) {
      body = payload;
      return this;
    },
  } as unknown as Response;

  await chatHandler(req, captureRes, next);
  if (body === null) return; // error already handled via next(err)

  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.write(`event: done\ndata: ${JSON.stringify(body)}\n\n`);
  res.end();
}

/**
 * GET /api/chat/history?threadId=…
 * Returns the resolved thread + its full transcript (oldest → newest,
 * including client_actions/sources) for reload hydration.
 */
export async function getChatHistoryHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const { userId } = getAuth(req);
    const db = getDb(req);
    const threadIdParam =
      typeof req.query.threadId === 'string' && req.query.threadId.length > 0
        ? req.query.threadId
        : null;

    const thread = await contextService.getOrCreateActiveThread(db, userId, threadIdParam);
    const messages = await contextService.listThreadMessages(db, userId, thread.id);

    res.status(200).json({
      thread: {
        id: thread.id,
        title: thread.title,
        created_at: thread.created_at,
        updated_at: thread.updated_at,
      },
      messages,
    });
  } catch (err) {
    next(err);
  }
}

/** POST /api/chat/threads — start a fresh conversation ("New Chat"). */
export async function createThreadHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const { userId } = getAuth(req);
    const db = getDb(req);
    const thread = await contextService.createThread(db, userId);

    res.status(201).json({
      threadId: thread.id,
      thread: {
        id: thread.id,
        title: thread.title,
        created_at: thread.created_at,
        updated_at: thread.updated_at,
      },
    });
  } catch (err) {
    next(err);
  }
}

/** GET /api/chat/threads — the user's threads, most recent first. */
export async function listThreadsHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const { userId } = getAuth(req);
    const db = getDb(req);
    const threads = await contextService.listUserThreads(db, userId);
    res.status(200).json({ threads });
  } catch (err) {
    next(err);
  }
}

/** DELETE /api/chat/threads/:id — 200 when deleted, 404 otherwise. */
export async function deleteThreadHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const { userId } = getAuth(req);
    const db = getDb(req);
    const threadId = req.params.id;
    if (!threadId) {
      res.status(404).json({ error: 'Thread not found' });
      return;
    }

    const deleted = await contextService.deleteUserThread(db, userId, threadId);
    if (!deleted) {
      res.status(404).json({ error: 'Thread not found' });
      return;
    }
    res.status(200).json({ success: true });
  } catch (err) {
    next(err);
  }
}
