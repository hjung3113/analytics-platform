import fc from 'fast-check';
import { InfiniteQueryObserver, onlineManager, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { ApiError } from '../../api/types';
import { useScopedEmptyListPermission } from '../../cross-system/useListDenial';
import { createFeatureQueryClient } from '../query-client';

/*
 * The one rule (#5016): when the reader is newly refused, the cache starts again. What it holds after that was asked for after that.
 *
 * Reads 0 and 1 answer one value, read 2 answers pages, read 3 is an open record, read 4 is a permission scope, and read 5 is the permission
 * check that explains an empty list. An open record may stay in place for as long as it is open, because a form lives in it, and so may a scope.
 * A refused scope is no refusal of content.
 * The oracle knows no query fields: it notes when each answer was asked for and when it came.
 */
const READS = [0, 1, 2, 3, 4] as const;
type Read = typeof READS[number];
const KEYS = [['one'], ['another family'], ['pages'], ['record'], ['permission-scope', 'voc.read']];
const RECORD = 3;
const SCOPE = 4;
const CHECK = 5;
const SYSTEM = '11111111-1111-4111-8111-111111111111';

/** `read` says nothing for the last three. */
type Event = { do: 'mount' | 'leave' | 'start' | 'answer' | 'fail' | 'refuse' | 'next page' | 'offline' | 'online'; read: number };
type Given = { asked: number; came: number };
type Request = { read: number; asked: number; settle: (outcome: 'answer' | 'fail' | 'refuse') => void };

const event: fc.Arbitrary<Event> = fc.oneof(
  { weight: 3, arbitrary: fc.record({ do: fc.constantFrom('mount', 'leave', 'start'), read: fc.nat(CHECK) }) },
  { weight: 5, arbitrary: fc.record({ do: fc.constantFrom('answer', 'answer', 'fail', 'refuse'), read: fc.nat(CHECK) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constantFrom('next page', 'offline', 'online'), read: fc.constant(0) }) },
);

const refusal = () => new ApiError(403, { code: 'permission.scope_required', message: 'refused' });
const outage = () => new ApiError(503, { code: 'internal.unexpected', message: 'outage' });

afterEach(() => { vi.unstubAllGlobals(); onlineManager.setOnline(true); });

async function play(events: readonly Event[]) {
  const client = createFeatureQueryClient();
  let now = 0;
  const waiting: Request[] = [];
  const refusals: Given[] = [];
  /** What each read last settled as: the same refusal again is no news. */
  const last = new Map<number, string>();

  function ask<T>(read: number, signal: AbortSignal | null | undefined, give: (given: Given) => T, refuse: (reject: (error: unknown) => void, resolve: (value: T) => void) => void) {
    const asked = ++now;
    return new Promise<T>((resolve, reject) => {
      const request: Request = {
        read, asked,
        settle(outcome) {
          const came = ++now;
          if (outcome === 'refuse' && read !== SCOPE && last.get(read) !== 'refuse') refusals.push({ asked, came });
          last.set(read, outcome);
          if (outcome === 'answer') resolve(give({ asked, came }));
          else if (outcome === 'fail') reject(outage());
          else refuse(reject, resolve);
        },
      };
      waiting.push(request);
      signal?.addEventListener('abort', () => {
        const index = waiting.indexOf(request);
        if (index !== -1) waiting.splice(index, 1);
        reject(new DOMException('aborted', 'AbortError'));
      }, { once: true });
    });
  }

  const readFn = (read: number) => ({ signal }: { signal: AbortSignal }) =>
    ask<Given>(read, signal, (given) => given, (reject) => reject(refusal()));
  const check = (allow: boolean) => new Response(JSON.stringify({
    state: allow ? 'approved' : 'denied', decision: { allow, reason: allow ? 'role' : 'no_grant' }, capability: 'finding.read',
  }), { status: 200, headers: { 'content-type': 'application/json' } });
  vi.stubGlobal('fetch', (_url: string, init?: RequestInit) =>
    ask<Response>(CHECK, init?.signal, () => check(true), (_reject, resolve) => resolve(check(false))));

  const observers = [
    new QueryObserver<unknown>(client, { queryKey: ['one'], queryFn: readFn(0), retry: false }),
    new QueryObserver<unknown>(client, { queryKey: ['another family'], queryFn: readFn(1), retry: false }),
    new InfiniteQueryObserver<unknown>(client, {
      queryKey: ['pages'], queryFn: readFn(2), retry: false, initialPageParam: 0, getNextPageParam: (_last, all) => all.length,
    }),
    new QueryObserver<unknown>(client, {
      queryKey: ['record'], retry: false,
      queryFn: ({ signal }) => ask<unknown>(RECORD, signal, (given) => ({ id: 'record', ...given }), (reject) => reject(refusal())),
    }),
    new QueryObserver<unknown>(client, { queryKey: ['permission-scope', 'voc.read'], queryFn: readFn(SCOPE), retry: false }),
  ] as const;
  const stops = new Map<number, () => void>();
  const gate = renderHook(({ empty }) => useScopedEmptyListPermission({ capability: 'finding.read', managedSystemId: SYSTEM, emptyLists: [empty && ['empty list']] }), {
    initialProps: { empty: false },
    wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  const settle = () => act(async () => { for (let step = 0; step < 6; step++) await new Promise((done) => setTimeout(done, 0)); });
  const answers = (read: number): Given[] => {
    const data = client.getQueryData(KEYS[read] ?? []);
    if (data === undefined) return [];
    return read === 2 ? (data as { pages: Given[] }).pages : [data as Given];
  };
  const look = () => {
    // The cache, not only the screen: what is kept there is shown at the next mount.
    for (const read of READS) for (const given of answers(read)) {
      for (const refused of refusals) {
        const stays = (read === RECORD || read === SCOPE) && stops.has(read) && given.came < refused.came;
        expect(stays || given.asked > refused.came, `read ${read} holds an answer asked for before a refusal`).toBe(true);
      }
    }
  };

  try {
    for (const step of events) {
      await act(async () => {
        if (step.do === 'offline' || step.do === 'online') onlineManager.setOnline(step.do === 'online');
        else if (step.do === 'next page') {
          if (stops.has(2) && observers[2].getCurrentResult().hasNextPage) void observers[2].fetchNextPage();
        }
        else if (step.read === CHECK && (step.do === 'mount' || step.do === 'leave')) gate.rerender({ empty: step.do === 'mount' });
        else if (step.do === 'mount') { if (!stops.has(step.read)) stops.set(step.read, observers[step.read as Read].subscribe(() => {})); }
        else if (step.do === 'leave') { stops.get(step.read)?.(); stops.delete(step.read); }
        else if (step.do === 'start') {
          if (step.read === CHECK) void client.invalidateQueries({ queryKey: ['permission-check'] });
          else if (stops.has(step.read)) void observers[step.read as Read].refetch();
        } else {
          const index = waiting.findIndex(({ read }) => read === step.read);
          if (index !== -1) waiting.splice(index, 1)[0]?.settle(step.do);
        }
      });
      await settle();
      look();
    }
    // Everything mounted ends as answered, refused or failed.
    onlineManager.setOnline(true);
    await settle();
    for (let round = 0; round < 12 && waiting.length > 0; round++) {
      await act(async () => { for (const request of waiting.splice(0)) request.settle('answer'); });
      await settle();
    }
    expect(waiting.length, 'reads keep starting').toBe(0);
    for (const read of stops.keys()) {
      const { status, fetchStatus } = observers[read as Read].getCurrentResult();
      expect([status === 'pending', fetchStatus], `mounted read ${read}`).toEqual([false, 'idle']);
    }
    look();
  } finally {
    for (const stop of stops.values()) stop();
    gate.unmount();
    client.clear();
  }
}

it('never shows an answer from before a refusal, in any order of reads', async () => {
  await fc.assert(fc.asyncProperty(fc.array(event, { maxLength: 24 }), play), { numRuns: 250 });
}, 120_000);

it.each<[string, Event[]]>([
  ['a cached answer of another family', [
    { do: 'mount', read: 0 }, { do: 'answer', read: 0 }, { do: 'leave', read: 0 }, { do: 'mount', read: 1 }, { do: 'refuse', read: 1 },
  ]],
  ['a late answer of a read under way', [
    { do: 'mount', read: 0 }, { do: 'mount', read: 1 }, { do: 'refuse', read: 1 }, { do: 'answer', read: 0 },
  ]],
  ['an answer whose second page came while the refused read was under way', [
    { do: 'mount', read: 2 }, { do: 'answer', read: 2 }, { do: 'next page', read: 0 }, { do: 'answer', read: 2 },
    { do: 'start', read: 2 }, { do: 'answer', read: 2 }, { do: 'mount', read: 1 }, { do: 'answer', read: 2 }, { do: 'refuse', read: 1 },
  ]],
  ['what is left of pages when the refusal comes between two of them', [
    { do: 'mount', read: 2 }, { do: 'answer', read: 2 }, { do: 'next page', read: 0 }, { do: 'answer', read: 2 },
    { do: 'start', read: 2 }, { do: 'answer', read: 2 }, { do: 'mount', read: 1 }, { do: 'refuse', read: 1 }, { do: 'answer', read: 2 },
  ]],
  ['the late first answer of a permission scope', [
    { do: 'mount', read: SCOPE }, { do: 'mount', read: 1 }, { do: 'refuse', read: 1 }, { do: 'answer', read: SCOPE },
  ]],
  ['a cached answer behind a scoped decision', [
    { do: 'mount', read: 0 }, { do: 'answer', read: 0 }, { do: 'leave', read: 0 }, { do: 'mount', read: CHECK }, { do: 'refuse', read: CHECK },
  ]],
])('withdraws %s', async (_name, events) => { await play(events); });

it('asks nothing again when a refusal repeats, and asks what is mounted once when it is new', async () => {
  const client = createFeatureQueryClient();
  let asked = 0;
  const stop = new QueryObserver(client, { queryKey: ['mounted'], queryFn: () => ++asked }).subscribe(() => {});
  const refuse = async (reason: string) => {
    await client.fetchQuery({
      queryKey: ['refused'], queryFn: () => Promise.reject(new ApiError(403, { code: 'permission.denied', message: 'no', detail: { reason } })),
    }).catch(() => undefined);
    await new Promise((done) => setTimeout(done, 0));
  };
  await new Promise((done) => setTimeout(done, 0));
  await refuse('no_grant');
  expect(asked).toBe(2);
  await refuse('no_grant');
  expect(asked).toBe(2);
  stop();
  client.clear();
});

it.each([
  ['the reporter only', { reason: 'not_reporter' }, '/vocs'],
  ['no reason, for one record', undefined, `/findings/${SYSTEM}`],
])('keeps the lists when the refusal is about one record: %s', async (_name, detail, path) => {
  const client = createFeatureQueryClient();
  await client.fetchQuery({ queryKey: ['list'], queryFn: () => 'kept' });
  const error = Object.assign(new ApiError(403, { code: 'permission.denied', message: 'no', ...(detail && { detail }) }), { path });
  await client.fetchQuery({ queryKey: ['record'], queryFn: () => Promise.reject(error) }).catch(() => undefined);
  expect(client.getQueryData(['list'])).toBe('kept');
  client.clear();
});

const noGrant = () => new ApiError(403, { code: 'permission.denied', message: 'no', detail: { reason: 'no_grant' } });
const turn = () => act(async () => { for (let step = 0; step < 6; step++) await new Promise((done) => setTimeout(done, 0)); });

it('comes to rest when two lists are refused together', async () => {
  const client = createFeatureQueryClient();
  const asked = { first: 0, second: 0, other: 0 };
  let allowed = true;
  const list = (name: keyof typeof asked, refusable: boolean) => new QueryObserver(client, {
    queryKey: [name], retry: false,
    queryFn: async () => { asked[name]++; if (refusable && !allowed) throw noGrant(); return { items: [name] }; },
  });
  const lists = [list('first', true), list('second', true), list('other', false)];
  const stops = lists.map((each) => each.subscribe(() => {}));
  await turn();
  allowed = false;
  void lists[0]?.refetch();
  void lists[1]?.refetch();
  await turn();
  const rest = { ...asked };
  expect(rest.first).toBeLessThanOrEqual(3);
  expect(rest.second).toBeLessThanOrEqual(3);
  await turn();
  expect(asked).toEqual(rest);
  expect(lists.map((each) => each.getCurrentResult().status)).toEqual(['error', 'error', 'success']);
  for (const stop of stops) stop();
  client.clear();
});

it.each([
  ['left while it is asked again', false],
  ['cancelled and then left', true],
])('does not bring back a record that was %s, when it is opened again during an outage', async (_name, cancel) => {
  const client = createFeatureQueryClient();
  let answer: 'record' | 'nothing yet' | 'outage' = 'record';
  const options = {
    queryKey: ['record'], retry: false,
    queryFn: ({ signal }: { signal: AbortSignal }) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => { reject(new DOMException('aborted', 'AbortError')); });
      if (answer === 'record') resolve({ id: 'record' });
      if (answer === 'outage') reject(outage());
    }),
  };
  const open = new QueryObserver(client, options);
  const leave = open.subscribe(() => {});
  await turn();
  answer = 'nothing yet';
  await client.fetchQuery({ queryKey: ['refused'], queryFn: () => Promise.reject(noGrant()) }).catch(() => undefined);
  await turn();
  expect(open.getCurrentResult().data).toEqual({ id: 'record' });
  if (cancel) await client.cancelQueries({ queryKey: ['record'] });
  leave();
  await turn();
  answer = 'outage';
  const again = new QueryObserver(client, options);
  const stop = again.subscribe(() => {});
  await turn();
  expect(again.getCurrentResult()).toMatchObject({ data: undefined, status: 'error' });
  stop();
  client.clear();
});

