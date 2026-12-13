/**
 * client/src/__tests__/WorkspaceTabs.test.tsx
 * -------------------------------------------
 * Segmented workspace dock tests:
 *   - Tasks / Notes & Docs / Memory tabs render with live badge counts
 *     (open tasks, reported notes count, active memories)
 *   - clicking a tab selects it (aria-selected + store state)
 *   - KnowledgePanel reports its doc count into the workspace store
 *
 * `@/lib/api` is mocked for the KnowledgePanel load path.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const { apiMock } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

vi.mock('@/lib/api', () => ({ default: apiMock }));

import WorkspaceTabs from '@/components/WorkspaceTabs';
import KnowledgePanel from '@/components/KnowledgePanel';
import { useWorkspaceStore } from '@/store/useWorkspaceStore';
import { useTaskStore } from '@/store/useTaskStore';
import { useMemoryStore } from '@/store/useMemoryStore';
import type { Memory, Task } from '@/types';

function makeTask(id: string, status: Task['status']): Task {
  return {
    id,
    user_id: 'user-1',
    title: `Task ${id}`,
    status,
    priority: 'medium',
    due_date: null,
    created_at: '2026-12-13T00:00:00.000Z',
  } as Task;
}

beforeEach(() => {
  apiMock.get.mockReset();
  apiMock.post.mockReset();
  apiMock.delete.mockReset();
  useWorkspaceStore.setState({ tab: 'tasks', notesCount: 0 });
  useTaskStore.setState({
    tasks: [makeTask('t1', 'todo'), makeTask('t2', 'in_progress'), makeTask('t3', 'done')],
    isLoading: false,
    error: null,
    refreshTrigger: 0,
    boardFilter: 'all',
  });
  useMemoryStore.setState({
    memories: [
      { id: 'm1', status: 'active' },
      { id: 'm2', status: 'active' },
      { id: 'm3', status: 'needs_review' },
    ] as unknown as Memory[],
  });
});

describe('WorkspaceTabs', () => {
  it('renders live badge counts (2 open tasks, 2 active memories)', () => {
    useWorkspaceStore.setState({ notesCount: 3 });

    render(<WorkspaceTabs />);

    expect(screen.getByRole('tab', { name: /Tasks/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Notes & Docs/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Memory/ })).toBeInTheDocument();

    // Count pills (tabular numerals).
    expect(screen.getByRole('tab', { name: /Tasks/ })).toHaveTextContent('2');
    expect(screen.getByRole('tab', { name: /Notes & Docs/ })).toHaveTextContent('3');
    expect(screen.getByRole('tab', { name: /Memory/ })).toHaveTextContent('2');
  });

  it('marks the active tab and switches on click', () => {
    render(<WorkspaceTabs />);

    expect(screen.getByRole('tab', { name: /Tasks/ })).toHaveAttribute('aria-selected', 'true');
    expect(useWorkspaceStore.getState().tab).toBe('tasks');

    fireEvent.click(screen.getByRole('tab', { name: /Notes & Docs/ }));
    expect(useWorkspaceStore.getState().tab).toBe('notes');
    expect(screen.getByRole('tab', { name: /Notes & Docs/ })).toHaveAttribute('aria-selected', 'true');

    fireEvent.click(screen.getByRole('tab', { name: /Memory/ }));
    expect(useWorkspaceStore.getState().tab).toBe('memory');
  });

  it('KnowledgePanel reports its document count to the workspace store', async () => {
    apiMock.get.mockResolvedValue({
      data: {
        documents: [
          { id: 'd1', title: 'One', source_type: 'note', chunk_count: 1, created_at: '2026-12-13T00:00:00.000Z' },
          { id: 'd2', title: 'Two', source_type: 'file', chunk_count: 4, created_at: '2026-12-13T01:00:00.000Z' },
        ],
      },
    });

    render(<KnowledgePanel />);

    await waitFor(() => expect(useWorkspaceStore.getState().notesCount).toBe(2));
  });
});
