// One VOC, or two, leave the lists: every state a list can be in, for every list kind, with real hooks and only the transport controlled.
import { type QueryClient, QueryClientProvider, notifyManager, useQuery } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createFeatureQueryClient } from '../../../../lib/query/query-client';
import { NAV_COUNTS_QUERY_KEY } from '../../../../lib/query/navCounts';
import {
  OPERATOR_VOC_LIST_FAMILIES,
  PUBLIC_VOC_PAGES_KEY,
  removeVocFromLists,
  stripVocFromCachedLists,
} from '../../../../lib/cross-system/vocListRemoval';
import { useTriagePages } from '../useTriagePages';
import { useVocListPages } from '../useVocListPages';

const MS = '10000000-0000-4000-8000-000000000001';
const id = (n: number) => `10000000-0000-4000-8000-00000000010${n}`;
const [A, B, C, D] = [id(1), id(2), id(3), id(4)] as const;

type Answer = { status: number; ids?: string[]; next?: string };
type Read = {
  cursor: string | null;
  signal: AbortSignal | null | undefined;
  /** `then`: what the answer leads to, the read's end unless it says the list asks again. */
  answer: (value: Answer, then?: 'asks again') => Promise<void>;
};

let client: QueryClient;
let reads: Read[];

const respond = ({ status, ids = [], next }: Answer) =>
  new Response(
    JSON.stringify(
      status === 200
        ? { items: ids.map((value) => ({ id: value, title: value })), page: next ? { has_more: true, cursor: next } : { has_more: false } }
        : { code: status === 403 ? 'permission.denied' : 'internal.unavailable', message: 'x' },
    ),
    { status, headers: { 'content-type': 'application/json' } },
  );

/** Inside `act`: until no list read runs, or read number `next` was asked, and what the cache announced up to then is delivered to the hooks. */
const settle = async (next?: number) => {
  await vi.waitFor(() => {
    if (next === undefined) expect(client.isFetching({ queryKey: ['vocs'] })).toBe(0);
    else expect(reads).toHaveLength(next);
  }, { interval: 1 });
  await new Promise<void>((done) => notifyManager.schedule(done));
};

beforeEach(() => {
  client = createFeatureQueryClient();
  client.setDefaultOptions({ queries: { retryDelay: 1 } });
  reads = [];
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    if (url.pathname !== '/vocs') return Promise.resolve(new Response('{"counts":{}}', { status: 200, headers: { 'content-type': 'application/json' } }));
    return new Promise<Response>((resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      reads.push({
        cursor: url.searchParams.get('cursor'),
        signal: init?.signal,
        answer: (value, then) => act(async () => { const asked = reads.length; resolve(respond(value)); await settle(then && asked + 1); }),
      });
    });
  }));
});
afterEach(() => { client.clear(); vi.unstubAllGlobals(); });

const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;

/** `ids`: what is drawn. `more`: asks for the next page, as the button does. */
function mountList(kind: 'inbox' | 'my' | 'triage') {
  if (kind === 'triage') {
    const view = renderHook(() => useTriagePages({ view: 'triage', managedSystemId: MS, tab: 'untriaged' }), { wrapper });
    return { ids: () => view.result.current.data?.items.map((item) => item.id), more: () => view.result.current.loadMore(), unmount: view.unmount };
  }
  const view = renderHook(() => useVocListPages({ view: kind, managedSystemId: MS, tab: 'untriaged' }), { wrapper });
  return {
    ids: () => view.result.current.data?.pages.flatMap((page) => page.items.map((item) => item.id)),
    more: () => { void view.result.current.fetchNextPage(); },
    unmount: view.unmount,
  };
}

const read = async (index: number): Promise<Read> => {
  await waitFor(() => expect(reads.length).toBeGreaterThan(index));
  return reads[index] as Read;
};
const remove = (...ids: string[]) => act(async () => { for (const value of ids) removeVocFromLists(client, value); });
const reread = (kind: string) => act(async () => { void client.refetchQueries({ queryKey: ['vocs', kind], type: 'active' }); });
const stale = (kind: string) => client.getQueryCache().findAll({ queryKey: ['vocs', kind] }).some((query) => query.state.isInvalidated);

