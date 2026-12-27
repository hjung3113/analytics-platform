import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import {
  defineEndpoint, groupId, type ColumnarRows,
  type Capability, type ContextKey, type EndpointSpec, type MenuMeta,
} from '@ap/contracts';
import { createMockAdapter } from '../adapter';
import { defineMockAsyncEndpoint, defineMockEndpoint, MockRegistrationError, MockRequestError } from '../query/endpoints';
import { getRole, setRole, setScenario } from '../server';
import type { RoleId } from '../world';

const PERIOD = { from: '2026-09-25T00:00:00', to: '2026-09-25T08:00:00' };
const allUnsupported: Record<ContextKey, Capability> = {
  time: 'unsupported', roomNames: 'unsupported', line: 'unsupported', prcGroup: 'unsupported', condition: 'unsupported', selection: 'unsupported',
  lot: 'unsupported', ppid: 'unsupported', recipe: 'unsupported', metric: 'unsupported',
};

const registry = {
  menus: [{
    id: 'owner',
    group: groupId('analytics'),
    label: { ko: '메뉴', en: 'Menu' },
    description: { ko: '', en: '' },
    path: '/owner',
    permission: 'platform:view',
    requiresScope: true,
    context: { ...allUnsupported, time: 'apply' as const },
    pageType: 'analysis' as const,
    features: { export: false, savedView: false, annotate: false, compare: false },
    pageKeys: [],
  } satisfies MenuMeta],
};

type ChunkParams = { from: string; to: string; version: string };
interface SampleRow { z: number; state: string | null; }

function chunkSpec<T = unknown>(over: Partial<EndpointSpec<ChunkParams, T>> = {}): EndpointSpec<ChunkParams, T> {
  return defineEndpoint<ChunkParams, T>({
    id: 'syn.bars',
    menuId: 'owner',
    paramKeys: { from: true, to: true, version: true },
    permission: 'platform:view',
    requiresScope: true,
    context: { time: 'apply' },
    kinds: ['coverage'],
    limits: { maxRows: 2 },
    mergeTimeDomain: false,
    chunk: { maxMinutes: 30 },
    columns: { dictionary: ['state'] },
    ...over,
  });
}

let previousRole: RoleId;
beforeEach(() => {
  previousRole = getRole();
  setRole('engineer');
  setScenario('normal');
});
afterEach(() => {
  setScenario('normal');
  setRole(previousRole);
});