it('keeps an open record with the notice when its own read fails after a refusal, and takes it when that read is refused', async () => {
  const client = createFeatureQueryClient();
  let fails: (() => Error) | undefined;
  const record = new QueryObserver(client, {
    queryKey: ['record'], retry: false, queryFn: async () => { if (fails) throw fails(); return { id: 'record' }; },
  });
  const stop = record.subscribe(() => {});
  await turn();
  fails = outage;
  await client.fetchQuery({ queryKey: ['refused'], queryFn: () => Promise.reject(noGrant()) }).catch(() => undefined);
  await turn();
  expect(record.getCurrentResult()).toMatchObject({ data: { id: 'record' }, isRefetchError: true });
  fails = noGrant;
  await record.refetch();
  expect(record.getCurrentResult().data).toBeUndefined();
  stop();
  client.clear();
});

it.each([
  ['a check', ['permission-check', 'voc.triage', SYSTEM], { decision: { allow: true } }, { decision: { allow: false } }],
  ['a scope', ['permission-scope', 'voc.triage'], { scope: { kind: 'scoped', managed_system_ids: ['a', 'b'] } }, { scope: { kind: 'scoped', managed_system_ids: ['b'] } }],
  ['a refused scope', ['permission-scope', 'voc.triage'], { scope: { kind: 'all' } }, undefined],
])('%s that takes a right away does not start the cache again: it is no content', async (_name, queryKey, before, after) => {
  const client = createFeatureQueryClient();
  const ask = (answer: unknown) => client.fetchQuery({ queryKey, queryFn: async () => { if (answer === undefined) throw noGrant(); return answer; } });
  await ask(before);
  client.setQueryData(['queue'], 'kept');
  await ask(after).catch(() => undefined);
  await turn();
  expect(client.getQueryData(queryKey)).toEqual(after);
  expect(client.getQueryData(['queue'])).toBe('kept');
  client.clear();
});

