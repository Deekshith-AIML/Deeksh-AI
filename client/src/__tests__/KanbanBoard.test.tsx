/**
 * client/src/__tests__/KanbanBoard.test.tsx
 * -----------------------------------------
 * Tests for the task board (requirement c):
 *   - status lanes (To Do / In Progress / Done) group tasks correctly
 *   - priority badges render with the right label + colour class
 *   - mutation callbacks: Move (updateTaskStatus → PUT /tasks/:id) and
 *     Delete (DELETE /tasks/:id) hit the API and update the board
 *   - loading and error states
 *
 * `@/lib/api` is mocked; the real Zustand stores drive the components.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, fireEvent, waitFor } from '@testing-library/react';

const { apiMock } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

vi.mock('@/lib/api', () => ({ default: apiMock }));

import KanbanBoard from '@/components/tasks/KanbanBoard';
import { useTaskStore } from '@/store/useTaskStore';
import { useReminderStore } from '@/store/useReminderStore';
import type { Task, TaskStatus, TaskPriority } from '@/types';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeTask(
  id: string,
  title: string,
  status: TaskStatus,
  priority: TaskPriority,
): Task {
  return {
    id,
    user_id: 'user-1',
    title,
    status,
    priority,
    due_date: null,
    created_at: '2026-12-13T00:00:00.000Z',
  };
}

function column(title: string): HTMLElement {
  const heading = screen.getByText(title);
  const section = heading.closest('section');
  if (!section) throw new Error(`No section found for column "${title}"`);
  return section as HTMLElement;
}

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------

describe('KanbanBoard — status & priority rendering', () => {
  beforeEach(() => {
    apiMock.get.mockReset();
    apiMock.post.mockReset();
    apiMock.put.mockReset();
    apiMock.delete.mockReset();
    useTaskStore.setState({ tasks: [], isLoading: false, error: null });
    useReminderStore.setState({ reminders: [] });
  });

  it('shows the loading state while the first fetch is in flight', () => {
    apiMock.get.mockReturnValue(new Promise(() => {})); // never resolves
    useTaskStore.setState({ isLoading: true });

    render(<KanbanBoard />);

    expect(screen.getByText('Loading tasks…')).toBeInTheDocument();
    expect(screen.queryByText('To Do')).not.toBeInTheDocument();
  });

  it('renders three status columns and groups each task under its status', async () => {
    apiMock.get.mockResolvedValue({
      data: {
        tasks: [
          makeTask('t1', 'Draft plan', 'todo', 'high'),
          makeTask('t2', 'Ship feature', 'in_progress', 'medium'),
          makeTask('t3', 'Close sprint', 'done', 'low'),
        ],
      },
    });

    render(<KanbanBoard />);
    await waitFor(() => expect(apiMock.get).toHaveBeenCalledWith('/tasks'));

    expect(screen.getByText('To Do')).toBeInTheDocument();
    expect(screen.getByText('In Progress')).toBeInTheDocument();
    expect(screen.getByText('Done')).toBeInTheDocument();

    expect(within(column('To Do')).getByText('Draft plan')).toBeInTheDocument();
    expect(within(column('In Progress')).getByText('Ship feature')).toBeInTheDocument();
    expect(within(column('Done')).getByText('Close sprint')).toBeInTheDocument();

    // Cross-column isolation.
    expect(within(column('To Do')).queryByText('Ship feature')).not.toBeInTheDocument();
    expect(within(column('Done')).queryByText('Draft plan')).not.toBeInTheDocument();

    // Per-column counters.
    expect(within(column('To Do')).getByText('1')).toBeInTheDocument();
    expect(within(column('In Progress')).getByText('1')).toBeInTheDocument();
    expect(within(column('Done')).getByText('1')).toBeInTheDocument();
  });

  it('shows the empty state in every column when there are no tasks', async () => {
    apiMock.get.mockResolvedValue({ data: { tasks: [] } });

    render(<KanbanBoard />);
    await waitFor(() => expect(apiMock.get).toHaveBeenCalled());

    expect(screen.getAllByText('No tasks here')).toHaveLength(3);
  });

  it('renders priority badges with the correct label and colour', async () => {
    apiMock.get.mockResolvedValue({
      data: {
        tasks: [
          makeTask('t1', 'Urgent task', 'todo', 'high'),
          makeTask('t2', 'Normal task', 'todo', 'medium'),
          makeTask('t3', 'Later task', 'todo', 'low'),
        ],
      },
    });

    render(<KanbanBoard />);
    await waitFor(() => expect(apiMock.get).toHaveBeenCalled());

    const todo = column('To Do');
    const high = within(todo).getByText('high');
    const medium = within(todo).getByText('medium');
    const low = within(todo).getByText('low');

    expect(high.className).toContain('bg-red-100');
    expect(high.className).toContain('text-red-700');
    expect(medium.className).toContain('bg-amber-100');
    expect(low.className).toContain('bg-green-100');
  });

  it('shows the error banner from a failed fetch and dismisses it', async () => {
    apiMock.get.mockRejectedValue(new Error('Failed to load tasks'));

    render(<KanbanBoard />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Failed to load tasks');

    fireEvent.click(within(alert).getByText('Dismiss'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('KanbanBoard — mutation callbacks', () => {
  beforeEach(() => {
    apiMock.get.mockReset();
    apiMock.post.mockReset();
    apiMock.put.mockReset();
    apiMock.delete.mockReset();
    useTaskStore.setState({ tasks: [], isLoading: false, error: null });
    useReminderStore.setState({ reminders: [] });
  });

  it('moves a todo task to in_progress via PUT /tasks/:id', async () => {
    const todoTask = makeTask('t1', 'Draft plan', 'todo', 'high');
    apiMock.get.mockResolvedValue({ data: { tasks: [todoTask] } });
    apiMock.put.mockImplementation((_url: string, input: Partial<Task>) =>
      Promise.resolve({ data: { task: { ...todoTask, ...input } } }),
    );

    render(<KanbanBoard />);

    const moveBtn = await screen.findByRole('button', {
      name: 'Move task "Draft plan" to in_progress',
    });
    expect(moveBtn).toHaveTextContent('Start');
    fireEvent.click(moveBtn);

    await waitFor(() =>
      expect(apiMock.put).toHaveBeenCalledWith('/tasks/t1', { status: 'in_progress' }),
    );
    await waitFor(() =>
      expect(
        within(column('In Progress')).getByText('Draft plan'),
      ).toBeInTheDocument(),
    );
    expect(within(column('To Do')).queryByText('Draft plan')).not.toBeInTheDocument();
  });

  it('completes an in_progress task via PUT /tasks/:id', async () => {
    const activeTask = makeTask('t2', 'Ship feature', 'in_progress', 'medium');
    apiMock.get.mockResolvedValue({ data: { tasks: [activeTask] } });
    apiMock.put.mockImplementation((_url: string, input: Partial<Task>) =>
      Promise.resolve({ data: { task: { ...activeTask, ...input } } }),
    );

    render(<KanbanBoard />);

    const completeBtn = await screen.findByRole('button', {
      name: 'Move task "Ship feature" to done',
    });
    expect(completeBtn).toHaveTextContent('Complete');
    fireEvent.click(completeBtn);

    await waitFor(() =>
      expect(apiMock.put).toHaveBeenCalledWith('/tasks/t2', { status: 'done' }),
    );
    await waitFor(() =>
      expect(within(column('Done')).getByText('Ship feature')).toBeInTheDocument(),
    );
  });

  it('does not offer a move action for a completed task', async () => {
    apiMock.get.mockResolvedValue({
      data: { tasks: [makeTask('t3', 'Close sprint', 'done', 'low')] },
    });

    render(<KanbanBoard />);

    expect(await screen.findByText('Close sprint')).toBeInTheDocument();
    expect(screen.getByText('Completed ✓')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Move task/ }),
    ).not.toBeInTheDocument();
  });

  it('deletes a task via DELETE /tasks/:id and removes it from the board', async () => {
    const task = makeTask('t1', 'Draft plan', 'todo', 'high');
    apiMock.get.mockResolvedValue({ data: { tasks: [task] } });
    apiMock.delete.mockResolvedValue({ data: {} });

    render(<KanbanBoard />);

    const deleteBtn = await screen.findByRole('button', {
      name: 'Delete task "Draft plan"',
    });
    fireEvent.click(deleteBtn);

    await waitFor(() => expect(apiMock.delete).toHaveBeenCalledWith('/tasks/t1'));
    await waitFor(() =>
      expect(screen.queryByText('Draft plan')).not.toBeInTheDocument(),
    );
  });
});