describe.each(['inbox', 'my', 'triage'] as const)('a VOC leaves the %s list', (kind) => {
  const open = async (next?: string) => {
    const list = mountList(kind);
    await (await read(0)).answer({ status: 200, ids: [A, B, C], ...(next ? { next } : {}) });
    expect(list.ids()).toEqual([A, B, C]);
    return list;
  };

  it('while idle: the row goes, nothing is asked, the list is stale', async () => {
    const list = await open();
    await remove(A);
    expect(list.ids()).toEqual([B, C]);
    expect(reads).toHaveLength(1);
    expect(stale(kind)).toBe(true);
  });

  it('while a read runs: that read goes on, and its answer does not bring back either of two rows', async () => {
    const list = await open();
    await reread(kind);
    const running = await read(1);
    await remove(A);
    await remove(B);
    expect(running.signal?.aborted).toBe(false);
    await running.answer({ status: 200, ids: [A, B, C] });
    expect(list.ids()).toEqual([C]);
    expect(reads).toHaveLength(2);
    expect(stale(kind)).toBe(true);
    // The next ordinary read fails, and so does its one retry: the rows stay out and the other stays drawn.
    await reread(kind);
    await (await read(2)).answer({ status: 503 }, 'asks again');
    await (await read(3)).answer({ status: 503 });
    expect(reads).toHaveLength(4);
    expect(list.ids()).toEqual([C]);
  });

  it('while a first read runs: it arrives without the row', async () => {
    const list = mountList(kind);
    const first = await read(0);
    await remove(A);
    await first.answer({ status: 200, ids: [A, B] });
    expect(list.ids()).toEqual([B]);
    expect(reads).toHaveLength(1);
  });

  it('while a later page runs: the page arrives and stays', async () => {
    const list = await open('c1');
    act(() => list.more());
    await (await read(1)).answer({ status: 200, ids: [D], next: 'c2' });
    act(() => list.more());
    const third = await read(2);
    expect(third.cursor).toBe('c2');
    await remove(A);
    expect(third.signal?.aborted).toBe(false);
    await third.answer({ status: 200, ids: [id(5)] });
    expect(list.ids()).toEqual([B, C, D, id(5)]);
    expect(reads).toHaveLength(3);
  });

  it('while a read is cancelled by leaving: coming back does not draw the row', async () => {
    const list = await open();
    await reread(kind);
    await read(1);
    await remove(A);
    await act(async () => { list.unmount(); await settle(); });
    const again = mountList(kind);
    expect(again.ids() ?? []).not.toContain(A);
    await (await read(2)).answer({ status: 200, ids: [B, C] });
    expect(again.ids()).toEqual([B, C]);
  });

  it('a read that began after the removal decides', async () => {
    const list = await open();
    await remove(A);
    await reread(kind);
    await (await read(1)).answer({ status: 200, ids: [A, B, C] });
    expect(list.ids()).toEqual([A, B, C]);
    expect(stale(kind)).toBe(false);
  });

  it('a newer read replaces the running one: the newer answer decides', async () => {
    const list = await open();
    await reread(kind);
    const older = await read(1);
    await remove(A);
    await reread(kind);
    const newer = await read(2);
    expect(older.signal?.aborted).toBe(true);
    await newer.answer({ status: 200, ids: [A, C] });
    expect(list.ids()).toEqual([A, C]);
  });

  it('while hidden: the row is gone at the next mount, which asks', async () => {
    const list = await open();
    list.unmount();
    await remove(A);
    const again = mountList(kind);
    expect(again.ids()).toEqual([B, C]);
    await waitFor(() => expect(reads).toHaveLength(2));
  });
});

describe('the menu counts after a VOC is refused', () => {
  /** A badge on screen. `asked`: how often the counts were read. */
  const mountBadge = async () => {
    let served = 2;
    const read = vi.fn(async () => ({ triage: served }));
    const badge = renderHook(() => useQuery({ queryKey: [...NAV_COUNTS_QUERY_KEY, MS], queryFn: read }), { wrapper });
    await waitFor(() => expect(badge.result.current.data).toEqual({ triage: 2 }));
    served = 1;
    return { shown: () => badge.result.current.data?.triage, asked: () => read.mock.calls.length };
  };

  it.each([
    ['every family', undefined],
    ['the operator families', OPERATOR_VOC_LIST_FAMILIES],
  ])('%s, with the VOC in no loaded list: the counts are read once more, the lists are not', async (_name, families) => {
    const badge = await mountBadge();
    const list = mountList('inbox');
    await (await read(0)).answer({ status: 200, ids: [B, C] });
    await act(async () => { removeVocFromLists(client, A, families); });
    await waitFor(() => expect(badge.shown()).toBe(1));
    expect(badge.asked()).toBe(2);
    expect(reads).toHaveLength(1);
    expect(list.ids()).toEqual([B, C]);
  });

  it('with no list opened yet: the counts are read once more', async () => {
    const badge = await mountBadge();
    await remove(A);
    await waitFor(() => expect(badge.shown()).toBe(1));
    expect(badge.asked()).toBe(2);
  });

  it('the public family alone: the counts are not read', async () => {
    const badge = await mountBadge();
    client.setQueryData(PUBLIC_VOC_PAGES_KEY, { pages: [{ items: [{ id: A }, { id: B }] }], pageParams: [undefined] });
    await act(async () => {
      removeVocFromLists(client, A, [PUBLIC_VOC_PAGES_KEY]);
      stripVocFromCachedLists(client, B, [PUBLIC_VOC_PAGES_KEY]);
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(client.getQueryData(PUBLIC_VOC_PAGES_KEY)).toMatchObject({ pages: [{ items: [] }] });
    expect(client.getQueryState([...NAV_COUNTS_QUERY_KEY, MS])?.isInvalidated).toBe(false);
    expect(badge.asked()).toBe(1);
    expect(badge.shown()).toBe(2);
  });
});
