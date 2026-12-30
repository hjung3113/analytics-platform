import { ApiError } from '../../api/types';
import { focusManager, InfiniteQueryObserver, QueryObserver, type QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFeatureQueryClient, FOCUS_REFETCH_AFTER_MS, shouldRefetchOnFocus, shouldRetryQuery } from '../query-client';

describe('shouldRetryQuery', () => {
  it('does not retry permission-denied 403 responses', () => {
    expect(
      shouldRetryQuery(0, new ApiError(403, { code: 'permission.denied', message: 'denied' })),
    ).toBe(false);
  });

  it('retries a 500 response', () => {
    expect(
      shouldRetryQuery(0, new ApiError(500, { code: 'internal.unexpected', message: 'failed' })),
    ).toBe(true);
  });

  it('retries a 429 response once', () => {
    const rateLimited = new ApiError(429, { code: 'rate_limited.actor', message: 'slow down' });
    expect(shouldRetryQuery(0, rateLimited)).toBe(true);
    expect(shouldRetryQuery(1, rateLimited)).toBe(false);
  });
});

describe('createFeatureQueryClient', () => {
  const failure = (status: number) => new ApiError(status, { code: 'internal.unexpected', message: `HTTP ${status}` });

  it.each(['fetchQuery', 'single observer', 'shared disabled observer', 'infinite reread', 'infinite next page'] as const)(
    'keeps a refused answer withdrawn through an outage (%s)',
    async (shape) => {
      const client = createFeatureQueryClient();
      const key = ['refusal', shape];
      const read = vi.fn()
        .mockResolvedValueOnce({ items: ['private'], next: 1 })
        .mockRejectedValueOnce(failure(403))
        .mockRejectedValueOnce(failure(503));
      const options = { queryKey: key, queryFn: read, retry: false as const };
      const single = new QueryObserver(client, options);
      const infinite = new InfiniteQueryObserver(client, {
        ...options, initialPageParam: 0, getNextPageParam: (page: { next: number }) => page.next,
      });
      const disabled = new QueryObserver(client, { ...options, enabled: false });
      const stop = shape === 'shared disabled observer' ? disabled.subscribe(() => {}) : () => {};
      const refetch = shape === 'infinite reread' || shape === 'infinite next page'
        ? () => infinite.refetch()
        : shape === 'fetchQuery'
          ? () => client.fetchQuery(options).catch((error: unknown) => error)
          : () => single.refetch();
      try {
        await refetch();
        expect(client.getQueryData(key)).toBeDefined();
        if (shape === 'infinite next page') await infinite.fetchNextPage();
        else await refetch();
        expect(client.getQueryState(key)).toMatchObject({ error: { status: 403 }, data: undefined, fetchMeta: null });
        await refetch();
        expect(client.getQueryState(key)).toMatchObject({ error: { status: 503 }, data: undefined });
        expect(disabled.getCurrentResult().data).toBeUndefined();
      } finally {
        stop();
        client.clear();
      }
    },
  );

  it('ends a configured retry at the refusal', async () => {
    const client = createFeatureQueryClient();
    const key = ['refusal', 'retry'];
    const read = vi.fn().mockResolvedValueOnce('private').mockRejectedValueOnce(failure(403)).mockRejectedValueOnce(failure(503));
    const observer = new QueryObserver(client, { queryKey: key, queryFn: read, retry: 1, retryDelay: 0 });
    try {
      await observer.refetch();
      await observer.refetch();
      expect(client.getQueryState(key)).toMatchObject({ error: { status: 403 }, data: undefined });
      expect(read).toHaveBeenCalledTimes(2);
    } finally {
      client.clear();
    }
  });

  it.each([401, 422, 503])('keeps loaded pages after a %s on the next page', async (status) => {
    const client = createFeatureQueryClient();
    const key = ['refusal', 'kept-page'];
    const page = { items: ['visible'], next: 1 };
    const read = vi.fn().mockResolvedValueOnce(page).mockRejectedValueOnce(failure(status));
    const observer = new InfiniteQueryObserver(client, {
      queryKey: key, queryFn: read, retry: false, initialPageParam: 0,
      getNextPageParam: (answer: typeof page) => answer.next,
    });
    try {
      await observer.refetch();
      await observer.fetchNextPage();
      expect(client.getQueryState(key)).toMatchObject({
        data: { pages: [page], pageParams: [0] },
        error: { status },
      });
    } finally {
      client.clear();
    }
  });

  it('does not retire a new answer when a cancelled fetch later refuses', async () => {
    const client = createFeatureQueryClient();
    const key = ['refusal', 'cancelled'];
    let refuse!: (error: ApiError) => void;
    const original = client.fetchQuery({
      queryKey: key, retry: false,
      queryFn: () => new Promise<string>((_resolve, reject) => { refuse = reject; }),
    }).catch((error: unknown) => error);
    try {
      await client.cancelQueries({ queryKey: key });
      await client.fetchQuery({ queryKey: key, queryFn: async () => 'new answer' });
      refuse(failure(403));
      await original;
      await Promise.resolve();
      expect(client.getQueryData(key)).toBe('new answer');
    } finally {
      client.clear();
    }
  });

  it('waits seven seconds before retrying a 429 and attempts it only once more', async () => {
    vi.useFakeTimers();
    const client = createFeatureQueryClient();
    const error = new ApiError(429, {
      code: 'rate_limited.actor', message: 'slow down', detail: { retry_after_seconds: 7 },
    });
    const queryFn = vi.fn().mockRejectedValue(error);
    try {
      const result = client.fetchQuery({ queryKey: ['rate-limit'], queryFn }).catch((reason: unknown) => reason);
      await vi.advanceTimersByTimeAsync(6_999);
      expect(queryFn).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(await result).toBe(error);
      expect(queryFn).toHaveBeenCalledTimes(2);
    } finally {
      client.clear();
      vi.useRealTimers();
    }
  });

  it('applies the retry policy to every query by default', () => {
    expect(createFeatureQueryClient().getDefaultOptions().queries?.retry).toBe(shouldRetryQuery);
  });
});

