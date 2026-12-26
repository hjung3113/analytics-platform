import { QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { PropsWithChildren } from 'react';
import { expect, it } from 'vitest';

import { NAV_COUNTS_QUERY_KEY, invalidateNavCounts } from '../navCounts';
import { createFeatureQueryClient } from '../query-client';

type Read = { signal: AbortSignal; answer: (count: number) => Promise<void> };

/** A badge on screen whose reads wait until the test answers them. */
function mountBadge() {
  const client = createFeatureQueryClient();
  const reads: Read[] = [];
  const drawn: Array<number | undefined> = [];
  /** Every value the cache has held, noted as it is written and so without waiting for a draw. */
  const held: unknown[] = [];
  client.getQueryCache().subscribe(({ query }) => held.push(query.state.data));
  const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const view = renderHook(() => {
    const { data } = useQuery({
      queryKey: [...NAV_COUNTS_QUERY_KEY, 'managed-system-1'],
      queryFn: ({ signal }) => new Promise<number>((resolve) => {
        reads.push({ signal, answer: (count) => act(async () => { resolve(count); }) });
      }),
      retry: false,
    });
    drawn.push(data);
    return data;
  }, { wrapper });
  const change = () => act(async () => { invalidateNavCounts(client); });
  return { reads, drawn, held, shown: () => view.result.current, change };
}

it('a change during the first read: the counts are read again, and the older answer is never shown', async () => {
  const badge = mountBadge();
  await waitFor(() => expect(badge.reads).toHaveLength(1));
  await badge.change();
  expect(badge.reads).toHaveLength(2);
  expect(badge.reads[0]?.signal.aborted).toBe(true);
  await badge.reads[0]?.answer(2);
  await badge.reads[1]?.answer(1);
  await waitFor(() => expect(badge.shown()).toBe(1));
  expect(badge.held).not.toContain(2);
  expect(badge.drawn).not.toContain(2);
  expect(badge.reads).toHaveLength(2);
});

it('a change after the first read: read once more, and the known counts stay until the answer', async () => {
  const badge = mountBadge();
  await waitFor(() => expect(badge.reads).toHaveLength(1));
  await badge.reads[0]?.answer(2);
  await waitFor(() => expect(badge.shown()).toBe(2));
  await badge.change();
  expect(badge.reads).toHaveLength(2);
  expect(badge.shown()).toBe(2);
  await badge.reads[1]?.answer(1);
  await waitFor(() => expect(badge.shown()).toBe(1));
  expect(badge.reads).toHaveLength(2);
});
