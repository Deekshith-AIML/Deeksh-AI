/**
 * services/ai.service.ts
 * ----------------------
 * Google Gemini integration via its OpenAI-compatible endpoint
 * (`https://generativelanguage.googleapis.com/v1beta/openai/`), using the
 * existing `openai` npm SDK. Tool calling (function calling) keeps the
 * standard OpenAI wire format: `tools`, `tool_choice`, assistant
 * `tool_calls`, and `role: 'tool'` result messages — all supported by the
 * Gemini compatibility layer, so no request-shape changes were required.
 * Gemini-only OpenAI fields (`parallel_tool_calls`, `response_format`,
 * `logprobs`, …) are deliberately never sent.
 *
 * Flow:
 *   1. Build the message array (system prompt + server-loaded history +
 *      latest user message).
 *   2. Call `chat.completions.create` with the `create_task` tool.
 *   3. If the model returns `tool_calls`, validate every argument with Zod,
 *      execute the tool against Supabase using the *authenticated* user's
 *      identity, feed the result back, and repeat — bounded to
 *      MAX_TOOL_ROUNDS iterations so a misbehaving model cannot loop.
 *   4. Return the final natural-language reply.
 *
 * SECURITY INVARIANTS:
 * - The model can never choose which user's data it touches: `userId` is a
 *   function parameter supplied by the auth middleware (via the controller),
 *   and any `user_id` the model puts in tool arguments is stripped by the
 *   Zod schema before execution.
 * - Tool results are honest: a database failure is reported to the model as
 *   `success: false` and is never summarized as a completed task.
 * - Upstream Gemini failures become a sanitized `AiServiceError` (429/502/504)
 *   — raw SDK errors are logged (with API keys redacted), never returned to
 *   clients.
 */

import OpenAI from 'openai';
import type {
  ChatCompletionMessage,
  ChatCompletionMessageParam,
  ChatCompletionMessageToolCall,
  ChatCompletionTool,
} from 'openai/resources/chat/completions';
import type { SupabaseClient } from '@supabase/supabase-js';
import { buildSystemPrompt } from '../prompts/system.prompt.js';
import { createTaskToolArgsSchema, saveMemoryToolArgsSchema, MEMORY_CATEGORIES, updateTaskSchema, emailSendSchema } from '../../../shared/schemas.js';
import * as taskService from './task.service.js';
import * as reminderService from './reminder.service.js';
import * as dateService from './date.service.js';
import * as memoryService from './memory.service.js';
import { embed } from './embedding.service.js';
import { classifyProviderFailure } from './provider-errors.js';
import * as documentRetrieval from './documents/retrieval.service.js';
import { getDocumentsConfig } from '../config/documents.config.js';
import { validateCitations, buildSourceMap } from './documents/citation.service.js';
import { searchWeb } from './search.service.js';
import { resolveMediaTrack, type MediaPlatform } from './media.service.js';
import { resolveTargetUrl } from './url.service.js';
import { validateEmailDraft } from './email.service.js';
import {
  normalizeGeminiApiKey,
  DEFAULT_GEMINI_MODEL,
  resolveConfiguredGeminiModel,
  discoverGenerateContentFlashModels,
  getResolvedGeminiModel,
  setResolvedGeminiModel,
  clearResolvedGeminiModel,
} from './byok.service.js';

export { DEFAULT_GEMINI_MODEL };
import type { ChatResponse, ClientAction, CreatedReminderRef, CreatedTaskRef, DocumentSource, MessageRole, Task } from '../../../shared/types.js';
import {
  ACTION_RAG_SCORE_THRESHOLD,
  isPureActionIntent,
  isTaskReminderActionIntent,
} from './intent.service.js';

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

/**
 * Gemini's OpenAI-compatible base URL. The `openai` SDK appends
 * `chat/completions` to this prefix, producing
 * `https://generativelanguage.googleapis.com/v1beta/openai/chat/completions`.
 * The SDK authenticates with `Authorization: Bearer <GEMINI_API_KEY>`, which
 * the Gemini compatibility endpoint accepts.
 */
export const GEMINI_OPENAI_BASE_URL =
  'https://generativelanguage.googleapis.com/v1beta/openai/';

/**
 * Default Gemini model comes from byok.service (shared resolution chain
 * with key verification): current Flash default when `GEMINI_MODEL` is
 * unset, with runtime discovery+cache when it 404s. Re-exported above.
 */

/** Ollama OpenAI-compatible base URL (local). */
export const OLLAMA_OPENAI_BASE_URL =
  'http://localhost:11434/v1/';

/** Default Ollama chat model for fallback. */
export const DEFAULT_OLLAMA_MODEL = 'mistral:latest';

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const GEMINI_MODEL = resolveConfiguredGeminiModel();
/** Optional override (e.g. regional endpoints or a local mock server). */
const GEMINI_BASE_URL = process.env.GEMINI_BASE_URL ?? GEMINI_OPENAI_BASE_URL;

const OLLAMA_BASE_URL = process.env.OLLAMA_BASE_URL ?? OLLAMA_OPENAI_BASE_URL;
const OLLAMA_MODEL = process.env.OLLAMA_MODEL ?? DEFAULT_OLLAMA_MODEL;

if (!GEMINI_API_KEY) {
  throw new Error('Missing required environment variable: GEMINI_API_KEY');
}

// ---------------------------------------------------------------------------
// LLM provider selection (decoupled from NODE_ENV)
// ---------------------------------------------------------------------------

/** Accepted values of the `LLM_PROVIDER` environment variable. */
export type LlmProviderChoice = 'auto' | 'gemini' | 'ollama' | 'mock';

/** What `LLM_PROVIDER` actually resolves to for a given request. */
export type ResolvedLlmProvider = 'gemini' | 'ollama' | 'mock';

/**
 * Resolve the chat/LLM provider from `LLM_PROVIDER` (default `auto`).
 *
 *   auto    NODE_ENV=test → `mock` (the regression suite replaces the
 *           `openai` module with a test double, so no live call happens);
 *           otherwise → `gemini` WITH the existing Ollama fallback rules.
 *   gemini  Gemini only — never falls back.
 *   ollama  Ollama only — the Gemini call is skipped entirely, so a broken
 *           or missing Gemini key cannot cost ~5s of latency first.
 *   mock    Offline: never contacts a live provider (see
 *           `createCompletionWithFallback` for the test-environment nuance).
 *
 * Read on every request (not at module load) so tests and operators can
 * change it without restarting the process.
 */
export function resolveLlmProvider(): ResolvedLlmProvider {
  const raw = (process.env.LLM_PROVIDER ?? 'auto').trim().toLowerCase();

  if (raw === '' || raw === 'auto') {
    return process.env.NODE_ENV === 'test' ? 'mock' : 'gemini';
  }
  if (raw === 'gemini' || raw === 'ollama' || raw === 'mock') {
    return raw;
  }
  // Misconfiguration: the offending value appears only in server-side logs
  // (expose=false keeps it off API responses) — it is a provider name,
  // never a credential, so it is safe in server logs but pointless for
  // clients that can only retry.
  throw new AiServiceError(
    `LLM_PROVIDER is misconfigured: "${raw}" (expected auto|gemini|ollama|mock).`,
    500,
    false,
    false,
    false,
  );
}

/**
 * Explicit client options so a hung upstream cannot hang the request
 * indefinitely: 30s timeout, one retry for transient failures.
 */
/** Build a Gemini client for an explicit key (BYOK per-request path). */
export function createGeminiClient(apiKey: string): OpenAI {
  return new OpenAI({
    apiKey,
    baseURL: GEMINI_BASE_URL,
    timeout: 30_000,
    maxRetries: 1,
  });
}

const gemini = createGeminiClient(GEMINI_API_KEY);

/**
 * Gemini client for one request: a fresh client carrying the caller's
 * BYOK key when supplied (never cached, shared, logged, or persisted),
 * otherwise the shared server-key client.
 */
export function getGeminiClient(apiKeyOverride?: string | null): OpenAI {
  const key = normalizeGeminiApiKey(apiKeyOverride);
  return key ? createGeminiClient(key) : gemini;
}

/**
 * Ollama client for fallback. No API key needed for local Ollama.
 * Longer timeout for cold model loads.
 *
 * Constructed LAZILY on the first eligible fallback: deployments that never
 * fall back should not pay for an unused client (and tests that inspect the
 * constructor order still see Gemini first).
 */
let ollamaClient: OpenAI | null = null;
function getOllamaClient(): OpenAI {
  if (!ollamaClient) {
    ollamaClient = new OpenAI({
      apiKey: 'ollama', // dummy key; Ollama ignores it
      baseURL: OLLAMA_BASE_URL,
      timeout: 170_000, // < client's 180s budget (cold load + long synthesis)
      maxRetries: 0,
    });
  }
  return ollamaClient;
}

/**
 * Which provider was used for the last successful request.
 * Used for observability/debugging.
 */
export let lastUsedProvider: 'gemini' | 'ollama' | 'mock' | null = null;

/**
 * Upper bound on model↔tool round trips per chat request.
 * Without a bound, a model stuck in a tool-call loop could hammer the
 * database indefinitely (cost + DoS vector).
 */
export const MAX_TOOL_ROUNDS = 3;

/** Upper bound on tool calls executed within a single round. */
export const MAX_TOOL_CALLS_PER_ROUND = 5;

// ---------------------------------------------------------------------------
// Error type for upstream AI failures
// ---------------------------------------------------------------------------

/**
 * AI-side failure with a client-safe message.
 * `expose: true` tells the app error handler that `message` is already
 * safe to send to clients (it never contains raw Gemini error bodies or
 * credentials).
 */
export class AiServiceError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 502,
    public readonly expose = true,
    /** Whether this error is eligible for fallback to another provider. */
    public readonly fallbackEligible: boolean = false,
    /**
     * Whether retrying this exact failure could succeed without a
     * configuration change. 400/401/403/404 configuration failures are
     * `false` so callers can fail fast instead of looping; transient
     * 429/5xx/timeout failures are `true`.
     */
    public readonly retryable: boolean = statusCode === 429 || statusCode === 504 || statusCode >= 500,
    /**
     * True when Gemini reported the requested model itself unavailable
     * (404/NOT_FOUND) — drives the discovery-retry loop in
     * createCompletionWithProvider (try other Flash models for the key).
     */
    public readonly modelUnavailable: boolean = false,
  ) {
    super(message);
    this.name = 'AiServiceError';
  }
}

// ---------------------------------------------------------------------------
// Tool definition
// ---------------------------------------------------------------------------

/**
 * Tool #1 exposed to the model. Note there is deliberately no
 * `user_id` property in the schema: the model has no way to express
 * "create this task for someone else".
 */
const createTaskTool: ChatCompletionTool = {
  type: 'function',
  function: {
    name: 'create_task',
    description:
      "Create a new task in the user's task list. Use this whenever the user asks to create, add, or remember a task. Set reminder_at ONLY when the user explicitly asks to be reminded or notified — a due date is not a reminder.",
    parameters: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description: 'A short, clear title for the task (e.g. "<task_title>").',
        },
        priority: {
          type: 'string',
          enum: ['low', 'medium', 'high'],
          description: 'Priority level. Defaults to "medium" if not specified.',
        },
        due_date: {
          type: 'string',
          description:
            'Optional due date. Pass the user\'s EXACT phrase verbatim (e.g. "tomorrow 6 PM", "next Friday at 5 PM", "in 2 hours", "today at 8pm") or an ISO-8601 timestamp (e.g. "2026-10-23T09:00:00Z"). The SERVER resolves phrases against the live current date/time in Asia/Kolkata — never compute a year yourself. Omit if the user did not mention a deadline.',
        },
        reminder_at: {
          type: 'string',
          description:
            'Optional reminder delivery time. Set ONLY when the user explicitly asks to be reminded/notified. Pass the user\'s exact phrase (e.g. "tomorrow at 9 AM", "in 2 hours", "day after tomorrow") or an ISO-8601 timestamp with offset (e.g. "2026-10-24T18:00:00+05:30"). For "remind me 1 hour before", pass reminder_at VERBATIM as "1 hour before" — the SERVER subtracts it from due_date. The server resolves phrases authoritatively in Asia/Kolkata (date-only defaults to 09:00). Omit when no reminder was requested — never invent one, and never reuse due_date as a reminder.',
        },
        recurrence: {
          type: 'string',
          enum: ['none', 'weekly'],
          description:
            'Set to "weekly" ONLY when the user explicitly asks for a repeating reminder (e.g. "every Monday at 8 AM"). Recurring reminders are NOT yet supported: the server schedules the NEXT occurrence only and will tell the user it is one-time. Do not set recurrence for one-time reminders.',
        },
      },
      required: ['title'],
    },
  },
};

