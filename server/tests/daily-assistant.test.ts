/**
 * tests/daily-assistant.test.ts
 * -----------------------------
 * Daily-assistant pack:
 *   - GET /api/brief/today derivation (stats, priority ordering,
 *     overdue, memory nudges, suggested actions, auth)
 *   - POST /api/notes/upload (.txt/.md/.pdf indexing, empty/unsupported
 *     rejection, auth, size-agnostic happy paths)
 *   - POST /api/notes/ingest-url (HTML strip + title, SSRF blocklist,
 *     invalid/upstream failures)
 *   - `/learn <url>` slash command into the same ingestion path
 *
 * OpenAI SDK + global fetch are fakes; Supabase is the in-memory fake.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';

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

import { PDFDocument } from 'pdf-lib';
import app from '../src/app.js';
import { assistantReply } from './helpers/geminiMocks.js';
import {
  registerUser,
  resetFakeSupabase,
  fakeDb,
} from './helpers/fakeSupabase.js';
import {
  isBlockedHost,
  stripHtmlToText,
} from '../src/services/notes-import.service.js';

const TOKEN = 'headerD.payloadD.signatureD';
const USER = '44444444-4444-4444-8444-444444444444';
const auth = () => ({ Authorization: `Bearer ${TOKEN}` });

const nowIso = () => new Date().toISOString();
const daysFromNow = (days: number) =>
  new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();

function seedTask(overrides: Record<string, unknown> = {}) {
  const row = {
    id: `task-${fakeDb.tasks.length + 1}`,
    user_id: USER,
    title: 'Task',
    status: 'todo',
    priority: 'medium',
    due_date: null,
    created_at: nowIso(),
    updated_at: nowIso(),
    ...overrides,
  };
  fakeDb.tasks.push(row as never);
  return row;
}

function seedMemory(overrides: Record<string, unknown> = {}) {
  const row = {
    id: `mem-${fakeDb.memories.length + 1}`,
    user_id: USER,
    content: 'User exam is on 20 December.',
    category: 'deadline',
    status: 'active',
    sensitivity: 'normal',
    pinned: false,
    superseded_by: null,
    expired_at: null,
    created_at: nowIso(),
    updated_at: nowIso(),
    ...overrides,
  };
  fakeDb.memories.push(row as never);
  return row;
}

/** Build a real single-page PDF containing `text` (via pdf-lib). */
async function minimalPdf(text: string): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage();
  page.drawText(text, { x: 50, y: 700, size: 12 });
  return Buffer.from(await pdf.save());
}

const HTML_PAGE = [
  '<html><head><title>Example Article &amp; More</title>',
  '<style>.hidden{color:red}</style>',
  '<script>const secret = "evil-script-token";</script></head>',
  '<body><h1>Heading</h1><p>.gradle learning notes about Hyderabad exams and roll numbers.</p>',
  '<p>Second paragraph with &lt;details&gt;.</p></body></html>',
].join('');

let fetchSpy: ReturnType<typeof vi.fn>;

function stubFetchHtml(html: string, status = 200): void {
  fetchSpy = vi.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => ({}),
    text: async () => html,
  }));
  vi.stubGlobal('fetch', fetchSpy);
}

