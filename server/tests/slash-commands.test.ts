/**
 * tests/slash-commands.test.ts
 * ----------------------------
 * Instant slash-command fast path (Pass 1):
 *   - `/todo <title> [!high|!medium|!low]` creates a task immediately
 *   - `/done <title-or-id>` marks the matching OPEN task done
 *   - neither path touches the LLM (mocked `openai` must stay silent)
 *   - successful mutations return `tasks_changed: true` so the client
 *     Kanban board refreshes right after the turn
 *   - matching is scoped to the verified user (another user's identically
 *     titled task is never completed)
 *
 * Exercised over HTTP (supertest) like chat-isolation.test.ts, since the
 * fast path lives in the chat controller.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';

const { openaiCreate, ytsMock } = vi.hoisted(() => ({
  openaiCreate: vi.fn(),
  ytsMock: vi.fn(),
}));

vi.mock('yt-search', () => ({ default: ytsMock }));

vi.mock('openai', () => {
  class APIConnectionTimeoutError extends Error {}
  class APIError extends Error {}
  class FakeOpenAI {
    chat = { completions: { create: openaiCreate } };
    static APIConnectionTimeoutError = APIConnectionTimeoutError;
    static APIError = APIError;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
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
import { parseSlashCommand } from '../src/services/slash-commands.js';
import {
  registerUser,
  resetFakeSupabase,
  fakeDb,
} from './helpers/fakeSupabase.js';
import type { FakeTask } from './helpers/fakeSupabase.js';
import { assistantReply } from './helpers/geminiMocks.js';

const TOKEN_A = 'headerA.payloadA.signatureA';
const TOKEN_B = 'headerB.payloadB.signatureB';
const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const authA = () => ({ Authorization: `Bearer ${TOKEN_A}` });
const authB = () => ({ Authorization: `Bearer ${TOKEN_B}` });

function seedTask(userId: string, title: string, status: FakeTask['status'] = 'todo'): FakeTask {
  const task: FakeTask = {
    id: randomUUID(),
    user_id: userId,
    title,
    status,
    priority: 'medium',
    due_date: null,
    created_at: new Date().toISOString(),
  };
  fakeDb.tasks.push(task);
  return task;
}

async function postChat(message: string, headers = authA()) {
  return request(app).post('/api/chat').set(headers).send({ message });
}

describe('parseSlashCommand (pure)', () => {
  it('parses /todo with default medium priority', () => {
    expect(parseSlashCommand('/todo Buy milk')).toEqual({
      kind: 'todo',
      title: 'Buy milk',
      priority: 'medium',
    });
  });

  it('extracts !high / !low priority tokens anywhere in the title', () => {
    expect(parseSlashCommand('/todo Buy milk !high')).toEqual({
      kind: 'todo',
      title: 'Buy milk',
      priority: 'high',
    });
    expect(parseSlashCommand('/todo !low Call mom')).toEqual({
      kind: 'todo',
      title: 'Call mom',
      priority: 'low',
    });
  });

  it('parses /done target', () => {
    expect(parseSlashCommand('/done Buy milk')).toEqual({
      kind: 'done',
      target: 'Buy milk',
    });
  });

  it('returns null for non-slash messages and unknown commands', () => {
    expect(parseSlashCommand('create a task')).toBeNull();
    expect(parseSlashCommand('/unknown thing')).toBeNull();
    expect(parseSlashCommand('hello /todo later')).toBeNull();
  });
});

describe('slash-command fast path (POST /api/chat)', () => {
  beforeEach(() => {
    resetFakeSupabase();
    registerUser(TOKEN_A, USER_A, 'a@example.com');
    registerUser(TOKEN_B, USER_B, 'b@example.com');
    openaiCreate.mockReset();
    openaiCreate.mockResolvedValue(assistantReply('LLM reply'));
  });

  it('/todo creates a task instantly WITHOUT calling the LLM', async () => {
    const res = await postChat('/todo Buy milk');

    expect(res.status).toBe(200);
    expect(res.body.reply).toContain('Buy milk');
    expect(res.body.tasks_changed).toBe(true);
    expect(openaiCreate).not.toHaveBeenCalled();

    expect(fakeDb.tasks).toHaveLength(1);
    expect(fakeDb.tasks[0]!.title).toBe('Buy milk');
    expect(fakeDb.tasks[0]!.user_id).toBe(USER_A);
    expect(fakeDb.tasks[0]!.priority).toBe('medium');
    expect(fakeDb.tasks[0]!.status).toBe('todo');
  });

  it('/todo honors the !high priority flag', async () => {
    const res = await postChat('/todo Urgent fix !high');

    expect(res.status).toBe(200);
    expect(res.body.reply).toContain('high');
    expect(fakeDb.tasks[0]!.title).toBe('Urgent fix');
    expect(fakeDb.tasks[0]!.priority).toBe('high');
    expect(openaiCreate).not.toHaveBeenCalled();
  });

  it('/todo with no title replies with usage and creates nothing', async () => {
    const res = await postChat('/todo');

    expect(res.status).toBe(200);
    expect(res.body.reply).toMatch(/usage/i);
    expect(res.body.tasks_changed).toBe(false);
    expect(fakeDb.tasks).toHaveLength(0);
    expect(openaiCreate).not.toHaveBeenCalled();
  });

  it('/done <title> marks the matching open task done', async () => {
    const task = seedTask(USER_A, 'Call the dentist');

    const res = await postChat('/done Call the dentist');

    expect(res.status).toBe(200);
    expect(res.body.reply).toMatch(/done/i);
    expect(res.body.tasks_changed).toBe(true);
    expect(fakeDb.tasks.find((t) => t.id === task.id)!.status).toBe('done');
    expect(openaiCreate).not.toHaveBeenCalled();
  });

  it('/done <id> marks the task done', async () => {
    const task = seedTask(USER_A, 'By id');

    const res = await postChat(`/done ${task.id}`);

    expect(res.status).toBe(200);
    expect(res.body.tasks_changed).toBe(true);
    expect(fakeDb.tasks.find((t) => t.id === task.id)!.status).toBe('done');
  });

  it('/done with an unknown title replies not-found and mutates nothing', async () => {
    seedTask(USER_A, 'Existing');

    const res = await postChat('/done Nope');

    expect(res.status).toBe(200);
    expect(res.body.reply).toContain('Nope');
    expect(res.body.tasks_changed).toBe(false);
    expect(fakeDb.tasks[0]!.status).toBe('todo');
    expect(openaiCreate).not.toHaveBeenCalled();
  });

  it('/done on an already-done task says so honestly', async () => {
    const task = seedTask(USER_A, 'Finished', 'done');

    const res = await postChat(`/done ${task.id}`);

    expect(res.status).toBe(200);
    expect(res.body.reply).toMatch(/already done/i);
    expect(res.body.tasks_changed).toBe(false);
  });

  it('/done is scoped to the verified user (never completes another user\'s task)', async () => {
    const bTask = seedTask(USER_B, 'Shared title');
    const aTask = seedTask(USER_A, 'Shared title');

    const res = await postChat('/done Shared title');

    expect(res.status).toBe(200);
    expect(fakeDb.tasks.find((t) => t.id === aTask.id)!.status).toBe('done');
    expect(fakeDb.tasks.find((t) => t.id === bTask.id)!.status).toBe('todo');
  });

  it('non-slash, non-action messages still go through the LLM', async () => {
    // NOTE: "create a task …" is now a pure action intent served by the
    // deterministic fallback before the LLM (see action-fallback tests);
    // conversational messages still reach the model untouched.
    const res = await postChat('hello, how are you today?');

    expect(res.status).toBe(200);
    expect(res.body.reply).toBe('LLM reply');
    expect(openaiCreate).toHaveBeenCalled();
  });
});

describe('slash-command fast path: /search and /play (Pass 2)', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    resetFakeSupabase();
    registerUser(TOKEN_A, USER_A, 'a@example.com');
    openaiCreate.mockReset();
    openaiCreate.mockResolvedValue(assistantReply('LLM reply'));
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    delete process.env.TAVILY_API_KEY;
    // Tier 1 (yt-search) down by default → tier-2 scraper (fetch stub) runs.
    ytsMock.mockReset();
    ytsMock.mockRejectedValue(new Error('yt-search down'));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('parses /search and /play commands', () => {
    expect(parseSlashCommand('/search latest ts news')).toEqual({
      kind: 'search',
      query: 'latest ts news',
    });
    expect(parseSlashCommand('/play lofi beats')).toEqual({
      kind: 'play',
      query: 'lofi beats',
      platform: 'youtube',
    });
  });

  it('parses natural-language play intents (incl. the "caplay" typo form)', () => {
    expect(parseSlashCommand('play sahiba song')).toEqual({
      kind: 'play',
      query: 'sahiba song',
      platform: 'youtube',
    });
    expect(parseSlashCommand('caplay chuttamalle song')).toEqual({
      kind: 'play',
      query: 'chuttamalle song',
      platform: 'youtube',
    });
    expect(parseSlashCommand('please play happy song')).toEqual({
      kind: 'play',
      query: 'happy song',
      platform: 'youtube',
    });
    expect(parseSlashCommand('can you play pushpa pushpa song pushpa 2 the rule')).toEqual({
      kind: 'play',
      query: 'pushpa pushpa song pushpa 2 the rule',
      platform: 'youtube',
    });
  });

  it('strips a trailing platform suffix ("on spotify" / "on youtube")', () => {
    expect(parseSlashCommand('play sahiba song on spotify')).toEqual({
      kind: 'play',
      query: 'sahiba song',
      platform: 'spotify',
    });
    expect(parseSlashCommand('/play sahiba song on youtube')).toEqual({
      kind: 'play',
      query: 'sahiba song',
      platform: 'youtube',
    });
  });

  it('excludes non-media "play…" phrases from the fast path', () => {
    expect(parseSlashCommand('play a role in the school play')).toBeNull();
    expect(parseSlashCommand('play around with the settings')).toBeNull();
    expect(parseSlashCommand('play with my calendar idea')).toBeNull();
  });

  it('/search returns [S#]-formatted web results without calling the LLM', async () => {
    ytsMock.mockRejectedValue(new Error('yt-search down'));
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        results: [
          { title: 'TS 6 Released', url: 'https://example.com/ts6', content: 'Faster builds.' },
          { title: 'Dev News', url: 'https://example.org/news', content: 'Roadmap out.' },
        ],
      }),
      text: async () => '',
    });

    const res = await postChat('/search typescript 6 news');

    expect(res.status).toBe(200);
    expect(res.body.reply).toContain('[S1] TS 6 Released (https://example.com/ts6)');
    expect(res.body.reply).toContain('Faster builds.');
    expect(res.body.reply).toContain('[S2] Dev News (https://example.org/news)');
    expect(res.body.tasks_changed).toBe(false);
    expect(openaiCreate).not.toHaveBeenCalled();
    expect(fakeDb.tasks).toHaveLength(0);
  });

  it('/search with no results replies honestly (both providers empty)', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).includes('api.tavily.com')) {
        return { ok: true, status: 200, json: async () => ({ results: [] }), text: async () => '' };
      }
      return { ok: true, status: 200, json: async () => ({}), text: async () => '<html>no results</html>' };
    });

    const res = await postChat('/search zzz-no-such-thing');

    expect(res.status).toBe(200);
    expect(res.body.reply).toContain('No web results found');
    expect(openaiCreate).not.toHaveBeenCalled();
  });

  it('/play resolves a YouTube track and attaches a PLAY_MEDIA client action', async () => {
    const html =
      '<script>var ytInitialData = {"contents":[{"videoRenderer":{"videoId":"dQw4w9WgXcQ","title":{"runs":[{"text":"Real Song Title"}]}}}]};</script>';
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => html,
      json: async () => ({}),
    });

    const res = await postChat('/play real song');

    expect(res.status).toBe(200);
    expect(res.body.reply).toBe('Playing **Real Song Title**');
    expect(res.body.client_actions).toEqual([
      {
        type: 'PLAY_MEDIA',
        title: 'Real Song Title',
        url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        embedId: 'dQw4w9WgXcQ',
        platform: 'youtube',
      },
    ]);
    expect(openaiCreate).not.toHaveBeenCalled();
  });

  it('/play with an unresolvable query still returns a PLAY_MEDIA action (results page, embedId null)', async () => {
    ytsMock.mockRejectedValue(new Error('yt-search down'));
    fetchMock.mockRejectedValue(new Error('network down'));

    const res = await postChat('/play obscure track xyz');

    expect(res.status).toBe(200);
    expect(res.body.reply).toBe('Opening YouTube search for **obscure track xyz**');
    expect(res.body.client_actions).toEqual([
      {
        type: 'PLAY_MEDIA',
        title: 'obscure track xyz',
        url: 'https://www.youtube.com/results?search_query=obscure%20track%20xyz',
        embedId: null,
        platform: 'youtube',
      },
    ]);
    expect(openaiCreate).not.toHaveBeenCalled();
  });

  it('natural-language "play sahiba song" hits the fast path (no LLM, PLAY_MEDIA action)', async () => {
    const html =
      '<script>var ytInitialData = {"contents":[{"videoRenderer":{"videoId":"dQw4w9WgXcQ","title":{"runs":[{"text":"Sahiba Song"}]}}}]};</script>';
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => html,
      json: async () => ({}),
    });

    const res = await postChat('play sahiba song');

    expect(res.status).toBe(200);
    expect(res.body.reply).toBe('Playing **Sahiba Song**');
    expect(res.body.client_actions).toEqual([
      {
        type: 'PLAY_MEDIA',
        title: 'Sahiba Song',
        url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        embedId: 'dQw4w9WgXcQ',
        platform: 'youtube',
      },
    ]);
    expect(openaiCreate).not.toHaveBeenCalled();
  });

  it('"play a role…" is NOT intercepted (falls through to the LLM)', async () => {
    const res = await postChat('play a role in the school play please');

    expect(res.status).toBe(200);
    expect(res.body.reply).toBe('LLM reply');
    expect(openaiCreate).toHaveBeenCalled();
  });

  it('/open github returns an OPEN_URL action without calling the LLM', async () => {
    const res = await postChat('/open github');

    expect(res.status).toBe(200);
    expect(res.body.reply).toContain('GitHub');
    expect(res.body.client_actions).toEqual([
      { type: 'OPEN_URL', label: 'GitHub', url: 'https://github.com' },
    ]);
    expect(openaiCreate).not.toHaveBeenCalled();
  });

  it('natural-language "open jiosaavn" hits the fast path', async () => {
    const res = await postChat('open jiosaavn');

    expect(res.status).toBe(200);
    expect(res.body.client_actions).toEqual([
      { type: 'OPEN_URL', label: 'JioSaavn', url: 'https://www.jiosaavn.com' },
    ]);
    expect(openaiCreate).not.toHaveBeenCalled();
  });

  it('"open tasks" is NOT intercepted (board talk, goes to the LLM)', async () => {
    const res = await postChat('open tasks please');

    expect(res.status).toBe(200);
    expect(res.body.reply).toBe('LLM reply');
    expect(openaiCreate).toHaveBeenCalled();
  });

  it('/email produces a CONFIRM_EMAIL draft action and sends NOTHING yet', async () => {
    const res = await postChat('/email alex@example.com | Friday deadline | Hi Alex, checking in.');

    expect(res.status).toBe(200);
    expect(res.body.reply).toMatch(/review/i);
    expect(res.body.client_actions).toEqual([
      {
        type: 'CONFIRM_EMAIL',
        to: 'alex@example.com',
        subject: 'Friday deadline',
        body: 'Hi Alex, checking in.',
      },
    ]);
    expect(openaiCreate).not.toHaveBeenCalled();
  });

  it('/email with an invalid recipient replies with guidance and no action', async () => {
    const res = await postChat('/email not-an-email | Hi | Body');

    expect(res.status).toBe(200);
    expect(res.body.reply).toContain('not a valid email');
    expect(res.body.client_actions).toBeUndefined();
    expect(openaiCreate).not.toHaveBeenCalled();
  });
});

describe('/digest Remembered context', () => {
  beforeEach(() => {
    resetFakeSupabase();
    registerUser(TOKEN_A, USER_A, 'a@example.com');
    openaiCreate.mockReset();
    openaiCreate.mockResolvedValue(assistantReply('LLM reply'));
  });

  function seedMemory(overrides: Record<string, unknown> = {}) {
    const row = {
      id: randomUUID(),
      user_id: USER_A,
      content: 'User has a demo.',
      category: 'fact',
      status: 'active',
      pinned: false,
      sensitivity: 'normal',
      superseded_by: null,
      expired_at: null,
      created_at: '2026-12-01T00:00:00.000Z',
      updated_at: '2026-12-01T00:00:00.000Z',
      ...overrides,
    };
    fakeDb.memories.push(row as never);
    return row;
  }

  it('appends ## Remembered context, pinned first then deadlines, with 📌 prefix', async () => {
    seedMemory({ content: 'User exam is on December 28, 2026.', category: 'deadline', updated_at: '2026-12-10T00:00:00.000Z' });
    seedMemory({ content: 'User lives in Hyderabad.', category: 'fact', pinned: true, updated_at: '2026-12-01T00:00:00.000Z' });
    seedMemory({ content: 'User likes tea.', category: 'preference', updated_at: '2026-12-12T00:00:00.000Z' });

    const res = await postChat('/digest');

    expect(res.status).toBe(200);
    expect(res.body.reply).toContain('## Remembered context (3)');
    const pinnedIdx = res.body.reply.indexOf('📌 [fact] User lives in Hyderabad.');
    const deadlineIdx = res.body.reply.indexOf('[deadline] User exam is on December 28, 2026.');
    const prefIdx = res.body.reply.indexOf('[preference] User likes tea.');
    expect(pinnedIdx).toBeGreaterThan(-1);
    expect(deadlineIdx).toBeGreaterThan(pinnedIdx);
    expect(prefIdx).toBeGreaterThan(deadlineIdx);
  });

  it('renders "- None" when the user has no memories', async () => {
    const res = await postChat('/digest');
    expect(res.status).toBe(200);
    expect(res.body.reply).toContain('## Remembered context (0)\n- None');
  });
});
