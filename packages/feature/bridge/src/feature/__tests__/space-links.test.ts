import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FeatureApi } from '../../feature-api';
import { FeatureReadError, fetchAllManagedSystems, fetchSpaceLinks, parseSpaceLinks } from '../space-links';

const A = '4f1b2c3d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const PLATFORM = '2d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f6a';
const body = (over: Record<string, unknown> = {}) => ({ items: [{ space_id: 'mars', managed_system_id: A, declared: true }], platform_managed_system_id: PLATFORM, ...over });
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
const onSessionLost = vi.fn();
const api = { basePath: '/api/features', onSessionLost };

afterEach(() => { vi.unstubAllGlobals(); onSessionLost.mockReset(); });

describe('parseSpaceLinks (strict, like the server schema)', () => {
  it('reads links, disconnected ones included, and the 「플랫폼」 id', () => {
    expect(parseSpaceLinks(body({ items: [{ space_id: 'mars', managed_system_id: A, declared: false }] }))).toEqual({
      links: [{ spaceId: 'mars', managedSystemId: A, declared: false }], platformManagedSystemId: PLATFORM,
    });
  });
  it('accepts a null 「플랫폼」 id', () => {
    expect(parseSpaceLinks(body({ platform_managed_system_id: null })).platformManagedSystemId).toBeNull();
  });
  // The shared rows mirror packages/feature/shared/src/__tests__/space-links.test.ts (spaceLinksResponseSchema); the bridge does not
  // depend on zod or @ap/feature-shared, so the table is repeated here. A rejection added there belongs here too.
  it.each([
    ['an unknown top-level key', body({ extra: 1 })],
    ['an unknown item key', body({ items: [{ space_id: 'mars', managed_system_id: A, declared: false, scope_kind: 'workspace' }] })],
    ['a missing declared flag', body({ items: [{ space_id: 'mars', managed_system_id: A }] })],
    ['a non-uuid system id', body({ items: [{ space_id: 'mars', managed_system_id: 'x', declared: false }] })],
    ['an empty space id', body({ items: [{ space_id: '', managed_system_id: A, declared: false }] })],
    ['a missing 「플랫폼」 key', { items: [] }],
    // Bridge-only rows (the shared schema is not asked these).
    ['not an object', []],
    ['items missing', { platform_managed_system_id: null }],
    ['a non-boolean declared', body({ items: [{ space_id: 'mars', managed_system_id: A, declared: 'yes' }] })],
    ['a non-uuid platform id', body({ platform_managed_system_id: 'x' })],
  ])('rejects %s', (_name, data) => {
    expect(() => parseSpaceLinks(data)).toThrow(FeatureReadError);
  });
});

describe('fetchSpaceLinks', () => {
  it('reads the route with the session cookie under the feature base path', async () => {
    const fetchMock = vi.fn(async () => json(body()));
    vi.stubGlobal('fetch', fetchMock);
    const result = await fetchSpaceLinks(api);
    expect(result.platformManagedSystemId).toBe(PLATFORM);
    expect(fetchMock).toHaveBeenCalledWith('/api/features/managed-systems/space-links', expect.objectContaining({ method: 'GET', credentials: 'include' }));
  });
  it('a 401 asks the host to sign in again', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ code: 'auth.unauthenticated', message: 'x' }, 401)));
    await expect(fetchSpaceLinks(api)).rejects.toMatchObject({ status: 401 });
    expect(onSessionLost).toHaveBeenCalledTimes(1);
  });
  it('a 401 answered after the request was aborted (superseded) neither redirects nor retires', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ code: 'auth.unauthenticated', message: 'x' }, 401)));
    const controller = new AbortController();
    const read = fetchSpaceLinks(api, controller.signal);
    controller.abort();
    await expect(read).rejects.toBeDefined();
    expect(onSessionLost).not.toHaveBeenCalled();
  });
  it.each([[500], [403]])('a %s is a failed read without a sign-in redirect', async (status) => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ code: 'x', message: 'x' }, status)));
    await expect(fetchSpaceLinks(api)).rejects.toMatchObject({ status });
    expect(onSessionLost).not.toHaveBeenCalled();
  });
  it('a network failure is a failed read', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
    await expect(fetchSpaceLinks(api)).rejects.toMatchObject({ status: 0 });
  });
  it('a body that is not the contract is a failed read', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ items: 'x' })));
    await expect(fetchSpaceLinks(api)).rejects.toBeInstanceOf(FeatureReadError);
  });
});