describe('mock-server chunk & columns', () => {
  it.each([
    ['chunk without context.time apply', chunkSpec({ context: {} }), /context\.time = apply/],
    ['chunk without version paramKey', { ...chunkSpec(), paramKeys: { from: true, to: true } } as unknown as EndpointSpec<ChunkParams, unknown>, /paramKey version/],
    ['chunk with paging key', { ...chunkSpec(), paramKeys: { from: true, to: true, version: true, page: true } } as unknown as EndpointSpec<ChunkParams, unknown>, /paged endpoint/],
    ['chunk with non-positive maxMinutes', chunkSpec({ chunk: { maxMinutes: 0 } }), /maxMinutes/],
    ['columns with paging key', { ...chunkSpec({ chunk: undefined, limits: undefined }), paramKeys: { page: true, pageSize: true } } as unknown as EndpointSpec<ChunkParams, unknown>, /columns is refused on a paged endpoint/],
  ])('refuses registration for %s', (_label, spec, pattern) => {
    expect(() => createMockAdapter({
      endpoints: [defineMockEndpoint(spec, { handle: () => [] })],
      registry,
      latency: 0,
    })).toThrow(MockRegistrationError);
    expect(() => createMockAdapter({
      endpoints: [defineMockEndpoint(spec, { handle: () => [] })],
      registry,
      latency: 0,
    })).toThrow(pattern);
  });

  it('accepts chunk registration without limits.maxRows', () => {
    expect(() => createMockAdapter({
      endpoints: [defineMockEndpoint(chunkSpec({ limits: undefined }), { handle: () => [] })],
      registry,
      latency: 0,
    })).not.toThrow();
  });

  it.each([
    ['1s before context.from', { from: '2026-09-24T23:59:59', to: '2026-09-25T00:10:00', version: 'v1' }, '2026-09-24T23:59:59'],
    ['1s after context.to', { from: '2026-09-25T07:50:00', to: '2026-09-25T08:00:01', version: 'v1' }, '2026-09-25T08:00:01'],
    ['too long', { from: '2026-09-25T00:00:00', to: '2026-09-25T00:30:01', version: 'v1' }, '2026-09-25T00:30:01'],
    ['reversed', { from: '2026-09-25T01:00:00', to: '2026-09-25T00:30:00', version: 'v1' }, '2026-09-25T01:00:00'],
    ['impossible date', { from: '2026-02-30T00:00:00', to: '2026-02-30T00:10:00', version: 'v1' }, '2026-02-30'],
    ['blank version', { from: '2026-09-25T00:00:00', to: '2026-09-25T00:10:00', version: '  ' }, '  '],
  ])('refuses %s before permission without calling handle or echoing value', async (_label, params, secret) => {
    setRole('viewer');
    const handle = vi.fn(() => []);
    const adapter = createMockAdapter({
      endpoints: [defineMockEndpoint(chunkSpec({ permission: 'console:access' }), { handle })],
      registry: { menus: [{ ...registry.menus[0]!, permission: 'console:access' }] },
      latency: 0,
    });
    const res = await adapter.menuQuery({ endpoint: 'syn.bars', context: { scopeId: 'MEM', ...PERIOD }, params });
    expect(res.outcome).toBe('error');
    expect(res.data).toBeNull();
    expect(res.message).not.toContain(secret);
    expect(handle).not.toHaveBeenCalled();
  });

  it('packs columns matching server output, enforces maxRows before packing, handles zero rows and chunk_version_changed', async () => {
    const fixture = JSON.parse(readFileSync('../../../tooling/test-support/chunk-columns.json', 'utf8'));
    const rows: SampleRow[] = fixture.rows;
    let mode: 'ok' | 'over' | 'empty' | 'uneven' | 'version' = 'ok';
    const spec = chunkSpec<ColumnarRows>({ columns: { dictionary: fixture.dictionary }, limits: { maxRows: 3 } });
    const asyncEndpoint = defineMockAsyncEndpoint(spec, { handle: async () => rows });
    expectTypeOf(asyncEndpoint.spec).toEqualTypeOf<EndpointSpec<ChunkParams, ColumnarRows>>();
    const mockEndpoint = defineMockEndpoint(spec, {
      isEmpty: () => true,
      handle: () => {
        if (mode === 'version') throw new MockRequestError('chunk_version_changed');
        if (mode === 'empty') return [];
        if (mode === 'over') return [...rows, { ts: 3, state: 'RUN', __proto__: 'c' }];
        if (mode === 'uneven') return [{ ts: 1, state: 'RUN' }, { ts: 2, other: 'X' }];
        return rows;
      },
    });
    expectTypeOf(mockEndpoint.spec).toEqualTypeOf<EndpointSpec<ChunkParams, ColumnarRows>>();
    const adapter = createMockAdapter({ endpoints: [mockEndpoint], registry, latency: 0 });
    const req = {
      endpoint: 'syn.bars',
      context: { scopeId: 'MEM', ...PERIOD },
      params: { from: '2026-09-25T00:00:00', to: '2026-09-25T00:30:00', version: 'v1' },
    };

    const ok = await adapter.menuQuery(req);
    expect(ok.outcome).toBe('ok');
    expect(ok.data).toEqual(fixture.answer);

    const forced = createMockAdapter({
      endpoints: [asyncEndpoint], registry, latency: 0, endpointOutcomes: new Map([[spec.id, 'empty']]),
    });
    expect(await forced.menuQuery(req)).toMatchObject({ outcome: 'empty', data: { count: 0, columns: {} } });

    mode = 'over';
    const over = await adapter.menuQuery(req);
    expect(over.outcome).toBe('too_large');
    expect(over.data).toBeNull();

    mode = 'empty';
    const empty = await adapter.menuQuery(req);
    expect(empty.outcome).toBe('empty');
    expect(empty.data).toEqual({ count: 0, columns: {} });

    mode = 'uneven';
    const uneven = await adapter.menuQuery(req);
    expect(uneven.outcome).toBe('error');
    expect(uneven.data).toBeNull();

    mode = 'version';
    const version = await adapter.menuQuery(req);
    expect(version.outcome).toBe('error');
    expect(version.message).toBe('chunk_version_changed');
    expect(version.data).toBeNull();
    expect(version.recovery).toBeUndefined();
  });

  it.each([
    ['undefined', undefined], ['NaN', NaN], ['Infinity', Infinity], ['-Infinity', -Infinity],
    ['bigint', 1n], ['object', {}], ['array', []],
  ])('refuses invalid %s cells in direct and dictionary columns', async (_label, cell) => {
    let row: Record<string, unknown> = { ts: cell, state: 'RUN' };
    const endpoint = defineMockEndpoint(chunkSpec<ColumnarRows>(), { handle: () => [row] });
    const adapter = createMockAdapter({ endpoints: [endpoint], registry, latency: 0 });
    const req = {
      endpoint: endpoint.spec.id,
      context: { scopeId: 'MEM', ...PERIOD },
      params: { from: PERIOD.from, to: '2026-09-25T00:30:00', version: 'v1' },
    };
    expect(await adapter.menuQuery(req)).toMatchObject({ outcome: 'error', message: 'unavailable', data: null });
    row = { ts: 1, state: cell };
    expect(await adapter.menuQuery(req)).toMatchObject({ outcome: 'error', message: 'unavailable', data: null });
  });

  it('replaces a column seed with probeSample only when it has zero rows, ignoring isEmpty', async () => {
    let emptySeed = false;
    const probeSample = vi.fn((): SampleRow[] => [{ z: 9, state: 'PROBE' }]);
    const endpoint = defineMockEndpoint(chunkSpec<ColumnarRows>(), {
      isEmpty: () => true,
      handle: () => (emptySeed ? [] : [{ z: 1, state: 'RUN' }]),
      probeSample,
    });
    const adapter = createMockAdapter({ endpoints: [endpoint], registry, latency: 0, probeSamples: true });
    const req = {
      endpoint: endpoint.spec.id,
      context: { scopeId: 'MEM', ...PERIOD },
      params: { from: PERIOD.from, to: '2026-09-25T00:30:00', version: 'v1' },
    };

    const nonempty = await adapter.menuQuery(req);
    expect(nonempty).toMatchObject({
      outcome: 'ok',
      data: { count: 1, columns: { z: [1], state: { values: ['RUN'], at: [0] } } },
    });
    expect(probeSample).not.toHaveBeenCalled();

    emptySeed = true;
    const zero = await adapter.menuQuery(req);
    expect(zero).toMatchObject({
      outcome: 'ok',
      data: { count: 1, columns: { z: [9], state: { values: ['PROBE'], at: [0] } } },
    });
    expect(probeSample).toHaveBeenCalledTimes(1);
  });

  it('keeps ordinary { count; columns } response types distinct from ColumnarRows in both mock helpers', () => {
    interface LookAlikeReport {
      count: number;
      columns: { time: number[] };
    }
    const ordinarySpec = defineEndpoint<Record<string, never>, LookAlikeReport>({
      id: 'syn.lookalike',
      menuId: 'owner',
      paramKeys: {},
      permission: 'platform:view',
      requiresScope: true,
      context: { time: 'apply' },
      kinds: ['coverage'],
      mergeTimeDomain: false,
    });
    const syncOrdinary = defineMockEndpoint(ordinarySpec, {
      handle: () => ({ count: 1, columns: { time: [1000] } }),
      isEmpty: (data) => data.count === 0 && data.columns.time.length === 0,
      provisional: ({ data }) => data.columns.time.length > 0,
      responseMetadata: (data) => ({ trust: null, assessments: data.count > 0 ? [] : [] }),
      probeSample: () => ({ count: 1, columns: { time: [2000] } }),
    });
    const asyncOrdinary = defineMockAsyncEndpoint(ordinarySpec, {
      handle: async () => ({ count: 1, columns: { time: [1000] } }),
      isEmpty: (data) => data.count === 0 && data.columns.time.length === 0,
      provisional: ({ data }) => data.columns.time.length > 0,
      responseMetadata: (data) => ({ trust: null, assessments: data.count > 0 ? [] : [] }),
      probeSample: () => ({ count: 1, columns: { time: [2000] } }),
    });
    expectTypeOf(syncOrdinary.handle).returns.toEqualTypeOf<LookAlikeReport>();
    expectTypeOf(asyncOrdinary.handle).returns.toEqualTypeOf<Promise<LookAlikeReport>>();

    const columnarSpec = chunkSpec<ColumnarRows>();
    const syncColumnar = defineMockEndpoint(columnarSpec, {
      handle: (): SampleRow[] => [{ z: 1, state: 'RUN' }],
      isEmpty: (rows) => rows.length === 0,
      provisional: ({ data }) => data.length > 0,
      responseMetadata: (rows) => ({ trust: null, assessments: rows.length > 0 ? [] : [] }),
      probeSample: (): SampleRow[] => [{ z: 2, state: null }],
    });
    const asyncColumnar = defineMockAsyncEndpoint(columnarSpec, {
      handle: async (): Promise<SampleRow[]> => [{ z: 1, state: 'RUN' }],
      isEmpty: (rows) => rows.length === 0,
      provisional: ({ data }) => data.length > 0,
      responseMetadata: (rows) => ({ trust: null, assessments: rows.length > 0 ? [] : [] }),
      probeSample: (): SampleRow[] => [{ z: 2, state: null }],
    });
    expectTypeOf(syncColumnar.handle).returns.toEqualTypeOf<readonly object[]>();
    expectTypeOf(asyncColumnar.handle).returns.toEqualTypeOf<Promise<readonly object[]>>();
  });
});
