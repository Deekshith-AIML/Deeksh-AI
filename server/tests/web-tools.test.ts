/**
 * tests/web-tools.test.ts
 * -----------------------
 * Pass 2 LLM tool execution:
 *   - `web_search` tool call → searchWeb results fed back to the model as
 *     `[S#] Title (URL): snippet` lines in the tool message
 *   - `play_media` tool call → PLAY_MEDIA attached to `client_actions`
 *     on the chat() HTTP response
 *   - bare-JSON `web_search` emitted in message content (the local
 *     Ollama quirk) is recovered and executed — never leaking raw JSON
 *
 * Gemini/OpenAI is mocked via `vi.mock('openai')`; web/media HTTP is
 * stubbed via global fetch. No network, no cost.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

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

import { chat } from '../src/services/ai.service.js';
import { setClock, resetClock } from '../src/services/date.service.js';
import { clearSearchCacheForTests } from '../src/services/search.service.js';
import {
  fakeCreateUserScopedClient,
  registerUser,
  resetFakeSupabase,
} from './helpers/fakeSupabase.js';
import { assistantReply, assistantWithToolCalls } from './helpers/geminiMocks.js';

const TOKEN = 'headerW.payloadW.signatureW';
const USER = '11111111-1111-4111-8111-111111111111';
const FROZEN = '2026-10-23T09:30:00+05:30';

type Msg = { role: string; content?: string | null; tool_call_id?: string };

/** Tool messages in a captured completion request (excludes few-shot demo). */
function toolMessagesOf(callIndex: number): Msg[] {
  const call = openaiCreate.mock.calls[callIndex]?.[0] as { messages: Msg[] };
  return call.messages.filter(
    (m) => m.role === 'tool' && !String(m.tool_call_id ?? '').startsWith('call_demo'),
  );
}

const YT_HTML =
  '<script>var ytInitialData = {"contents":[{"videoRenderer":{"videoId":"dQw4w9WgXcQ","title":{"runs":[{"text":"Real Song Title"}]}}}]};</script>';

function stubFetchRouting(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const u = String(url);
      if (u.includes('api.tavily.com')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            results: [
              { title: 'TS 6 Released', url: 'https://example.com/ts6', content: 'Faster builds.' },
            ],
          }),
          text: async () => '',
        };
      }
      if (u.includes('youtube.com/results')) {
        return { ok: true, status: 200, text: async () => YT_HTML, json: async () => ({}) };
      }
      return { ok: false, status: 404, text: async () => '', json: async () => ({}) };
    }),
  );
}

