import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { expect, it, vi } from 'vitest';
import { useSaveFrame } from '../../../../lib/query/useSaveFrame';

const listKey = ['rows'];

it('keeps a saved command through an earlier read and a failed confirmation until a fresh read succeeds', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const read = vi.fn<() => Promise<string[]>>();
  let finishEarlier!: (rows: string[]) => void;
  read.mockResolvedValueOnce(['removed']).mockImplementationOnce(() => new Promise((resolve) => { finishEarlier = resolve; }));
  const { result } = renderHook(() => ({
    read: useQuery({ queryKey: listKey, queryFn: read }),
    frame: useSaveFrame<'hide'>(),
  }), {
    wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  await waitFor(() => expect(result.current.read.isSuccess).toBe(true));
  act(() => { void result.current.read.refetch(); });
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  act(() => result.current.frame.begin('removed', 'hide', [listKey]).saved());

  await act(async () => finishEarlier(['removed']));
  await waitFor(() => expect(result.current.read.isFetching).toBe(false));
  expect(result.current.frame.commands.map(({ id }) => id)).toEqual(['removed']);

  read.mockRejectedValueOnce(new Error('Unavailable'));
  await act(async () => { await result.current.read.refetch(); });
  expect(result.current.frame.unconfirmed).toBe(true);
  expect(result.current.frame.commands.map(({ id }) => id)).toEqual(['removed']);

  read.mockResolvedValueOnce([]);
  await act(async () => { await result.current.read.refetch(); });
  expect(result.current.frame.commands).toEqual([]);
  expect(result.current.frame.unconfirmed).toBe(false);
});

it('scopes draw-time commands to the queue where they were pressed', () => {
  const client = new QueryClient();
  const { result, rerender } = renderHook(({ scope }) => useSaveFrame<'hide'>(scope), {
    initialProps: { scope: 'a' },
    wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  act(() => { result.current.begin('removed', 'hide', [listKey]); });
  expect(result.current.commands.map(({ id }) => id)).toEqual(['removed']);
  rerender({ scope: 'b' });
  expect(result.current.commands).toEqual([]);
});
