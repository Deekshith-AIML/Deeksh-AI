/**
 * src/store/useTaskStore.ts
 * -------------------------
 * Zustand store managing task state and all CRUD calls to the backend.
 *
 * Endpoints used (all via the shared Axios instance, which attaches the
 * `Authorization: Bearer <access_token>` header automatically):
 *   - GET    /tasks        → fetchTasks
 *   - POST   /tasks        → createTask
 *   - PUT    /tasks/:id    → updateTask / updateTaskStatus
 *   - DELETE /tasks/:id    → deleteTask
 */

'use client';

import { create } from 'zustand';
import api from '@/lib/api';
import type { BoardFilter } from '@/lib/taskFilters';
import type {
  Task,
  TaskStatus,
  CreateTaskInput,
  UpdateTaskInput,
  ListTasksResponse,
  TaskResponse,
} from '@/types';

// ---------------------------------------------------------------------------
// Store shape
// ---------------------------------------------------------------------------

interface TaskState {
  /** All tasks belonging to the current user. */
  tasks: Task[];
  /** True while an initial fetch or mutation is in flight. */
  isLoading: boolean;
  /** Last error message, if any. Cleared on the next successful action. */
  error: string | null;
  /**
   * Monotonic counter bumped by `refreshTasks()` whenever an external
   * event (e.g. a completed chat turn) may have changed tasks. KanbanBoard
   * watches it and re-fetches — this is the chat→board sync trigger.
   */
  refreshTrigger: number;
  /** Active Kanban filter chip (Daily Briefing bar). 'all' = unfiltered. */
  boardFilter: BoardFilter;

  /** Fetch all tasks from the backend and replace local state. */
  fetchTasks: () => Promise<void>;
  /**
   * Signal that tasks may have changed elsewhere. Bumps `refreshTrigger`;
   * the mounted KanbanBoard re-fetches on the change. No-op fetch itself
   * when nothing is mounted (the board fetches fresh on mount).
   */
  refreshTasks: () => void;
  /** Create a task via POST /tasks and prepend it to the local list. */
  createTask: (input: CreateTaskInput) => Promise<Task | null>;
  /** Update arbitrary fields on a task via PUT /tasks/:id. */
  updateTask: (id: string, input: UpdateTaskInput) => Promise<Task | null>;
  /** Convenience wrapper that only changes a task's status. Optimistic. */
  updateTaskStatus: (id: string, status: TaskStatus) => Promise<void>;
  /** Delete a task via DELETE /tasks/:id and remove it locally. */
  deleteTask: (id: string) => Promise<boolean>;
  /** Set the active board filter (clicking the active chip resets to 'all'). */
  setBoardFilter: (filter: BoardFilter) => void;
  /** Reset the error banner. */
  clearError: () => void;
}

// ---------------------------------------------------------------------------
// Store implementation
// ---------------------------------------------------------------------------

export const useTaskStore = create<TaskState>((set, get) => ({
  tasks: [],
  isLoading: false,
  error: null,
  refreshTrigger: 0,
  boardFilter: 'all',

  fetchTasks: async () => {
    set({ isLoading: true, error: null });
    try {
      const { data } = await api.get<ListTasksResponse>('/tasks');
      set({ tasks: data.tasks, isLoading: false });
    } catch (err) {
      set({
        error: err instanceof Error ? err.message : 'Failed to load tasks',
        isLoading: false,
      });
    }
  },

  refreshTasks: () => {
    set((state) => ({ refreshTrigger: state.refreshTrigger + 1 }));
  },

  createTask: async (input: CreateTaskInput) => {
    set({ error: null });
    try {
      const { data } = await api.post<TaskResponse>('/tasks', input);
      // Prepend so the newest task appears first in the column list.
      set((state) => ({ tasks: [data.task, ...state.tasks] }));
      return data.task;
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Failed to create task' });
      return null;
    }
  },

  updateTask: async (id: string, input: UpdateTaskInput) => {
    set({ error: null });
    try {
      const { data } = await api.put<TaskResponse>(`/tasks/${id}`, input);
      // Replace the updated task in place.
      set((state) => ({
        tasks: state.tasks.map((t) => (t.id === id ? data.task : t)),
      }));
      return data.task;
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Failed to update task' });
      return null;
    }
  },

  updateTaskStatus: async (id: string, status: TaskStatus) => {
    const previous = get().tasks.find((t) => t.id === id);
    if (!previous || previous.status === status) return;

    // 1. Optimistic — move the card immediately so the board feels instant.
    set((state) => ({
      error: null,
      tasks: state.tasks.map((t) => (t.id === id ? { ...t, status } : t)),
    }));

    try {
      // 2. Persist; reconcile with the server's canonical row.
      const { data } = await api.put<TaskResponse>(`/tasks/${id}`, { status });
      set((state) => ({
        tasks: state.tasks.map((t) => (t.id === id ? data.task : t)),
      }));
    } catch (err) {
      // 3. Roll back to the pre-move snapshot and surface the failure.
      set((state) => ({
        error: err instanceof Error ? err.message : 'Failed to update task',
        tasks: state.tasks.map((t) => (t.id === id ? previous : t)),
      }));
    }
  },

  deleteTask: async (id: string) => {
    set({ error: null });
    try {
      await api.delete(`/tasks/${id}`);
      set((state) => ({ tasks: state.tasks.filter((t) => t.id !== id) }));
      return true;
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Failed to delete task' });
      return false;
    }
  },

  setBoardFilter: (filter) => set({ boardFilter: filter }),

  clearError: () => set({ error: null }),
}));
