import { InfiniteQueryObserver, QueryObserver } from '@tanstack/react-query';
import { expect, it } from 'vitest';

import { ME_QUERY_KEY, meBridgeQueryOptions } from '../../api/me';
import { ApiError } from '../../api/types';
import { createFeatureQueryClient } from '../query-client';

const refused = new ApiError(403, { code: 'permission.denied', message: 'Role required', detail: { reason: 'role_required' } });
const outage = new ApiError(503, { code: 'internal.unexpected', message: 'Unavailable' });

function endpoint<T>(read: (startedAt: number) => T, atStart = () => 0) {
  const pending: Array<{ serve: () => void; deliver: () => void }> = [];
  let requests = 0;
  return {
    queryFn: ({ signal }: { signal: AbortSignal }) => {
      requests++;
      const startedAt = atStart();
      return new Promise<T>((resolve, reject) => {
        const answer = () => {
          try {
            const value = read(startedAt);
            return () => resolve(value);
          } catch (error) {
            return () => reject(error);
          }
        };
        let response: (() => void) | undefined;
        const request = {
          serve() { response ??= answer(); },
          deliver() { request.serve(); response?.(); },
        };
        pending.push(request);
        signal.addEventListener('abort', () => {
          const index = pending.indexOf(request);
          if (index !== -1) pending.splice(index, 1);
        }, { once: true });
      });
    },
    serve() { pending[0]?.serve(); },
    deliver() { pending.shift()?.deliver(); },
    get waiting() { return pending.length; },
    get requests() { return requests; },
  };
}

const settle = async () => {
  for (let step = 0; step < 12; step++) await Promise.resolve();
};

it('joins the /me reread triggered by independent role-required refusals', async () => {
  const client = createFeatureQueryClient();
  let role = 'developer';
  const identity = endpoint(() => ({ actor: { role_level: role } }));
  const me = new QueryObserver(client, { ...meBridgeQueryOptions(), queryFn: identity.queryFn, retry: false });
  const stop = me.subscribe(() => {});
  try {
    identity.deliver();
    await settle();
    role = 'user';
    await Promise.all(['summary', 'detail'].map((key) =>
      client.fetchQuery({ queryKey: [key], queryFn: async () => { throw refused; } }).catch(() => undefined)));
    expect(identity.requests).toBe(2);
    identity.deliver();
    await settle();
    expect(client.getQueryData(ME_QUERY_KEY)).toEqual({ actor: { role_level: 'user' } });
    await client.fetchQuery({ queryKey: ['summary'], queryFn: async () => { throw refused; } }).catch(() => undefined);
    expect(identity.requests).toBe(2);
  } finally {
    stop();
    client.clear();
  }
});

it('asks a current answer again once for a new refusal of the reader, keeps it through routine ones, and a local patch cannot confirm it after an outage', async () => {
  const client = createFeatureQueryClient();
  const key = ['summary'];
  const summary = endpoint(() => 'current');
  const query = new QueryObserver(client, { queryKey: key, queryFn: summary.queryFn, retry: false });
  const stop = query.subscribe(() => {});
  try {
    await client.fetchQuery({ ...meBridgeQueryOptions(), queryFn: () => ({ actor: { role_level: 'user' } }) });
    summary.deliver();
    await settle();
    const child = (error: ApiError) => client.fetchQuery({
      queryKey: ['child'], queryFn: async () => { throw error; }, retry: false,
    }).catch(() => undefined);
    await child(refused);
    expect(summary.requests).toBe(2);
    summary.deliver();
    await settle();
    for (const error of [refused, new ApiError(404, { code: 'not_found.record', message: 'Missing' })]) await child(error);
    expect(summary.requests).toBe(2);
    await client.fetchQuery({ queryKey: key, queryFn: async () => { throw outage; }, retry: false });
  } catch (error) {
    expect(error).toBe(outage);
    expect(query.getCurrentResult().data).toBe('current');
    client.setQueryData(key, 'patched');
    expect(query.getCurrentResult()).toMatchObject({ data: 'patched', isSuccess: false, error: outage });
  } finally {
    stop();
    client.clear();
  }
});

