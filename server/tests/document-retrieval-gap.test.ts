/**
 * tests/document-retrieval-gap.test.ts
 * ------------------------------------
 * Regression suite for the retrieval gap: a file uploaded via
 * POST /api/notes/upload (knowledge_docs/chunks, title = filename)
 * must be findable immediately by BOTH
 *   1. `/ask what is there in the pdf`
 *   2. normal chat `what is there in the pdf`
 * Generic document-reference questions carry almost no content tokens,
 * so cosine + keyword search fall below threshold — the latest-
 * document fallback (filename cue, else most-recent doc, chunk order)
 * must ground the answer instead of "No matching notes found".
 *
 * Also covers: filename cue (`summarize Deekshith.pdf`), upload-time
 * thread notes (threadId → chat_messages row + follow-up context),
 * and the honest no-match path when nothing was ever uploaded.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { PDFDocument } from 'pdf-lib';

const { openaiCreate } = vi.hoisted(() => ({ openaiCreate: vi.fn() }));

vi.mock('openai', () => {
  class APIConnectionTimeoutError extends Error {}
  class APIError extends Error {}
  class FakeOpenAI {
    chat = { completions: { create: openaiCreate } };
    static APIConnectionTimeoutError = APIConnectionTimeoutError;
    static APIError = APIError;
    constructor(_options?: Record<string, unknown>) {}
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
import { assistantReply } from './helpers/geminiMocks.js';
import { extractDocumentCue } from '../src/services/knowledge.service.js';
import {
  registerUser,
  resetFakeSupabase,
  fakeDb,
} from './helpers/fakeSupabase.js';

const TOKEN = 'headerG.payloadG.signatureG';
const USER = '55555555-5555-4555-8555-555555555555';
const auth = () => ({ Authorization: `Bearer ${TOKEN}` });

const PDF_TEXT =
  'Deekshith profile summary. GATE 2027 revision plan starts on Monday with mathematics first. ' +
  'Resume projects include the attendance tracker built in Python. Roll number 77429.';

async function makePdf(text: string): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText(text.slice(0, 90), { x: 50, y: 700, size: 12 });
  return Buffer.from(await pdf.save());
}

async function uploadDeekshithPdf(threadId?: string) {
  const req = request(app)
    .post('/api/notes/upload')
    .set(auth())
    .attach('file', await makePdf(PDF_TEXT), 'Deekshith.pdf');
  if (threadId) req.field('threadId', threadId);
  return req;
}

/** Joined text of every argument object the fake LLM received on call n. */
function completionTextAt(callIndex: number): string {
  const args = openaiCreate.mock.calls[callIndex]?.[0] as
    | { messages?: Array<{ content: string }>; tools?: unknown }
    | undefined;
  return (args?.messages ?? []).map((m) => m.content).join('\n');
}

beforeEach(() => {
  resetFakeSupabase();
  registerUser(TOKEN, USER, 'gap@example.com');
  openaiCreate.mockReset();
  openaiCreate.mockResolvedValue(assistantReply('Grounded answer mentioning GATE 2027.'));
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({}),
      text: async () => '',
    })),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('extractDocumentCue', () => {
  it.each([
    ['what is there in the pdf?', null],
    ['what is in the pdf', null],
    ['summarize the file', null],
    ['tell me about this document', null],
    ['summarize Deekshith.pdf', 'Deekshith.pdf'],
    ['what does Deekshith.pdf say about Monday?', 'Deekshith.pdf'],
  ])('cue %s → filename %s', (message, filename) => {
    expect(extractDocumentCue(message)?.filename ?? null).toBe(filename);
  });

  it.each(['what is the weather today?', 'add a task to buy milk', 'hello there friend'])(
    'no cue: %s',
    (message) => {
      expect(extractDocumentCue(message)).toBeNull();
    },
  );
});

