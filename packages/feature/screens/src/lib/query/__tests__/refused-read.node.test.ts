import { type Query, QueryClient, type UseQueryOptions } from '@tanstack/react-query';
import { describe, expect, test, vi } from 'vitest';
import { ApiError } from '../../api/types';
import { withdrawAnswers, withdrawOnRefusal } from '../refused-read';

interface Item { id: string }

// The assertion is the type check: `@ts-expect-error` fails it when the omitted type compiles again.
test('withdrawOnRefusal takes the answer type written out, never inferred', () => {
  const written: Pick<UseQueryOptions<Item>, 'behavior'> = { behavior: withdrawOnRefusal<Item>(() => []) };
  // @ts-expect-error the type argument is missing
  const omitted: Pick<UseQueryOptions<Item>, 'behavior'> = { behavior: withdrawOnRefusal(() => []) };
  expect([typeof written.behavior?.onFetch, typeof omitted.behavior?.onFetch]).toEqual(['function', 'function']);
});

describe('R0: aborted read refusal has no effect and preserves unmount behaviour', () => {
  test('withdrawAnswers does not drop answers or invoke refused when signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const setState = vi.fn();
    const refused = vi.fn(() => [{ state: { status: 'success' as const }, setState } as unknown as Query]);

    await expect(
      withdrawAnswers(
        async () => {
          throw new ApiError(403, { code: 'permission.denied', message: 'denied' });
        },
        refused,
        controller.signal,
      ),
    ).rejects.toBeInstanceOf(ApiError);

    expect(refused).not.toHaveBeenCalled();
    expect(setState).not.toHaveBeenCalled();
  });

  test('withdrawOnRefusal skips dropping and alsoRefused when a cancelled read rejects late with 403', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const key = ['r0-test', '1'] as const;
    client.setQueryData<Item>(key, { id: 'initial' });

    let rejectOld!: (err: unknown) => void;
    let calls = 0;
    const alsoRefused = vi.fn(() => []);

    const options = {
      queryKey: key,
      queryFn: () => {
        calls += 1;
        if (calls === 1) {
          return new Promise<Item>((_resolve, reject) => {
            rejectOld = reject;
          });
        }
        return Promise.resolve({ id: 'newer' });
      },
      behavior: withdrawOnRefusal<Item>(alsoRefused),
    };

    const first = client.fetchQuery(options).catch(() => undefined);
    await Promise.resolve();
    await client.cancelQueries({ queryKey: key, exact: true });
    await client.fetchQuery(options);
    expect(client.getQueryData(key)).toEqual({ id: 'newer' });

    rejectOld(new ApiError(403, { code: 'permission.denied', message: 'late refusal' }));
    await first;
    await Promise.resolve();

    expect(alsoRefused).not.toHaveBeenCalled();
    expect(client.getQueryData(key)).toEqual({ id: 'newer' });
    client.clear();
  });

  test('withdrawOnRefusal does not consume TanStack signal when queryFn does not read it', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const key = ['r0-unmount', '1'] as const;
    let resolveRead!: (value: Item) => void;
    const readPromise = new Promise<Item>((resolve) => {
      resolveRead = resolve;
    });

    const query = client.getQueryCache().build(client, {
      queryKey: key,
      queryFn: () => readPromise,
      behavior: withdrawOnRefusal<Item>(() => []),
    });

    // Simulate an observer mounting and unmounting while the fetch is in flight.
    // Because queryFn did not read `signal`, TanStack Query must NOT cancel/revert the fetch on unmount.
    const observer = { options: query.options, onQueryUpdate: vi.fn() } as unknown as Parameters<typeof query.addObserver>[0];
    query.addObserver(observer);
    const fetching = query.fetch();
    query.removeObserver(observer);

    resolveRead({ id: 'cached-after-unmount' });
    await fetching;

    expect(query.state.data).toEqual({ id: 'cached-after-unmount' });
    client.clear();
  });
});