it('ends a first permission read under way at a refusal, asks a failed one again, and drops an unconfirmed one with its last reader', async () => {
  const client = createFeatureQueryClient();
  let serve = (): unknown => 'before the refusal';
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  const scope = (name: string, queryFn: () => unknown) => {
    const observer = new QueryObserver(client, { queryKey: ['permission-scope', name], retry: false, queryFn });
    return { observer, stop: observer.subscribe(() => {}) };
  };
  const late = scope('late', async () => { const answer = serve(); if (answer === 'before the refusal') await held; return answer; });
  let down = true;
  const failed = scope('failed', async () => { if (down) throw outage(); return 'after the refusal'; });
  let allowed = true;
  const known = scope('known', async () => { if (!allowed) throw outage(); return 'known'; });
  await turn();
  serve = () => 'after the refusal';
  down = false;
  allowed = false;
  await client.fetchQuery({ queryKey: ['refused'], queryFn: () => Promise.reject(noGrant()) }).catch(() => undefined);
  release();
  await turn();
  expect(late.observer.getCurrentResult().data).toBe('after the refusal');
  expect(failed.observer.getCurrentResult().data).toBe('after the refusal');
  expect(known.observer.getCurrentResult().data).toBe('known');
  for (const { stop } of [late, failed, known]) stop();
  expect(client.getQueryData(['permission-scope', 'known'])).toBeUndefined();
  expect(client.getQueryData(['permission-scope', 'late'])).toBe('after the refusal');
  client.clear();
});