/**
 * Tool #7 (Pass 3): explicit note creation.
 *
 * When the user explicitly asks to create/write/save a note, this tool
 * persists it directly to the knowledge_docs table (same as /api/knowledge
 * and /note slash command). RAG citation injection is suppressed on the
 * confirmation reply so the note text does not leak into subsequent chat
 * answers unless the user explicitly requests it.
 *
 * The model has no way to pass `user_id` — it always comes from the
 * verified bearer token + RLS.
 */
const createNoteTool: ChatCompletionTool = {
  type: 'function',
  function: {
    name: 'create_note',
    description:
      "Create a new note in the user's knowledge base. Use this whenever the user explicitly asks to create, write, save, or add a note. The note content is stored in the Notes & Docs panel and becomes available as [N#] citations in future chat. RAG citation injection is suppressed on the confirmation reply.",
    parameters: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description: 'A short, clear title for the note (e.g. "<note_title>").',
        },
        content: {
          type: 'string',
          description: 'The body / key points of the note (e.g. "Hybrid RAG, task & reminder scheduling").',
        },
      },
      required: ['title', 'content'],
    },
  },
};

/**
 * Tool #3 (Milestone 5 — Task E): update an existing task.
 *
 * Supports updating title, priority, status, and due_date.
 * Tasks are identified by UUID when the user provides it, or by exact
 * title match within the authenticated user's task list. Ownership is
 * always enforced server-side via the verified `userId`.
 *
 * The model should prefer passing a task ID when the user references a
 * task by number or when the task is already known. When only a title
 * is available, the server resolves it against the user's current task
 * list — this makes commands like "Mark Buy groceries as completed"
 * and "Move my SQL practice task to in progress" work reliably.
 *
 * At least one field must be provided. Unknown keys (including any
 * `user_id` the model might inject) are stripped by the Zod schema
 * before the database operation.
 */
const updateTaskTool: ChatCompletionTool = {
  type: 'function',
  function: {
    name: 'update_task',
    description:
      "Update an existing task in the user's task list. Use this whenever the user asks to change a task's title, priority, status, or due date. " +
      'Tasks are identified by UUID when the user provides it, or by exact title match within the user\'s own task list. ' +
      'Ownership is always enforced server-side; the model cannot update another user\'s task.',
    parameters: {
      type: 'object',
      properties: {
        task_id: {
          type: 'string',
          description:
            'Optional UUID of the task to update. When omitted, the server resolves the task by exact title match within the authenticated user\'s list.',
        },
        title: {
          type: 'string',
          description:
            'A short, clear title for the task (e.g. "<task_title>"). When combined with task_id, this is only used for identification when task_id is absent.',
        },
        priority: {
          type: 'string',
          enum: ['low', 'medium', 'high'],
          description:
            'Priority level. Defaults to "medium" if not specified. Omit when only changing status or due_date.',
        },
        status: {
          type: 'string',
          enum: ['todo', 'in_progress', 'done'],
          description:
            'Current lifecycle status. Set to "todo", "in_progress", or "done" to transition the task between states.',
        },
        due_date: {
          type: 'string',
          description:
            'Optional due date. Pass the user\'s EXACT phrase verbatim (e.g. "tomorrow 6 PM", "next Friday at 5 PM", "in 2 hours") or an ISO-8601 timestamp (e.g. "2026-10-23T09:00:00Z"). The SERVER resolves phrases against the live current date/time — never compute a year yourself. Omit if the user did not mention a deadline.',
        },
      },
      required: ['title'],
    },
  },
};

/**
 * Execute a single `update_task` tool call.
 *
 * @param client User-scoped Supabase client (verified user's JWT).
 * @param userId Verified authenticated user id — the ONLY source of ownership.
 * @param rawArgs Raw JSON string produced by the model.
 * @returns JSON string fed back to the model as the tool message. Always
 *          reflects the true outcome of the database operation.
 */
async function executeUpdateTask(
  client: SupabaseClient,
  userId: string,
  rawArgs: string,
): Promise<string> {
  // 1. Parse JSON safely.
  let json: unknown;
  try {
    json = JSON.parse(rawArgs);
  } catch {
    return JSON.stringify({
      success: false,
      error: 'Invalid JSON arguments provided to update_task.',
    });
  }

  // 1b. Relative due-date phrases ("tomorrow 6 PM") are resolved to ISO
  //     BEFORE the shared REST schema sees them (that schema requires
  //     offset-datetime for API clients; the chat tool accepts phrases).
  //     Unparseable phrases stay untouched and fail schema validation.
  if (json !== null && typeof json === 'object' && !Array.isArray(json)) {
    const rec = json as Record<string, unknown>;
    if (typeof rec.due_date === 'string') {
      const resolvedDue = dateService.resolveDueDateTime(rec.due_date);
      if (resolvedDue.ok) rec.due_date = resolvedDue.date.toISOString();
    }
  }

  // 2. Validate with Zod. Unknown keys (including any `user_id` the model
  //    might inject) are stripped, so they can never reach the service.
  const parsed = updateTaskSchema.safeParse(json);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => i.path + ': ' + i.message)
      .join(', ');
    return JSON.stringify({
      success: false,
      error: `Invalid update_task arguments: ${issues}`,
    });
  }

  // 3. Destructure validated fields. title is always present (schema requires it).
  const { task_id, title, priority, status, due_date } = parsed.data as {
    task_id?: string;
    title: string;
    priority?: string;
    status?: string;
    due_date?: string | null;
  };

  // 4. Resolve the task_id if provided, otherwise resolve by exact title
  //    match within the user's task list. The model must not be able to
  //    update another user's task — the server always scopes by userId.
  let resolvedTaskId = task_id;
  if (!resolvedTaskId) {
    // Search user's tasks for one with matching title (case-sensitive exact)
    const { data: tasks, error } = await client
      .from('tasks')
      .select('id')
      .eq('user_id', userId)
      .ilike('title', title)
      .limit(1);

    if (error) {
      return JSON.stringify({
        success: false,
        error: `Failed to resolve task by title: ${error.message}`,
      });
    }
    if (!tasks || tasks.length === 0) {
      return JSON.stringify({
        success: false,
        error: `No task found with title "${title}".`,
      });
    }
    resolvedTaskId = tasks[0]!.id;
  }

  // 5. Build the patch object, skipping undefined values. Due dates go
  //    through the same deterministic resolver as create_task (relative
  //    phrases + stale-year repair) instead of being stored raw.
  const patch: Record<string, unknown> = {};
  if (title !== undefined) patch.title = title;
  if (priority !== undefined) patch.priority = priority;
  if (status !== undefined) patch.status = status;
  if (due_date !== undefined) {
    if (due_date === null) {
      patch.due_date = null;
    } else {
      const resolvedDue = dateService.resolveDueDateTime(String(due_date));
      if (!resolvedDue.ok) {
        return JSON.stringify({
          success: false,
          error: `Invalid due_date: ${resolvedDue.message} Please provide a valid future date for the task.`,
        });
      }
      patch.due_date = resolvedDue.date.toISOString();
    }
  }

  if (Object.keys(patch).length === 0) {
    return JSON.stringify({
      success: false,
      error: 'No fields provided to update.',
    });
  }

  // 6. Execute the update, scoped by both task_id and user_id.
  const { data, error } = await client
    .from('tasks')
    .update(patch)
    .eq('id', resolvedTaskId)
    .eq('user_id', userId)
    .select()
    .maybeSingle();

  if (error) {
    return JSON.stringify({
      success: false,
      error: `Failed to update task: ${error.message}`,
    });
  }

  if (!data) {
    return JSON.stringify({
      success: false,
      error: 'Task not found after resolution.',
    });
  }

  // 7. Return the updated task as a JSON string for the model.
  return JSON.stringify({
    success: true,
    task: data as Task,
  });
}

/**
 * Tool #2 (Milestone 4.1 — Task C): explicit memory save. ONLY used when
 * the user directly asks the assistant to remember something ("remember
 * that…", "from now on…") — routine chat is NEVER auto-saved through this
 * tool (background extraction is a separate, consent-gated pipeline).
 *
 * There is deliberately no `user_id` property: ownership always comes from
 * the verified bearer token. Credentials are rejected server-side by the
 * `createMemory` auto-guard before anything is persisted.
 */
const saveMemoryTool: ChatCompletionTool = {
  type: 'function',
  function: {
    name: 'save_memory',
    description:
      "Save a durable fact about the user to their long-term memory. Call this ONLY when the user EXPLICITLY asks you to remember something (e.g. 'remember that I prefer Python', 'from now on call me Sam'). Do NOT use it for tasks or reminders (use create_task), and NEVER save passwords, API keys, tokens or other credentials.",
    parameters: {
      type: 'object',
      properties: {
        content: {
          type: 'string',
          description:
            'A concise standalone statement of the fact, third person (e.g. "User prefers Python for programming.").',
        },
        category: {
          type: 'string',
          enum: [...MEMORY_CATEGORIES],
          description: 'Memory category. Defaults to "other" if unsure.',
        },
        evidence: {
          type: 'string',
          description:
            "Optional VERBATIM span copied exactly from the user's message that justifies this memory. Omit when no exact span applies.",
        },
      },
      required: ['content'],
    },
  },
};

/**
 * Tool #4 (Pass 2): zero-cost live web search.
 *
 * Executes `searchWeb` (Tavily keyless/keyed, DuckDuckGo fallback, 15-min
 * cache) and feeds `[S#] Title (URL): snippet` lines back to the model so
 * answers about current events/prices/news are grounded in real sources.
 * Read-only and user-agnostic: no database access, no identity involved.
 */
const webSearchTool: ChatCompletionTool = {
  type: 'function',
  function: {
    name: 'web_search',
    description:
      'Search the live public web for current information (news, prices, releases, recent events — anything beyond your knowledge). Call this whenever the user asks about recent/current facts or explicitly asks you to search. Cite the returned [S#] markers in your reply.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'A short, keyword-style search query (e.g. "TypeScript 6 release date").',
        },
      },
      required: ['query'],
    },
  },
};

/**
 * Tool #5 (Pass 2): media playback.
 *
 * Executes `resolveMediaTrack` and attaches a PLAY_MEDIA client action to
 * the HTTP response so the web client opens its YouTube mini-player (or a
 * launch banner) automatically. The model-facing result is a short JSON
 * confirmation — never raw URLs the user must copy.
 */
const playMediaTool: ChatCompletionTool = {
  type: 'function',
  function: {
    name: 'play_media',
    description:
      'Play a song or video for the user (e.g. "play some lofi", "put on that song"). Resolves the track server-side and opens the player in the app automatically — just confirm the track title in your reply.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Song/video title or artist to play (e.g. "lofi beats to relax to").',
        },
        platform: {
          type: 'string',
          enum: ['youtube', 'spotify'],
          description: 'Playback platform. Defaults to "youtube" (embedded player); use "spotify" only when the user explicitly asks for Spotify.',
        },
      },
      required: ['query'],
    },
  },
};

