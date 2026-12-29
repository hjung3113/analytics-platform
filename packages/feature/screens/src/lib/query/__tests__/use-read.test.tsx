import {
  QueryClient,
  QueryClientProvider,
  useInfiniteQuery as useTanStackInfiniteQuery,
  useQueries as useTanStackQueries,
  useQuery as useTanStackQuery,
} from '@tanstack/react-query';
import { act, render, renderHook, waitFor } from '@testing-library/react';
import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { rereadFailure } from '../../../features/voc/components/detail/RereadFailedNotice';
import { ApiError } from '../../api/types';
import { UnauthenticatedError } from '../../api/unauthenticated';
import { withdrawOnRefusal } from '../refused-read';
import {
  contentView,
  useCheckInfiniteQuery,
  useCheckQueries,
  useCheckQuery,
  useContentInfiniteQuery,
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

describe('contentView and read hooks (#5016)', () => {
  it('re-exports check hooks directly from @tanstack/react-query with identical references', () => {
    expect(useCheckQuery).toBe(useTanStackQuery);
    expect(useCheckInfiniteQuery).toBe(useTanStackInfiniteQuery);
    expect(useCheckQueries).toBe(useTanStackQueries);
  });

  it('contentView keeps loaded content on 200 -> 503 while raw read stays in error, and recovers on retry', async () => {
    const { client, wrapper } = createWrapper();
    const fn = vi.fn<() => Promise<{ title: string }>>()
      .mockResolvedValueOnce({ title: 'Initial' })
      .mockRejectedValueOnce(apiErr(503, 'Service Unavailable'))
      .mockResolvedValueOnce({ title: 'Recovered' });

    const { result } = renderHook(
      () => {
        const raw = useCheckQuery({ queryKey: ['content', 'basic'], queryFn: fn });
        return { raw, shown: contentView(raw), notice: rereadFailure(raw) };
      },
      { wrapper },
    );

    await waitFor(() => expect(result.current.raw.isSuccess).toBe(true));
    expect(result.current.shown.data).toEqual({ title: 'Initial' });
    expect(result.current.shown.isError).toBe(false);
    expect(result.current.notice).toBeNull();

    await act(async () => {
      await client.invalidateQueries({ queryKey: ['content', 'basic'] });
    });
    await waitFor(() => expect(result.current.raw.isError).toBe(true));

    // Raw keeps real error semantics for decisions/gates/notices
    expect(result.current.raw.isError).toBe(true);
    expect(result.current.raw.isRefetchError).toBe(true);
    expect(result.current.raw.isSuccess).toBe(false);
    expect(result.current.raw.status).toBe('error');
    expect(result.current.raw.error).toBeInstanceOf(ApiError);

    // Content view keeps loaded data as success
    expect(result.current.shown.data).toEqual({ title: 'Initial' });
    expect(result.current.shown.isError).toBe(false);
    expect(result.current.shown.isRefetchError).toBe(false);
    expect(result.current.shown.isSuccess).toBe(true);
    expect(result.current.shown.status).toBe('success');
    expect(result.current.shown.error).toBeNull();
    expect(result.current.notice).not.toBeNull();

    // Spread copies projected fields
    const copied = { ...result.current.shown };
    expect(copied.data).toEqual({ title: 'Initial' });
    expect(copied.isError).toBe(false);
    expect(copied.isSuccess).toBe(true);
    expect(copied.status).toBe('success');
    expect(copied.error).toBeNull();

    // Retry via notice recovers
    act(() => {
      result.current.notice?.onRetry();
    });
    await waitFor(() => expect(result.current.raw.isSuccess).toBe(true));
    expect(result.current.shown.data).toEqual({ title: 'Recovered' });
    expect(result.current.notice).toBeNull();
  });

  it('keeps content on 401 and closes content on 409 refusal; with withdrawOnRefusal, 409 -> 503 stays closed', async () => {
    const { client, wrapper } = createWrapper();
    const fn = vi.fn<() => Promise<string>>()
      .mockResolvedValueOnce('ok')
      .mockRejectedValueOnce(new UnauthenticatedError())
      .mockRejectedValueOnce(apiErr(409, 'Conflict'))
      .mockRejectedValueOnce(apiErr(503, 'Outage after refusal'));

    const { result } = renderHook(
      () =>
        useContentQuery({
          queryKey: ['content', 'refusal-then-outage'],
          queryFn: fn,
          behavior: withdrawOnRefusal<string>(),
        }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toBe('ok');

    // 401 keeps content
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['content', 'refusal-then-outage'] });
    });
    await waitFor(() => expect(fn).toHaveBeenCalledTimes(2));
    expect(result.current.isError).toBe(false);
    expect(result.current.isSuccess).toBe(true);
    expect(result.current.data).toBe('ok');

    // 409 withdraws data and reports error
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['content', 'refusal-then-outage'] });
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
    expect(result.current.error).toBeInstanceOf(ApiError);

    // Subsequent 503 cannot resurrect withdrawn data
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['content', 'refusal-then-outage'] });
    });
    await waitFor(() => expect(fn).toHaveBeenCalledTimes(4));
    expect(result.current.isError).toBe(true);
    expect(result.current.data).toBeUndefined();
    expect((result.current.error as ApiError).status).toBe(503);
  });

  it('reports error on first-read 503 and returns raw error from refetch()', async () => {
    const { wrapper } = createWrapper();
    const fn = vi.fn<() => Promise<string>>().mockRejectedValue(apiErr(503, 'Down'));

    const { result } = renderHook(
      () => useContentQuery({ queryKey: ['content', 'first-fail'], queryFn: fn }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
    expect(result.current.status).toBe('error');
    expect(result.current.error).toBeInstanceOf(ApiError);

    const refetched = await result.current.refetch();
    expect(refetched.isError).toBe(true);
    expect(refetched.error).toBeInstanceOf(ApiError);
  });

  it('adds no extra render on a successful background refresh (lazy fields)', async () => {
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
      if (query.isError) return <div>error</div>;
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
    // Reading data + isError never subscribes to isFetching/fetchStatus, so a successful refresh adds 0 renders.
    expect(renders).toBe(settledRenders);

    act(() => {
      resolveRefetch('same');
    });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(renders).toBe(settledRenders);
  });

  it('useContentInfiniteQuery keeps pages on next-page and previous-page failures (even 422) and excludes both from rereadFailure', async () => {
    const { client, wrapper } = createWrapper();
    const fn = vi.fn<({ pageParam }: { pageParam: number }) => Promise<{ items: string[]; next?: number; prev?: number }>>()
      .mockResolvedValueOnce({ items: ['b'], next: 3, prev: 1 })
      .mockRejectedValueOnce(apiErr(422, 'Next page rejected'))
      .mockRejectedValueOnce(apiErr(503, 'Previous page failed'))
      .mockRejectedValueOnce(apiErr(503, 'Whole reread failed'));

    const { result } = renderHook(
      () => {
        const raw = useCheckInfiniteQuery({
          queryKey: ['content', 'infinite-both-dirs'],
          initialPageParam: 2,
          getNextPageParam: (last) => last.next,
          getPreviousPageParam: (first) => first.prev,
          queryFn: fn,
        });
        return { raw, shown: contentView(raw), notice: rereadFailure(raw) };
      },
      { wrapper },
    );

    await waitFor(() => expect(result.current.raw.isSuccess).toBe(true));

    // Next-page 422: contentView stays success, isFetchNextPageError stays raw, rereadFailure excludes it
    await act(async () => {
      await result.current.raw.fetchNextPage();
    });
    await waitFor(() => expect(result.current.raw.isFetchNextPageError).toBe(true));
    expect(result.current.raw.isRefetchError).toBe(false);
    expect(result.current.shown.isError).toBe(false);
    expect(result.current.shown.isSuccess).toBe(true);
    expect(result.current.shown.isFetchNextPageError).toBe(true);
    expect(result.current.notice).toBeNull();

    // Previous-page 503: contentView stays success, isFetchPreviousPageError stays raw, rereadFailure excludes it
    await act(async () => {
      await result.current.raw.fetchPreviousPage();
    });
    await waitFor(() => expect(result.current.raw.isFetchPreviousPageError).toBe(true));
    expect(result.current.raw.isRefetchError).toBe(false);
    expect(result.current.shown.isError).toBe(false);
    expect(result.current.shown.isSuccess).toBe(true);
    expect(result.current.shown.isFetchPreviousPageError).toBe(true);
    expect(result.current.notice).toBeNull();

    // Whole re-read 503: contentView stays success, rereadFailure reports it
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['content', 'infinite-both-dirs'] });
    });
    await waitFor(() => expect(result.current.raw.isRefetchError).toBe(true));
    expect(result.current.shown.isError).toBe(false);
    expect(result.current.shown.isSuccess).toBe(true);
    expect(result.current.notice).not.toBeNull();
  });

  it('useContentInfiniteQuery wraps useInfiniteQuery with contentView', async () => {
    const { client, wrapper } = createWrapper();
    const fn = vi.fn<({ pageParam }: { pageParam: number }) => Promise<{ items: string[]; next?: number }>>()
      .mockResolvedValueOnce({ items: ['a'], next: 2 })
      .mockRejectedValueOnce(apiErr(503, 'Refetch down'));

    const { result } = renderHook(
      () =>
        useContentInfiniteQuery({
          queryKey: ['content', 'infinite-hook'],
          initialPageParam: 1,
          getNextPageParam: (last) => last.next,
          queryFn: fn,
        }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['content', 'infinite-hook'] });
    });
    await waitFor(() => expect(fn).toHaveBeenCalledTimes(2));
    expect(result.current.isError).toBe(false);
    expect(result.current.isSuccess).toBe(true);
    expect(result.current.data?.pages).toEqual([{ items: ['a'], next: 2 }]);
  });
});