describe('web_search / play_media LLM tools (Pass 2)', () => {
  beforeEach(() => {
    resetFakeSupabase();
    registerUser(TOKEN, USER, 'alice@example.com');
    openaiCreate.mockReset();
    ytsMock.mockReset();
    // Tier 1 down by default → tier-2 scraper via the fetch stub.
    ytsMock.mockRejectedValue(new Error('yt-search down'));
    clearSearchCacheForTests();
    delete process.env.TAVILY_API_KEY;
    stubFetchRouting();
    setClock({
      now: () => new Date(FROZEN),
      nowString: () => new Date(FROZEN).toISOString(),
    });
  });

  afterEach(() => {
    resetClock();
    vi.unstubAllGlobals();
  });

  it('web_search: feeds [S#] Title (URL): snippet lines back to the model', async () => {
    openaiCreate
      .mockResolvedValueOnce(
        assistantWithToolCalls([
          { name: 'web_search', args: JSON.stringify({ query: 'typescript 6 news' }) },
        ]),
      )
      .mockResolvedValueOnce(assistantReply('TypeScript 6 is out [S1].'));

    const out = await chat(
      fakeCreateUserScopedClient(TOKEN),
      USER,
      'what is the latest TypeScript news?',
    );

    expect(out.reply).toContain('[S1]');
    const toolMsgs = toolMessagesOf(1);
    expect(toolMsgs).toHaveLength(1);
    const content = String(toolMsgs[0]!.content);
    expect(content).toContain('[S1] TS 6 Released (https://example.com/ts6): Faster builds.');
    expect(JSON.parse(content).success).toBe(true);
  });

  it('play_media: attaches a PLAY_MEDIA client action to the response', async () => {
    openaiCreate
      .mockResolvedValueOnce(
        assistantWithToolCalls([
          { name: 'play_media', args: JSON.stringify({ query: 'real song' }) },
        ]),
      )
      .mockResolvedValueOnce(assistantReply('Playing "Real Song Title" now.'));

    const out = await chat(
      fakeCreateUserScopedClient(TOKEN),
      USER,
      'play real song',
    );

    expect(out.client_actions).toEqual([
      {
        type: 'PLAY_MEDIA',
        title: 'Real Song Title',
        url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        embedId: 'dQw4w9WgXcQ',
        platform: 'youtube',
      },
    ]);
  });

  it('recovers a bare-JSON web_search emitted in content (Ollama quirk) without leaking JSON', async () => {
    const bare =
      '[{"name":"web_search","arguments":{"query":"typescript 6 news"}}]';
    openaiCreate
      .mockResolvedValueOnce(assistantReply(bare))
      .mockResolvedValueOnce(assistantReply('Found it [S1].'));

    const out = await chat(
      fakeCreateUserScopedClient(TOKEN),
      USER,
      'search the web for typescript 6 news',
    );

    // The bare call executed: a tool result was fed back in round 2.
    const toolMsgs = toolMessagesOf(1);
    expect(toolMsgs).toHaveLength(1);
    expect(String(toolMsgs[0]!.content)).toContain('[S1] TS 6 Released');
    // And the raw JSON never reached the user-visible reply.
    expect(out.reply).not.toContain('web_search');
    expect(out.reply).not.toContain('[{');
  });

  it('recovers a fenced function-call string `play_media(query=…, platform="youtube")` (Ollama quirk)', async () => {
    const fenced =
      'Sure! Running it now:\n```\nplay_media(query="lofi beats", platform="youtube")\n```';
    openaiCreate
      .mockResolvedValueOnce(assistantReply(fenced))
      .mockResolvedValueOnce(assistantReply('Playing "Real Song Title" now.'));

    const out = await chat(fakeCreateUserScopedClient(TOKEN), USER, 'play lofi beats');

    expect(out.client_actions).toEqual([
      {
        type: 'PLAY_MEDIA',
        title: 'Real Song Title',
        url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        embedId: 'dQw4w9WgXcQ',
        platform: 'youtube',
      },
    ]);
    // The fenced function-call syntax never leaks into the reply.
    expect(out.reply).not.toContain('play_media(');
    expect(out.reply).not.toContain('query=');
  });

  it('open_url: attaches an OPEN_URL action resolved server-side', async () => {
    openaiCreate
      .mockResolvedValueOnce(
        assistantWithToolCalls([
          { name: 'open_url', args: JSON.stringify({ target: 'github' }) },
        ]),
      )
      .mockResolvedValueOnce(assistantReply('Opening GitHub for you.'));

    const out = await chat(fakeCreateUserScopedClient(TOKEN), USER, 'open github');

    expect(out.client_actions).toEqual([
      { type: 'OPEN_URL', label: 'GitHub', url: 'https://github.com' },
    ]);
  });

  it('send_email: drafts only (CONFIRM_EMAIL action, success tool result, no send claim)', async () => {
    openaiCreate
      .mockResolvedValueOnce(
        assistantWithToolCalls([
          {
            name: 'send_email',
            args: JSON.stringify({
              to: 'alex@example.com',
              subject: 'Friday deadline',
              body: 'Hi Alex, checking in on Friday.',
            }),
          },
        ]),
      )
      .mockResolvedValueOnce(assistantReply('Draft ready — review it above and press Send.'));

    const out = await chat(
      fakeCreateUserScopedClient(TOKEN),
      USER,
      'email alex@example.com about the Friday deadline',
    );

    expect(out.client_actions).toEqual([
      {
        type: 'CONFIRM_EMAIL',
        to: 'alex@example.com',
        subject: 'Friday deadline',
        body: 'Hi Alex, checking in on Friday.',
      },
    ]);
    const toolMsg = String(toolMessagesOf(1)[0]!.content);
    expect(JSON.parse(toolMsg).draft).toBe(true);
  });

  it('send_email with an invalid recipient fails honestly (no action attached)', async () => {
    openaiCreate
      .mockResolvedValueOnce(
        assistantWithToolCalls([
          {
            name: 'send_email',
            args: JSON.stringify({ to: 'not-an-email', subject: 'Hi', body: 'Hello' }),
          },
        ]),
      )
      .mockResolvedValueOnce(assistantReply('That address looks invalid — could you check it?'));

    const out = await chat(fakeCreateUserScopedClient(TOKEN), USER, 'email alex about friday');

    expect(out.client_actions).toBeUndefined();
    const toolMsg = String(toolMessagesOf(1)[0]!.content);
    expect(JSON.parse(toolMsg).success).toBe(false);
  });
});
