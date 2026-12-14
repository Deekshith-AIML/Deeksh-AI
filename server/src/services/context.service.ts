/**
 * services/context.service.ts
 * ---------------------------
 * Persistent conversation context (migration 0019): chat threads +
 * messages with a rolling summary, so the assistant remembers across
 * reloads, long sessions, and past interactions — at $0 cost.
 *
 * Responsibilities:
 *   - `getOrCreateActiveThread` — resolve the thread a chat turn
 *     belongs to (explicit id → most recent → create).
 *   - `appendTurn` — persist BOTH turns of every exchange, including
 *     slash-command fast-path turns (/todo, /play, /open, /search,
 *     /email), with client_actions + sources preserved for reload
 *     hydration.
 *   - `buildConversationContext` — { rollingSummary, recentMessages }
 *     (last 12 messages, chronological) for the LLM prompt.
 *   - `maybeSummarizeThread` — background rolling compression: once
 *     more than 16 turns sit unsummarized, an async (non-blocking)
 *     merge of the previous summary + older messages produces a
 *     <=250-word bullet summary and advances the watermark.
 *
 * SECURITY: every query is scoped by the verified `userId` (+ RLS).
 * A foreign thread id is indistinguishable from a missing one.
 * Summarization failures are logged and swallowed — they must never
 * break or block a chat response.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import type { ClientAction, DocumentSource, MessageRole } from '../../../shared/types.js';
import { createCompletionWithFallback } from './ai.service.js';

/** Database/service failure (server logs only; sanitized by the app). */
export class ChatContextError extends Error {
  constructor(
    message: string,
    public readonly code?: string,
  ) {
    super(message);
    this.name = 'ChatContextError';
  }
}

