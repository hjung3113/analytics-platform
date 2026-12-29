import { InfiniteQueryObserver, QueryObserver } from '@tanstack/react-query';
import { expect, it } from 'vitest';

import { ME_QUERY_KEY, meBridgeQueryOptions } from '../../api/me';
import { ApiError } from '../../api/types';
import { createFeatureQueryClient } from '../query-client';
import { settleRefused } from '../refused-read';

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

it.each([1, 16, 101, 258, 1021])('retires independently read answers after a role change (seed %i)', async (seed) => {
  const client = createFeatureQueryClient();
  let role = 'developer';
  let unavailable = false;
  const identity = endpoint(() => {
    if (unavailable) throw outage;
    return { actor: { role_level: role } };
  });
  const me = new QueryObserver(client, { ...meBridgeQueryOptions(), queryFn: identity.queryFn, retry: false });
  const summary = endpoint(() => {
    if (role === 'user') throw refused;
    return 'summary';
  });
  const read = (name: string) => endpoint(() => {
    if (unavailable) throw outage;
    return name;
  });
  const filtered = read('filtered summary');
  const dashboard = read('dashboard');
  const pages = read('pages');
  const observer = (key: string, source: ReturnType<typeof read>) => new QueryObserver(client, {
    queryKey: [key], queryFn: source.queryFn, retry: false,
  });
  const summaryRead = observer('summary', summary);
  const filteredRead = observer('filtered', filtered);
  const dashboardRead = observer('dashboard', dashboard);
  const pageRead = new InfiniteQueryObserver(client, {
    queryKey: ['pages'], queryFn: pages.queryFn, retry: false, initialPageParam: 0,
    getNextPageParam: (_page, loaded) => loaded.length,
  });
  const stop = [me, summaryRead, filteredRead, dashboardRead, pageRead].map((query) => query.subscribe(() => {}));
  const peers = [
    { source: filtered, key: ['filtered'], refresh: () => filteredRead.refetch() },
    { source: dashboard, key: ['dashboard'], refresh: () => dashboardRead.refetch() },
    { source: pages, key: ['pages'], refresh: () => pageRead.refetch() },
  ];
  try {
    for (const source of [identity, summary, filtered, dashboard, pages]) source.deliver();
    await settle();
    for (const peer of peers) expect(client.getQueryData(peer.key)).toBeDefined();

    role = 'user';
    if (seed % 2 === 0) {
      void me.refetch();
      identity.deliver();
    } else {
      void summaryRead.refetch();
      summary.deliver();
    }
    await settle();

    unavailable = true;
    // Each endpoint settles independently. An explicit refresh also exposes the stale-answer bug on HEAD.
    let state = seed;
    const unsettled = [...peers];
    while (unsettled.length) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      const peer = unsettled.splice(state % unsettled.length, 1)[0];
      if (!peer) throw new Error('Missing peer');
      expect(client.getQueryData(peer.key)).toBeDefined();
      expect(peer.source.waiting).toBe(1);
      peer.source.serve();
      peer.source.deliver();
      await settle();
      expect(client.getQueryData(peer.key)).toBeUndefined();
    }

    for (const source of [identity, summary, filtered, dashboard, pages]) source.deliver();
    await settle();
    expect(client.getQueryData(ME_QUERY_KEY)).toBeDefined();
    const requestCount = [identity, summary, filtered, dashboard, pages].map((source) => source.requests);
    expect([identity, summary, filtered, dashboard, pages].map((source) => source.waiting)).toEqual([0, 0, 0, 0, 0]);
    await settle();
    expect([identity, summary, filtered, dashboard, pages].map((source) => source.requests)).toEqual(requestCount);
  } finally {
    for (const unsubscribe of stop) unsubscribe();
    client.clear();
  }
});

it('replaces a pre-change first answer even if the server served it before the role change', async () => {
  const client = createFeatureQueryClient();
  const source = endpoint(() => 'old');
  const key = ['detail'];
  const detail = new QueryObserver(client, { queryKey: key, queryFn: source.queryFn, retry: false });
  const stop = detail.subscribe(() => {});
  try {
    source.serve();
    await client.fetchQuery({
      queryKey: ['refused-on-first-read'],
      queryFn: async () => { throw refused; },
      retry: false,
    }).catch(() => undefined);
    source.deliver();
    await settle();
    expect(client.getQueryData(key)).toBeUndefined();
    expect(source.requests).toBe(2);
  } finally {
    stop();
    client.clear();
  }
});

it('rechecks an older list when load more interrupts its full read', async () => {
  const client = createFeatureQueryClient();
  let failed = false;
  const pages = endpoint(() => {
    if (failed) throw outage;
    return 'row';
  });
  const key = ['pages'];
  const list = new InfiniteQueryObserver(client, {
    queryKey: key, queryFn: pages.queryFn, retry: false, initialPageParam: 0,
    getNextPageParam: (_page, loaded) => loaded.length,
  });
  const stop = list.subscribe(() => {});
  try {
    pages.deliver();
    await settle();
    await client.fetchQuery({
      queryKey: ['refused-in-query-fn'],
      queryFn: async () => {
        const query = client.getQueryCache().find({ queryKey: ['refused-in-query-fn'] });
        if (!query) throw new Error('Missing query');
        settleRefused(query, refused);
        throw refused;
      },
      retry: false,
    }).catch(() => undefined);
    expect(pages.requests).toBe(2);
    const more = list.fetchNextPage();
    pages.deliver();
    await more;
    await settle();
    expect(list.getCurrentResult().data?.pages).toEqual(['row', 'row']);
    expect(pages.requests).toBe(4);
    failed = true;
    pages.deliver();
    await settle();
    expect(list.getCurrentResult().data).toBeUndefined();
  } finally {
    stop();
    client.clear();
  }
});