describe('tab return: default unchanged, opt-in reads only data 30 seconds old (#2819)', () => {
  // Each case observes one query on a fresh client, then blurs and refocuses the tab the way the browser does.
  const clients: QueryClient[] = [];
  // QueryClientProvider mounts the client in the app; only a mounted client listens to focus.
  const mounted = () => { const client = createFeatureQueryClient(); client.mount(); clients.push(client); return client; };
  async function observe(optIn = true) {
    const client = mounted();
    const queryFn = vi.fn(async () => queryFn.mock.calls.length);
    const observer = new QueryObserver(client, { queryKey: ['focus'], queryFn, ...(optIn ? { refetchOnWindowFocus: shouldRefetchOnFocus } : {}) });
    const unsubscribe = observer.subscribe(() => {});
    await vi.waitFor(() => expect(observer.getCurrentResult().isSuccess).toBe(true));
    return { client, queryFn, observer, unsubscribe };
  }
  const refocus = async () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    await vi.advanceTimersByTimeAsync(0);
  };

  beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); });
  afterEach(() => {
    for (const client of clients.splice(0)) client.unmount();
    focusManager.setFocused(undefined);
    vi.useRealTimers();
  });

  it('keeps the default: a query that does not opt in reads again on every tab return', async () => {
    const { queryFn, unsubscribe } = await observe(false);
    await refocus();
    expect(queryFn).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it('keeps the default: data still fresh by its own staleTime is not read again on a tab return', async () => {
    const client = mounted();
    const queryFn = vi.fn(async () => 1);
    const stop = new QueryObserver(client, { queryKey: ['fresh'], queryFn, staleTime: 10_000 }).subscribe(() => {});
    await vi.waitFor(() => expect(queryFn).toHaveBeenCalledTimes(1));
    await refocus();
    expect(queryFn).toHaveBeenCalledTimes(1);
    stop();
  });

  it('does not read an opted-in query again within 30 seconds', async () => {
    const { queryFn, unsubscribe } = await observe();
    vi.advanceTimersByTime(FOCUS_REFETCH_AFTER_MS - 1_000);
    await refocus();
    expect(queryFn).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it('reads again after 30 seconds', async () => {
    const { queryFn, unsubscribe } = await observe();
    vi.advanceTimersByTime(FOCUS_REFETCH_AFTER_MS);
    await refocus();
    expect(queryFn).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it('reads an invalidated query again within 30 seconds', async () => {
    const { client, queryFn, unsubscribe } = await observe();
    await client.invalidateQueries({ queryKey: ['focus'], refetchType: 'none' });
    await refocus();
    expect(queryFn).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it('still reads again on a remount within 30 seconds', async () => {
    const { client, queryFn, unsubscribe } = await observe();
    unsubscribe();
    const again = new QueryObserver(client, { queryKey: ['focus'], queryFn, refetchOnWindowFocus: shouldRefetchOnFocus });
    const stop = again.subscribe(() => {});
    await vi.waitFor(() => expect(queryFn).toHaveBeenCalledTimes(2));
    stop();
  });

  it('reads again within 30 seconds when another observer of the key did not opt in', async () => {
    const { client, queryFn, unsubscribe } = await observe();
    const stop = new QueryObserver(client, { queryKey: ['focus'], queryFn }).subscribe(() => {});
    await vi.waitFor(() => expect(queryFn).toHaveBeenCalledTimes(2)); // its own mount read
    await refocus();
    expect(queryFn).toHaveBeenCalledTimes(3);
    stop();
    unsubscribe();
  });
});