export interface ChatThread {
  id: string;
  user_id: string;
  title: string | null;
  rolling_summary: string | null;
  summarized_through_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface ChatThreadMessage {
  id: string;
  thread_id: string;
  user_id: string;
  role: 'user' | 'assistant';
  content: string;
  client_actions: ClientAction[] | null;
  sources: DocumentSource[] | null;
  created_at: string;
}

export interface ConversationContext {
  rollingSummary: string | null;
  recentMessages: Array<{ role: MessageRole; content: string }>;
}

/** Messages handed to the model as recent turns (plus the summary). */
export const RECENT_MESSAGE_LIMIT = 12;
/** Summarize once unsummarized messages exceed 16 turns (32 messages). */
export const SUMMARIZE_THRESHOLD_MESSAGES = 32;
/** Hard cap on messages fetched for a summarization pass. */
const SUMMARIZE_FETCH_LIMIT = 500;

function nowIso(): string {
  return new Date().toISOString();
}

// ---------------------------------------------------------------------------
// Threads
// ---------------------------------------------------------------------------

/** Create a fresh thread for the verified user. */
export async function createThread(
  client: SupabaseClient,
  userId: string,
): Promise<ChatThread> {
  const ts = nowIso();
  const { data, error } = await client
    .from('chat_threads')
    .insert({ user_id: userId, title: null, rolling_summary: null, summarized_through_id: null, created_at: ts, updated_at: ts })
    .select()
    .single();

  if (error) {
    throw new ChatContextError(`Failed to create chat thread: ${error.message}`, error.code);
  }
  return data as ChatThread;
}

/** Fetch one thread owned by the user (null when missing/foreign). */
export async function getThread(
  client: SupabaseClient,
  userId: string,
  threadId: string,
): Promise<ChatThread | null> {
  const { data, error } = await client
    .from('chat_threads')
    .select('*')
    .eq('id', threadId)
    .eq('user_id', userId)
    .maybeSingle();

  if (error) {
    throw new ChatContextError(`Failed to load chat thread: ${error.message}`, error.code);
  }
  return (data as ChatThread | null) ?? null;
}

/** Lightweight thread summary for list UIs (switcher/palette). */
export interface ChatThreadSummary {
  id: string;
  title: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * List the user's threads, most recently active first. Ownership-scoped
 * (+ RLS): other users' threads are never returned.
 */
export async function listUserThreads(
  client: SupabaseClient,
  userId: string,
  limit = 25,
): Promise<ChatThreadSummary[]> {
  const { data, error } = await client
    .from('chat_threads')
    .select('id, title, created_at, updated_at')
    .eq('user_id', userId)
    .order('updated_at', { ascending: false })
    .limit(limit);

  if (error) {
    throw new ChatContextError(`Failed to list chat threads: ${error.message}`, error.code);
  }
  return (data ?? []) as ChatThreadSummary[];
}

/**
 * Delete a thread owned by the user (chat_messages cascade via FK).
 * Returns false when the thread does not exist or belongs to someone
 * else — indistinguishable by design.
 */
export async function deleteUserThread(
  client: SupabaseClient,
  userId: string,
  threadId: string,
): Promise<boolean> {
  const { data, error } = await client
    .from('chat_threads')
    .delete()
    .eq('id', threadId)
    .eq('user_id', userId)
    .select('id');

  if (error) {
    throw new ChatContextError(`Failed to delete chat thread: ${error.message}`, error.code);
  }
  return (data?.length ?? 0) > 0;
}

/**
 * Resolve the active thread: the requested one when it exists and
 * belongs to the user, otherwise the user's most recently updated
 * thread, otherwise a brand-new one.
 */
export async function getOrCreateActiveThread(
  client: SupabaseClient,
  userId: string,
  threadId?: string | null,
): Promise<ChatThread> {
  if (threadId) {
    const requested = await getThread(client, userId, threadId);
    if (requested) return requested;
    // Foreign/missing id: fall through to the user's own active thread
    // (never leak or hijack another user's conversation).
  }

  const { data, error } = await client
    .from('chat_threads')
    .select('*')
    .eq('user_id', userId)
    .order('updated_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    throw new ChatContextError(`Failed to load active chat thread: ${error.message}`, error.code);
  }
  if (data) return data as ChatThread;

  return createThread(client, userId);
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

/** All messages of a thread, oldest → newest (ownership-scoped). */
export async function listThreadMessages(
  client: SupabaseClient,
  userId: string,
  threadId: string,
): Promise<ChatThreadMessage[]> {
  const { data, error } = await client
    .from('chat_messages')
    .select('*')
    .eq('thread_id', threadId)
    .eq('user_id', userId)
    .order('created_at', { ascending: true });

  if (error) {
    throw new ChatContextError(`Failed to list chat messages: ${error.message}`, error.code);
  }
  return (data ?? []) as ChatThreadMessage[];
}

/**
 * Persist one full exchange (user + assistant) to a thread. Also derives
 * the thread title from the first user message and touches updated_at
 * (the DB trigger maintains it too; explicit set keeps test fakes honest).
 */
export async function appendTurn(
  client: SupabaseClient,
  threadId: string,
  userId: string,
  userContent: string,
  assistant: {
    content: string;
    clientActions?: ClientAction[] | null;
    sources?: DocumentSource[] | null;
  },
): Promise<void> {
  const rows = [
    {
      thread_id: threadId,
      user_id: userId,
      role: 'user' as const,
      content: userContent,
      client_actions: null,
      sources: null,
      created_at: nowIso(),
    },
    {
      thread_id: threadId,
      user_id: userId,
      role: 'assistant' as const,
      content: assistant.content,
      client_actions: assistant.clientActions ?? null,
      sources: assistant.sources ?? null,
      created_at: nowIso(),
    },
  ];

  const { error } = await client.from('chat_messages').insert(rows);
  if (error) {
    throw new ChatContextError(`Failed to persist chat turn: ${error.message}`, error.code);
  }

  // Title from the first user message (only when still untitled) + touch.
  const patch: Record<string, unknown> = { updated_at: nowIso() };
  const thread = await getThread(client, userId, threadId).catch(() => null);
  if (thread && !thread.title) {
    patch.title = userContent.trim().slice(0, 60) || null;
  }
  await client
    .from('chat_threads')
    .update(patch)
    .eq('id', threadId)
    .eq('user_id', userId);
}

/**
 * Append a single lightweight system/context note to a thread (e.g.
 * "📎 Uploaded Deekshith.pdf — 5 chunks indexed") so follow-up turns in
 * this conversation immediately know what was just imported. Stored as
 * an assistant-role message (the only non-user role in the schema).
 * Returns false when the thread is missing/not owned. Never throws on
 * the happy path — callers treat noting as best-effort.
 */
export async function appendSystemNote(
  client: SupabaseClient,
  threadId: string,
  userId: string,
  content: string,
): Promise<boolean> {
  const thread = await getThread(client, userId, threadId).catch(() => null);
  if (!thread) return false;
  const { error } = await client.from('chat_messages').insert({
    thread_id: threadId,
    user_id: userId,
    role: 'assistant' as const,
    content,
    client_actions: null,
    sources: null,
    created_at: nowIso(),
  });
  if (error) {
    throw new ChatContextError(`Failed to persist thread note: ${error.message}`, error.code);
  }
  await client
    .from('chat_threads')
    .update({ updated_at: nowIso() })
    .eq('id', threadId)
    .eq('user_id', userId);
  return true;
}

/**
 * Build the LLM context for a thread: the rolling summary (system
 * context) plus the last RECENT_MESSAGE_LIMIT messages in chronological
 * order as raw turns (the model also sees them verbatim in history).
 */
export async function buildConversationContext(
  client: SupabaseClient,
  userId: string,
  threadId: string,
): Promise<ConversationContext> {
  const thread = await getThread(client, userId, threadId);
  const messages = await listThreadMessages(client, userId, threadId);

  return {
    rollingSummary: thread?.rolling_summary ?? null,
    recentMessages: messages.slice(-RECENT_MESSAGE_LIMIT).map((m) => ({
      role: m.role,
      content: m.content,
    })),
  };
}

// ---------------------------------------------------------------------------
// Background rolling compression
// ---------------------------------------------------------------------------

const SUMMARIZE_SYSTEM_PROMPT = [
  'You summarize a chat conversation between a user and DEEKSH AI, their personal assistant.',
  'Merge the PREVIOUS SUMMARY (if any) with the NEW MESSAGES into one updated summary.',
  'Output ONLY bullet points (max 250 words total) covering:',
  '- key facts and decisions from the conversation',
  '- tasks created/updated/completed, reminders set',
  '- songs played or sites opened',
  '- the user\'s stated preferences',
  'Be factual and terse. Do not invent anything not present in the text.',
].join('\n');

/**
 * Synchronously fold older messages into the rolling summary when the
 * unsummarized backlog exceeds 16 turns (32 messages). Keeps the most
 * recent RECENT_MESSAGE_LIMIT messages verbatim outside the summary.
 * Returns true when a summary was written. Never throws to callers that
 * use `maybeSummarizeThread`; direct callers (tests) see honest results.
 */
export async function summarizeThreadNow(
  client: SupabaseClient,
  userId: string,
  threadId: string,
): Promise<boolean> {
  const thread = await getThread(client, userId, threadId);
  if (!thread) return false;

  const { data, error } = await client
    .from('chat_messages')
    .select('*')
    .eq('thread_id', threadId)
    .eq('user_id', userId)
    .order('created_at', { ascending: true })
    .limit(SUMMARIZE_FETCH_LIMIT);
  if (error) {
    throw new ChatContextError(`Failed to load messages for summarization: ${error.message}`, error.code);
  }
  const messages = (data ?? []) as ChatThreadMessage[];

  let watermarkIdx = -1;
  if (thread.summarized_through_id) {
    watermarkIdx = messages.findIndex((m) => m.id === thread.summarized_through_id);
  }
  const unsummarized = watermarkIdx >= 0 ? messages.slice(watermarkIdx + 1) : messages;
  if (unsummarized.length <= SUMMARIZE_THRESHOLD_MESSAGES) return false;

  const toSummarize = unsummarized.slice(0, unsummarized.length - RECENT_MESSAGE_LIMIT);
  if (toSummarize.length === 0) return false;

  const transcript = toSummarize
    .map((m) => `${m.role}: ${m.content}`)
    .join('\n');
  const userPrompt = [
    thread.rolling_summary
      ? `PREVIOUS SUMMARY:\n${thread.rolling_summary}`
      : 'PREVIOUS SUMMARY:\n(none yet)',
    '',
    'NEW MESSAGES:',
    transcript,
  ].join('\n');

  const completion = await createCompletionWithFallback({
    model: '',
    messages: [
      { role: 'system', content: SUMMARIZE_SYSTEM_PROMPT },
      { role: 'user', content: userPrompt },
    ],
    temperature: 0.2,
  });

  const summary = completion.choices[0]?.message?.content?.trim();
  if (!summary) return false;

  const { error: updateError } = await client
    .from('chat_threads')
    .update({
      rolling_summary: summary.slice(0, 4000),
      summarized_through_id: toSummarize[toSummarize.length - 1]!.id,
      updated_at: nowIso(),
    })
    .eq('id', threadId)
    .eq('user_id', userId);
  if (updateError) {
    throw new ChatContextError(`Failed to save rolling summary: ${updateError.message}`, updateError.code);
  }
  return true;
}

/**
 * Fire-and-forget summarization trigger. NEVER blocks (or breaks) the
 * chat response: failures are logged and dropped.
 */
export function maybeSummarizeThread(
  client: SupabaseClient,
  userId: string,
  threadId: string,
): void {
  void summarizeThreadNow(client, userId, threadId).catch((err) => {
    console.warn(
      '[context] rolling summarization failed (non-fatal):',
      err instanceof Error ? err.message : err,
    );
  });
}