beforeEach(() => {
  resetFakeSupabase();
  registerUser(TOKEN, USER, 'daily@example.com');
  openaiCreate.mockReset();
  openaiCreate.mockResolvedValue(assistantReply('ok'));
  stubFetchHtml(HTML_PAGE);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// GET /api/brief/today
// ---------------------------------------------------------------------------

describe('GET /api/brief/today', () => {
  it('derives greeting/date/stats/priority ordering from tasks', async () => {
    seedTask({ id: 'done-today', title: 'Finished report', status: 'done', updated_at: nowIso() });
    seedTask({ id: 'overdue-low', title: 'Old low task', status: 'todo', priority: 'low', due_date: daysFromNow(-2) });
    seedTask({ id: 'future-high', title: 'Future high task', status: 'todo', priority: 'high', due_date: daysFromNow(3) });
    seedTask({ id: 'future-med', title: 'Future medium task', status: 'in_progress', priority: 'medium', due_date: daysFromNow(1) });

    const res = await request(app).get('/api/brief/today').set(auth());

    expect(res.status).toBe(200);
    expect(res.body.greeting).toMatch(/Good (morning|afternoon|evening)/);
    expect(res.body.dateLabel).toContain(String(new Date().getFullYear()));
    expect(res.body.taskStats).toEqual({ completedToday: 1, pendingCount: 3, overdueCount: 1 });
    // Overdue first, then high priority.
    expect(res.body.priorityTasks.map((t: { id: string }) => t.id)).toEqual([
      'overdue-low',
      'future-high',
      'future-med',
    ]);
    expect(res.body.priorityTasks[0]).toMatchObject({ title: 'Old low task', overdue: true });
    expect(res.body.priorityTasks[1].overdue).toBe(false);
    expect(res.body.suggestedActions.map((a: { label: string }) => a.label)).toContain('Plan my day');
    expect(res.body.suggestedActions.map((a: { label: string }) => a.label)).toContain('Review overdue tasks');
  });

  it('surfaces deadline + pinned memory nudges with suggested prompts', async () => {
    seedMemory({ id: 'n1', content: 'User exam is on 20 December.', category: 'deadline', pinned: false });
    seedMemory({ id: 'n2', content: 'User lives in Hyderabad.', category: 'fact', pinned: true });
    seedMemory({ id: 'n3', content: 'User likes tea.', category: 'preference', pinned: false });

    const res = await request(app).get('/api/brief/today').set(auth());

    expect(res.status).toBe(200);
    const facts = res.body.memoryNudges.map((n: { fact: string }) => n.fact);
    expect(facts).toContain('User exam is on 20 December.');
    expect(facts).toContain('User lives in Hyderabad.');
    expect(facts).not.toContain('User likes tea.');
    const deadlineNudge = res.body.memoryNudges.find((n: { id: string }) => n.id === 'n1');
    expect(deadlineNudge.suggestedPrompt).toContain('User exam is on 20 December.');
  });

  it('requires authentication', async () => {
    expect((await request(app).get('/api/brief/today')).status).toBe(401);
  });

  it('PATCH /api/tasks/:id completes a task (Today\'s Brief toggle contract)', async () => {
    const task = seedTask({
      id: '6800ca06-42fc-4c55-be9a-e12586ca9c03',
      title: 'Toggle via PATCH',
      status: 'todo',
    });
    const res = await request(app)
      .patch(`/api/tasks/${task.id}`)
      .set(auth())
      .send({ status: 'done' });
    expect(res.status).toBe(200);
    expect(fakeDb.tasks.find((t) => t.id === '6800ca06-42fc-4c55-be9a-e12586ca9c03')!.status).toBe('done');
  });
});

// ---------------------------------------------------------------------------
// POST /api/notes/upload
// ---------------------------------------------------------------------------

describe('POST /api/notes/upload', () => {
  it('indexes a .txt upload and returns preview + chunk count', async () => {
    const content = '# Lecture Notes\nHyderabad exam timetable and room allotment details for students.';
    const res = await request(app)
      .post('/api/notes/upload')
      .set(auth())
      .attach('file', Buffer.from(content, 'utf8'), 'lecture-notes.txt');

    expect(res.status).toBe(201);
    expect(res.body.ok).toBe(true);
    expect(res.body.filename).toBe('lecture-notes.txt');
    expect(res.body.chunksIndexed).toBeGreaterThanOrEqual(1);
    expect(res.body.preview).toContain('Hyderabad exam timetable');
    expect(fakeDb.knowledge_docs).toHaveLength(1);
    expect(fakeDb.knowledge_docs[0]!.title).toBe('lecture-notes.txt');
    expect(fakeDb.knowledge_chunks.length).toBeGreaterThanOrEqual(1);
  });

  it('indexes a .md upload', async () => {
    const res = await request(app)
      .post('/api/notes/upload')
      .set(auth())
      .attach('file', Buffer.from('## Recipes\nMasala dosa ingredients and steps.', 'utf8'), 'recipes.md');

    expect(res.status).toBe(201);
    expect(res.body.chunksIndexed).toBeGreaterThanOrEqual(1);
    expect(fakeDb.knowledge_docs[0]!.title).toBe('recipes.md');
  });

  it('indexes a .pdf upload via pdf-parse', async () => {
    const res = await request(app)
      .post('/api/notes/upload')
      .set(auth())
      .attach('file', await minimalPdf('Hello knowledge PDF world'), 'paper.pdf');

    expect(res.status).toBe(201);
    expect(res.body.ok).toBe(true);
    expect(res.body.chunksIndexed).toBeGreaterThanOrEqual(1);
    expect(res.body.preview).toContain('Hello knowledge PDF world');
    expect(fakeDb.knowledge_docs[0]!.title).toBe('paper.pdf');
  });

  it('rejects empty and unsupported files with 400', async () => {
    const empty = await request(app)
      .post('/api/notes/upload')
      .set(auth())
      .attach('file', Buffer.from('   \n  ', 'utf8'), 'empty.txt');
    expect(empty.status).toBe(400);

    const exe = await request(app)
      .post('/api/notes/upload')
      .set(auth())
      .attach('file', Buffer.from('MZ binary', 'utf8'), 'malware.exe');
    expect(exe.status).toBe(400);
    expect(fakeDb.knowledge_docs).toHaveLength(0);
  });

  it('requires authentication', async () => {
    const res = await request(app)
      .post('/api/notes/upload')
      .attach('file', Buffer.from('hello world notes', 'utf8'), 'x.txt');
    expect(res.status).toBe(401);
  });
});

// ---------------------------------------------------------------------------
// POST /api/notes/ingest-url + SSRF
// ---------------------------------------------------------------------------

describe('POST /api/notes/ingest-url', () => {
  it('fetches, strips script/style, and indexes under the page title', async () => {
    const res = await request(app)
      .post('/api/notes/ingest-url')
      .set(auth())
      .send({ url: 'https://example.com/article' });

    expect(res.status).toBe(201);
    expect(res.body.ok).toBe(true);
    expect(res.body.title).toBe('Example Article & More');
    expect(res.body.url).toBe('https://example.com/article');
    expect(res.body.chunksIndexed).toBeGreaterThanOrEqual(1);

    expect(fakeDb.knowledge_docs).toHaveLength(1);
    const stored = String((fakeDb.knowledge_docs[0] as { content: string }).content);
    expect(stored).toContain('Hyderabad exams');
    expect(stored).not.toContain('evil-script-token');
    expect(stored).not.toContain('.hidden');
    expect(stored).toContain('https://example.com/article');
  });

  it.each([
    'http://127.0.0.1/admin',
    'http://10.0.0.5/internal',
    'http://192.168.1.1/router',
    'http://169.254.169.254/latest/meta-data/',
    'http://[::1]:3001/health',
    'http://localhost:3001/health',
    'http://172.16.0.9/x',
    'ftp://example.com/file',
  ])('blocks SSRF/unsafe target: %s', async (url) => {
    fetchSpy.mockClear();
    const res = await request(app)
      .post('/api/notes/ingest-url')
      .set(auth())
      .send({ url });
    expect(res.status).toBe(400);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(fakeDb.knowledge_docs).toHaveLength(0);
  });

  it('rejects invalid/missing URLs and upstream failures cleanly', async () => {
    const invalid = await request(app)
      .post('/api/notes/ingest-url')
      .set(auth())
      .send({ url: 'notaurl' });
    expect(invalid.status).toBe(400);

    const missing = await request(app)
      .post('/api/notes/ingest-url')
      .set(auth())
      .send({});
    expect(missing.status).toBe(400);

    stubFetchHtml('nope', 500);
    const upstream = await request(app)
      .post('/api/notes/ingest-url')
      .set(auth())
      .send({ url: 'https://example.com/broken' });
    expect(upstream.status).toBe(502);
  });

  it('requires authentication', async () => {
    const res = await request(app)
      .post('/api/notes/ingest-url')
      .send({ url: 'https://example.com/article' });
    expect(res.status).toBe(401);
  });
});

describe('SSRF host guard + HTML stripping units', () => {
  it.each(['127.0.0.1', '10.1.2.3', '192.168.0.1', '169.254.169.254', '::1', 'localhost', 'nas.local'])(
    'blocks host %s',
    (host) => {
      expect(isBlockedHost(host)).toBe(true);
    },
  );
  it.each(['example.com', 'sub.example.co.uk', '8.8.8.8', '172.32.0.1'])(
    'allows host %s',
    (host) => {
      expect(isBlockedHost(host)).toBe(false);
    },
  );

  it('stripHtmlToText removes script/style/tags and decodes entities', () => {
    const text = stripHtmlToText(HTML_PAGE);
    expect(text).toContain('Hyderabad exams');
    expect(text).toContain('<details>');
    expect(text).not.toContain('evil-script-token');
    expect(text).not.toContain('<p>');
  });
});

// ---------------------------------------------------------------------------
// /learn slash command
// ---------------------------------------------------------------------------

describe('/learn slash command', () => {
  it('ingests the URL and replies with title + chunk count (no LLM call)', async () => {
    const res = await request(app)
      .post('/api/chat')
      .set(auth())
      .send({ message: '/learn https://example.com/article' });

    expect(res.status).toBe(200);
    expect(res.body.reply).toContain('Learned');
    expect(res.body.reply).toContain('Example Article & More');
    expect(fakeDb.knowledge_docs).toHaveLength(1);
    expect(openaiCreate).not.toHaveBeenCalled();
  });

  it('honestly reports a blocked SSRF target', async () => {
    const res = await request(app)
      .post('/api/chat')
      .set(auth())
      .send({ message: '/learn http://169.254.169.254/latest' });

    expect(res.status).toBe(200);
    expect(res.body.reply).toMatch(/couldn't learn/i);
    expect(fakeDb.knowledge_docs).toHaveLength(0);
  });
});
