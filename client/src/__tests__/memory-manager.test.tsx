/**
 * client/src/__tests__/memory-manager.test.tsx
 * --------------------------------------------
 * Memory Manager + "Remembered" pill tests:
 *   - MemoryManager trigger shows the live count badge
 *   - drawer lists memories; category chips filter via ?category=
 *   - search filters via ?q=
 *   - Pin/Unpin PATCHes {pinned}; inline edit PATCHes {fact};
 *     Delete removes the row
 *   - ChatBubble renders a dismissible "Remembered: <fact>" pill for
 *     assistant messages carrying memoriesSaved (and none otherwise)
 *
 * `@/lib/api` is mocked; components render under jsdom.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const { apiMock } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

vi.mock('@/lib/api', () => ({ default: apiMock }));

import MemoryManager from '@/components/MemoryManager';
import ChatBubble from '@/components/chat/ChatBubble';
import type { ChatMessage, Memory } from '@/types';

function makeMemory(overrides: Partial<Memory> = {}): Memory {
  return {
    id: 'mem-1',
    content: 'User lives in Hyderabad.',
    content_summary: 'User lives in Hyderabad.',
    category: 'fact',
    source_message_id: null,
    source_evidence: null,
    confidence: 'high',
    status: 'active',
    superseded_by: null,
    supersession_confirmed_by_user: false,
    conflict_with: null,
    sensitivity: 'normal',
    pinned: false,
    extraction_timestamp: '2026-01-01T00:00:00.000Z',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    expired_at: null,
    ...overrides,
  };
}

const EXAM = makeMemory({
  id: 'mem-exam',
  content: 'User exam is on 20 December.',
  category: 'deadline',
});
const CITY = makeMemory({ id: 'mem-city', content: 'User lives in Hyderabad.', category: 'fact' });
const ALL = [EXAM, CITY];

beforeEach(() => {
  apiMock.get.mockReset();
  apiMock.patch.mockReset();
  apiMock.delete.mockReset();
  apiMock.get.mockImplementation((_url: string, config?: { params?: Record<string, string> }) => {
    const params = config?.params ?? {};
    let rows = ALL;
    const category = params.category;
    const q = params.q;
    if (category) rows = rows.filter((m) => m.category === category);
    if (q) rows = rows.filter((m) => m.content.toLowerCase().includes(q.toLowerCase()));
    return Promise.resolve({ data: { memories: rows } });
  });
  apiMock.patch.mockImplementation((url: string, body: Record<string, unknown>) => {
    const id = String(url).split('/').pop();
    const found = ALL.find((m) => m.id === id) ?? CITY;
    const updated: Memory = {
      ...found,
      ...(typeof body.fact === 'string' ? { content: body.fact } : {}),
      ...(typeof body.pinned === 'boolean' ? { pinned: body.pinned } : {}),
    };
    return Promise.resolve({ data: { memory: updated } });
  });
  apiMock.delete.mockResolvedValue({ data: { deleted: true } });
});

async function renderAndOpen() {
  render(<MemoryManager />);
  fireEvent.click(screen.getByRole('button', { name: /Open memory manager/i }));
  expect(await screen.findByRole('dialog', { name: /Memory manager/i })).toBeInTheDocument();
}

describe('MemoryManager', () => {
  it('trigger shows live count badge; drawer lists memories', async () => {
    render(<MemoryManager />);
    expect(await screen.findByText('2')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Open memory manager/i }));
    expect(await screen.findByText('User exam is on 20 December.')).toBeInTheDocument();
    expect(screen.getByText('User lives in Hyderabad.')).toBeInTheDocument();
  });

  it('category chip filters via ?category=deadline', async () => {
    await renderAndOpen();
    fireEvent.click(screen.getByRole('button', { name: /^Deadlines$/i }));

    await waitFor(() =>
      expect(apiMock.get).toHaveBeenCalledWith(
        '/memories',
        expect.objectContaining({ params: expect.objectContaining({ category: 'deadline' }) }),
      ),
    );
    await waitFor(() =>
      expect(screen.queryByText('User lives in Hyderabad.')).not.toBeInTheDocument(),
    );
    expect(screen.getByText('User exam is on 20 December.')).toBeInTheDocument();
  });

  it('search filters via ?q=', async () => {
    await renderAndOpen();
    const input = screen.getByLabelText(/Search memories/i);
    fireEvent.change(input, { target: { value: 'Hyderabad' } });
    fireEvent.submit(input.closest('form') as HTMLFormElement);

    await waitFor(() =>
      expect(apiMock.get).toHaveBeenCalledWith(
        '/memories',
        expect.objectContaining({ params: expect.objectContaining({ q: 'Hyderabad' }) }),
      ),
    );
    await waitFor(() =>
      expect(screen.queryByText('User exam is on 20 December.')).not.toBeInTheDocument(),
    );
    expect(screen.getByText('User lives in Hyderabad.')).toBeInTheDocument();
  });

  it('Pin PATCHes {pinned:true} and shows the Pinned chip', async () => {
    await renderAndOpen();
    expect(await screen.findByText('User lives in Hyderabad.')).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole('button', { name: /Pin memory/i })[0]!);

    await waitFor(() =>
      expect(apiMock.patch).toHaveBeenCalledWith('/memories/mem-exam', { pinned: true }),
    );
    expect(await screen.findAllByText('Pinned')).not.toHaveLength(0);
  });

  it('inline edit PATCHes {fact} and updates the row', async () => {
    await renderAndOpen();
    expect(await screen.findByText('User lives in Hyderabad.')).toBeInTheDocument();

    const editButtons = screen.getAllByRole('button', { name: /Edit memory/i });
    fireEvent.click(editButtons[1]!); // CITY row (EXAM first in ALL)

    const textarea = screen.getByLabelText(/Edit fact/i) as HTMLTextAreaElement;
    expect(textarea.value).toBe('User lives in Hyderabad.');
    fireEvent.change(textarea, { target: { value: 'User lives in Secunderabad.' } });
    fireEvent.click(screen.getByRole('button', { name: /^Save$/i }));

    await waitFor(() =>
      expect(apiMock.patch).toHaveBeenCalledWith('/memories/mem-city', {
        fact: 'User lives in Secunderabad.',
      }),
    );
    expect(await screen.findByText('User lives in Secunderabad.')).toBeInTheDocument();
  });

  it('Delete removes the row', async () => {
    await renderAndOpen();
    expect(await screen.findByText('User lives in Hyderabad.')).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole('button', { name: /Delete memory/i })[0]!);

    await waitFor(() => expect(apiMock.delete).toHaveBeenCalledWith('/memories/mem-exam'));
    await waitFor(() =>
      expect(screen.queryByText('User exam is on 20 December.')).not.toBeInTheDocument(),
    );
    expect(screen.getByText('User lives in Hyderabad.')).toBeInTheDocument();
  });
});

describe('ChatBubble "Remembered" pill', () => {
  const MESSAGE: ChatMessage = {
    id: 'a1',
    role: 'assistant',
    content: 'Noted!',
    memoriesSaved: [{ id: 'mem-1', fact: 'User lives in Hyderabad.', action: 'created' }],
  };

  it('renders the pill and dismisses it on X', () => {
    render(<ChatBubble message={MESSAGE} />);
    expect(screen.getByText(/Remembered:/)).toBeInTheDocument();
    expect(screen.getByText(/User lives in Hyderabad\./)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Dismiss remembered fact/i }));
    expect(screen.queryByText(/Remembered:/)).not.toBeInTheDocument();
  });

  it('renders no pill when memoriesSaved is absent/empty', () => {
    render(<ChatBubble message={{ id: 'a2', role: 'assistant', content: 'Hi!' }} />);
    expect(screen.queryByText(/Remembered:/)).not.toBeInTheDocument();
  });
});
