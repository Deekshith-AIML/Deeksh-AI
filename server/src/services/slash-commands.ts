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
import { resolveMediaTrack } from './media.service.js';

// ---------------------------------------------------------------------------
// Parsing (pure — unit-testable without a database)
// ---------------------------------------------------------------------------

export type SlashCommand =
  | { kind: 'todo'; title: string; priority: TaskPriority }
  | { kind: 'done'; target: string }
  | { kind: 'search'; query: string }
  | { kind: 'play'; query: string };

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Lowercase + collapse whitespace (mirrors task.service title matching). */
function normalizeTitle(title: string): string {
  return title.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Parse a chat message into a slash command, or null when the message is
 * not a slash command (the caller then runs the normal LLM chat flow).
 */
export function parseSlashCommand(message: string): SlashCommand | null {
  const trimmed = message.trim();
  if (!trimmed.startsWith('/')) return null;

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
    return { kind: 'play', query: rest };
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
    const track = await resolveMediaTrack(query);
    return {
      reply: `Playing **${track.title}**`,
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