it('leaves alone only the empty list a decision is about: another empty list is asked again, and both come to rest', async () => {
  const client = createFeatureQueryClient();
  const asked = { explained: 0, other: 0, check: 0 };
  vi.stubGlobal('fetch', async () => {
    asked.check++;
    return new Response(JSON.stringify({ state: 'denied', decision: { allow: false, reason: 'no_grant' } }), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  const empty = (name: 'explained' | 'other') => new QueryObserver(client, { queryKey: [name], queryFn: () => { asked[name]++; return { items: [], total: 19 }; } });
  const stops = [empty('explained').subscribe(() => {}), empty('other').subscribe(() => {})];
  await turn();
  const gate = renderHook(() => useScopedEmptyListPermission({ capability: 'finding.read', managedSystemId: SYSTEM, emptyLists: [false, ['explained']] }), {
    wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  await turn();
  expect(gate.result.current.state).toBe('blocked');
  expect(asked).toEqual({ explained: 1, other: 2, check: 1 });
  await turn();
  expect(asked).toEqual({ explained: 1, other: 2, check: 1 });
  gate.unmount();
  for (const stop of stops) stop();
  client.clear();
});

it('ends a read under way of the empty list a decision is about, so its rows from before the refusal never come', async () => {
  const client = createFeatureQueryClient();
  let release = () => {};
  let asked = 0;
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ state: 'denied', decision: { allow: false, reason: 'no_grant' } }), { status: 200, headers: { 'content-type': 'application/json' } }));
  const list = new QueryObserver<{ items: string[] }>(client, {
    queryKey: ['explained'],
    queryFn: () => {
      asked++;
      // The second read carries a row from before the refusal and is late; every other one is empty.
      return asked === 2 ? new Promise((resolve) => { release = () => resolve({ items: ['before the refusal'] }); }) : { items: [] };
    },
  });
  const stop = list.subscribe(() => {});
  await turn();
  void list.refetch();
  await turn();
  const gate = renderHook(() => useScopedEmptyListPermission({ capability: 'finding.read', managedSystemId: SYSTEM, emptyLists: [false, ['explained']] }), {
    wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  await turn();
  release();
  await turn();
  expect(list.getCurrentResult().data).toEqual({ items: [] });
  expect(list.getCurrentResult().fetchStatus).toBe('idle');
  expect(asked).toBe(3);
  expect(gate.result.current.state).toBe('blocked');
  gate.unmount();
  stop();
  client.clear();
});

it('keeps an open form whose answer has no id of its own in place, also when its next read fails', async () => {
  const client = createFeatureQueryClient();
  let down = false;
  const form = new QueryObserver(client, {
    queryKey: ['form'], meta: { openRecord: true }, retry: false,
    queryFn: () => (down ? Promise.reject(new Error('down')) : Promise.resolve({ survey: { id: 'survey' }, questions: [] })),
  });
  const stop = form.subscribe(() => {});
  await turn();
  down = true;
  await client.fetchQuery({ queryKey: ['refused'], queryFn: () => Promise.reject(noGrant()) }).catch(() => undefined);
  await turn();
  expect(form.getCurrentResult().isError).toBe(true);
  expect(form.getCurrentResult().data).toEqual({ survey: { id: 'survey' }, questions: [] });
  stop();
  expect(client.getQueryData(['form'])).toBeUndefined();
  client.clear();
});