describe('uploaded PDF is immediately retrievable', () => {
  it('/ask "what is there in the pdf" returns a grounded summary (never No matching notes)', async () => {
    const upload = await uploadDeekshithPdf();
    expect(upload.status).toBe(201);
    expect(upload.body.filename).toBe('Deekshith.pdf');
    expect(upload.body.chunksIndexed).toBeGreaterThanOrEqual(1);
    // Stored under the filename in the SAME store /ask queries.
    expect(fakeDb.knowledge_docs.map((d) => d.title)).toContain('Deekshith.pdf');

    openaiCreate.mockClear();
    const res = await request(app)
      .post('/api/chat')
      .set(auth())
      .send({ message: '/ask what is there in the pdf' });

    expect(res.status).toBe(200);
    expect(res.body.reply).not.toContain('No matching notes found');
    expect(res.body.reply).toContain('GATE 2027');
    const prompt = completionTextAt(0);
    expect(prompt).toContain('[N1] Deekshith.pdf');
    expect(prompt).toContain('GATE 2027 revision plan');
  });

  it('normal chat "what is there in the pdf" answers from the uploaded chunks (tools gated)', async () => {
    await uploadDeekshithPdf();
    openaiCreate.mockReset().mockResolvedValue(assistantReply('Your PDF is about the GATE 2027 plan.'));

    const res = await request(app)
      .post('/api/chat')
      .set(auth())
      .send({ message: 'what is there in the pdf' });

    expect(res.status).toBe(200);
    expect(res.body.reply).toContain('GATE 2027');
    const args = openaiCreate.mock.calls[0]![0] as {
      tools?: unknown;
      messages: Array<{ content: string }>;
    };
    const joined = args.messages.map((m) => m.content).join('\n');
    expect(joined).toContain('[N1] Deekshith.pdf');
    expect(joined).toContain('GATE 2027 revision plan');
    // Grounded direct answer — no tool misfire.
    expect(args.tools).toBeUndefined();
  });

  it('filename cue "/ask summarize Deekshith.pdf" grounds in that file', async () => {
    await uploadDeekshithPdf();
    openaiCreate.mockClear();

    const res = await request(app)
      .post('/api/chat')
      .set(auth())
      .send({ message: '/ask summarize Deekshith.pdf' });

    expect(res.status).toBe(200);
    expect(res.body.reply).not.toContain('No matching notes found');
    expect(completionTextAt(0)).toContain('[N1] Deekshith.pdf');
  });

  it('upload with threadId persists a thread note the follow-up can see', async () => {
    const threadRes = await request(app).post('/api/chat/threads').set(auth()).send({});
    const threadId = threadRes.body.threadId as string;
    expect(threadId).toBeTruthy();

    const upload = await uploadDeekshithPdf(threadId);
    expect(upload.status).toBe(201);
    expect(upload.body.threadNoted).toBe(true);

    const notes = fakeDb.chat_messages.filter(
      (m) => m.thread_id === threadId && String(m.content).includes('Deekshith.pdf'),
    );
    expect(notes).toHaveLength(1);

    openaiCreate.mockReset().mockResolvedValue(assistantReply('It covers your GATE 2027 plan.'));
    const res = await request(app)
      .post('/api/chat')
      .set(auth())
      .send({ message: 'what is there in the pdf', threadId });

    expect(res.status).toBe(200);
    const args = openaiCreate.mock.calls[0]![0] as {
      messages: Array<{ content: string }>;
    };
    const joined = args.messages.map((m) => m.content).join('\n');
    // Thread history carries the upload note AND chunks are grounded.
    expect(joined).toContain('Deekshith.pdf');
    expect(joined).toContain('GATE 2027 revision plan');
  });

  it('generic "the pdf" cue prefers the PDF even when a .txt was uploaded later', async () => {
    await uploadDeekshithPdf();
    const txt = await request(app)
      .post('/api/notes/upload')
      .set(auth())
      .attach(
        'file',
        Buffer.from('Advanced algorithms revision checklist: dynamic programming patterns and graph drills.', 'utf8'),
        'algorithms-notes.txt',
      );
    expect(txt.status).toBe(201);

    openaiCreate.mockClear();
    const res = await request(app)
      .post('/api/chat')
      .set(auth())
      .send({ message: '/ask what is there in the pdf' });

    expect(res.status).toBe(200);
    expect(res.body.reply).not.toContain('No matching notes found');
    const prompt = completionTextAt(0);
    expect(prompt).toContain('[N1] Deekshith.pdf');
    expect(prompt).toContain('GATE 2027 revision plan');
    expect(prompt).not.toContain('dynamic programming patterns');
  });

  it('honest no-match when nothing was ever uploaded (non-cue question)', async () => {
    const res = await request(app)
      .post('/api/chat')
      .set(auth())
      .send({ message: '/ask what is the capital of Atlantis?' });
    expect(res.status).toBe(200);
    expect(res.body.reply).toContain('No matching notes found');
  });

  it('generic cue with an empty knowledge base still answers honestly (no crash)', async () => {
    const res = await request(app)
      .post('/api/chat')
      .set(auth())
      .send({ message: '/ask what is there in the pdf' });
    expect(res.status).toBe(200);
    expect(res.body.reply).toContain('No matching notes found');
  });
});
