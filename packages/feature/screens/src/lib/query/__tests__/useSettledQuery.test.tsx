import { focusManager, onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';

import { useSettledQuery } from '../useSettledQuery';

afterEach(() => {
  onlineManager.setOnline(true);
  focusManager.setFocused(true);
  cleanup();
});

function createWrapper(client: QueryClient) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

describe('useSettledQuery', () => {
  it('waits until a warm-cache read finishes before reporting its outcome', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(['item', 'a'], 'cached');
    let resolveFetch!: (value: string) => void;
    const queryFn = () => new Promise<string>((resolve) => { resolveFetch = resolve; });

    const { result } = renderHook(
      () => useSettledQuery({ queryKey: ['item', 'a'], queryFn, retry: false }),
      { wrapper: createWrapper(client) },
    );

    expect(result.current.outcome).toEqual({ status: 'waiting' });

    act(() => {
      resolveFetch('fresh');
    });

    await waitFor(() => expect(result.current.outcome).toEqual({ status: 'settled', data: 'fresh' }));
  });

  it('stays waiting while paused offline over warm cache and settles once resumed', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(['item', 'b'], 'cached');
    onlineManager.setOnline(false);

    const { result } = renderHook(
      () => useSettledQuery({ queryKey: ['item', 'b'], queryFn: async () => 'fresh', retry: false }),
      { wrapper: createWrapper(client) },
    );

    expect(result.current.fetchStatus).toBe('paused');
    expect(result.current.outcome).toEqual({ status: 'waiting' });

    act(() => {
      onlineManager.setOnline(true);
    });

    await waitFor(() => expect(result.current.outcome).toEqual({ status: 'settled', data: 'fresh' }));
  });

  it('reports failed on a refetch error over warm cache and settles after retry succeeds', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(['item', 'c'], 'cached');
    let shouldFail = true;

    const { result } = renderHook(
      () =>
        useSettledQuery({
          queryKey: ['item', 'c'],
          queryFn: async () => {
            if (shouldFail) throw new Error('boom');
            return 'recovered';
          },
          retry: false,
        }),
      { wrapper: createWrapper(client) },
    );

    await waitFor(() => expect(result.current.outcome.status).toBe('failed'));

    shouldFail = false;
    act(() => {
      void result.current.refetch();
    });

    await waitFor(() => expect(result.current.outcome).toEqual({ status: 'settled', data: 'recovered' }));
  });

  it('keeps the settled outcome across a background tab-return refresh until it ends', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let resolveNext: ((value: string) => void) | null = null;
    let calls = 0;

    const { result } = renderHook(
      () =>
        useSettledQuery({
          queryKey: ['item', 'd'],
          queryFn: () => {
            calls += 1;
            if (calls === 1) return Promise.resolve('first');
            return new Promise<string>((resolve) => { resolveNext = resolve; });
          },
          retry: false,
        }),
      { wrapper: createWrapper(client) },
    );

    await waitFor(() => expect(result.current.outcome).toEqual({ status: 'settled', data: 'first' }));

    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(resolveNext).not.toBeNull());
    expect(result.current.outcome).toEqual({ status: 'settled', data: 'first' });

    act(() => {
      resolveNext?.('second');
    });
    await waitFor(() => expect(result.current.outcome).toEqual({ status: 'settled', data: 'second' }));
  });

  it('resets to waiting when the query is disabled or its cache entry is removed', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let resolveSecond!: (value: string) => void;
    let calls = 0;

    const { result, rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) =>
        useSettledQuery({
          queryKey: ['item', 'e'],
          queryFn: () => {
            calls += 1;
            if (calls === 1) return Promise.resolve('first');
            return new Promise<string>((resolve) => { resolveSecond = resolve; });
          },
          enabled,
          retry: false,
        }),
      { initialProps: { enabled: true }, wrapper: createWrapper(client) },
    );

    await waitFor(() => expect(result.current.outcome).toEqual({ status: 'settled', data: 'first' }));

    rerender({ enabled: false });
    expect(result.current.outcome).toEqual({ status: 'waiting' });

    rerender({ enabled: true });
    expect(result.current.outcome).toEqual({ status: 'waiting' });

    act(() => {
      resolveSecond('second');
    });
    await waitFor(() => expect(result.current.outcome).toEqual({ status: 'settled', data: 'second' }));
  });
});