/**
 * Tool #6: universal website launcher.
 *
 * Resolves the target server-side (shortcut dictionary → URL/domain
 * normalization → web search) and attaches an OPEN_URL client action so
 * the app opens the site in a new tab. The model never fabricates URLs.
 */
const openUrlTool: ChatCompletionTool = {
  type: 'function',
  function: {
    name: 'open_url',
    description:
      'Open a website or app for the user (e.g. "open github", "open my gmail", "open jiosaavn"). Resolves the destination server-side and opens it in a new tab automatically — just confirm briefly which site you opened.',
    parameters: {
      type: 'object',
      properties: {
        target: {
          type: 'string',
          description:
            'Site name, shortcut, or URL to open (e.g. "github", "youtube", "vercel.com", "https://leetcode.com/problems").',
        },
      },
      required: ['target'],
    },
  },
};

/**
 * Tool #7: draft-first outbound email.
 *
 * NEVER sends directly: validates the draft and attaches a CONFIRM_EMAIL
 * client action. The email is dispatched only after the user reviews the
 * draft card in the UI and presses Send (POST /api/email/send).
 */
const sendEmailTool: ChatCompletionTool = {
  type: 'function',
  function: {
    name: 'send_email',
    description:
      'Prepare an email draft for the user to review and send. Call this when the user asks to email/message someone. The draft appears in the app for the user to edit and confirm — you must NOT claim the email was sent; tell the user to review the draft and press Send.',
    parameters: {
      type: 'object',
      properties: {
        to: {
          type: 'string',
          description: 'Recipient email address (must be a valid email format).',
        },
        subject: {
          type: 'string',
          description: 'Email subject line (if the user did not specify one, write a sensible short subject).',
        },
        body: {
          type: 'string',
          description: 'Plain-text email body.',
        },
      },
      required: ['to', 'subject', 'body'],
    },
  },
};

// ---------------------------------------------------------------------------
// Tool execution
// ---------------------------------------------------------------------------

/**
 * Execute a single `create_task` tool call.
 *
 * @param client User-scoped Supabase client (verified user's JWT).
 * @param userId Verified authenticated user id — the ONLY source of ownership.
 * @param rawArgs Raw JSON string produced by the model.
 * @returns JSON string fed back to the model as the tool message. Always
 *          reflects the true outcome of the database operation.
 */
async function executeCreateTask(
  client: SupabaseClient,
  userId: string,
  rawArgs: string,
  userMessage?: string | null,
): Promise<string> {
  // 1. Parse JSON safely.
  let json: unknown;
  try {
    json = JSON.parse(rawArgs);
  } catch {
    return JSON.stringify({
      success: false,
      error: 'Invalid JSON arguments provided to create_task.',
    });
  }

  // 2. Validate with Zod. Unknown keys (including any `user_id` the model
  //    might inject) are stripped, so they can never reach the service.
  const parsed = createTaskToolArgsSchema.safeParse(json);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('; ');
    return JSON.stringify({ success: false, error: `Invalid arguments: ${issues}` });
  }

  const { title, priority } = parsed.data;

  // 3. Resolve the due date deterministically (backend source of truth).
  // The unified resolver handles every relative phrase the user/model can
  // produce — "tomorrow 6 PM" (no "at"), "next Friday at 5 PM", "in 2 hours",
  // "today at 8pm", bare weekdays, durations — against the live clock in
  // Asia/Kolkata, and repairs past-year (training-cutoff) timestamps to
  // their next occurrence instead of failing validation. The model passes
  // the phrase verbatim; it never computes a calendar itself.
  let dueDate: string | null = null;
  if (parsed.data.due_date) {
    const resolvedDue = dateService.resolveDueDateTime(parsed.data.due_date);
    if (!resolvedDue.ok) {
      return JSON.stringify({
        success: false,
        error: `Invalid due_date: ${resolvedDue.message} Please provide a valid future date for the task (e.g. "tomorrow 6 PM", "next Friday at 5 PM", or "2026-10-24T18:00:00+05:30").`,
      });
    }
    dueDate = resolvedDue.date.toISOString();

    // Stale-year rescue: the model stamped a past (training-cutoff) year
    // despite the live anchor. Its computed absolute date is unreliable —
    // re-read the due phrase from the USER's own message instead (the
    // phrase they actually said, resolved against the live clock). A
    // verbatim phrase needs no rescue and is never overridden. A model
    // due date that lands in the PAST is likewise rescued when the user
    // phrase resolves to a future instant.
    const yearMatch = /\b(20\d{2})\b/.exec(parsed.data.due_date);
    const modelYearStale =
      yearMatch !== null && Number(yearMatch[1]) < dateService.getCurrentIstYear();
    const modelDuePast =
      resolvedDue.date.getTime() <= new Date(dateService.getNowUtcString()).getTime();
    if ((modelYearStale || modelDuePast) && userMessage) {
      const phrase = dateService.extractRelativeDatePhrase(userMessage);
      if (phrase) {
        const rescued = dateService.resolveDueDateTime(phrase);
        if (
          rescued.ok &&
          (modelYearStale ||
            rescued.date.getTime() > new Date(dateService.getNowUtcString()).getTime())
        ) {
          dueDate = rescued.date.toISOString();
        }
      }
    }
  }

  // 3b. Resolve the OPTIONAL reminder time BEFORE any database write.
  //     A due date is NOT a reminder: reminder_at is only present when the
  //     user explicitly asked to be reminded. Invalid or past reminder
  //     times fail here with ZERO side effects (no orphan task rows).
  let reminderAtIso: string | null = null;
  let recurrenceNote: string | null = null;

  // Deterministic user-offset precedence: when the USER said "remind me
  // 1 hour before" and a due date exists, the intended reminder is
  // unambiguously due − offset. That wins over whatever absolute time the
  // model computed (local models stamp cutoff years on it, which then
  // reject as "in the past" and sink the whole task). The model's own
  // verbatim "1 hour before" resolves to the identical instant.
  const userOffsetMs =
    dueDate && userMessage ? dateService.extractBeforeOffsetMs(userMessage) : null;

  if (userOffsetMs !== null && dueDate) {
    const candidate = new Date(new Date(dueDate).getTime() - userOffsetMs);
    if (candidate.getTime() <= new Date(dateService.getNowUtcString()).getTime()) {
      return JSON.stringify({
        success: false,
        error: `That reminder time (${candidate.toISOString()}) is in the past. Please provide a valid future reminder time.`,
      });
    }
    reminderAtIso = candidate.toISOString();
    if (parsed.data.recurrence === 'weekly') {
      recurrenceNote =
        'Recurring reminders are not supported yet: only the NEXT occurrence was scheduled. Tell the user this reminder is currently one-time.';
    }
  } else if (parsed.data.reminder_at) {
    // `dueDate` anchors offset phrases: "1 hour before" → due − 1h. The
    // model passes the phrase verbatim and never computes timestamps.
    // A model reminder that resolves to the past is rescued by the user
    // offset above when present; otherwise it fails honestly (below).
    const resolvedReminder = dateService.resolveFutureReminderTime(
      parsed.data.reminder_at,
      dueDate ? new Date(dueDate) : undefined,
    );
    if (!resolvedReminder.ok) {
      return JSON.stringify({ success: false, error: resolvedReminder.message });
    }
    reminderAtIso = resolvedReminder.iso;

    if (parsed.data.recurrence === 'weekly') {
      // EXPLICIT handling (never silent): schedule the next occurrence
      // only and make sure the user is told recurrence is unsupported.
      recurrenceNote =
        'Recurring reminders are not supported yet: only the NEXT occurrence was scheduled. Tell the user this reminder is currently one-time.';
    }
  } else if (parsed.data.recurrence === 'weekly') {
    return JSON.stringify({
      success: false,
      error:
        'A recurring reminder was requested without a reminder time. Ask the user when the reminder should fire (e.g. "every Monday at 8 AM").',
    });
  }

  /**
   * Create the reminder for a task and return an honest outcome object.
   * Never throws — a reminder failure must not destroy the already
   * created task, but it must be reported truthfully to the model.
   */
  async function createReminderForTask(
    taskId: string,
  ): Promise<
    | { ok: true; reminder: { id: string; reminder_at: string; status: string }; created: boolean }
    | { ok: false; error: string }
  > {
    if (!reminderAtIso) return { ok: false, error: 'no reminder requested' };
    try {
      const { reminder, created } = await reminderService.createReminder(
        client,
        userId,
        {
          title,
          task_id: taskId,
          reminder_at: reminderAtIso,
          // Idempotency: identical tool retries must not stack reminders.
          idempotency_key: `ai:${taskId}:${reminderAtIso}`,
        },
      );
      return {
        ok: true,
        reminder: { id: reminder.id, reminder_at: reminder.reminder_at, status: reminder.status },
        created,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'unknown error';
      console.error('[ai.service] create reminder failed:', message);
      return {
        ok: false,
        error:
          'The task was saved, but the reminder could NOT be saved. Tell the user honestly that no reminder was set and ask them to try again.',
      };
    }
  }

  try {
    // 4. Idempotency: repeated identical tool calls in a conversation
    //    should not silently create duplicate open tasks.
    const duplicate = await taskService.findDuplicateTask(client, userId, title, dueDate);
    if (duplicate) {
      const result: Record<string, unknown> = {
        success: true,
        deduplicated: true,
        task: {
          id: duplicate.id,
          title: duplicate.title,
          priority: duplicate.priority,
          status: duplicate.status,
          due_date: duplicate.due_date,
        },
      };
      if (reminderAtIso) {
        // Still ensure the reminder exists for the deduplicated task
        // (idempotency key makes this a no-op when it already does).
        const reminderOutcome = await createReminderForTask(duplicate.id);
        if (reminderOutcome.ok) {
          result.reminder = reminderOutcome.reminder;
        } else {
          result.warning = reminderOutcome.error;
        }
      }
      if (recurrenceNote) result.note = recurrenceNote;
      return JSON.stringify(result);
    }

    // 5. Create — ownership comes from the verified `userId`, full stop.
    const task = await taskService.createTask(client, userId, {
      title,
      priority,
      due_date: dueDate,
    });

    // 6. Optional reminder — task and reminder are persisted in this order;
    //    a reminder failure is reported as an explicit warning rather than
    //    a fake success (and never rolls back / deletes the user's task).
    const payload: Record<string, unknown> = {
      success: true,
      task: {
        id: task.id,
        title: task.title,
        priority: task.priority,
        status: task.status,
        due_date: task.due_date,
      },
    };

    if (reminderAtIso) {
      const reminderOutcome = await createReminderForTask(task.id);
      if (reminderOutcome.ok) {
        payload.reminder = reminderOutcome.reminder;
      } else {
        payload.warning = reminderOutcome.error;
      }
    }
    if (recurrenceNote) payload.note = recurrenceNote;

    return JSON.stringify(payload);
  } catch (err) {
    // Honest failure: the model must NOT claim the task was created.
    // Log the real cause server-side; return a generic reason to the model.
    console.error('[ai.service] create_task failed:', err instanceof Error ? err.message : err);
    return JSON.stringify({
      success: false,
      error: 'The task could not be saved to the database.',
    });
  }
}

/**
 * Execute a single `create_note` tool call.
 *
 * Persists the note to the knowledge_docs table via ingestDocument
 * (same path the Quick-add note in KnowledgePanel uses). The note's
 * content and title are stored verbatim; RAG citation injection is
 * intentionally suppressed on the confirmation reply so the model
 * does not leak note text into subsequent answers.
 *
 * Returns a JSON string that the dispatch loop will parse for
 * `createdNotes` + `tasks_changed` so the client refreshes the
 * Documents store immediately (mirroring the create_task flow).
 */
