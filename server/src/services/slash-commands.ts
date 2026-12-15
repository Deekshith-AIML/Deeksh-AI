/**
 * services/slash-commands.ts
 * --------------------------
 * Instant slash-command fast path for POST /api/chat.
 *
 * Messages starting with `/todo`, `/done`, `/search` or `/play` execute
 * directly (no LLM round-trip), so they complete in milliseconds even
 * when the AI provider is slow or unavailable:
 *
 *   /todo <title> [!high|!medium|!low]   → create a task (default medium)
 *   /done <title-or-id>                  → mark the matching OPEN task done
 *   /search <query>                      → zero-cost web search (Tavily/DDG)
 *   /play <song query>                   → resolve a playable track
 *   play <song> (natural language)       → same as /play (see below)
 *
 * SECURITY: everything runs under the verified identity. `userId` comes
 * from the auth middleware (never the message text) and task operations go
 * through `task.service.ts`, which scopes every query by `user_id` + RLS.
 * Title matching happens in JS on rows already scoped to this user, so a
 * `/done` can never complete another user's task. Web/media lookups only
 * ever build public search/watch URLs (see search/media services).
 *
 * The returned reply is a normal `ChatResponse` (plus `tasks_changed: true`
 * on a successful task mutation, or a `PLAY_MEDIA` `client_actions` entry
 * for /play) so the existing save-history + board-refresh flow in the chat
 * controller and the client store applies unchanged.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import type { ChatResponse, TaskPriority } from '../../../shared/types.js';
import * as taskService from './task.service.js';
import { searchWeb } from './search.service.js';
import { resolveMediaTrack, type MediaPlatform } from './media.service.js';
import { resolveTargetUrl } from './url.service.js';
import { validateEmailDraft } from './email.service.js';
import { ingestDocument, listDocuments, searchKnowledge, extractDocumentCue, fetchLatestDocumentChunks, type KnowledgeDoc, type KnowledgeSearchHit } from './knowledge.service.js';
import { createCompletionWithFallback } from './ai.service.js';
import { importFromUrl, NotesImportError } from './notes-import.service.js';
import type { Task } from '../../../shared/types.js';

// ---------------------------------------------------------------------------
// Parsing (pure — unit-testable without a database)
// ---------------------------------------------------------------------------

export type SlashCommand =
  | { kind: 'todo'; title: string; priority: TaskPriority }
  | { kind: 'done'; target: string }
  | { kind: 'search'; query: string }
  | { kind: 'play'; query: string; platform: MediaPlatform }
  | { kind: 'open'; target: string }
  | { kind: 'email'; to: string; subject: string; body: string }
  | { kind: 'note'; title: string; content: string }
  | { kind: 'ask'; question: string }
  | { kind: 'learn'; url: string }
  | { kind: 'digest' };

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Lowercase + collapse whitespace (mirrors task.service title matching). */
function normalizeTitle(title: string): string {
  return title.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Parse a chat message into a slash command, or null when the message is
 * not a slash command (the caller then runs the normal LLM chat flow).
 *
 * Also recognizes natural-language playback intents ("play sahiba song",
 * "caplay chuttamalle song", "please play X on spotify") so plain-English
 * requests never reach the (hallucination-prone) local LLM. Task-like
 * phrases ("play a role…", "play around with…") are excluded.
 */
const NL_PLAY_RE =
  /^(?:can\s+you\s+|can\s+|please\s+|hey\s+deeksh[,\s]+)?(?:can\s+play|ca?play|play)\s+(.+)$/i;
/** Tails that are NOT media intents even though they start with "play". */
const NL_PLAY_EXCLUDE_RE = /^(a\s+role\b|around\b|with\b|along\s+with\b|games?\b)/i;
/** Long sentences are conversation, not commands (let the LLM handle them). */
const NL_PLAY_MAX_QUERY_CHARS = 120;

/** Strip a trailing "on youtube" / "on spotify" platform suffix. */
function extractPlayPlatform(text: string): { query: string; platform: MediaPlatform } {
  const m = /\s+on\s+(youtube|spotify)\s*\.?\s*$/i.exec(text);
  if (m) {
    return {
      query: text.slice(0, m.index).trim(),
      platform: m[1]!.toLowerCase() as MediaPlatform,
    };
  }
  return { query: text.trim(), platform: 'youtube' };
}

/** Natural-language playback intent → play command (null when not media). */
function parseNaturalLanguagePlay(trimmed: string): SlashCommand | null {
  const m = NL_PLAY_RE.exec(trimmed);
  if (!m) return null;
  const tail = m[1]!.trim();
  if (!tail || tail.length > NL_PLAY_MAX_QUERY_CHARS) return null;
  if (NL_PLAY_EXCLUDE_RE.test(tail)) return null;
  const { query, platform } = extractPlayPlatform(tail);
  if (!query) return null;
  return { kind: 'play', query, platform };
}

const NL_OPEN_RE = /^(?:please\s+|can you\s+)?open\s+(.+)$/i;
/** "open tasks/bugs/…" talks about the board, not a website — no intercept. */
const NL_OPEN_EXCLUDE_RE = /^(?:the\s+|my\s+)?(tasks?|bugs?|issues?|tickets?)\b/i;
const NL_OPEN_MAX_TARGET_CHARS = 80;

/** Natural-language site intent ("open github") → open command. */
function parseNaturalLanguageOpen(trimmed: string): SlashCommand | null {
  const m = NL_OPEN_RE.exec(trimmed);
  if (!m) return null;
  const target = m[1]!.trim();
  if (!target || target.length > NL_OPEN_MAX_TARGET_CHARS) return null;
  if (NL_OPEN_EXCLUDE_RE.test(target)) return null;
  return { kind: 'open', target };
}

/** Parse `/email <to> | <subject> | <body>` (body may contain further pipes). */
function parseEmailCommand(rest: string): SlashCommand | null {
  const firstPipe = rest.indexOf('|');
  if (firstPipe < 0) return { kind: 'email', to: rest.trim(), subject: '', body: '' };
  const secondPipe = rest.indexOf('|', firstPipe + 1);
  if (secondPipe < 0) {
    return {
      kind: 'email',
      to: rest.slice(0, firstPipe).trim(),
      subject: rest.slice(firstPipe + 1).trim(),
      body: '',
    };
  }
  return {
    kind: 'email',
    to: rest.slice(0, firstPipe).trim(),
    subject: rest.slice(firstPipe + 1, secondPipe).trim(),
    body: rest.slice(secondPipe + 1).trim(),
  };
}

export function parseSlashCommand(message: string): SlashCommand | null {
  const trimmed = message.trim();
  if (!trimmed.startsWith('/')) {
    return parseNaturalLanguagePlay(trimmed) ?? parseNaturalLanguageOpen(trimmed);
  }

  const spaceIdx = trimmed.indexOf(' ');
  const command = (spaceIdx === -1 ? trimmed : trimmed.slice(0, spaceIdx)).toLowerCase();
  const rest = spaceIdx === -1 ? '' : trimmed.slice(spaceIdx + 1).trim();

  if (command === '/todo') {
    let priority: TaskPriority = 'medium';
    let title = rest;
    const priorityMatch = /!(high|medium|low)\b/i.exec(title);
    if (priorityMatch) {
      priority = priorityMatch[1]!.toLowerCase() as TaskPriority;
      title = title.replace(/!(high|medium|low)\b/gi, ' ');
    }
    title = title.replace(/\s+/g, ' ').trim();
    return { kind: 'todo', title, priority };
  }

  if (command === '/done') {
    return { kind: 'done', target: rest };
  }

  if (command === '/search') {
    return { kind: 'search', query: rest };
  }

  if (command === '/play') {
    const { query, platform } = extractPlayPlatform(rest);
    return { kind: 'play', query, platform };
  }

  if (command === '/open') {
    return { kind: 'open', target: rest };
  }

  if (command === '/email') {
    return parseEmailCommand(rest);
  }

  if (command === '/note') {
    const pipeIdx = rest.indexOf('|');
    if (pipeIdx < 0) {
      return { kind: 'note', title: rest.trim(), content: '' };
    }
    return {
      kind: 'note',
      title: rest.slice(0, pipeIdx).trim(),
      content: rest.slice(pipeIdx + 1).trim(),
    };
  }

  if (command === '/digest') {
    return { kind: 'digest' };
  }

  if (command === '/ask') {
    return { kind: 'ask', question: rest };
  }

  if (command === '/learn') {
    return { kind: 'learn', url: rest.split(/\s+/)[0] ?? '' };
  }

  return null;
}

// ---------------------------------------------------------------------------
// Execution (database effects via task.service.ts)
// ---------------------------------------------------------------------------

const SLASH_MODEL = 'slash-command';

function slashReply(reply: string, tasksChanged: boolean): ChatResponse {
  return {
    reply,
    model: SLASH_MODEL,
    tasks_changed: tasksChanged,
    document_context_used: false,
  };
}

function isSameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/**
 * Build the end-of-day Markdown digest from tasks + saved notes.
 * Mirrored client-side by `client/src/lib/digest.ts` for the
 * one-click Export button (same section structure).
 */
export interface DigestMemoryEntry {
  content: string;
  category: string;
  pinned?: boolean;
}

export function buildDigestMarkdown(
  tasks: Task[],
  docs: KnowledgeDoc[],
  now: Date = new Date(),
  memories: DigestMemoryEntry[] = [],
): string {
  const dateLabel = now.toISOString().slice(0, 10);
  const nowMs = now.getTime();

  const completedToday = tasks.filter(
    (t) => t.status === 'done' && t.updated_at && isSameDay(new Date(t.updated_at), now),
  );
  const inProgress = tasks.filter((t) => t.status === 'in_progress');
  const overdue = tasks.filter(
    (t) =>
      t.status !== 'done' &&
      t.due_date !== null &&
      new Date(t.due_date).getTime() < nowMs,
  );
  const highPriority = tasks.filter((t) => t.status !== 'done' && t.priority === 'high');

  const section = (heading: string, lines: string[]): string =>
    `## ${heading} (${lines.length})\n${lines.length ? lines.join('\n') : '- None'}`;

  const lines: string[] = [`# DEEKSH AI — Daily Digest (${dateLabel})`, ''];
  lines.push(
    section(
      'Completed today',
      completedToday.map((t) => `- [x] ${t.title}`),
    ),
    '',
    section(
      'In progress',
      inProgress.map((t) => `- [ ] ${t.title} (priority: ${t.priority})`),
    ),
    '',
    section(
      'Overdue',
      overdue.map(
        (t) => `- [ ] ${t.title} (due ${new Date(t.due_date as string).toISOString().slice(0, 10)})`,
      ),
    ),
    '',
    section(
      'High priority',
      highPriority.map((t) => `- [ ] ${t.title}`),
    ),
    '',
    section(
      'Saved notes',
      docs.slice(0, 10).map((d) => `- ${d.title} (${d.source_type})`),
    ),
    '',
    section(
      'Remembered context',
      memories.map((m) => `- ${m.pinned ? '📌 ' : ''}[${m.category}] ${m.content}`),
    ),
  );

  return lines.join('\n');
}

/**
 * Execute a parsed slash command against the task service and return the
 * chat response. Never throws for user-level problems (empty title,
 * unknown task) — those are answered in the reply text so the user can
 * correct themselves. Genuine DB failures propagate as TaskServiceError.
 */
export async function executeSlashCommand(
  client: SupabaseClient,
  userId: string,
  command: SlashCommand,
): Promise<ChatResponse> {
  if (command.kind === 'todo') {
    if (!command.title) {
      return slashReply(
        'Usage: /todo <title> [!high|!medium|!low] — e.g. /todo Buy milk !high',
        false,
      );
    }
    const task = await taskService.createTask(client, userId, {
      title: command.title,
      priority: command.priority,
    });
    return slashReply(
      `Created task "${task.title}" (priority: ${task.priority}).`,
      true,
    );
  }

  if (command.kind === 'search') {
    const query = command.query.trim();
    if (!query) {
      return slashReply('Usage: /search <query> — e.g. /search latest TypeScript news', false);
    }
    const results = await searchWeb(query);
    if (results.length === 0) {
      return slashReply(`No web results found for "${query}".`, false);
    }
    const lines = results.map(
      (r, i) => `[S${i + 1}] ${r.title} (${r.url})\n${r.snippet}`,
    );
    return slashReply(
      `Web results for "${query}":\n\n${lines.join('\n\n')}`,
      false,
    );
  }

  if (command.kind === 'play') {
    const query = command.query.trim();
    if (!query) {
      return slashReply('Usage: /play <song or video> — e.g. /play lofi beats to relax', false);
    }
    const track = await resolveMediaTrack(query, command.platform);
    const reply = track.embedId
      ? `Playing **${track.title}**`
      : track.platform === 'spotify'
        ? `Opening Spotify search for **${query}**`
        : `Opening YouTube search for **${query}**`;
    return {
      reply,
      model: SLASH_MODEL,
      tasks_changed: false,
      document_context_used: false,
      client_actions: [
        {
          type: 'PLAY_MEDIA',
          title: track.title,
          url: track.url,
          embedId: track.embedId,
          platform: track.platform,
        },
      ],
    };
  }

  if (command.kind === 'open') {
    const target = command.target.trim();
    if (!target) {
      return slashReply('Usage: /open <site> — e.g. /open github', false);
    }
    const resolved = await resolveTargetUrl(target);
    return {
      reply: `Opening **${resolved.label}**`,
      model: SLASH_MODEL,
      tasks_changed: false,
      document_context_used: false,
      client_actions: [
        { type: 'OPEN_URL', label: resolved.label, url: resolved.url },
      ],
    };
  }

  if (command.kind === 'email') {
    // Draft-first: validate and hand the user a confirmation card.
    // NOTHING is sent here — dispatch happens only via POST /api/email/send
    // after the user reviews/edits and presses Send in the UI.
    const draft = { to: command.to, subject: command.subject, body: command.body };
    const validation = validateEmailDraft(draft);
    if (!validation.ok) {
      return slashReply(
        `I couldn't prepare that email: ${validation.error} Use: /email <to> | <subject> | <body>`,
        false,
      );
    }
    return {
      reply: 'Draft ready — review it below and press Send when you\'re happy with it.',
      model: SLASH_MODEL,
      tasks_changed: false,
      document_context_used: false,
      client_actions: [
        {
          type: 'CONFIRM_EMAIL',
          to: draft.to.trim(),
          subject: draft.subject,
          body: draft.body,
        },
      ],
    };
  }

  if (command.kind === 'note') {
    const title = command.title.trim();
    const content = command.content.trim();
    if (!title || !content) {
      return slashReply('Usage: /note <title> | <content> — e.g. /note Groceries | milk, eggs, bread', false);
    }
    try {
      await ingestDocument(client, userId, { title, content, sourceType: 'note' });
      return slashReply(`Saved note "**${title}**" to your knowledge base.`, false);
    } catch (err) {
      return slashReply(
        `I couldn't save that note: ${err instanceof Error ? err.message : 'unknown error'}`,
        false,
      );
    }
  }

  if (command.kind === 'ask') {
    // Knowledge-only path: deterministic retrieval, then a SINGLE
    // no-tools completion grounded strictly in the [N#] snippets — the
    // model cannot misfire into create_task/web_search/etc. here.
    const question = command.question.trim();
    if (!question) {
      return slashReply('Usage: /ask <question> — e.g. /ask what is the zebra launch code', false);
    }

    const hits = await searchKnowledge(client, userId, question, 4);
    let relevant: KnowledgeSearchHit[] = hits.filter((h) => h.score >= 0.35);

    // Generic document-reference fallback ("what is there in the pdf?",
    // "summarize Deekshith.pdf"): such questions have almost no content
    // tokens, so similarity search misses the user's latest upload even
    // though it was just indexed. Fetch that document's opening chunks
    // in document order and ground the answer in them directly.
    const cue = extractDocumentCue(question);
    if (cue) {
      const cueHits = await fetchLatestDocumentChunks(client, userId, {
        filename: cue.filename,
        extension: cue.extension,
        limit: 6,
      });
      if (cueHits.length > 0 && (cue.filename !== null || relevant.length === 0)) {
        relevant = cueHits;
      }
    }

    if (relevant.length === 0) {
      return slashReply('No matching notes found for that question.', false);
    }

    const notesBlock = relevant
      .map((h, i) => `[N${i + 1}] ${h.title}: ${h.snippet}`)
      .join('\n');
    const completion = await createCompletionWithFallback({
      model: '',
      messages: [
        {
          role: 'system',
          content: [
            'You are DEEKSH AI. Answer questions strictly from the user\'s saved notes below.',
            'Use ONLY the notes. Cite [N#] for every claim taken from them.',
            'If the notes do not contain the answer, say so plainly.',
            '',
            '--- SAVED NOTES ---',
            notesBlock,
            '--- END SAVED NOTES ---',
          ].join('\n'),
        },
        { role: 'user', content: question },
      ],
      temperature: 0.2,
    });

    const answer = completion.choices[0]?.message?.content?.trim();
    return slashReply(answer || 'I could not answer that from your notes.', false);
  }

  if (command.kind === 'learn') {
    // Web URL ingestion into the knowledge base (SSRF-guarded service,
    // same path as POST /api/notes/ingest-url).
    const url = command.url.trim();
    if (!url) {
      return slashReply('Usage: /learn <url> — e.g. /learn https://example.com/article', false);
    }
    try {
      const result = await importFromUrl(client, userId, url);
      return slashReply(
        `📎 Learned “${result.title}” from ${result.url} — ${result.chunksIndexed} chunk(s) indexed in your knowledge base. Ask me about it with /ask.`,
        false,
      );
    } catch (err) {
      const message = err instanceof NotesImportError
        ? err.message
        : 'Could not learn from that URL. Please try again.';
      return slashReply(`I couldn't learn from that URL: ${message}`, false);
    }
  }

  if (command.kind === 'digest') {
    const [allTasks, docs] = await Promise.all([
      taskService.listTasks(client, userId),
      listDocuments(client, userId).catch(() => [] as KnowledgeDoc[]),
    ]);
    // Remembered context: pinned first, then deadlines, then most recently
    // updated — top 8 active/needs_review memories, best-effort.
    let digestMemories: DigestMemoryEntry[] = [];
    try {
      const { data } = await client
        .from('memories')
        .select('*')
        .eq('user_id', userId)
        .in('status', ['active', 'needs_review'])
        .limit(50);
      const rows = (Array.isArray(data) ? data : []) as Array<{
        content: string;
        category: string;
        pinned?: boolean;
        updated_at?: string;
      }>;
      digestMemories = rows
        .sort((a, b) => {
          const pinDiff = Number(b.pinned === true) - Number(a.pinned === true);
          if (pinDiff !== 0) return pinDiff;
          const aDeadline = a.category === 'deadline' ? 0 : 1;
          const bDeadline = b.category === 'deadline' ? 0 : 1;
          if (aDeadline !== bDeadline) return aDeadline - bDeadline;
          return String(b.updated_at ?? '').localeCompare(String(a.updated_at ?? ''));
        })
        .slice(0, 8)
        .map((m) => ({ content: m.content, category: m.category, pinned: m.pinned === true }));
    } catch {
      digestMemories = [];
    }
    const markdown = buildDigestMarkdown(allTasks, docs, new Date(), digestMemories);
    return slashReply(markdown, false);
  }

  // /done
  const target = command.target.trim();
  if (!target) {
    return slashReply('Usage: /done <task title or id>', false);
  }

  const openTasks = (await taskService.listTasks(client, userId)).filter(
    (t) => t.status !== 'done',
  );

  let match: (typeof openTasks)[number] | undefined;

  if (UUID_RE.test(target)) {
    match = openTasks.find((t) => t.id === target);
    if (!match) {
      // The id may belong to an already-done task — say so honestly
      // instead of "not found" (scoped lookup still only sees own tasks).
      const owned = await taskService.getTaskById(client, userId, target);
      if (owned) {
        return slashReply(`Task "${owned.title}" is already done.`, false);
      }
      return slashReply('No open task matches that id.', false);
    }
  } else {
    const needle = normalizeTitle(target);
    // 1) Exact normalized-title match.
    match = openTasks.find((t) => normalizeTitle(t.title) === needle);
    // 2) Unique substring match (friendlier: "/done dentist" for
    //    "Call the dentist").
    if (!match) {
      const partial = openTasks.filter((t) =>
        normalizeTitle(t.title).includes(needle),
      );
      if (partial.length === 1) {
        match = partial[0];
      } else if (partial.length > 1) {
        return slashReply(
          `Multiple open tasks match "${target}" — be more specific or use the task id.`,
          false,
        );
      }
    }
    if (!match) {
      return slashReply(`No open task matches "${target}".`, false);
    }
  }

  const updated = await taskService.updateTask(client, userId, match.id, {
    status: 'done',
  });
  return slashReply(`Marked "${updated.title}" as done.`, true);
}
