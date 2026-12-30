import type { TaskDto, TaskRequestDto } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import type { PropsWithChildren } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { useTaskRequestLink } from '../useTaskRequestLink';

const api = vi.hoisted(() => ({
  fetchPermissionCheck: vi.fn(),
  linkExistingTask: vi.fn(),
  listTasks: vi.fn(),
}));
const toast = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }));

vi.mock('../../../../../lib/api', () => ({
  fetchPermissionCheck: api.fetchPermissionCheck,
  linkExistingTask: api.linkExistingTask,
  listTasks: api.listTasks,
}));
vi.mock('../../../../../lib/api/tasks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api/tasks')>()),
  linkExistingTask: (...args: unknown[]) => api.linkExistingTask(...args),
  listTasks: (...args: unknown[]) => api.listTasks(...args),
}));
vi.mock('../../../../../lib/api/permission-reads', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api/permission-reads')>()),
  fetchPermissionCheckViaClient: (...args: unknown[]) => api.fetchPermissionCheck(...args),
}));
vi.mock('sonner', () => ({ toast }));

const request = {
  id: '10000000-0000-0000-0000-000000000001',
  primary_managed_system_id: '30000000-0000-0000-0000-000000000003',
  status: 'approved',
} as TaskRequestDto;
const task = { id: '50000000-0000-0000-0000-000000000005', display_id: 'TASK-901', primary_managed_system_id: request.primary_managed_system_id } as TaskDto;

function LinkHarness() {
  const link = useTaskRequestLink({ readReady: true, item: request, currentRole: 'admin' });
  return (
    <button type="button" onClick={() => link.link?.(task.id)}>
      Link Task
    </button>
  );
}

describe('useTaskRequestLink', () => {
  it('acknowledges the link without displaying a value from the write answer', async () => {
    api.linkExistingTask.mockResolvedValue(task);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(['tasks', 'backlog-picker', request.primary_managed_system_id], { items: [task] });
    render(
      <QueryClientProvider client={queryClient}>
        <LinkHarness />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Link Task' }));

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Task를 연결했습니다.'),
    );
  });
  it('sends a backend-valid Idempotency-Key outside a secure context (no crypto.randomUUID, #2017)', async () => {
    vi.stubGlobal('crypto', {
      getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto),
    });
    try {
      api.linkExistingTask.mockClear();
      api.linkExistingTask.mockResolvedValue(task);
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      queryClient.setQueryData(['tasks', 'backlog-picker', request.primary_managed_system_id], { items: [task] });
      render(
        <QueryClientProvider client={queryClient}>
          <LinkHarness />
        </QueryClientProvider>,
      );

      fireEvent.click(screen.getByRole('button', { name: 'Link Task' }));

      await waitFor(() => expect(api.linkExistingTask).toHaveBeenCalledTimes(1));
      // The backend guard every mutation route applies (UUIDv4 only).
      expect(api.linkExistingTask.mock.calls[0]?.[2]).toMatch(
        /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$/,
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it('keeps the picker open on a rerender with the same item object and closes it for a new object with an equal id', () => {
    api.fetchPermissionCheck.mockResolvedValue({ state: 'approved' });
    api.listTasks.mockResolvedValue({ items: [] });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result, rerender } = renderHook(
      ({ item }: { item: TaskRequestDto }) => useTaskRequestLink({ readReady: true, item, currentRole: 'admin' }),
      {
        initialProps: { item: request },
        wrapper: ({ children }: PropsWithChildren) => (
          <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
        ),
      },
    );
    act(() => result.current.setOpen(true));
    expect(result.current.open).toBe(true);

    rerender({ item: request });
    expect(result.current.open).toBe(true);

    rerender({ item: { ...request } });
    expect(result.current.open).toBe(false);
  });

  it('offers an in-scope Task from the second page of the picker read', async () => {
    api.fetchPermissionCheck.mockResolvedValue({ state: 'approved' });
    const inScope = (id: string) =>
      ({ id, primary_managed_system_id: request.primary_managed_system_id }) as TaskDto;
    api.listTasks.mockImplementation(async (options: { cursor?: string }) =>
      options.cursor === undefined
        ? { items: [inScope('t-first')], page: { has_more: true, cursor: 'c2' } }
        : { items: [inScope('t-after-50')], page: { has_more: false } },
    );
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(
      () => useTaskRequestLink({ readReady: true, item: request, currentRole: 'admin' }),
      {
        wrapper: ({ children }: PropsWithChildren) => (
          <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
        ),
      },
    );
    act(() => result.current.setOpen(true));

    await waitFor(() =>
      expect(result.current.inScopeTasks?.map((candidate) => candidate.id)).toEqual([
        't-first',
        't-after-50',
      ]),
    );
    expect(api.listTasks).toHaveBeenLastCalledWith(
      expect.objectContaining({
        cursor: 'c2',
        limit: 100,
        managed_system_id: request.primary_managed_system_id,
      }),
    );
  });
});