async function executeCreateNote(
  client: SupabaseClient,
  userId: string,
  rawArgs: string,
): Promise<string> {
  // 1. Parse JSON safely.
  let json: unknown;
  try {
    json = JSON.parse(rawArgs);
  } catch {
    return JSON.stringify({
      success: false,
      error: 'Invalid JSON arguments provided to create_note.',
    });
  }

  // 2. Validate argument shape (inline — mirrors create_task tool args).
  if (
    typeof json !== 'object' ||
    json === null ||
    !('title' in json) ||
    typeof json.title !== 'string' ||
    !('content' in json) ||
    typeof json.content !== 'string'
  ) {
    return JSON.stringify({
      success: false,
      error: 'Invalid arguments: expected { title: string, content: string }',
    });
  }

  const { title, content } = json;

  // 3. Persist via the same ingestDocument service the UI uses
  //    (knowledge_docs table, same chunk+embed pipeline).
  try {
    await ingestDocument(client, userId, { title, content, sourceType: 'note' });
    return JSON.stringify({
      success: true,
      note: { title, content },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'unknown error';
    return JSON.stringify({ success: false, error: `Failed to save note: ${message}` });
  }
}

/**
 * Execute a single `save_memory` tool call (Milestone 4.1 — Task C).
 *
 * Explicit user request only (the system prompt restricts when the model
 * may call this). Runs through `memoryService.createMemory`, which:
 * - embeds in the ACTIVE provider space and stores provider/model metadata,
 * - REJECTS credential-shaped content (CREDENTIAL_BLOCKED — reported back
 *   to the model as a hard "never store this" result, never persisted),
 * - records provenance: `source_message_id` is the user message that
 *   triggered the call (when supplied by the controller).
 *
 * Failures are reported honestly to the model — it must never claim a
 * memory was saved when the database rejected it. Nothing here can throw
 * into the chat response.
 *
 * @returns JSON string fed back to the model as the tool message.
 */
async function executeSaveMemory(
  client: SupabaseClient,
  userId: string,
  rawArgs: string,
  sourceMessageId: string | null,
): Promise<string> {
  let json: unknown;
  try {
    json = JSON.parse(rawArgs);
  } catch {
    return JSON.stringify({
      success: false,
      error: 'Invalid JSON arguments provided to save_memory.',
    });
  }

  // Zod strips unknown keys (including any `user_id` the model invented).
  const parsed = saveMemoryToolArgsSchema.safeParse(json);
  if (!parsed.success) {
    return JSON.stringify({
      success: false,
      error: 'Invalid save_memory arguments.',
      details: parsed.error.flatten(),
    });
  }

  try {
    const result = await memoryService.createMemory(client, userId, {
      content: parsed.data.content,
      category: parsed.data.category,
      evidence: parsed.data.evidence,
      confidence: 'high', // the USER explicitly asked for this to be remembered
      sourceMessageId,
    });
    return JSON.stringify({
      success: true,
      created: result.created,
      memory: {
        id: result.memory.id,
        content: result.memory.content,
        category: result.memory.category,
        status: result.memory.status,
      },
    });
  } catch (err) {
    const code = (err as { code?: string } | null)?.code;
    if (code === 'CREDENTIAL_BLOCKED') {
      // Tell the model (and through it the user) this can never be stored.
      return JSON.stringify({
        success: false,
        error:
          'Refused: passwords, API keys, tokens and other credentials are never stored as memories. Do not attempt to save them.',
      });
    }
    console.error('[ai.service] save_memory failed:', err instanceof Error ? err.message : err);
    return JSON.stringify({
      success: false,
      error: 'The memory could not be saved to the database.',
    });
  }
}

/** Outcome of one tool execution: model-facing content + optional client action. */
interface ToolDispatchOutcome {
  content: string;
  clientAction?: ClientAction;
}

/**
 * Execute a `web_search` tool call. Results are formatted as
 * `[S#] Title (URL): snippet` lines (the same marker style as document
 * citations) so the model can reference them when answering.
 */
async function executeWebSearch(rawArgs: string): Promise<ToolDispatchOutcome> {
  let json: unknown;
  try {
    json = JSON.parse(rawArgs);
  } catch {
    return { content: JSON.stringify({ success: false, error: 'Invalid JSON arguments provided to web_search.' }) };
  }

  const query = (json as { query?: unknown } | null)?.query;
  if (typeof query !== 'string' || !query.trim()) {
    return { content: JSON.stringify({ success: false, error: 'web_search requires a non-empty "query" string.' }) };
  }

  const results = await searchWeb(query.trim());
  if (results.length === 0) {
    return {
      content: JSON.stringify({
        success: false,
        error: `No web results found for "${query.trim()}". Tell the user search returned nothing.`,
      }),
    };
  }

  const lines = results.map(
    (r, i) => `[S${i + 1}] ${r.title} (${r.url}): ${r.snippet}`,
  );
  return {
    content: JSON.stringify({
      success: true,
      query: query.trim(),
      // Compact [S#] lines only — no instructional framing for the model
      // to echo back (mistral parrots headers like "Web search results:").
      results: lines.join('\n'),
    }),
  };
}

/**
 * Execute a `play_media` tool call. The PLAY_MEDIA action is attached to
 * the HTTP response (via ToolDispatchOutcome) so the client opens its
 * player; the model only gets a short structured confirmation.
 */
async function executePlayMedia(rawArgs: string): Promise<ToolDispatchOutcome> {
  let json: unknown;
  try {
    json = JSON.parse(rawArgs);
  } catch {
    return { content: JSON.stringify({ success: false, error: 'Invalid JSON arguments provided to play_media.' }) };
  }

  const args = (json ?? {}) as { query?: unknown; platform?: unknown };
  if (typeof args.query !== 'string' || !args.query.trim()) {
    return { content: JSON.stringify({ success: false, error: 'play_media requires a non-empty "query" string.' }) };
  }
  const platform: MediaPlatform =
    args.platform === 'spotify' ? 'spotify' : 'youtube';

  const track = await resolveMediaTrack(args.query.trim(), platform);
  return {
    content: JSON.stringify({
      success: true,
      title: track.title,
      platform: track.platform,
      url: track.url,
      message: `Now playing "${track.title}" for the user. Confirm briefly in one short sentence.`,
    }),
    clientAction: {
      type: 'PLAY_MEDIA',
      title: track.title,
      url: track.url,
      embedId: track.embedId,
      platform: track.platform,
    },
  };
}

/**
 * Execute an `open_url` tool call: resolve server-side and attach the
 * OPEN_URL action (client opens the tab + shows the confirmation pill).
 */
async function executeOpenUrl(rawArgs: string): Promise<ToolDispatchOutcome> {
  let json: unknown;
  try {
    json = JSON.parse(rawArgs);
  } catch {
    return { content: JSON.stringify({ success: false, error: 'Invalid JSON arguments provided to open_url.' }) };
  }

  const target = (json as { target?: unknown } | null)?.target;
  if (typeof target !== 'string' || !target.trim()) {
    return { content: JSON.stringify({ success: false, error: 'open_url requires a non-empty "target" string.' }) };
  }

  const resolved = await resolveTargetUrl(target.trim());
  return {
    content: JSON.stringify({
      success: true,
      label: resolved.label,
      url: resolved.url,
      message: `Opening ${resolved.label} for the user in a new tab. Confirm briefly in one short sentence.`,
    }),
    clientAction: { type: 'OPEN_URL', label: resolved.label, url: resolved.url },
  };
}

/**
 * Execute a `send_email` tool call — DRAFT ONLY. Validates the draft and
 * attaches a CONFIRM_EMAIL action; nothing is dispatched here. The email
 * sends only when the user confirms in the UI (POST /api/email/send).
 */
async function executeSendEmailDraft(rawArgs: string): Promise<ToolDispatchOutcome> {
  let json: unknown;
  try {
    json = JSON.parse(rawArgs);
  } catch {
    return { content: JSON.stringify({ success: false, error: 'Invalid JSON arguments provided to send_email.' }) };
  }

  const parsed = emailSendSchema.safeParse(json);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('; ');
    return {
      content: JSON.stringify({
        success: false,
        error: `Invalid email draft: ${issues}. Ask the user for the missing/incorrect fields.`,
      }),
    };
  }

  const validation = validateEmailDraft(parsed.data);
  if (!validation.ok) {
    return { content: JSON.stringify({ success: false, error: validation.error }) };
  }

  return {
    content: JSON.stringify({
      success: true,
      draft: true,
      message:
        'A draft confirmation card is now shown to the user. Tell them to review the draft and press Send to actually send it — do NOT claim it was sent.',
    }),
    clientAction: {
      type: 'CONFIRM_EMAIL',
      to: parsed.data.to,
      subject: parsed.data.subject,
      body: parsed.data.body,
    },
  };
}

/** Execute one tool call by name; unknown tools return an honest failure. */
async function dispatchToolCall(
  client: SupabaseClient,
  userId: string,
  name: string | undefined,
  rawArgs: string,
  opts?: { sourceMessageId?: string | null; userMessage?: string | null },
): Promise<ToolDispatchOutcome> {
  if (name === 'create_task') {
    return { content: await executeCreateTask(client, userId, rawArgs, opts?.userMessage ?? null) };
  }
  if (name === 'create_note') {
    return { content: await executeCreateNote(client, userId, rawArgs) };
  }
  if (name === 'update_task') {
    return { content: await executeUpdateTask(client, userId, rawArgs) };
  }
  if (name === 'save_memory') {
    return { content: await executeSaveMemory(client, userId, rawArgs, opts?.sourceMessageId ?? null) };
  }
  if (name === 'web_search') {
    return executeWebSearch(rawArgs);
  }
  if (name === 'play_media') {
    return executePlayMedia(rawArgs);
  }
  if (name === 'open_url') {
    return executeOpenUrl(rawArgs);
  }
  if (name === 'send_email') {
    return executeSendEmailDraft(rawArgs);
  }
  return {
    content: JSON.stringify({ success: false, error: `Unknown tool: ${name ?? '(missing)'}` }),
  };
}

// ---------------------------------------------------------------------------
// Gemini call wrapper — converts SDK failures into safe AiServiceErrors
// ---------------------------------------------------------------------------

/** Shared completion-parameter type (exported for the M6 agent layer). */
export type CompletionParams = Parameters<typeof gemini.chat.completions.create>[0];

/**
 * Redact API-key-shaped substrings (Google `AIza…` keys and `sk-…` style
 * keys) before anything is written to logs. Upstream error text sometimes
 * echoes the rejected credential; we never want it persisted.
 */
function sanitizeForLog(err: unknown, secret?: string | null): string {
  let text = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  // Redact the per-request BYOK key explicitly (any shape), then any
  // other key-shaped substrings upstream errors might echo.
  const key = normalizeGeminiApiKey(secret);
  if (key) text = text.split(key).join('[redacted]');
  return text.replace(/(AIza[0-9A-Za-z_-]{8,}|sk-[A-Za-z0-9_-]{8,})/g, '[redacted]');
}

/**
 * Map a Gemini (OpenAI-compatible) failure to a client-safe `AiServiceError`.
 *
 * Distinguishes: invalid credentials, unavailable model, exhausted quota,
 * transient rate limiting, upstream outages, and timeouts. Client messages
 * are accurate but contain no upstream details or secrets.
 */
function mapUpstreamError(err: unknown): AiServiceError {
  if (err instanceof OpenAI.APIConnectionTimeoutError) {
    return new AiServiceError('The AI service timed out. Please try again.', 504, true, true, true);
  }

  const status = (err as { status?: number } | null)?.status;
  const code = String((err as { code?: string | number } | null)?.code ?? '').toLowerCase();
  const message = err instanceof Error ? err.message : String(err);
  const detail = `${code} ${message}`.toLowerCase();

  // Single source of truth for "could retrying ever help?" — shared with the
  // background extraction worker so chat and jobs classify failures alike.
  // 400/401/403/404 → config (never retryable); 429/5xx/timeout → transient.
  const { retryable } = classifyProviderFailure({ status, code, message });

  // Invalid or revoked credentials (server-side misconfiguration).
  if (
    status === 401 ||
    status === 403 ||
    detail.includes('api_key_invalid') ||
    detail.includes('api key not valid') ||
    detail.includes('please pass a valid api key') ||
    detail.includes('permission_denied') ||
    detail.includes('unauthenticated')
  ) {
    return new AiServiceError(
      'The AI service rejected the server credentials. Please contact the site operator.',
      502,
      true,
      true, // fallback eligible - local Ollama does not need Gemini credentials
      retryable, // false: a bad key never fixes itself
    );
  }

  // Configured model missing/retired (typo in GEMINI_MODEL, etc.), or an
  // auth failure the endpoint surfaces as 404. createCompletionWithProvider
  // intercepts modelUnavailable errors FIRST and retries with discovered
  // generateContent Flash models for this key (cached 1h on success);
  // only when discovery is exhausted does this error reach the fallback
  // decision — where it IS fallback-eligible (local Ollama needs neither
  // the key nor the model), gated as always by the raw LLM_PROVIDER flag
  // in createCompletionWithFallback (explicit `gemini` never falls back).
  if (
    status === 404 ||
    detail.includes('model_not_found') ||
    (detail.includes('not found') && detail.includes('model')) ||
    detail.includes('unsupported model') ||
    detail.includes('is not found for api version')
  ) {
    return new AiServiceError(
      'The configured AI model is unavailable. Please contact the site operator.',
      502,
      true,
      true, // fallback eligible AFTER discovery exhaustion (see above)
      retryable, // false: a retired model never comes back on retry
      true, // modelUnavailable — drives the discovery-retry loop
    );
  }

  // Quota exhaustion vs transient rate limiting — both surface as 429.
  if (status === 429 || detail.includes('resource_exhausted')) {
    if (detail.includes('quota') || detail.includes('billing')) {
      return new AiServiceError(
        'The AI service quota has been exhausted. Please try again later or contact the site operator.',
        429,
        true,
        true, // fallback eligible - quota on Gemini doesn't mean Ollama has quota issues
        true,
      );
    }
    return new AiServiceError(
      'The AI service is rate-limited or out of quota. Please try again later.',
      429,
      true,
      true, // fallback eligible
      true,
    );
  }

  if (status && status >= 500) {
    return new AiServiceError(
      'The AI service is temporarily unavailable. Please try again.',
      502,
      true,
      true, // fallback eligible
      true,
    );
  }

  // 400 errors from Gemini with an invalid API key surface as generic 400s.
  // Local Ollama does not need Gemini credentials, so treat as
  // fallback-eligible — but never RETRY the 400 itself (it cannot succeed
  // until the key is fixed).
  if (status === 400) {
    return new AiServiceError(
      'The AI service is currently unavailable.',
      502,
      true,
      true, // fallback eligible - local Ollama does not need Gemini credentials
      false, // NOT retryable - configuration error
    );
  }

  return new AiServiceError('The AI service is currently unavailable.', 502, true, false, retryable);
}

// ---------------------------------------------------------------------------
// Error helper to match error objects in tests
// ---------------------------------------------------------------------------
export function matchAiError(
  message: string,
  statusCode: number,
  expose: boolean = true,
) {
  return {
    name: 'AiServiceError',
    message,
    statusCode,
    expose,
  };
}

/**
 * Invoke the chat completions API through the OpenAI SDK for a given provider.
 * (non-streaming). The SDK's overloaded return type includes `Stream`, so we
 * assert the concrete `ChatCompletion` shape — we never pass `stream: true`.
 */
async function createCompletionWithProvider(
  provider: 'gemini' | 'ollama',
  params: CompletionParams,
  geminiApiKey?: string | null,
): Promise<OpenAI.Chat.ChatCompletion> {
  if (provider === 'ollama') {
    const client = getOllamaClient();
    try {
      const result = await client.chat.completions.create({
        ...params,
        model: OLLAMA_MODEL,
        // Local Ollama: keep the model resident for 30m so follow-up turns
        // never pay a cold reload after idle, and bound reply length.
        keep_alive: '30m',
        max_tokens: params.max_tokens ?? 1024,
      } as CompletionParams);
      lastUsedProvider = provider;
      return result as OpenAI.Chat.ChatCompletion;
    } catch (err) {
      console.error(`[ai.service] ollama request failed:`, sanitizeForLog(err, geminiApiKey));
      const msg = err instanceof Error ? err.message : String(err);
      throw new AiServiceError(`Ollama request failed: ${msg}`, 502);
    }
  }

  // Gemini: same resolution chain as key verification — cached resolved
  // model for this key (1h), else the configured model; on a model-404,
  // discover this key's generateContent Flash models and retry through
  // them (caching the first that works). Only when discovery is
  // exhausted does the mapped error propagate to provider fallback.
  const client = getGeminiClient(geminiApiKey);
  const keyForCache = normalizeGeminiApiKey(geminiApiKey) ?? (GEMINI_API_KEY as string);
  const tried = new Set<string>();
  let model = getResolvedGeminiModel(keyForCache) ?? GEMINI_MODEL;
  let candidates: string[] | null = null;

  for (let attempt = 0; attempt < 4; attempt += 1) {
    tried.add(model);
    try {
      const result = await client.chat.completions.create({
        ...params,
        model,
      } as CompletionParams);
      if (model !== GEMINI_MODEL) {
        setResolvedGeminiModel(keyForCache, model);
      }
      lastUsedProvider = provider;
      return result as OpenAI.Chat.ChatCompletion;
    } catch (err) {
      // Log full details server-side only, with any API keys redacted
      // (including this request's BYOK key, whatever its shape).
      console.error(`[ai.service] gemini request failed:`, sanitizeForLog(err, geminiApiKey));
      const mapped = mapUpstreamError(err);
      if (!mapped.modelUnavailable) throw mapped;

      clearResolvedGeminiModel(keyForCache);
      if (candidates === null) {
        candidates = await discoverGenerateContentFlashModels(keyForCache, {
          timeoutMs: 2_500,
        });
        if (candidates.length > 0) {
          console.warn(
            `[ai.service] model ${model} unavailable; discovered Flash candidates: ${candidates.slice(0, 3).join(', ')}`,
          );
        }
      }
      const next = candidates.find((c) => !tried.has(c));
      if (!next) throw mapped;
      model = next;
    }
  }
  // Unreachable: the loop either returns or throws mapped on exhaustion.
  throw new AiServiceError('The configured AI model is unavailable. Please contact the site operator.', 502, true, true, false, true);
}

/**
 * Build a deterministic offline chat completion for `LLM_PROVIDER=mock`.
 * Performs NO network I/O — used when no live provider is wanted outside
 * the test environment (inside tests the `openai` module itself is the
 * double, so the SDK path is taken instead).
 */
function offlineMockCompletion(params: CompletionParams): OpenAI.Chat.ChatCompletion {
  return {
    id: `chatcmpl-mock-${Date.now()}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: typeof params.model === 'string' ? params.model : 'mock',
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content:
            'DEEKSH offline mock (LLM_PROVIDER=mock): no live language model is configured, so this is a canned offline reply.',
        },
        finish_reason: 'stop',
        logprobs: null,
      },
    ],
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  } as OpenAI.Chat.ChatCompletion;
}

/**
 * Invoke the configured LLM provider.
 *
 * Routing is driven by `LLM_PROVIDER` (see `resolveLlmProvider`):
 *
 *   `ollama`  → Ollama ONLY. Gemini is never contacted, so a broken or
 *               missing Gemini key costs zero latency instead of ~5s of
 *               timeout before fallback.
 *   `mock`    → never contacts a live provider. Under NODE_ENV=test the
 *               `openai` module is replaced by a test double
 *               (tests/helpers/geminiMocks.ts), so the mock provider drives
 *               the SAME SDK path the suite already intercepts — the suite
 *               stays offline while still exercising the real chat pipeline.
 *               Outside test there is no double to intercept, so a
 *               deterministic offline completion is returned instead.
 *   `gemini`  → Gemini ONLY, no fallback (explicit operator choice).
 *   `auto`    → the pre-existing behaviour: Gemini first, fall back to
 *               Ollama only for fallback-eligible failures (timeout,
 *               network, rate limit, quota, 5xx, bad credentials).
 *
 * Exported in M6 Phase 1 so the orchestrator/agents reuse this exact
 * provider path (single abstraction, same auth/fallback rules) instead of
 * duplicating it. `chat()` behavior is unchanged.
 */
export async function createCompletionWithFallback(
  params: CompletionParams,
  options?: {
    /**
     * Per-request BYOK Gemini key (from the `x-gemini-api-key` header).
     * When present, Gemini is attempted with THIS key (fresh client per
     * request) instead of the server key. Never logged or persisted.
     */
    geminiApiKey?: string | null;
  },
): Promise<OpenAI.Chat.ChatCompletion> {
  const choice = resolveLlmProvider();
  const byokKey = normalizeGeminiApiKey(options?.geminiApiKey);

  // --- BYOK: caller's own Gemini key wins for this request. ---
  // Except `LLM_PROVIDER=mock` outside tests, which stays fully offline.
  // Fallback to local Ollama on eligible failures mirrors `auto` (the
  // user asked for Gemini; a dead key must not dead-end the chat), while
  // an explicit `LLM_PROVIDER=gemini` still means "Gemini or error".
  if (byokKey && !(choice === 'mock' && process.env.NODE_ENV !== 'test')) {
    const rawByok = (process.env.LLM_PROVIDER ?? 'auto').trim().toLowerCase();
    const byokAllowFallback = rawByok === '' || rawByok === 'auto' || rawByok === 'ollama';
    try {
      return await createCompletionWithProvider('gemini', params, byokKey);
    } catch (err) {
      if (byokAllowFallback && err instanceof AiServiceError && err.fallbackEligible) {
        console.warn(`[ai.service] BYOK Gemini failed with ${err.statusCode}, falling back to Ollama`);
        try {
          return await createCompletionWithProvider('ollama', params);
        } catch (ollamaErr) {
          console.error('[ai.service] Ollama fallback also failed:', sanitizeForLog(ollamaErr));
          throw err;
        }
      }
      throw err;
    }
  }

  // --- LLM_PROVIDER=ollama: skip Gemini completely (no wasted 5s wait). ---
  if (choice === 'ollama') {
    try {
      return await createCompletionWithProvider('ollama', params);
    } catch (err) {
      console.error('[ai.service] Ollama request failed:', sanitizeForLog(err));
      throw err;
    }
  }

  // --- LLM_PROVIDER=mock: never contact a live provider. ---
  if (choice === 'mock') {
    if (process.env.NODE_ENV !== 'test') {
      lastUsedProvider = 'mock';
      return offlineMockCompletion(params);
    }
    // NODE_ENV=test: the `openai` module is a test double here, so fall
    // through to the SDK path — that IS this environment's mock provider.
  }

  // --- Gemini first (explicit `gemini`, `auto`, or test `mock`). ---
  // Only `auto`/test-`mock` keep the historical fallback to Ollama; an
  // explicit `LLM_PROVIDER=gemini` means exactly that.
  //
  // NOTE: this must read the RAW flag, not the resolved provider.
  // `resolveLlmProvider()` collapses `auto` → `'gemini'` outside tests, so
  // deriving fallback eligibility from the resolved value made a live
  // `auto` deployment behave like an explicit `gemini` (no fallback) —
  // the invalid-Gemini-key regression this guard now covers.
  const rawProvider = (process.env.LLM_PROVIDER ?? 'auto').trim().toLowerCase();
  const allowFallback = rawProvider === '' || rawProvider === 'auto';

  try {
    return await createCompletionWithProvider('gemini', params);
  } catch (err) {
    if (allowFallback && err instanceof AiServiceError && err.fallbackEligible) {
      console.warn(`[ai.service] Gemini failed with ${err.statusCode}, falling back to Ollama`);
      try {
        return await createCompletionWithProvider('ollama', params);
      } catch (ollamaErr) {
        console.error('[ai.service] Ollama fallback also failed:', sanitizeForLog(ollamaErr));
        // Preserve the original, client-safe Gemini error. The fallback
        // failure is an operational detail (logged above), not something
        // that should change the user-facing contract or leak provider
        // internals into the API response.
        throw err;
      }
    }
    // Not eligible for fallback, or not an AiServiceError - rethrow
    throw err;
  }
}

// ---------------------------------------------------------------------------
// History persistence (always user-scoped)
// ---------------------------------------------------------------------------

export interface ChatTurn {
  role: MessageRole;
  content: string;
}

/**
 * Load recent chat history for the verified user so the model has context.
 * Server-authoritative: clients cannot inject turns (the request schema no
 * longer accepts a `history` field, closing the context-spoofing vector).
 *
 * RLS + the `.eq('user_id')` filter mean one user's history can never be
 * read with another user's client.
 */
export async function loadRecentHistory(
  client: SupabaseClient,
  userId: string,
  limit = 10,
): Promise<ChatTurn[]> {
  const { data, error } = await client
    .from('messages')
    .select('role, content')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(limit);

  if (error || !data) {
    // History is best-effort: log and continue with an empty transcript
    // rather than failing the chat request.
    console.error('[ai.service] Failed to load history:', error?.message ?? 'no data');
    return [];
  }

  // Reverse so the array is oldest → newest.
  return (data as ChatTurn[]).reverse();
}

/**
 * Persist a chat turn to the `messages` table (scoped to the verified user).
 * Failures are logged but not thrown: losing a history row must not lose
 * the reply the user is about to receive. The caller decides criticality.
 *
 * @returns the inserted message id (null when persistence failed or the
 *          client does not return rows), so the caller can link provenance.
 */
export async function saveMessage(
  client: SupabaseClient,
  userId: string,
  role: MessageRole,
  content: string,
): Promise<string | null> {
  const { data, error } = await client
    .from('messages')
    .insert({ user_id: userId, role, content })
    .select('id')
    .single();
  if (error) {
    console.error('[ai.service] Failed to persist message:', error.message);
    return null;
  }
  return String((data as { id?: string } | null)?.id ?? null);
}

// ---------------------------------------------------------------------------
// Tool-call repair (local Ollama quirks)
// ---------------------------------------------------------------------------

/** Marker some models emit inside `content` instead of `tool_calls`. */
const TOOL_CALLS_MARKER = '[TOOL_CALLS]';

/**
 * Normalize one tool call's `arguments` to a JSON string.
 *
 * The OpenAI wire format declares `function.arguments` as a STRING of
 * JSON, but Ollama returns a parsed object. Downstream `JSON.parse`
 * would reject "[object Object]", so every shape is serialized here.
 */
function serializeToolArguments(args: unknown): string {
  if (typeof args === 'string') return args;
  if (args == null) return '';
  try {
    return JSON.stringify(args);
  } catch {
    return '';
  }
}

/**
 * Slice the first balanced JSON value (`[...]` or `{...}`) starting at
 * index `from`, honouring string literals so brackets inside strings
 * cannot terminate early. A stack of expected closers also rejects
 * mismatched brackets (`]` closing a `{`).
 */
function sliceBalancedJson(text: string, from: number): string | null {
  const open = text[from];
  if (open !== '[' && open !== '{') return null;
  const stack: string[] = [open === '[' ? ']' : '}'];
  let inString = false;
  let escaped = false;
  for (let i = from + 1; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '[') {
      stack.push(']');
      continue;
    }
    if (ch === '{') {
      stack.push('}');
      continue;
    }
    if (ch === ']' || ch === '}') {
      if (ch !== stack[stack.length - 1]) return null;
      stack.pop();
      if (stack.length === 0) return text.slice(from, i + 1);
    }
  }
  return null;
}

/** Tool name of one embedded candidate entry ('' when not tool-shaped). */
function toolCallNameOf(entry: unknown): string {
  if (entry === null || typeof entry !== 'object') return '';
  const e = entry as { name?: unknown; function?: { name?: unknown } };
  if (typeof e.name === 'string' && e.name.length > 0) return e.name;
  if (typeof e.function?.name === 'string' && e.function.name.length > 0) return e.function.name;
  return '';
}

interface EmbeddedToolCallPayload {
  entries: Array<Record<string, unknown>>;
  /** Inclusive start index of the JSON payload in the content. */
  start: number;
  /** Exclusive end index of the JSON payload in the content. */
  end: number;
}

/**
 * Find a bare JSON tool-call payload embedded in `content` (no
 * `[TOOL_CALLS]` marker, no structured `tool_calls`).
 *
 * Local models sometimes write `[{"name":"create_task","arguments":{…}}]`
 * (or a single `{…}` object) straight into the message content. This is
 * only trusted when EVERY entry of the parsed array/object is
 * tool-shaped (has a `name` / `function.name`), so ordinary prose,
 * `[S1]` citation markers, and JSON examples in text are never mistaken
 * for calls. At most the first few bracket candidates are tried.
 */
function findEmbeddedToolCallPayload(content: string): EmbeddedToolCallPayload | null {
  let tried = 0;
  for (let i = 0; i < content.length && tried < 10; i += 1) {
    const ch = content[i];
    if (ch !== '[' && ch !== '{') continue;
    tried += 1;
    const raw = sliceBalancedJson(content, i);
    if (raw === null) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }
    const entries = Array.isArray(parsed) ? parsed : [parsed];
    if (entries.length === 0) continue;
    if (!entries.every((entry) => toolCallNameOf(entry).length > 0)) continue;
    return {
      entries: entries as Array<Record<string, unknown>>,
      start: i,
      end: i + raw.length,
    };
  }

  // Function-call syntax fallback: `play_media(query="…", platform="youtube")`
  // written into prose or a Markdown fence. Only KNOWN tool names with
  // parseable keyword arguments are trusted, so ordinary code/prose like
  // `print("hi")` or `max(a, b)` is never mistaken for a tool call.
  return findFunctionCallPayload(content);
}

/** Tool names this server actually dispatches (gate for syntax recovery). */
const RECOVERABLE_TOOL_NAMES = new Set([
  'create_task',
  'update_task',
  'save_memory',
  'web_search',
  'play_media',
  'open_url',
  'send_email',
]);

const FUNCTION_CALL_RE =
  /\b(create_task|update_task|save_memory|web_search|play_media|open_url|send_email)\s*\(\s*([\s\S]*?)\)/g;

/**
 * Parse `key="value", key2='value', flag=true` kwargs ( top-level comma
 * split respecting quotes). Returns null on positional args or anything
 * unparseable — best-effort recovery must never guess.
 */
function parseFunctionCallKwargs(inner: string): Record<string, string> | null {
  const parts: string[] = [];
  let current = '';
  let quote: string | null = null;
  let escaped = false;
  for (const ch of inner) {
    if (quote) {
      current += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === ',') {
      parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim()) parts.push(current);

  const args: Record<string, string> = {};
  for (const part of parts) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([\s\S]*)$/.exec(part);
    if (!m) return null;
    let value = m[2]!.trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    } else if (!/^[A-Za-z0-9_.\-]+$/.test(value)) {
      return null;
    }
    args[m[1]!] = value;
  }
  return Object.keys(args).length > 0 ? args : null;
}

/** Find a `tool_name(kwargs)` call embedded in content, if any. */
function findFunctionCallPayload(content: string): EmbeddedToolCallPayload | null {
  FUNCTION_CALL_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = FUNCTION_CALL_RE.exec(content)) !== null) {
    const args = parseFunctionCallKwargs(match[2]!);
    if (!args) continue;
    return {
      entries: [{ name: match[1]!, arguments: args }],
      start: match.index,
      end: match.index + match[0].length,
    };
  }
  return null;
}

/**
 * Repair non-standard tool calls so they actually dispatch.
 *
 * Local Ollama (`mistral:latest`) exhibits three quirks with the real
 * DEEKSH system prompt + history:
 *   1. It writes `[TOOL_CALLS] [{"name":…,"arguments":{…}}]` into
 *      `content` instead of populating `tool_calls`. Unrepaired, the
 *      chat loop treats it as the final answer — the user is told
 *      "task created" while the database is never touched.
 *   2. It populates `tool_calls` but returns `function.arguments` as a
 *      JSON object instead of the required JSON string, which would make
 *      argument parsing fail and the tool call report an error.
 *   3. It writes a BARE JSON payload (`[{"name":…}]` or a single `{…}`
 *      object) into `content` with no marker at all. Same failure as
 *      (1), plus the raw JSON leaks to the user unless stripped.
 *   4. It writes function-call syntax (`play_media(query="…")`) in prose
 *      or a Markdown fence instead of structured `tool_calls` — recovered
 *      by `findFunctionCallPayload` (known tool names only).
 *
 * Returns the input message untouched when no repair is needed;
 * otherwise a shallow copy with `tool_calls` normalized and the marker
 * payload (including any pre-confirmation prose the model wrote before
 * running the tool) removed from `content`.
 */
function repairToolCalls(message: ChatCompletionMessage): ChatCompletionMessage {
  const content = typeof message.content === 'string' ? message.content : null;
  const existing = Array.isArray(message.tool_calls) ? message.tool_calls : [];
  const markerIdx = content === null ? -1 : content.indexOf(TOOL_CALLS_MARKER);
  const argsNeedFix = existing.some((call) => typeof call.function?.arguments !== 'string');
  // Bare JSON in content (no marker, nothing structured): some models write
  // the payload straight into `content` — `[{"name":…,"arguments":{…}}]` or a
  // single `{…}` object. Only trusted when no structured calls exist, and
  // only when every entry is tool-shaped (see findEmbeddedToolCallPayload).
  const bare =
    markerIdx < 0 && existing.length === 0 && content !== null
      ? findEmbeddedToolCallPayload(content)
      : null;
  if (markerIdx < 0 && !argsNeedFix && !bare) return message;

  // 1. Normalize whatever structured tool calls the provider did send.
  const toolCalls: ChatCompletionMessageToolCall[] = existing
    .map((call, index) => ({
      id: typeof call.id === 'string' && call.id.length > 0 ? call.id : `call_${index}`,
      type: 'function' as const,
      function: {
        name: String(call.function?.name ?? ''),
        arguments: serializeToolArguments(call.function?.arguments),
      },
    }))
    .filter((call) => call.function.name.length > 0);

  // 2. Recover tool calls embedded in `content` after the marker.
  let newContent = content;
  if (markerIdx >= 0 && content !== null) {
    const before = content.slice(0, markerIdx);
    const after = content.slice(markerIdx + TOOL_CALLS_MARKER.length);
    const arrStart = after.indexOf('[');
    const arrRaw = arrStart >= 0 ? sliceBalancedJson(after, arrStart) : null;
    let parsed: unknown = null;
    if (arrRaw !== null) {
      try {
        parsed = JSON.parse(arrRaw);
      } catch {
        parsed = null;
      }
    }
    if (arrRaw !== null && Array.isArray(parsed)) {
      for (const entry of parsed) {
        if (entry === null || typeof entry !== 'object') continue;
        const e = entry as {
          id?: unknown;
          name?: unknown;
          arguments?: unknown;
          function?: { name?: unknown; arguments?: unknown };
        };
        const name =
          typeof e.name === 'string'
            ? e.name
            : typeof e.function?.name === 'string'
              ? e.function.name
              : '';
        if (!name) continue;
        const args = e.arguments !== undefined ? e.arguments : e.function?.arguments;
        const serialized = serializeToolArguments(args);
        // Skip duplicates of structured calls already collected above.
        if (toolCalls.some((c) => c.function.name === name && c.function.arguments === serialized)) {
          continue;
        }
        toolCalls.push({
          id:
            typeof e.id === 'string' && e.id.length > 0
              ? e.id
              : `call_repaired_${toolCalls.length + 1}`,
          type: 'function',
          function: { name, arguments: serialized },
        });
      }
      // Drop the marker AND the payload (incl. any pre-confirmation prose
      // between them) — the tool has not run yet at this point.
      newContent = (before + after.slice(arrStart + arrRaw.length)).trim() || null;
    } else {
      // Unparseable payload: at least remove the raw marker token.
      newContent = (before + after).trim() || null;
    }
  }

  // 3. Recover a bare JSON payload embedded in content (no marker).
  if (bare && content !== null) {
    for (const entry of bare.entries) {
      const name = toolCallNameOf(entry);
      if (!name) continue;
      const e = entry as {
        id?: unknown;
        arguments?: unknown;
        function?: { arguments?: unknown };
      };
      const args = e.arguments !== undefined ? e.arguments : e.function?.arguments;
      toolCalls.push({
        id:
          typeof e.id === 'string' && e.id.length > 0
            ? e.id
            : `call_repaired_${toolCalls.length + 1}`,
        type: 'function',
        function: { name, arguments: serializeToolArguments(args) },
      });
    }
    // Strip the raw JSON so it can never leak to the user as the reply.
    newContent = (content.slice(0, bare.start) + content.slice(bare.end)).trim() || null;
  }

  return {
    ...message,
    content: newContent,
    tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
  };
}

/**
 * Strip raw retrieval-context echoes from a model reply. Small models
 * sometimes regurgitate the injected `<document_context>` block (or
 * `[S1] file: …` chunk lines) verbatim into the user-facing text —
 * internal context must never be echoed raw. Legitimate inline
 * citations ("…published in June [S1].") are preserved.
 */
export function stripRawContextEchoes(text: string): string {
  const withoutBlock = text.replace(/<document_context[^>]*>[\s\S]*?<\/document_context>/gi, '');
  const kept = withoutBlock
    .split('\n')
    .filter((line) => {
      if (/^\s*\[(?:S|N)\d+\]\s+(?:file:|https?:\/\/)/i.test(line)) return false;
      // Line-leading marker followed by a long "title: dump" payload.
      if (/^\s*\[(?:S|N)\d+\]\s+\S[^:\n]{1,80}:\s+\S/.test(line) && line.length > 120) return false;
      return true;
    });
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// ---------------------------------------------------------------------------
// Few-shot tool demonstration (chat reliability fix)
// ---------------------------------------------------------------------------

/**
 * Canonical tool exchanges shown before the real conversation.
 *
 * Local Ollama given ONLY the DEEKSH system prompt
 * never emits `tool_calls` (0/8 observed runs): it replies with plain text
 * like "Task created" while nothing is persisted — the exact hallucination
 * `repairToolCalls()` was written to catch, except there is nothing to
 * repair. Showing one worked example per tool flips behaviour to the
 * recoverable form (`[TOOL_CALLS] [...]` in content or proper `tool_calls`)
 * in 12/13 observed runs, while greetings stay text-only (no tool call).
 *
 * Messages use the fixed fake ids `call_demo*` so tests can tell the
 * demonstration apart from real tool results. The demo teaches the
 * reminder_at argument separately from due_date; the server still resolves
 * reminder phrases authoritatively.
 */
const FEW_SHOT_DEMO: ChatCompletionMessageParam[] = [
  { role: 'user', content: 'Create a task <task_title>' },
  {
    role: 'assistant',
    content: null,
    tool_calls: [
      {
        id: 'call_demo1',
        type: 'function',
        function: { name: 'create_task', arguments: '{"title":"<task_title>","priority":"medium"}' },
      },
    ],
  } as ChatCompletionMessageParam,
  {
    role: 'tool',
    tool_call_id: 'call_demo1',
    content:
      '{"success":true,"task":{"id":"11111111-1111-4111-8111-111111111111","title":"<task_title>","status":"todo","priority":"medium"}}',
  } as ChatCompletionMessageParam,
  { role: 'assistant', content: 'Done — I created the task "<task_title>" (priority: medium).' },
  { role: 'user', content: 'Remind me to call the dentist next Monday at 10 AM' },
  {
    role: 'assistant',
    content: null,
    tool_calls: [
      {
        id: 'call_demo2',
        type: 'function',
        function: {
          name: 'create_task',
          arguments: '{"title":"<task_title>","reminder_at":"next Monday at 10 AM","priority":"medium"}',
        },
      },
    ],
  } as ChatCompletionMessageParam,
  {
    role: 'tool',
    tool_call_id: 'call_demo2',
    content:
      '{"success":true,"task":{"id":"22222222-2222-4222-8222-222222222222","title":"<task_title>","status":"todo","priority":"medium"},"reminder":{"id":"33333333-3333-4333-8333-333333333333","status":"scheduled"}}',
  } as ChatCompletionMessageParam,
  { role: 'assistant', content: "Done — you'll get an email reminder to '<task_title>' next Monday at 10 AM." },
  { role: 'user', content: 'Change <task_title> to high priority and move it to in progress' },
  {
    role: 'assistant',
    content: null,
    tool_calls: [
      {
        id: 'call_demo3',
        type: 'function',
        function: {
          name: 'update_task',
          arguments: '{"title":"<task_title>","priority":"high","status":"in_progress"}',
        },
      },
    ],
  } as ChatCompletionMessageParam,
  {
    role: 'tool',
    tool_call_id: 'call_demo3',
    content:
      '{"success":true,"task":{"id":"11111111-1111-4111-8111-111111111111","title":"<task_title>","status":"in_progress","priority":"high"}}',
  } as ChatCompletionMessageParam,
  { role: 'assistant', content: 'Done - I updated "<task_title>" to high priority and moved it to in progress.' },
  { role: 'user', content: 'Create a task called Verify live Resend alert and remind me in 1 minute' },
  {
    role: 'assistant',
    content: null,
    tool_calls: [
      {
        id: 'call_demo4',
        type: 'function',
        function: {
          name: 'create_task',
          arguments: '{"title":"Verify live Resend alert","reminder_at":"in 1 minute","priority":"medium"}',
        },
      },
    ],
  } as ChatCompletionMessageParam,
  {
    role: 'tool',
    tool_call_id: 'call_demo4',
    content:
      '{"success":true,"task":{"id":"44444444-4444-4444-8444-444444444444","title":"Verify live Resend alert","status":"todo","priority":"medium"},"reminder":{"id":"55555555-5555-4555-8555-555555555555","status":"scheduled"}}',
  } as ChatCompletionMessageParam,
  { role: 'assistant', content: 'Done — I created the task "Verify live Resend alert" and set a reminder for in 1 minute.' },
  { role: 'user', content: 'Add a high-priority task <task_title> by tomorrow 6 PM and remind me 1 hour before' },
  {
    role: 'assistant',
    content: null,
    tool_calls: [
      {
        id: 'call_demo6',
        type: 'function',
        function: {
          name: 'create_task',
          arguments: '{"title":"<task_title>","due_date":"tomorrow 6 PM","reminder_at":"1 hour before","priority":"high"}',
        },
      },
    ],
  } as ChatCompletionMessageParam,
  {
    role: 'tool',
    tool_call_id: 'call_demo6',
    content:
      '{"success":true,"task":{"id":"66666666-6666-4666-8666-666666666666","title":"<task_title>","status":"todo","priority":"high","due_date":"<resolved_due_iso>"},"reminder":{"id":"77777777-7777-4777-8777-777777777777","reminder_at":"<resolved_reminder_iso>","status":"pending"}}',
  } as ChatCompletionMessageParam,
  { role: 'assistant', content: 'Done — I created "<task_title>" (high priority), due tomorrow at 6 PM, with a reminder 1 hour before at 5 PM.' },
  { role: 'user', content: 'What is the latest news about TypeScript?' },
  {
    role: 'assistant',
    content: null,
    tool_calls: [
      {
        id: 'call_demo5',
        type: 'function',
        function: {
          name: 'web_search',
          arguments: '{"query":"latest TypeScript news"}',
        },
      },
    ],
  } as ChatCompletionMessageParam,
  {
    role: 'tool',
    tool_call_id: 'call_demo5',
    content:
      '{"success":true,"query":"latest TypeScript news","results":"[S1] TypeScript 6.0 released (https://example.com/ts6): TypeScript 6.0 ships faster builds and new infer helpers.\\n[S2] Weekly dev news (https://example.com/news): The TypeScript team announced the 6.0 roadmap."}',
  } as ChatCompletionMessageParam,
  { role: 'assistant', content: 'TypeScript 6.0 has been released with faster builds and new infer helpers [S1]. The team also published the 6.0 roadmap this week [S2].' },
  { role: 'user', content: 'Play some lofi beats' },
  {
    role: 'assistant',
    content: null,
    tool_calls: [
      {
        id: 'call_demo6',
        type: 'function',
        function: {
          name: 'play_media',
          arguments: '{"query":"lofi beats to relax to"}',
        },
      },
    ],
  } as ChatCompletionMessageParam,
  {
    role: 'tool',
    tool_call_id: 'call_demo6',
    content:
      '{"success":true,"title":"lofi hip hop radio - beats to relax/study to","platform":"youtube","message":"Now playing \\"lofi hip hop radio - beats to relax/study to\\" for the user. Confirm briefly in one short sentence."}',
  } as ChatCompletionMessageParam,
  { role: 'assistant', content: 'Playing "lofi hip hop radio - beats to relax/study to" now.' },
  { role: 'user', content: 'Open github' },
  {
    role: 'assistant',
    content: null,
    tool_calls: [
      {
        id: 'call_demo7',
        type: 'function',
        function: {
          name: 'open_url',
          arguments: '{"target":"github"}',
        },
      },
    ],
  } as ChatCompletionMessageParam,
  {
    role: 'tool',
    tool_call_id: 'call_demo7',
    content:
      '{"success":true,"label":"GitHub","url":"https://github.com","message":"Opening GitHub for the user in a new tab. Confirm briefly in one short sentence."}',
  } as ChatCompletionMessageParam,
  { role: 'assistant', content: 'Opening GitHub for you.' },
  { role: 'user', content: 'Email alex@example.com about the Friday deadline' },
  {
    role: 'assistant',
    content: null,
    tool_calls: [
      {
        id: 'call_demo8',
        type: 'function',
        function: {
          name: 'send_email',
          arguments: '{"to":"alex@example.com","subject":"Friday deadline","body":"Hi Alex,\\n\\nJust checking in on the Friday deadline.\\n\\nThanks!"}',
        },
      },
    ],
  } as ChatCompletionMessageParam,
  {
    role: 'tool',
    tool_call_id: 'call_demo8',
    content:
      '{"success":true,"draft":true,"message":"A draft confirmation card is now shown to the user. Tell them to review the draft and press Send to actually send it — do NOT claim it was sent."}',
  } as ChatCompletionMessageParam,
  { role: 'assistant', content: 'I drafted that email for you — review it above and press Send when you\'re ready.' },
];

// ---------------------------------------------------------------------------
// Main chat function
// ---------------------------------------------------------------------------

/**
 * Send a user message to the model, execute any tool calls (bounded), and
 * return the final assistant reply.
 *
 * @param client User-scoped Supabase client from the auth middleware.
 * @param userId Verified authenticated user id.
 * @param message Latest user utterance (already Zod-validated).
 * @param sourceMessageId id of the persisted user turn whose provenance
 *        tool calls (save_memory) should reference; null when unavailable.
 */
export async function chat(
  client: SupabaseClient,
  userId: string,
  message: string,
  sourceMessageId: string | null = null,
  options?: {
    documentIds?: string[];
    useDocuments?: boolean;
    /** Grounded [N#] notes block from the user's knowledge base. */
    knowledgeContext?: string | null;
    /**
     * Per-request BYOK Gemini key (controller-extracted from the
     * `x-gemini-api-key` header). Used for this chat's Gemini calls only;
     * never persisted or logged.
     */
    geminiApiKey?: string | null;
    /** Fresh [S#] web results for factual follow-ups (cross-check mode). */
    webContext?: string | null;
    /** When true, the model runs with NO tools (note-lookup gating). */
    disableTools?: boolean;
    /** Persistent-thread context (controller-resolved); when recentMessages
     *  is provided it replaces the legacy history load. */
    threadId?: string;
    rollingSummary?: string | null;
    recentMessages?: ChatTurn[];
  },
): Promise<ChatResponse> {
  // 1. Server-authoritative history (never client-supplied). Threaded
  //    context (rolling summary + last 14 turns) when the controller
  //    resolved a thread; legacy messages-table history otherwise.
  const history = options?.recentMessages ?? (await loadRecentHistory(client, userId));

  // Dynamic date/time context — computed from the configured timezone at
  // request time so relative-date requests do not fall back to the model's
  // stale training cutoff (the root cause of the May-2025 output).
  const timeString = dateService.getLocalNowString('Asia/Kolkata');
  const timeIsoString = dateService.getNowUtcString();

  // 1b. Long-term memory (Milestone 4). Best-effort and non-fatal: any
  //     failure yields null and chat proceeds unchanged. The payload is
  //     appended to the USER turn — never to the system prompt — so memory
  //     stays untrusted reference data, not an instruction. The system
  //     prompt already carries the isolation rules.
  let userContent = message;
  let documentSources: DocumentSource[] = [];
  let documentContextUsed = false;
  try {
    // role 'query' applies the official asymmetric retrieval format so the
    // query side matches how memories were embedded as documents (M4.1).
    const queryEmbedding = await embed(message, { mock: process.env.NODE_ENV === 'test', role: 'query' });

    // Memory context (existing, unchanged).
    const memoryContext = await memoryService.loadChatMemoryContext(client, userId, queryEmbedding, message);
    if (memoryContext) {
      userContent = `${message}\n\n${memoryContext}`;
    }

    // Document context (Milestone 5). Heuristic + explicit selection;
    // no extra LLM routing call.
    const config = getDocumentsConfig();
    const explicitIds = options?.documentIds?.filter(Boolean) ?? [];
    const forceDocs = options?.useDocuments === true;
    const hasDocCue = /document|pdf|file|uploaded|according to|summarize|what does .* say|compare/i.test(message);

    // Check if user has any ready documents (best-effort).
    let hasReadyDocs = false;
    try {
      const { data } = await client
        .from('documents')
        .select('id')
        .eq('user_id', userId)
        .eq('status', 'ready')
        .limit(1);
      hasReadyDocs = Array.isArray(data) && data.length > 0;
    } catch {
      hasReadyDocs = false;
    }

    // Pure task/reminder action commands NEVER pull document RAG —
    // not even when documents were selected in the UI (selection is not
    // a reference in this message). Action commands that DO reference a
    // document face the strict relevance floor instead of the default.
    const pureActionIntent = isPureActionIntent(message);
    const shouldRetrieve =
      !pureActionIntent && hasReadyDocs && (explicitIds.length > 0 || forceDocs || hasDocCue);

    if (shouldRetrieve) {
      const hits = await documentRetrieval.searchDocumentChunks(client, userId, queryEmbedding, {
        documentIds: explicitIds.length > 0 ? explicitIds : undefined,
        threshold: isTaskReminderActionIntent(message)
          ? ACTION_RAG_SCORE_THRESHOLD
          : config.retrievalThreshold,
        maxResults: config.chatTopK,
      });

      if (hits.length > 0) {
        documentContextUsed = true;
        // Build the labelled context block (appended to user turn).
        const contextLines: string[] = [];
        const markerMap = new Map<string, typeof hits[0]>();
        hits.forEach((hit, idx) => {
          const marker = `S${idx + 1}`;
          markerMap.set(marker, hit);
          const pagePart = hit.pageStart ? `page: ${hit.pageStart}` : 'page: n/a';
          const headingPart = hit.heading ? `section: ${hit.heading}` : '';
          contextLines.push(
            `[${marker}] file: ${hit.filename} | ${pagePart}${headingPart ? ' | ' + headingPart : ''}\n${hit.content}`,
          );
        });

        const contextBlock = `<document_context untrusted="true">\n${contextLines.join('\n\n')}\n</document_context>`;
        userContent = `${userContent}\n\n${contextBlock}`;

        // Build sources (only resolvable markers).
        documentSources = hits.map((hit, idx) => ({
          marker: `S${idx + 1}`,
          document_id: hit.documentId,
          chunk_id: hit.chunkId,
          filename: hit.filename,
          page: hit.pageStart,
          heading: hit.heading,
          similarity: hit.similarity,
        }));
      }
    }
  } catch (err) {
    console.warn('[ai.service] document context skipped (non-fatal):', err instanceof Error ? err.message : err);
  }

  const messages: ChatCompletionMessageParam[] = [
    {
      role: 'system',
      content: buildSystemPrompt(userId, {
        now: timeString,
        nowIso: timeIsoString,
        timezone: 'Asia/Kolkata',
        rollingSummary: options?.rollingSummary ?? null,
        knowledgeContext: options?.knowledgeContext ?? null,
        webContext: options?.webContext ?? null,
      }),
    },
    ...FEW_SHOT_DEMO,
    ...history.map(
      (turn): ChatCompletionMessageParam =>
        ({ role: turn.role, content: turn.content }) as ChatCompletionMessageParam,
    ),
    { role: 'user', content: userContent },
  ];

  // 2. Bounded model↔tool loop.
  let finalContent: string | null = null;
  let finalModel = GEMINI_MODEL;
  let finalUsage: ChatResponse['usage'];
  let toolRoundProvider: 'gemini' | 'ollama' | 'mock' = 'gemini';
  // Client actions emitted by tools this turn (play_media → mini-player).
  const clientActions: ClientAction[] = [];
  // Tasks/reminders/notes created by tools this turn (surfaced to the client
  // so sidebar counters refresh immediately, like the deterministic path).
  const createdTasks: CreatedTaskRef[] = [];
  const createdReminders: CreatedReminderRef[] = [];
  const createdNotes: CreatedNoteRef[] = [];

  for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
    const completion = await createCompletionWithFallback({
      model: finalModel, // Will be overridden by createCompletionWithFallback
      messages,
      // save_memory is appended as tool #1 so `create_task` keeps its
      // position as tools[0] (asserted by the existing tool suite).
      // Tool-gating (note-intent questions) omits tools entirely.
      ...(options?.disableTools
        ? {}
        : {
            tools: [createTaskTool, updateTaskTool, createNoteTool, saveMemoryTool, webSearchTool, playMediaTool, openUrlTool, sendEmailTool],
            tool_choice: 'auto' as const,
          }),
      temperature: 0.3,
    }, { geminiApiKey: options?.geminiApiKey });

    const rawMessage = completion.choices[0]?.message;
    // Local Ollama sometimes emits tool calls in non-standard ways
    // (`[TOOL_CALLS]` inside content, or object-valued `arguments`).
    // Repair them before the loop so they actually dispatch instead of
    // the model hallucinating a confirmation with nothing persisted.
    const assistantMessage = rawMessage ? repairToolCalls(rawMessage) : undefined;

    // No tool calls → this is the final answer.
    if (!assistantMessage?.tool_calls?.length) {
      finalContent = assistantMessage?.content?.trim() ?? null;
      finalModel = completion.model;
      toolRoundProvider = lastUsedProvider ?? 'gemini';
      finalUsage = completion.usage
        ? {
            prompt_tokens: completion.usage.prompt_tokens,
            completion_tokens: completion.usage.completion_tokens,
            total_tokens: completion.usage.total_tokens,
          }
        : undefined;
      break;
    }

    // Execute tool calls (bounded per round) and append results.
    messages.push(assistantMessage as ChatCompletionMessageParam);

    const toolCalls = assistantMessage.tool_calls.slice(0, MAX_TOOL_CALLS_PER_ROUND);
    for (const toolCall of toolCalls) {
      const outcome = await dispatchToolCall(
        client,
        userId,
        toolCall.function?.name,
        serializeToolArguments(toolCall.function?.arguments),
        { sourceMessageId, userMessage: message },
      );
      if (outcome.clientAction) {
        clientActions.push(outcome.clientAction);
      }
      if (toolCall.function?.name === 'create_task') {
        try {
          const parsedOutcome = JSON.parse(outcome.content) as {
            success?: boolean;
            task?: CreatedTaskRef;
            reminder?: CreatedReminderRef;
          };
          if (parsedOutcome.success && parsedOutcome.task) {
            createdTasks.push(parsedOutcome.task);
          }
          if (parsedOutcome.success && parsedOutcome.reminder) {
            createdReminders.push(parsedOutcome.reminder);
          }
        } catch {
          // Non-JSON tool outcome — nothing verifiable to surface.
        }
      }
      if (toolCall.function?.name === 'create_note') {
        try {
          const parsedOutcome = JSON.parse(outcome.content) as {
            success?: boolean;
            note?: CreatedNoteRef;
          };
          if (parsedOutcome.success && parsedOutcome.note) {
            createdNotes.push(parsedOutcome.note);
          }
        } catch {
          // Non-JSON tool outcome — nothing verifiable to surface.
        }
      }
      messages.push({
        role: 'tool',
        tool_call_id: toolCall.id,
        content: outcome.content,
      } as ChatCompletionMessageParam);
    }
  }

  // 3. If we exhausted MAX_TOOL_ROUNDS while the model was still asking to
  //    call tools, ask one final time WITHOUT tools so the user always gets
  //    a text reply and the loop is strictly bounded.
  if (finalContent === null) {
    const completion = await createCompletionWithFallback({
      model: finalModel,
      messages,
      temperature: 0.3,
    }, { geminiApiKey: options?.geminiApiKey });
    const assistantMessage = completion.choices[0]?.message;
    finalContent = assistantMessage?.content?.trim() ?? null;
    finalModel = completion.model;
    toolRoundProvider = lastUsedProvider ?? 'gemini';
    finalUsage = completion.usage
      ? {
          prompt_tokens: completion.usage.prompt_tokens,
          completion_tokens: completion.usage.completion_tokens,
          total_tokens: completion.usage.total_tokens,
        }
      : undefined;
  }

  // Never echo raw retrieval context into the user-facing reply.
  if (finalContent) {
    const stripped = stripRawContextEchoes(finalContent);
    finalContent = stripped.length > 0 ? stripped : null;
  }

  // Validate citations: drop any markers the model invented.
  if (documentSources.length > 0 && finalContent) {
    const sourceMap = buildSourceMap(documentSources);
    const citationResult = validateCitations(finalContent, sourceMap);
    if (citationResult.invalidMarkers.length > 0) {
      console.warn('[ai.service] dropped invented citation markers:', citationResult.invalidMarkers);
    }
    // Only return sources that were actually cited (or all if none cited but context was used).
    if (citationResult.sources.length > 0) {
      documentSources = citationResult.sources;
    }
  }

  return {
    reply: finalContent ?? "Sorry — DEEKSH couldn't generate a response just now. Please try again.",
    model: `${toolRoundProvider}:${finalModel}`,
    usage: finalUsage,
    sources: documentSources.length > 0 ? documentSources : undefined,
    document_context_used: documentContextUsed,
    client_actions: clientActions.length > 0 ? clientActions : undefined,
    ...(createdTasks.length > 0 ? { createdTasks } : {}),
    ...(createdReminders.length > 0 ? { createdReminders } : {}),
    ...(createdNotes.length > 0 ? { createdNotes } : {}),
    ...(createdTasks.length > 0 ? { tasks_changed: true } : {}),
    ...(options?.threadId ? { threadId: options.threadId } : {}),
  };
}