describe('fetchAllManagedSystems', () => {
  const system = (n: number, archived = false) => ({ id: `id-${n}`, slug: `s-${n}`, name: `System ${n}`, external_key: n % 2 ? `space:s-${n}` : null, archived_at: archived ? '2026-01-01T00:00:00Z' : null });

  it('walks every page by limit/offset until total, archived rows included', async () => {
    const all = [system(1), system(2, true), system(3), system(4), system(5)];
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      urls.push(String(input));
      const url = new URL(String(input), 'http://x');
      const offset = Number(url.searchParams.get('offset'));
      const limit = Number(url.searchParams.get('limit'));
      return json({ items: all.slice(offset, offset + limit), total: all.length });
    }));
    const rows = await fetchAllManagedSystems(api, undefined, 2);
    expect(rows.map((row) => row.id)).toEqual(['id-1', 'id-2', 'id-3', 'id-4', 'id-5']);
    expect(rows[1]).toMatchObject({ archived: true });
    expect(rows[0]).toMatchObject({ externalKey: 'space:s-1', archived: false });
    expect(urls).toEqual([
      '/api/features/managed-systems?include_archived=true&limit=2&offset=0',
      '/api/features/managed-systems?include_archived=true&limit=2&offset=2',
      '/api/features/managed-systems?include_archived=true&limit=2&offset=4',
    ]);
  });

  it('stops on an empty page even when total is still ahead', async () => {
    const pages = [{ items: [system(1)], total: 5 }, { items: [], total: 5 }];
    vi.stubGlobal('fetch', vi.fn(async () => json(pages.shift())));
    expect((await fetchAllManagedSystems(api, undefined, 1)).map((row) => row.id)).toEqual(['id-1']);
  });

  it('a failed page fails the whole read', async () => {
    const pages = [() => json({ items: [system(1)], total: 2 }), () => json({ code: 'x', message: 'x' }, 500)];
    vi.stubGlobal('fetch', vi.fn(async () => pages.shift()!()));
    await expect(fetchAllManagedSystems(api, undefined, 1)).rejects.toMatchObject({ status: 500 });
  });
});

describe('while the host re-checks the session (#4342)', () => {
  type Check = ReturnType<NonNullable<FeatureApi['sessionCheck']>>;
  const flush = () => new Promise(resolve => setTimeout(resolve, 0));

  function host() {
    let check: Check = { state: 'confirmed', revision: 0, started: 0, settled: Promise.resolve() };
    let settle = () => {};
    const answers: ((response: Response) => void)[] = [];
    const fetchMock = vi.fn(() => new Promise<Response>(resolve => { answers.push(resolve); }));
    vi.stubGlobal('fetch', fetchMock);
    return {
      fetchMock,
      api: { ...api, sessionCheck: () => check },
      startCheck() { check = { ...check, state: 'checking', started: check.started + 1, settled: new Promise(resolve => { settle = resolve; }) }; },
      async finish(state: Check['state'], revision = 0) { check = { ...check, state, revision }; settle(); await flush(); },
      async answer(response: Response) { answers.shift()!(response); await flush(); },
    };
  }
  const watch = (read: Promise<unknown>) => {
    const settled = vi.fn();
    read.then(settled, settled);
    return settled;
  };
  const other = '9f1b2c3d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';

  it.each([
    ['fetchSpaceLinks', (host: FeatureApi, signal?: AbortSignal) => fetchSpaceLinks(host, signal), () => json(body())],
    ['fetchAllManagedSystems', (host: FeatureApi, signal?: AbortSignal) => fetchAllManagedSystems(host, signal), () => json({ items: [], total: 0 })],
  ] as const)('%s sends nothing during the check, then reads once confirmed; fails retryably; honours an abort', async (_name, read, reply) => {
    const session = host();
    session.startCheck();
    const held = watch(read(session.api));
    const controller = new AbortController();
    const aborted = watch(read(session.api, controller.signal));
    const reason = new Error('synthetic abort');
    controller.abort(reason);
    await flush();
    expect(session.fetchMock).not.toHaveBeenCalled();
    expect(aborted).toHaveBeenCalledExactlyOnceWith(reason);
    await session.finish('confirmed');
    await session.answer(reply());
    expect(held).toHaveBeenCalledOnce();
    expect(held.mock.lastCall![0]).not.toBeInstanceOf(Error);

    session.startCheck();
    const failing = watch(read(session.api));
    await session.finish('failed');
    expect(failing).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: 'FeatureReadError', status: 0 }));
    expect(session.fetchMock).toHaveBeenCalledOnce();
  });

  it('an answer that arrived during the check is replaced by a new read of the confirmed session', async () => {
    const session = host();
    const settled = watch(fetchSpaceLinks(session.api));
    session.startCheck();
    await session.answer(json(body({ platform_managed_system_id: other })));
    expect(settled).not.toHaveBeenCalled();
    await session.finish('confirmed');
    await session.answer(json(body()));
    expect(settled).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ platformManagedSystemId: PLATFORM }));
  });

  it.each([['another account', 'confirmed', 1], ['a lost session', 'lost', 0]] as const)('never settles after %s', async (_name, state, revision) => {
    const session = host();
    const sent = watch(fetchSpaceLinks(session.api));
    session.startCheck();
    const held = watch(fetchSpaceLinks(session.api));
    await session.answer(json(body()));
    await session.finish(state, revision);
    expect(session.fetchMock).toHaveBeenCalledOnce();
    expect(sent).not.toHaveBeenCalled();
    expect(held).not.toHaveBeenCalled();
  });
});
