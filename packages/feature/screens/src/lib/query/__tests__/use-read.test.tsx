import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, renderHook, waitFor } from '@testing-library/react';
import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/types';
import { UnauthenticatedError } from '../../api/unauthenticated';
import {
  useCheckInfiniteQuery,
  useCheckQueries,
  useCheckQuery,
  useContentInfiniteQuery,
  useContentQueries,
  useContentQuery,
} from '../use-read';

function apiErr(status: number, message: string): ApiError {
  return new ApiError(status, { code: 'internal.unexpected', message });
}

function createWrapper() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, wrapper };
}

describe('use-read hooks (PR 1: fields added, raw isError/isSuccess unchanged)', () => {
  it('useContentQuery exposes reread on 200 -> 503 while keeping raw isError/isSuccess, and recovers via onRetry', async () => {
    const { client, wrapper } = createWrapper();
    const fn = vi.fn<() => Promise<{ title: string }>>()
      .mockResolvedValueOnce({ title: 'Initial' })
      .mockRejectedValueOnce(apiErr(503, 'Service Unavailable'))
      .mockResolvedValueOnce({ title: 'Recovered' });

    const { result } = renderHook(
      () => useContentQuery({ queryKey: ['content', 'basic'], queryFn: fn }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.confirmed).toBe(true));
    expect(result.current.data).toEqual({ title: 'Initial' });
    expect(result.current.reread).toBeNull();
    expect(result.current.nextPageError).toBeNull();

    await act(async () => {
      await client.invalidateQueries({ queryKey: ['content', 'basic'] });
    });
    await waitFor(() => expect(result.current.isError).toBe(true));

    // PR 1: raw isError / isSuccess are unchanged
    expect(result.current.isError).toBe(true);
    expect(result.current.isSuccess).toBe(false);
    expect(result.current.data).toEqual({ title: 'Initial' });
    expect(result.current.confirmed).toBe(false);
    expect(result.current.nextPageError).toBeNull();
    expect(result.current.reread).not.toBeNull();
    expect(result.current.reread?.count).toBeGreaterThanOrEqual(1);
    expect(result.current.reread?.retrying).toBe(false);
    expect(result.current.reread?.error).toBeInstanceOf(ApiError);

    // Spread copies both raw and new fields
    const copied = { ...result.current };
    expect(copied.data).toEqual({ title: 'Initial' });
    expect(copied.reread).toEqual(result.current.reread);
    expect(copied.confirmed).toBe(false);
    expect(copied.nextPageError).toBeNull();

    // Retry recovers
    act(() => {
      result.current.reread?.onRetry();
    });
    await waitFor(() => expect(result.current.confirmed).toBe(true));
    expect(result.current.data).toEqual({ title: 'Recovered' });
    expect(result.current.reread).toBeNull();
    expect(result.current.isError).toBe(false);
    expect(result.current.isSuccess).toBe(true);
  });

  it('useContentQuery treats 401 as kept reread failure and 409 as refusal (reread === null)', async () => {
    const { client, wrapper } = createWrapper();
    const fn = vi.fn<() => Promise<string>>()
      .mockResolvedValueOnce('ok')
      .mockRejectedValueOnce(new UnauthenticatedError())
      .mockRejectedValueOnce(apiErr(409, 'Conflict'));

    const { result } = renderHook(
      () => useContentQuery({ queryKey: ['content', 'errors'], queryFn: fn }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.confirmed).toBe(true));

    await act(async () => {
      await client.invalidateQueries({ queryKey: ['content', 'errors'] });
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.reread).not.toBeNull();
    expect(result.current.reread?.error).toBeInstanceOf(UnauthenticatedError);

    await act(async () => {
      await client.invalidateQueries({ queryKey: ['content', 'errors'] });
    });
    await waitFor(() => expect(result.current.error).toBeInstanceOf(ApiError));
    expect(result.current.reread).toBeNull();
  });

  it('useContentQuery reports reread === null on first-read 503 and returns raw error from refetch()', async () => {
    const { wrapper } = createWrapper();
    const fn = vi.fn<() => Promise<string>>()
      .mockRejectedValue(apiErr(503, 'Down'));

    const { result } = renderHook(
      () => useContentQuery({ queryKey: ['content', 'first-fail'], queryFn: fn }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
    expect(result.current.reread).toBeNull();
    expect(result.current.confirmed).toBe(false);

    const refetched = await result.current.refetch();
    expect(refetched.isError).toBe(true);
    expect(refetched.error).toBeInstanceOf(ApiError);
  });

  it('useContentQuery sets confirmed === false while placeholderData is shown', async () => {
    const { wrapper } = createWrapper();
    let resolveSecond!: (value: string) => void;
    const fn = vi.fn<({ queryKey }: { queryKey: readonly unknown[] }) => Promise<string>>()
      .mockResolvedValueOnce('first')
      .mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            resolveSecond = resolve;
          }),
      );

    const { result, rerender } = renderHook(
      ({ q }: { q: string }) =>
        useContentQuery({
          queryKey: ['content', 'placeholder', q],
          queryFn: fn,
          placeholderData: (prev) => prev,
        }),
      { wrapper, initialProps: { q: 'a' } },
    );

    await waitFor(() => expect(result.current.confirmed).toBe(true));
    expect(result.current.data).toBe('first');

    rerender({ q: 'b' });
    await waitFor(() => expect(result.current.isPlaceholderData).toBe(true));
    expect(result.current.confirmed).toBe(false);

    act(() => {
      resolveSecond('second');
    });
    await waitFor(() => expect(result.current.confirmed).toBe(true));
    expect(result.current.data).toBe('second');
  });

  it('does not track unused fields (reading only data avoids re-render on background refetch)', async () => {
    const { client, wrapper } = createWrapper();
    let resolveRefetch!: (value: string) => void;
    const fn = vi.fn<() => Promise<string>>()
      .mockResolvedValueOnce('same')
      .mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            resolveRefetch = resolve;
          }),
      );

    let renders = 0;
    function Reader() {
      renders += 1;
      const query = useContentQuery({ queryKey: ['content', 'tracked'], queryFn: fn });
      return <div>{query.data ?? 'loading'}</div>;
    }

    render(<Reader />, { wrapper });
    await waitFor(() => expect(fn).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(client.isFetching()).toBe(0));
    const settledRenders = renders;

    act(() => {
      void client.invalidateQueries({ queryKey: ['content', 'tracked'] });
    });
    await waitFor(() => expect(fn).toHaveBeenCalledTimes(2));
    // Because Reader never accessed isFetching/reread/confirmed, starting a background refetch does not re-render it.
    expect(renders).toBe(settledRenders);

    act(() => {
      resolveRefetch('same');
    });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(renders).toBe(settledRenders);
  });

  it('useContentInfiniteQuery distinguishes nextPageError from reread', async () => {
    const { client, wrapper } = createWrapper();
    const fn = vi.fn<({ pageParam }: { pageParam: number }) => Promise<{ items: string[]; next?: number }>>()
      .mockResolvedValueOnce({ items: ['a'], next: 2 })
      .mockRejectedValueOnce(apiErr(503, 'Next page failed'))
      .mockRejectedValueOnce(apiErr(503, 'Whole reread failed'));

    const { result } = renderHook(
      () =>
        useContentInfiniteQuery({
          queryKey: ['content', 'infinite'],
          initialPageParam: 1,
          getNextPageParam: (last) => last.next,
          queryFn: fn,
        }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.confirmed).toBe(true));

    await act(async () => {
      await result.current.fetchNextPage();
    });
    await waitFor(() => expect(result.current.isFetchNextPageError).toBe(true));
    expect(result.current.reread).toBeNull();
    expect(result.current.nextPageError).toBeInstanceOf(ApiError);

    await act(async () => {
      await client.invalidateQueries({ queryKey: ['content', 'infinite'] });
    });
    await waitFor(() => expect(result.current.reread).not.toBeNull());
    expect(result.current.nextPageError).toBeNull();
  });

  it('useContentInfiniteQuery does not report a failed previous-page fetch as a whole reread', async () => {
    const { wrapper } = createWrapper();
    const fn = vi.fn<({ pageParam }: { pageParam: number }) => Promise<{ items: string[]; prev?: number }>>()
      .mockResolvedValueOnce({ items: ['b'], prev: 1 })
      .mockRejectedValueOnce(apiErr(503, 'Previous page failed'));

    const { result } = renderHook(
      () =>
        useContentInfiniteQuery({
          queryKey: ['content', 'infinite-prev'],
          initialPageParam: 2,
          getNextPageParam: () => undefined,
          getPreviousPageParam: (first) => first.prev,
          queryFn: fn,
        }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.confirmed).toBe(true));

    await act(async () => {
      await result.current.fetchPreviousPage();
    });
    await waitFor(() => expect(result.current.isFetchPreviousPageError).toBe(true));
    expect(result.current.reread).toBeNull();
    expect(result.current.nextPageError).toBeNull();
  });

  it('useContentQueries attaches fields to each query result and supports combine', async () => {
    const { client, wrapper } = createWrapper();
    const fnA = vi.fn<() => Promise<string>>()
      .mockResolvedValueOnce('A')
      .mockRejectedValueOnce(apiErr(503, 'A down'));
    const fnB = vi.fn<() => Promise<string>>().mockResolvedValue('B');

    const { result } = renderHook(
      () =>
        useContentQueries({
          queries: [
            { queryKey: ['content', 'multi', 'a'], queryFn: fnA },
            { queryKey: ['content', 'multi', 'b'], queryFn: fnB },
          ],
        }),
      { wrapper },
    );

    await waitFor(() => expect(result.current[0].confirmed && result.current[1].confirmed).toBe(true));
    expect(result.current[0].reread).toBeNull();

    await act(async () => {
      await client.invalidateQueries({ queryKey: ['content', 'multi', 'a'] });
    });
    await waitFor(() => expect(result.current[0].reread).not.toBeNull());
    expect(result.current[1].reread).toBeNull();

    const { result: combined } = renderHook(
      () =>
        useContentQueries({
          queries: [
            { queryKey: ['content', 'multi', 'a'], queryFn: fnA },
            { queryKey: ['content', 'multi', 'b'], queryFn: fnB },
          ],
          combine: (results) => ({
            hasReread: results.some((r) => r.reread !== null),
            allConfirmed: results.every((r) => r.confirmed),
          }),
        }),
      { wrapper },
    );
    expect(combined.current.hasReread).toBe(true);
    expect(combined.current.allConfirmed).toBe(false);
  });

  it('useCheckQuery, useCheckInfiniteQuery, useCheckQueries preserve raw TanStack behavior without reread', async () => {
    const { client, wrapper } = createWrapper();
    const checkFn = vi.fn<() => Promise<boolean>>()
      .mockResolvedValueOnce(true)
      .mockRejectedValueOnce(apiErr(503, 'Check down'));

    const { result } = renderHook(
      () => useCheckQuery({ queryKey: ['check', 'perm'], queryFn: checkFn }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.confirmed).toBe(true));
    expect('reread' in result.current).toBe(false);

    await act(async () => {
      await client.invalidateQueries({ queryKey: ['check', 'perm'] });
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.confirmed).toBe(false);
    expect('reread' in result.current).toBe(false);

    const infFn = vi.fn<({ pageParam }: { pageParam: number }) => Promise<{ items: string[]; next?: number }>>()
      .mockResolvedValueOnce({ items: ['x'], next: 2 })
      .mockRejectedValueOnce(apiErr(503, 'Check next failed'));
    const { result: inf } = renderHook(
      () =>
        useCheckInfiniteQuery({
          queryKey: ['check', 'inf'],
          initialPageParam: 1,
          getNextPageParam: (last) => last.next,
          queryFn: infFn,
        }),
      { wrapper },
    );
    await waitFor(() => expect(inf.current.confirmed).toBe(true));
    await act(async () => {
      await inf.current.fetchNextPage();
    });
    await waitFor(() => expect(inf.current.isFetchNextPageError).toBe(true));
    expect(inf.current.nextPageError).toBeInstanceOf(ApiError);
    expect('reread' in inf.current).toBe(false);

    const { result: multi } = renderHook(
      () =>
        useCheckQueries({
          queries: [{ queryKey: ['check', 'multi'], queryFn: async () => 42 }],
        }),
      { wrapper },
    );
    await waitFor(() => expect(multi.current[0].confirmed).toBe(true));
    expect('reread' in multi.current[0]).toBe(false);
  });
});