it('coalesces a repeatedly refused first read and a reset that replaces its recheck', async () => {
  const client = createFeatureQueryClient();
  const first = endpoint(() => { throw refused; });
  let selectedRefused = false;
  const selected = endpoint(() => {
    if (selectedRefused) throw refused;
    return 'selected';
  });
  const dashboard = endpoint(() => 'dashboard');
  const watch = (key: string, source: typeof dashboard) =>
    new QueryObserver(client, { queryKey: [key], queryFn: source.queryFn, retry: false })
      .subscribe(() => {});
  const stops = [watch('first', first), watch('selected', selected), watch('dashboard', dashboard)];
  try {
    selected.deliver();
    dashboard.deliver();
    await settle();

    first.deliver();
    await settle();
    expect([first.requests, selected.requests, dashboard.requests]).toEqual([2, 2, 2]);

    dashboard.deliver();
    first.deliver();
    await settle();
    expect([first.requests, selected.requests, dashboard.requests]).toEqual([2, 2, 2]);

    selectedRefused = true;
    const reset = client.resetQueries({ queryKey: ['selected'], exact: true });
    selected.deliver();
    await reset;
    await settle();
    expect(client.getQueryData(['selected'])).toBeUndefined();
    expect(client.getQueryData(['dashboard'])).toBe('dashboard');
    expect([first.requests, selected.requests, dashboard.requests]).toEqual([2, 3, 2]);
    expect([first.waiting, selected.waiting, dashboard.waiting]).toEqual([0, 0, 0]);
  } finally {
    for (const stop of stops) stop();
    client.clear();
  }
});

it('keeps a current answer through routine refusals and a local patch cannot confirm it after an outage', async () => {
  const client = createFeatureQueryClient();
  const key = ['summary'];
  const summary = endpoint(() => 'current');
  const query = new QueryObserver(client, { queryKey: key, queryFn: summary.queryFn, retry: false });
  const stop = query.subscribe(() => {});
  try {
    await client.fetchQuery({ ...meBridgeQueryOptions(), queryFn: () => ({ actor: { role_level: 'user' } }) });
    summary.deliver();
    await settle();
    for (const error of [refused, new ApiError(404, { code: 'not_found.record', message: 'Missing' })]) {
      await client.fetchQuery({
        queryKey: ['child'], queryFn: async () => { throw error; }, retry: false,
      }).catch(() => undefined);
    }
    expect(summary.requests).toBe(1);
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
  let role = 'developer';
  let epoch = 0;
  let up = true;
  const watch = (name: string, getAnswer: () => void, infinite = false) => {
    const source = endpoint<Answer>((startedAt) => {
      if (!up) throw outage;
      getAnswer();
      return { startedAt, actor: { role_level: role } };
    }, () => epoch);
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
  const summary = watch('summary', () => { if (role === 'user') throw refused; });
  const filtered = watch('filtered summary', () => {});
  const pages = watch('pages', () => {}, true);
  const dashboard = watch('dashboard', () => {});
  const detail = watch('detail', () => { if (role === 'user') throw missing; });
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
  const shownAtChange = new Set<typeof summary>();
  const verify = () => {
    for (const reader of readers) {
      if (!reader.watched) continue;
      const { data, fetchStatus } = reader.answer;
      const answers = data === undefined ? [] : 'pages' in data ? data.pages : [data];
      if (answers.some((answer) => answer.startedAt < epoch)) {
        expect(shownAtChange.has(reader)).toBe(true);
        expect(fetchStatus).not.toBe('idle');
      }
    }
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
      if (step === 12 || step === 48) {
        up = true;
        // Deliver /me's role transition as its own event. Ordinary 403/404
        // outcomes after it do not communicate a second loss.
        await drain();
        role = step === 12 ? 'user' : 'developer';
        epoch++;
        shownAtChange.clear();
        for (const reader of readers) {
          if (reader.watched && reader.answer.data !== undefined) shownAtChange.add(reader);
        }
        identity.refresh();
        identity.source.serve();
        identity.source.deliver();
      } else {
        const reader = readers[next(readers.length)];
        if (!reader) throw new Error('Missing reader');
        switch (next(9)) {
          case 0: reader.mount(); break;
          case 1: reader.leave(); shownAtChange.delete(reader); break;
          case 2: if (reader.watched) reader.refresh(); break;
          case 3: if (pages.watched) pages.more(); break;
          case 4: up = !up; break;
          case 5: reader.source.serve(); break;
          default: reader.source.deliver(); break;
        }
      }
      await settle();
      verify();
    }
    await drain();
    verify();
    const stopped = counts();
    await settle();
    expect(counts()).toEqual(stopped);
  } finally {
    for (const reader of allReaders) reader.leave();
    client.clear();
  }
});
