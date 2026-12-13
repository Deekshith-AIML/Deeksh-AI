/**
 * client/src/__tests__/KnowledgePanel.test.tsx
 * --------------------------------------------
 * Knowledge panel tests:
 *   - lists saved docs (title + chunk count) from GET /api/knowledge
 *   - quick-add note POSTs {title, content, sourceType:'note'} and appears
 *   - .md file upload reads via FileReader and POSTs as sourceType 'file'
 *     with the filename-derived title
 *   - delete calls DELETE /api/knowledge/:id and removes the row
 *
 * `@/lib/api` is mocked.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const { apiMock } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

vi.mock('@/lib/api', () => ({ default: apiMock }));

import KnowledgePanel from '@/components/KnowledgePanel';

const SEED_DOC = {
  id: 'doc-1',
  title: 'Safari notes',
  source_type: 'note',
  chunk_count: 3,
  created_at: '2026-12-13T00:00:00.000Z',
};

beforeEach(() => {
  apiMock.get.mockReset();
  apiMock.post.mockReset();
  apiMock.put.mockReset();
  apiMock.delete.mockReset();
  apiMock.get.mockResolvedValue({ data: { documents: [SEED_DOC] } });
  apiMock.delete.mockResolvedValue({ data: { success: true } });
});

describe('KnowledgePanel', () => {
  it('lists saved docs with chunk counts on mount', async () => {
    render(<KnowledgePanel />);

    expect(await screen.findByText('Safari notes')).toBeInTheDocument();
    expect(screen.getByText(/3 chunks/)).toBeInTheDocument();
  });

  it('quick-adds a note via POST and shows it immediately', async () => {
    apiMock.post.mockResolvedValue({
      data: {
        document: {
          id: 'doc-2',
          title: 'Launch codes',
          source_type: 'note',
          chunk_count: 1,
          created_at: '2026-12-13T01:00:00.000Z',
        },
      },
    });

    render(<KnowledgePanel />);
    await screen.findByText('Safari notes');

    fireEvent.change(screen.getByLabelText('Note title'), {
      target: { value: 'Launch codes' },
    });
    fireEvent.change(screen.getByLabelText('Note content'), {
      target: { value: 'The code is 77429.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save Note' }));

    await waitFor(() =>
      expect(apiMock.post).toHaveBeenCalledWith('/knowledge', {
        title: 'Launch codes',
        content: 'The code is 77429.',
        sourceType: 'note',
      }),
    );
    expect(await screen.findByText('Launch codes')).toBeInTheDocument();
    // Form cleared after save.
    expect(screen.getByLabelText('Note title')).toHaveValue('');
  });

  it('uploads a .md file via FileReader as sourceType file', async () => {
    apiMock.post.mockResolvedValue({
      data: {
        document: {
          id: 'doc-3',
          title: 'travel-plan',
          source_type: 'file',
          chunk_count: 2,
          created_at: '2026-12-13T02:00:00.000Z',
        },
      },
    });

    render(<KnowledgePanel />);
    await screen.findByText('Safari notes');

    const file = new File(['# Trip\nVisit the zebra sanctuary.'], 'travel-plan.md', {
      type: 'text/markdown',
    });
    const input = screen.getByLabelText('Upload text or markdown file');
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() =>
      expect(apiMock.post).toHaveBeenCalledWith('/knowledge', {
        title: 'travel-plan',
        content: expect.stringContaining('zebra sanctuary'),
        sourceType: 'file',
      }),
    );
    expect(await screen.findByText('travel-plan')).toBeInTheDocument();
  });

  it('deletes a doc via DELETE and removes its row', async () => {
    render(<KnowledgePanel />);
    await screen.findByText('Safari notes');

    fireEvent.click(screen.getByRole('button', { name: 'Delete "Safari notes"' }));

    await waitFor(() =>
      expect(apiMock.delete).toHaveBeenCalledWith('/knowledge/doc-1'),
    );
    await waitFor(() =>
      expect(screen.queryByText('Safari notes')).not.toBeInTheDocument(),
    );
  });
});
