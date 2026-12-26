import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, render, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../../api/types';
import { withdrawOnRefusal } from '../refused-read';

describe('withdrawOnRefusal', () => {
  it('does not withdraw cached data when a cancelled fetch rejects late with 403', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const key = ['test-record', '1'] as const;
    client.setQueryData(key, { name: 'initial' });

    let rejectFirst!: (err: Error) => void;
    let calls = 0;

    function Reader() {
      const q = useQuery({
        queryKey: key,
        queryFn: () => {
          calls += 1;
          if (calls === 1) return new Promise<{ name: string }>((_resolve, reject) => { rejectFirst = reject; });
          return Promise.resolve({ name: 'fresh' });
        },
        staleTime: Infinity,
        behavior: withdrawOnRefusal<{ name: string }>(),
      });
      return <span>{q.data?.name ?? 'none'}</span>;
    }

    render(
      <QueryClientProvider client={client}>
        <Reader />
      </QueryClientProvider>,
    );

    void client.refetchQueries({ queryKey: key, exact: true });
    await waitFor(() => expect(calls).toBe(1));

    await act(async () => {
      await client.refetchQueries({ queryKey: key, exact: true }, { cancelRefetch: true });
    });
    expect(client.getQueryData(key)).toEqual({ name: 'fresh' });

    await act(async () => {
      rejectFirst(new ApiError(403, { code: 'permission.denied', message: 'denied' }));
      await new Promise((r) => setTimeout(r, 0));
    });

    expect(client.getQueryData(key)).toEqual({ name: 'fresh' });
  });

  it('preserves non-cancelling unmount behavior when queryFn does not consume signal', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const key = ['test-no-signal', '1'] as const;

    let resolveRead!: (value: { name: string }) => void;

    function Reader() {
      useQuery({
        queryKey: key,
        // Intentionally does not destructure or read `signal`.
        queryFn: () => new Promise<{ name: string }>((resolve) => { resolveRead = resolve; }),
        behavior: withdrawOnRefusal<{ name: string }>(),
      });
      return null;
    }

    const view = render(
      <QueryClientProvider client={client}>
        <Reader />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(resolveRead).toBeTypeOf('function'));
    view.unmount();

    await act(async () => {
      resolveRead({ name: 'cached-after-unmount' });
      await new Promise((r) => setTimeout(r, 0));
    });

    expect(client.getQueryData(key)).toEqual({ name: 'cached-after-unmount' });
  });
});
