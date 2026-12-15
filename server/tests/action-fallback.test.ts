/**
 * tests/action-fallback.test.ts
 * -----------------------------
 * Pure task/reminder action intents:
 *   - RAG ([S#] document chunks / [N#] knowledge) is NOT injected when
 *     the user issues a direct "add a … task … remind me …" command,
 *     even with documents selected;
 *   - the deterministic fallback creates the high-priority task due
 *     tomorrow 18:00 IST and the reminder tomorrow 17:00 IST even when
 *     the LLM tool layer is down;
 *   - POST /api/chat surfaces createdTasks/createdReminders so the
 *     client refreshes both sidebar counters immediately;
 *   - raw context echoes are stripped from model replies.
 *
 * Clock frozen to Friday 2026-10-23 09:30 IST (tomorrow = Oct 24).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';

const { openaiCreate } = vi.hoisted(() => ({ openaiCreate: vi.fn() }));

vi.mock('openai', () => {
  class APIConnectionTimeoutError extends Error {}
  class APIError extends Error {}
  class FakeOpenAI {
    chat = { completions: { create: openaiCreate } };
    static APIConnectionTimeoutError = APIConnectionTimeoutError;
    static APIError = APIError;
  }
  return { default: FakeOpenAI };
});

vi.mock('../src/services/supabase.service.js', async () => {
  const { fakeCreateUserScopedClient } = await import('./helpers/fakeSupabase.js');
  return {
    createUserScopedClient: fakeCreateUserScopedClient,
    createAdminClient: () => {
      throw new Error('admin client unavailable in tests');
    },
  };
});

import app from '../src/app.js';
import { chat, stripRawContextEchoes } from '../src/services/ai.service.js';
import {
  isPureActionIntent,
  isTaskReminderActionIntent,
  hasDocumentReference,
} from '../src/services/intent.service.js';
import { parseTaskReminderCommand } from '../src/services/action-fallback.service.js';
import { ingestDocument } from '../src/services/knowledge.service.js';
import { setClock, resetClock } from '../src/services/date.service.js';
import {
  fakeCreateUserScopedClient,
  registerUser,
  resetFakeSupabase,
  fakeDb,
  forceMatchSimilarity,
} from './helpers/fakeSupabase.js';
import type { FakeDocument } from './helpers/fakeSupabase.js';
import { assistantReply, assistantWithToolCalls, createTaskCall } from './helpers/geminiMocks.js';

const TOKEN = 'headerAF.payloadAF.signatureAF';
const USER = '44444444-4444-4444-8444-444444444444';
const auth = () => ({ Authorization: `Bearer ${TOKEN}` });

const FROZEN = '2026-10-23T09:30:00+05:30';
const EXACT =
  'Add a high-priority task to finalize my DEEKSH AI presentation slides by tomorrow 6 PM and remind me 1 hour before.';

function seedReadyDocument(id: string, content: string): FakeDocument {
  const row: FakeDocument = {
    id,
    user_id: USER,
    original_filename: `${id}.txt`,
    storage_filename: `${id}.txt`,
    extension: 'txt',
    mime_type: 'text/plain',
    file_size: 100,
    content_hash: randomUUID().replace(/-/g, ''),
    storage_path: `${USER}/${id}/${id}.txt`,
    status: 'ready',
    page_count: null,
    text_char_count: 100,
    chunk_count: 1,
    extraction_metadata: {},
    error_message: null,
    deletion_attempts: 0,
    deletion_error: null,
    processing_started_at: null,
    processing_completed_at: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  fakeDb.documents.push(row);
  fakeDb.document_chunks.push({
    id: randomUUID(),
    document_id: id,
    user_id: USER,
    chunk_index: 0,
    content,
    embedding: Array.from({ length: 1536 }, () => 0.1),
    embedding_provider: 'gemini',
    embedding_model_version: 'gemini-embedding-2',
    embedding_dimensions: 1536,
    page_start: 1,
    page_end: 1,
    heading: 'Planning',
    section_path: 'Planning',
    paragraph_start: 0,
    paragraph_end: 0,
    char_start: 0,
    char_end: content.length,
    token_estimate: 10,
    created_at: new Date().toISOString(),
  });
  return row;
}

function allPromptText(): string {
  return openaiCreate.mock.calls
    .map((c) => JSON.stringify((c[0] as { messages?: unknown }).messages ?? ''))
    .join('\n');
}

describe('pure action intent detection', () => {
  it('classifies the exact task+reminder command as pure action', () => {
    expect(isTaskReminderActionIntent(EXACT)).toBe(true);
    expect(isPureActionIntent(EXACT)).toBe(true);
  });

  it('document references disqualify purity', () => {
    expect(hasDocumentReference('Add a task based on the PDF report')).toBe(true);
    expect(hasDocumentReference('create a task from my notes')).toBe(true);
    expect(hasDocumentReference('add a task in the doc about deadlines')).toBe(true);
    expect(isPureActionIntent('Add a task based on the PDF report')).toBe(false);
  });

  it('non-action questions are not pure actions', () => {
    expect(isPureActionIntent('Summarize the vendor scorecard timeline.')).toBe(false);
    expect(isPureActionIntent('What is there in the pdf?')).toBe(false);
    expect(isTaskReminderActionIntent('schedule a dentist appointment')).toBe(true);
  });
});

describe('deterministic task/reminder parser', () => {
  beforeEach(() =>
    setClock({
      now: () => new Date(FROZEN),
      nowString: () => new Date(FROZEN).toISOString(),
    }),
  );
  afterEach(() => resetClock());

  it('parses the exact command to high priority, due tomorrow 18:00, reminder 17:00', () => {
    const parsed = parseTaskReminderCommand(EXACT);
    expect(parsed).not.toBeNull();
    expect(parsed!.title).toContain('DEEKSH AI presentation slides');
    expect(parsed!.priority).toBe('high');
    expect(parsed!.dueDateIso).toBe('2026-10-24T12:30:00.000Z'); // 18:00 IST
    expect(parsed!.reminderAtIso).toBe('2026-10-24T11:30:00.000Z'); // 17:00 IST
  });

  it('parses remind-only commands (task without due date + reminder)', () => {
    const parsed = parseTaskReminderCommand('Remind me to call the dentist tomorrow at 9 AM');
    expect(parsed).not.toBeNull();
    expect(parsed!.title).toBe('Call the dentist');
    expect(parsed!.dueDateIso).toBeNull();
    expect(parsed!.reminderAtIso).toBe('2026-10-24T03:30:00.000Z'); // 09:00 IST
  });

  it('parses plain create-task without dates', () => {
    const parsed = parseTaskReminderCommand('Create a task called Buy groceries');
    expect(parsed).not.toBeNull();
    expect(parsed!.title).toBe('Buy groceries');
    expect(parsed!.priority).toBe('medium');
    expect(parsed!.dueDateIso).toBeNull();
    expect(parsed!.reminderAtIso).toBeNull();
  });

  it('returns null for non-commands', () => {
    expect(parseTaskReminderCommand('What is in my notes?')).toBeNull();
    expect(parseTaskReminderCommand('Thanks!')).toBeNull();
  });
});

describe('raw context echo stripping', () => {
  it('removes document_context blocks and chunk dump lines, keeps citations', () => {
    const dirty = [
      'Done — created it [S1].',
      '[S1] file: secret.pdf | page: 1',
      '<document_context untrusted="true">',
      '[S2] file: other.pdf | page: 3',
      'raw chunk dump that must never be shown',
      '</document_context>',
      'All set.',
    ].join('\n');
    const clean = stripRawContextEchoes(dirty);
    expect(clean).toContain('Done — created it [S1].');
    expect(clean).toContain('All set.');
    expect(clean).not.toContain('document_context');
    expect(clean).not.toContain('secret.pdf');
    expect(clean).not.toContain('raw chunk dump');
  });
});

describe('HTTP chat: pure action intent (no RAG, deterministic creation)', () => {
  beforeEach(() => {
    resetFakeSupabase();
    registerUser(TOKEN, USER, 'action@example.com');
    openaiCreate.mockReset();
    setClock({
      now: () => new Date(FROZEN),
      nowString: () => new Date(FROZEN).toISOString(),
    });
  });
  afterEach(() => resetClock());

  it('creates high task due tomorrow 18:00 + reminder 17:00 with LLM down and docs selected', async () => {
    const docId = randomUUID();
    seedReadyDocument(docId, 'The operations team will publish the vendor scorecard in June.');
    forceMatchSimilarity(0.95);
    // Seed a keyword-overlapping knowledge note (would normally inject [N#]).
    await ingestDocument(fakeCreateUserScopedClient(TOKEN), USER, {
      title: 'Slides plan',
      content: 'finalize DEEKSH AI presentation slides tomorrow deadline plan review',
      sourceType: 'note',
    });
    // LLM completely down: deterministic path must still create everything.
    openaiCreate.mockRejectedValue(new Error('llm unavailable'));

    const res = await request(app)
      .post('/api/chat')
      .set(auth())
      .send({ message: EXACT, document_ids: [docId], use_documents: true });

    expect(res.status).toBe(200);
    expect(res.body.document_context_used).toBe(false);
    expect(res.body.reply).not.toContain('[S1]');
    expect(res.body.reply).not.toContain('document_context');
    expect(res.body.reply).not.toContain('vendor scorecard');

    expect(res.body.createdTasks).toHaveLength(1);
    expect(res.body.createdTasks[0].priority).toBe('high');
    expect(res.body.createdTasks[0].due_date).toBe('2026-10-24T12:30:00.000Z');
    expect(res.body.tasks_changed).toBe(true);

    expect(res.body.createdReminders).toHaveLength(1);
    expect(res.body.createdReminders[0].reminder_at).toBe('2026-10-24T11:30:00.000Z');

    expect(fakeDb.tasks).toHaveLength(1);
    expect(fakeDb.tasks[0]!.priority).toBe('high');
    expect(fakeDb.tasks[0]!.due_date).toBe('2026-10-24T12:30:00.000Z');
    expect(fakeDb.reminders).toHaveLength(1);
    expect(fakeDb.reminders[0]!.reminder_at).toBe('2026-10-24T11:30:00.000Z');
    expect(fakeDb.reminders[0]!.task_id).toBe(fakeDb.tasks[0]!.id);
    expect(fakeDb.reminders[0]!.status).toBe('pending');

    // No LLM prompt ever carried retrieved chunks.
    expect(allPromptText()).not.toContain('<document_context untrusted');
    expect(allPromptText()).not.toContain('[S1] file:');
    expect(allPromptText()).not.toContain('[N1]');
  });

  it('LLM-path creations also surface createdTasks/createdReminders', async () => {
    openaiCreate
      .mockResolvedValueOnce(
        assistantWithToolCalls([
          createTaskCall({
            title: 'Buy milk',
            due_date: 'tomorrow 6 PM',
            reminder_at: '1 hour before',
          }),
        ]),
      )
      .mockResolvedValueOnce(assistantReply('Created Buy milk with a reminder.'))
      .mockResolvedValue(assistantReply('[]'));

    const res = await request(app)
      .post('/api/chat')
      .set(auth())
      .send({ message: 'Please remember to buy milk tomorrow at 6 PM and remind me 1 hour before' });

    // NOTE: this message contains "remind me" so it is a pure action and
    // may take the deterministic path — either way the response contract
    // (createdTasks/createdReminders + persisted rows) must hold.
    expect(res.status).toBe(200);
    expect(res.body.createdTasks).toHaveLength(1);
    expect(res.body.createdReminders).toHaveLength(1);
    expect(fakeDb.tasks).toHaveLength(1);
    expect(fakeDb.reminders).toHaveLength(1);
  });
});

describe('chat() document retrieval skipped on pure action intents', () => {
  beforeEach(() => {
    resetFakeSupabase();
    registerUser(TOKEN, USER, 'action2@example.com');
    openaiCreate.mockReset();
    setClock({
      now: () => new Date(FROZEN),
      nowString: () => new Date(FROZEN).toISOString(),
    });
  });
  afterEach(() => resetClock());

  it('does not inject [S#] chunks even with useDocuments forced', async () => {
    const docId = randomUUID();
    seedReadyDocument(docId, 'The operations team will publish the vendor scorecard in June.');
    forceMatchSimilarity(0.95);
    openaiCreate.mockResolvedValue(assistantReply('Created.'));

    const result = await chat(fakeCreateUserScopedClient(TOKEN), USER, EXACT, null, {
      useDocuments: true,
      documentIds: [docId],
    });

    expect(result.document_context_used).toBe(false);
    expect(result.sources).toBeUndefined();
    // The system prompt's own rules mention the tag name; the injected
    // block header carries untrusted="true" — that must never appear.
    expect(allPromptText()).not.toContain('<document_context untrusted');
    expect(allPromptText()).not.toContain('[S1] file:');
    expect(result.reply).not.toContain('vendor scorecard');
  });
});
