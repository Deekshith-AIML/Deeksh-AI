/**
 * client/src/__tests__/voice-reply.test.tsx
 * -----------------------------------------
 * Two-way voice reply coverage:
 *   - speech.ts: markdown stripping, natural-voice preference,
 *     speak/stop with mocked speechSynthesis, unsupported no-op
 *   - VoiceReplyToggle: aria-pressed state + localStorage persistence,
 *     toggling OFF stops playback
 *   - Auto-speak: store speaks new assistant replies only when enabled
 *   - ChatBubble "Read aloud" button speaks/stops per message
 *   - LinkImport (🔗): popover submits URL (+threadId) to ingest-url
 *     and fires the confirmation banner callback
 *
 * `@/lib/api` + `@/lib/supabase` mocked; speechSynthesis stubbed.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const { apiMock } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

vi.mock('@/lib/api', () => ({ default: apiMock }));
vi.mock('@/lib/supabase', () => ({
  getSupabase: () => ({
    auth: {
      getSession: () => Promise.resolve({ data: { session: null }, error: null }),
      signOut: () => Promise.resolve(undefined),
    },
  }),
}));

import {
  stripMarkdownForSpeech,
  pickSpeechVoice,
  speakText,
  stopSpeaking,
  isSpeechSupported,
} from '@/lib/speech';
import VoiceReplyToggle from '@/components/VoiceReplyToggle';
import ChatBubble from '@/components/chat/ChatBubble';
import LinkImport from '@/components/chat/LinkImport';
import { useChatStore } from '@/store/useChatStore';
import { useWorkspaceStore, loadVoiceReplyPreference } from '@/store/useWorkspaceStore';

interface FakeUtterance {
  text: string;
  rate?: number;
  lang?: string;
  voice?: { name: string } | null;
  onend?: (() => void) | null;
  onerror?: ((e: unknown) => void) | null;
}

const spoken: FakeUtterance[] = [];
const cancelMock = vi.fn();
const speakMock = vi.fn((u: FakeUtterance) => {
  spoken.push(u);
});

function installSpeech(voices: Array<{ name: string; lang: string; default?: boolean }> = []) {
  vi.stubGlobal('speechSynthesis', {
    speak: speakMock,
    cancel: cancelMock,
    getVoices: () => voices,
  });
  vi.stubGlobal(
    'SpeechSynthesisUtterance',
    class {
      text: string;
      rate?: number;
      lang?: string;
      voice: { name: string } | null = null;
      onend: (() => void) | null = null;
      onerror: ((e: unknown) => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    },
  );
}

beforeEach(() => {
  spoken.length = 0;
  speakMock.mockClear();
  cancelMock.mockClear();
  window.localStorage.clear();
  installSpeech([{ name: 'Microsoft Guy', lang: 'en-US' }]);
  apiMock.get.mockReset().mockResolvedValue({ data: { reminders: [], tasks: [], threads: [] } });
  apiMock.post.mockReset();
  useWorkspaceStore.setState({ voiceReplyEnabled: false });
  useChatStore.setState({ messages: [], isLoading: false, error: null, composerText: '', threadId: 't-1' });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (window as unknown as Record<string, unknown>).speechSynthesis;
});

describe('speech.ts markdown stripping', () => {
  it('removes citations, URLs, emphasis, headings, lists, tables, code fences', () => {
    const input = [
      '# Heading',
      '## Sub',
      'This is **bold** and *italic* with `code` and a [link](https://x.dev) plus [N1] citation.',
      '- bullet one',
      '1. numbered',
      '| a | b |',
      'Visit https://example.com/page for more.',
      '```ts\nconst x = 1;\n```',
    ].join('\n');
    const clean = stripMarkdownForSpeech(input);
    expect(clean).not.toContain('#');
    expect(clean).not.toContain('**');
    expect(clean).not.toContain('`');
    expect(clean).not.toContain('[N1]');
    expect(clean).not.toContain('https://');
    expect(clean).not.toContain('|');
    expect(clean).not.toContain('- bullet');
    expect(clean).toContain('This is bold and italic');
    expect(clean).toContain('Heading');
  });
});

describe('speech.ts voice + speak/stop', () => {
  it('prefers named natural voices, then en-US/en-GB/en/default', () => {
    const voices = [
      { name: 'Some Other Voice', lang: 'en-AU' },
      { name: 'Microsoft Guy', lang: 'en-US' },
      { name: 'Google UK English', lang: 'en-GB' },
    ] as SpeechSynthesisVoice[];
    // Google voices outrank Microsoft per preference list order.
    expect(pickSpeechVoice(voices)?.name).toBe('Google UK English');
    expect(pickSpeechVoice([])).toBeNull();
  });

  it('speakText strips markdown, uses rate 1.02 + picked voice; stopSpeaking cancels', () => {
    const ok = speakText('Hello **world** [S1] https://x.dev');
    expect(ok).toBe(true);
    expect(cancelMock).toHaveBeenCalled();
    expect(speakMock).toHaveBeenCalledTimes(1);
    expect(spoken[0]?.text).toBe('Hello world');
    expect(spoken[0]?.rate).toBe(1.02);
    expect(spoken[0]?.voice?.name).toBe('Microsoft Guy');

    stopSpeaking();
    expect(cancelMock.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('no-ops gracefully when speechSynthesis is unsupported', () => {
    delete (window as unknown as Record<string, unknown>).speechSynthesis;
    expect(isSpeechSupported()).toBe(false);
    expect(speakText('hello')).toBe(false);
    expect(() => stopSpeaking()).not.toThrow();
  });
});

describe('VoiceReplyToggle persistence', () => {
  it('toggles aria-pressed and persists to localStorage; OFF stops playback', () => {
    render(<VoiceReplyToggle />);
    const btn = screen.getByRole('button', { name: /Voice Reply/i });
    expect(btn).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(btn);
    expect(btn).toHaveAttribute('aria-pressed', 'true');
    expect(window.localStorage.getItem('deeksh_voice_reply_enabled')).toBe('1');
    expect(loadVoiceReplyPreference()).toBe(true);

    cancelMock.mockClear();
    fireEvent.click(btn);
    expect(btn).toHaveAttribute('aria-pressed', 'false');
    expect(window.localStorage.getItem('deeksh_voice_reply_enabled')).toBe('0');
    expect(cancelMock).toHaveBeenCalled();
  });
});

describe('auto-speak on new assistant replies', () => {
  it('speaks the reply when voiceReplyEnabled is ON', async () => {
    useWorkspaceStore.setState({ voiceReplyEnabled: true });
    apiMock.post.mockResolvedValue({
      data: { reply: 'Hello **there** [N1]', model: 'test', threadId: 't-1' },
    });

    await useChatStore.getState().sendMessage('hi there');

    await waitFor(() => expect(speakMock).toHaveBeenCalled());
    expect(spoken[0]?.text).toBe('Hello there');
  });

  it('does not speak when voiceReplyEnabled is OFF', async () => {
    useWorkspaceStore.setState({ voiceReplyEnabled: false });
    apiMock.post.mockResolvedValue({
      data: { reply: 'Quiet reply', model: 'test', threadId: 't-1' },
    });

    await useChatStore.getState().sendMessage('hi there');

    expect(speakMock).not.toHaveBeenCalled();
  });
});

describe('ChatBubble Read aloud', () => {
  const MSG = { id: 'a1', role: 'assistant' as const, content: 'Listen to **this** reply.' };

  it('speaks on click and stops on second click', () => {
    render(<ChatBubble message={MSG} />);
    const btn = screen.getByRole('button', { name: /Read aloud/i });

    fireEvent.click(btn);
    expect(spoken[0]?.text).toBe('Listen to this reply.');

    cancelMock.mockClear();
    fireEvent.click(screen.getByRole('button', { name: /Stop reading/i }));
    expect(cancelMock).toHaveBeenCalled();
  });

  it('hides the button when speech is unsupported', () => {
    delete (window as unknown as Record<string, unknown>).speechSynthesis;
    render(<ChatBubble message={MSG} />);
    expect(screen.queryByRole('button', { name: /Read aloud/i })).not.toBeInTheDocument();
  });
});

describe('LinkImport (🔗 popover)', () => {
  const onImported = vi.fn();

  beforeEach(() => {
    onImported.mockReset();
  });

  it('submits the URL with threadId and fires the banner callback', async () => {
    apiMock.post.mockResolvedValue({
      data: { ok: true, title: 'Example Article', url: 'https://example.com/a', chunksIndexed: 2 },
    });
    render(<LinkImport onImported={onImported} />);

    fireEvent.click(screen.getByRole('button', { name: /Add link/i }));
    const input = screen.getByLabelText(/Paste a webpage or YouTube URL/i);
    fireEvent.change(input, { target: { value: 'https://example.com/a' } });
    fireEvent.click(screen.getByRole('button', { name: /Save & Index/i }));

    await waitFor(() =>
      expect(apiMock.post).toHaveBeenCalledWith('/notes/ingest-url', {
        url: 'https://example.com/a',
        threadId: 't-1',
      }),
    );
    expect(await screen.findByText(/Indexed “Example Article”/)).toBeInTheDocument();
    expect(onImported).toHaveBeenCalledWith(expect.stringContaining('Example Article'));
  });

  it('surfaces backend errors without the banner callback', async () => {
    apiMock.post.mockRejectedValue(new Error('That URL points to a private or local address and is blocked.'));
    render(<LinkImport onImported={onImported} />);

    fireEvent.click(screen.getByRole('button', { name: /Add link/i }));
    const input = screen.getByLabelText(/Paste a webpage or YouTube URL/i);
    fireEvent.change(input, { target: { value: 'http://127.0.0.1/x' } });
    fireEvent.click(screen.getByRole('button', { name: /Save & Index/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/private or local/);
    expect(onImported).not.toHaveBeenCalled();
  });
});