type Answer = { startedAt: number; actor: { role_level: string } };
const missing = new ApiError(404, { code: 'not_found.record', message: 'Missing' });
const scopeRefused = new ApiError(403, { code: 'permission.denied', message: 'Scope denied' });

it.each([1, 5, 17, 59, 101, 258, 1021, 3229])('obeys read retention across generated events (seed %i)', async (seed) => {
  const client = createFeatureQueryClient();
  let state = seed;
  const next = (max: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 0x100000000) * max);
  };
  const role = 'user';
  let up = true;
  const watch = (name: string, getAnswer: () => void, infinite = false) => {
    const source = endpoint<Answer>(() => {
      if (!up) throw outage;
      getAnswer();
      return { startedAt: 0, actor: { role_level: role } };
    });
    const base = { queryKey: [name], queryFn: source.queryFn, retry: false, staleTime: 0 };
    const observation = infinite
      ? new InfiniteQueryObserver(client, { ...base, initialPageParam: 0, getNextPageParam: (_page, pages) => pages.length })
      : new QueryObserver(client, name === 'me' ? { ...meBridgeQueryOptions(), ...base } : base);
    let stop: (() => void) | undefined;
    return {
      source,
      mount() { stop ??= observation.subscribe(() => {}); },
      leave() { stop?.(); stop = undefined; },
      get watched() { return stop !== undefined; },
      get answer() { return observation.getCurrentResult(); },
      refresh() { void observation.refetch(); },
      more() {
        if (observation instanceof InfiniteQueryObserver && observation.getCurrentResult().hasNextPage) {
          void observation.fetchNextPage();
        }
      },
    };
  };
  const identity = watch('me', () => {});
  const summary = watch('summary', () => { throw refused; });
  const filtered = watch('filtered summary', () => {});
  const pages = watch('pages', () => {}, true);
  const dashboard = watch('dashboard', () => {});
  const detail = watch('detail', () => { throw missing; });
  const record = watch('public record', () => {});
  const child = watch('child', () => { throw scopeRefused; });
  const readers = [summary, filtered, pages, dashboard, detail, record, child];
  const allReaders = [identity, ...readers];
  const counts = () => allReaders.map(({ source }) => source.requests);
  const drain = async () => {
    // A finite sequence of input events can trigger only a bounded round of reads.
    for (let round = 0; round < 16; round++) {
      if (allReaders.every(({ source }) => source.waiting === 0)) return;
      for (const { source } of allReaders) source.deliver();
      await settle();
    }
    expect(allReaders.map(({ source }) => source.waiting)).toEqual(allReaders.map(() => 0));
  };
  try {
    for (const reader of allReaders) reader.mount();
    await drain();
    const routineCounts = counts();
    child.refresh();
    child.source.serve();
    up = false;
    record.refresh();
    child.source.deliver();
    record.source.deliver();
    await settle();
    expect(record.answer.data).toBeDefined();
    expect(counts()).toEqual(routineCounts.map((count, index) =>
      index === allReaders.indexOf(child) || index === allReaders.indexOf(record) ? count + 1 : count));
    up = true;

    for (let step = 0; step < 72; step++) {
      const reader = readers[next(readers.length)];
      if (!reader) throw new Error('Missing reader');
      switch (next(9)) {
        case 0: reader.mount(); break;
        case 1: reader.leave(); break;
        case 2: if (reader.watched) reader.refresh(); break;
        case 3: if (pages.watched) pages.more(); break;
        case 4: up = !up; break;
        case 5: reader.source.serve(); break;
        default: reader.source.deliver(); break;
      }
      await settle();
    }
    await drain();
    const stopped = counts();
    await settle();
    expect(counts()).toEqual(stopped);
  } finally {
    for (const reader of allReaders) reader.leave();
    client.clear();
  }
});
