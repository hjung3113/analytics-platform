import { describe, expect, it, vi } from 'vitest';
import { packColumnarRows } from '@ap/contract-schemas/columnar';

import type { PlatformActor } from '../../platform-port/permissions.js';
import type { Connector, ConnectorFactories, RoutingLog } from '../connectors/types.js';
import { declaredContribution } from '../declared-endpoints.js';
import { type DeclarationBundle, validateDeclarationBundle } from '../declarations-file.js';
import { createMenuForwarder, MenuUpstreamError } from '../forwarder.js';
import { createMenuDispatchRegistry, MenuDispatchRegistrationError } from '../registry.js';
import { judgeQueryShape, runQuery } from '../query.js';
import { handleRouted, projectRow } from '../routed-handler.js';
import { routedBootProblems } from '../routing.js';
import type { Call } from '../bundle/calls.js';
import type { Routing } from '../bundle/routing.js';
import type { EndpointDeclarationSpec, MenuEndpointDeclaration } from '../types.js';
import { menuSnapshotFor } from '../../../test-support/menu-snapshot.js';
import { stubCheckService } from '../../../test-support/platform-route-stubs.js';
import { routedBundle } from './bundle-fixtures.js';

const ACTOR = {
  actor_id: 'actor-1',
  workspace_id: 'ws-1',
  role_level: 'admin',
} as PlatformActor;

const SCOPE_RESOLVER = {
  resolve: async () => [{ site: 'SITE-A', rooms: ['RA1'] }],
};

const PERIOD = { from: '2026-09-25T00:00:00', to: '2026-09-25T08:00:00' };

function chunkSpec(over: Partial<EndpointDeclarationSpec> = {}): EndpointDeclarationSpec {
  return {
    id: 'syn.bars',
    menuId: 'syn',
    paramKeys: ['from', 'to', 'version'],
    permission: 'syn:view',
    requiresScope: true,
    context: { time: 'apply' },
    limits: { maxRows: 3 },
    mergeTimeDomain: false,
    chunk: { maxMinutes: 30 },
    columns: { dictionary: ['state'] },
    ...over,
  };
}

function chunkBundle(overRouting: Partial<Routing> = {}, overEndpoint: Record<string, unknown> = {}) {
  const base = routedBundle();
  return {
    ...base,
    endpoints: [{
      ...base.endpoints[0],
      id: 'syn.bars',
      paramKeys: ['from', 'to', 'version'],
      paramTypes: {
        from: { type: 'string', maxLength: 32 },
        to: { type: 'string', maxLength: 32 },
        version: { type: 'string', maxLength: 200 },
      },
      limits: { maxRows: 3 },
      chunk: { maxMinutes: 30 },
      columns: { dictionary: ['state'] },
      ...overEndpoint,
    }],
    endpointOwners: {
      'syn.bars': {
        unroutedRooms: 'error' as const,
        routes: [{ sites: ['SITE-A'], rooms: ['RA1'], targets: ['tgt-1'] }],
        call: {
          statement: 'SELECT room, ts, state FROM syn.bars WHERE room = :rooms AND ts >= :from AND ts < :to',
          params: { rooms: 'scope.rooms', from: 'params.from', to: 'params.to' },
          response: { fields: { ts: { from: '/ts', type: 'wallclockMs' as const }, state: { from: '/state', type: 'string' as const } } },
        },
        scopeCheck: { mode: 'verify-rows' as const, roomField: '/room' },
        versionCheck: {
          lookup: {
            statement: 'SELECT ver FROM syn.part_versions WHERE part_from = :from AND part_to = :to',
            params: { from: 'params.from', to: 'params.to' },
          },
          field: '/ver',
        },
        ...overRouting,
      },
    },
  };
}

describe('chunk window judgment (Step 2, before permission and connector)', () => {
  const authorize = vi.fn(async () => false);
  const handle = vi.fn(async () => ({ outcome: 'ok' as const, data: [] }));
  const registry = createMenuDispatchRegistry([{
    endpoints: [{
      spec: chunkSpec(),
      authorize,
      validate: () => ({ ok: true }),
      handle,
    }],
  }], { scopeResolver: SCOPE_RESOLVER });

  it('accepts a window equal to the period when within maxMinutes', () => {
    const res = judgeQueryShape({
      endpoint: 'syn.bars',
      context: { scopeId: 'SITE-A', from: '2026-09-25T00:00:00', to: '2026-09-25T00:30:00' },
      params: { from: '2026-09-25T00:00:00', to: '2026-09-25T00:30:00', version: 'v1' },
    }, registry);
    expect(res.ok).toBe(true);
  });

  it.each([
    ['1s before context.from', { from: '2026-09-24T23:59:59', to: '2026-09-25T00:10:00', version: 'v1' }, '2026-09-24T23:59:59'],
    ['1s after context.to', { from: '2026-09-25T07:50:00', to: '2026-09-25T08:00:01', version: 'v1' }, '2026-09-25T08:00:01'],
    ['too long (30m + 1s)', { from: '2026-09-25T00:00:00', to: '2026-09-25T00:30:01', version: 'v1' }, '2026-09-25T00:30:01'],
    ['reversed', { from: '2026-09-25T01:00:00', to: '2026-09-25T00:30:00', version: 'v1' }, '2026-09-25T01:00:00'],
    ['equal ends', { from: '2026-09-25T01:00:00', to: '2026-09-25T01:00:00', version: 'v1' }, '2026-09-25T01:00:00'],
    ['impossible date', { from: '2026-02-30T00:00:00', to: '2026-02-30T00:10:00', version: 'v1' }, '2026-02-30'],
    ['blank version', { from: '2026-09-25T00:00:00', to: '2026-09-25T00:10:00', version: '   ' }, '   '],
    ['overlong version (>200)', { from: '2026-09-25T00:00:00', to: '2026-09-25T00:10:00', version: 'x'.repeat(201) }, 'xxxxx'],
  ])('refuses %s before permission and connector without echoing the value', (_label, params, forbiddenEcho) => {
    authorize.mockClear();
    handle.mockClear();
    const res = judgeQueryShape({
      endpoint: 'syn.bars',
      context: { scopeId: 'SITE-A', ...PERIOD },
      params,
    }, registry);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.message).not.toContain(forbiddenEcho);
    }
    expect(authorize).not.toHaveBeenCalled();
    expect(handle).not.toHaveBeenCalled();
  });
});

describe('versionCheck and Scope in handleRouted', () => {
  const validArgs = {
    actor: ACTOR,
    scopes: [{ site: 'SITE-A', rooms: ['RA1'] }],
    sessionVersion: async () => 'sv-1',
    context: { scopeId: 'SITE-A', ...PERIOD },
    params: { from: '2026-09-25T00:00:00', to: '2026-09-25T00:30:00', version: 'v2' },
    correlationId: 'corr-1',
  };

  function runWithConnector(connector: Connector, log?: (entry: RoutingLog) => void, signal?: AbortSignal, timeoutMs = 10_000) {
    const bundle = validateDeclarationBundle(chunkBundle()) as DeclarationBundle;
    const endpoint = bundle.endpoints[0];
    if (!endpoint) throw new Error('missing endpoint');
    const owner = bundle.endpointOwners[endpoint.id] as Routing;
    const factories: ConnectorFactories = { sql: () => connector };
    return handleRouted(endpoint, owner, bundle, { connectorFactories: factories, timeoutMs, ...(log ? { log } : {}) }, { ...validArgs, ...(signal ? { signal } : {}) });
  }

  it('passes when both version checks match and returns rows', async () => {
    const connector: Connector = {
      async *query(leg) {
        if ('statement' in leg.call && leg.call.statement.includes('part_versions')) {
          yield { ver: 'v2' };
        } else {
          yield { room: 'RA1', ts: '2026-09-25 00:05:00.250', state: 'RUN' };
        }
      },
    };
    const res = await runWithConnector(connector);
    expect(res.outcome).toBe('ok');
    expect(res.data).toEqual([{ ts: Date.UTC(2026, 8, 25, 0, 5, 0, 250), state: 'RUN' }]);
  });

  it('returns empty when both version checks match and data has zero rows', async () => {
    const connector: Connector = {
      async *query(leg) {
        if ('statement' in leg.call && leg.call.statement.includes('part_versions')) {
          yield { ver: 'v2' };
        }
      },
    };
    const res = await runWithConnector(connector);
    expect(res.outcome).toBe('empty');
    expect(res.data).toEqual([]);
  });

  it('fails with chunk_version_changed when version changed before reading, without calling data query', async () => {
    const dataCalled = vi.fn();
    const connector: Connector = {
      async *query(leg) {
        if ('statement' in leg.call && leg.call.statement.includes('part_versions')) {
          yield { ver: 'v3' };
        } else {
          dataCalled();
        }
      },
    };
    const res = await runWithConnector(connector);
    expect(res).toEqual({ outcome: 'error', data: null, assessments: [], trust: null, message: 'chunk_version_changed' });
    expect(res.recovery).toBeUndefined();
    expect(dataCalled).not.toHaveBeenCalled();
  });

  it('fails with chunk_version_changed and no rows when version changes between first and second check', async () => {
    let lookupCalls = 0;
    const connector: Connector = {
      async *query(leg) {
        if ('statement' in leg.call && leg.call.statement.includes('part_versions')) {
          lookupCalls += 1;
          yield { ver: lookupCalls === 1 ? 'v2' : 'v3' };
        } else {
          yield { room: 'RA1', ts: '2026-09-25 00:05:00', state: 'RUN' };
        }
      },
    };
    const res = await runWithConnector(connector);
    expect(lookupCalls).toBe(2);
    expect(res).toEqual({ outcome: 'error', data: null, assessments: [], trust: null, message: 'chunk_version_changed' });
    expect(res.recovery).toBeUndefined();
  });

  it.each([
    ['zero rows', []],
    ['two rows', [{ ver: 'v2' }, { ver: 'v2' }]],
  ])('fails with chunk_version_changed when lookup returns %s', async (_label, rows) => {
    const connector: Connector = {
      async *query(leg) {
        if ('statement' in leg.call && leg.call.statement.includes('part_versions')) {
          for (const row of rows) yield row;
        }
      },
    };
    const res = await runWithConnector(connector);
    expect(res).toEqual({ outcome: 'error', data: null, assessments: [], trust: null, message: 'chunk_version_changed' });
  });

  it('aborts during the second version lookup as unavailable', async () => {
    const ac = new AbortController();
    let lookupCalls = 0;
    const connector: Connector = {
      async *query(leg, { signal }) {
        if ('statement' in leg.call && leg.call.statement.includes('part_versions')) {
          lookupCalls += 1;
          if (lookupCalls === 1) { yield { ver: 'v2' }; return; }
          ac.abort();
          await new Promise<void>((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
          });
        } else {
          yield { room: 'RA1', ts: '2026-09-25 00:05:00', state: 'RUN' };
        }
      },
    };
    await expect(runWithConnector(connector, undefined, ac.signal)).rejects.toMatchObject({ kind: 'unavailable' });
  });

  it('respects deadline during the second version lookup', async () => {
    let lookupCalls = 0;
    const connector: Connector = {
      async *query(leg, { signal }) {
        if ('statement' in leg.call && leg.call.statement.includes('part_versions')) {
          lookupCalls += 1;
          if (lookupCalls === 1) { yield { ver: 'v2' }; return; }
          await new Promise<void>((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(new Error('timeout')), { once: true });
          });
        } else {
          yield { room: 'RA1', ts: '2026-09-25 00:05:00', state: 'RUN' };
        }
      },
    };
    // timeoutMs = 2050 gives > 2000ms for first lookup and data, then expires during second lookup
    await expect(runWithConnector(connector, undefined, undefined, 2050)).rejects.toMatchObject({ kind: 'timeout' });
  });

  it('fails the whole part on one row outside Scope with no row value in error or log', async () => {
    const logs: RoutingLog[] = [];
    const secretMarker = 'SECRET-ROOM-LEAK-999';
    const connector: Connector = {
      async *query(leg) {
        if ('statement' in leg.call && leg.call.statement.includes('part_versions')) {
          yield { ver: 'v2' };
        } else {
          yield { room: 'RA1', ts: '2026-09-25 00:05:00', state: 'RUN' };
          yield { room: secretMarker, ts: '2026-09-25 00:06:00', state: 'IDLE' };
        }
      },
    };
    let caught: unknown;
    try {
      await runWithConnector(connector, (entry) => logs.push(entry));
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(MenuUpstreamError);
    expect((caught as MenuUpstreamError).kind).toBe('unavailable');
    expect((caught as Error).message).not.toContain(secretMarker);
    expect(JSON.stringify(logs)).not.toContain(secretMarker);
  });
});

describe('row cap and columns packing in runQuery and forwarder', () => {
  function runWithRows(rows: unknown[], maxRows = 2, dictionary: readonly string[] = ['state']) {
    const declaration: MenuEndpointDeclaration = {
      spec: chunkSpec({ limits: { maxRows }, columns: { dictionary } }),
      authorize: async () => true,
      validate: () => ({ ok: true }),
      handle: async () => ({ outcome: rows.length ? 'ok' : 'empty', data: rows, rowsRead: rows.length }),
    };
    const registry = createMenuDispatchRegistry([{ endpoints: [declaration] }], { scopeResolver: SCOPE_RESOLVER });
    const shape = judgeQueryShape({
      endpoint: 'syn.bars',
      context: { scopeId: 'SITE-A', ...PERIOD },
      params: { from: '2026-09-25T00:00:00', to: '2026-09-25T00:30:00', version: 'v1' },
    }, registry);
    if (!shape.ok) throw new Error(shape.message);
    return runQuery(shape, ACTOR, 'corr-2');
  }

  it('passes at maxRows with packed columns and returns too_large with null data at maxRows + 1', async () => {
    const atCap = await runWithRows([
      { ts: 1, state: 'RUN' },
      { ts: 2, state: 'IDLE' },
    ], 2);
    expect(atCap.outcome).toBe('ok');
    expect(atCap.data).toEqual({
      count: 2,
      columns: { ts: [1, 2], state: { values: ['RUN', 'IDLE'], at: [0, 1] } },
    });

    const overCap = await runWithRows([
      { ts: 1, state: 'RUN' },
      { ts: 2, state: 'IDLE' },
      { ts: 3, state: 'RUN' },
    ], 2);
    expect(overCap.outcome).toBe('too_large');
    expect(overCap.data).toBeNull();
  });

  it('packs column order, dictionary order, nulls, __proto__/constructor, and zero rows', async () => {
    const row1 = JSON.parse('{"z":1,"state":"IDLE","__proto__":"p1","constructor":"c1"}');
    const row2 = JSON.parse('{"state":null,"z":2,"__proto__":"p2","constructor":"c2"}');
    const row3 = JSON.parse('{"z":3,"state":"IDLE","__proto__":"p1","constructor":"c1"}');
    const res = await runWithRows([row1, row2, row3], 10, ['state', '__proto__']);
    expect(res.outcome).toBe('ok');
    const data = res.data as { count: number; columns: Record<string, unknown> };
    expect(Object.keys(data.columns)).toEqual(['z', 'state', '__proto__', 'constructor']);
    expect(Object.getPrototypeOf(data.columns)).toBe(Object.prototype);
    expect(data).toEqual(packColumnarRows([row1, row2, row3], { dictionary: ['state', '__proto__'] }));

    const empty = await runWithRows([], 10);
    expect(empty.outcome).toBe('empty');
    expect(empty.data).toEqual({ count: 0, columns: {} });
  });

  it('fails as unavailable when rows have uneven own keys', async () => {
    await expect(runWithRows([{ a: 1, b: 2 }, { a: 1, c: 3 }], 10)).rejects.toMatchObject({ kind: 'unavailable' });
  });

  it('validates envelope upstream columnar shape in forwarder', async () => {
    const signer = { sign: () => 'tok' };
    const callForwarder = (payload: unknown) => createMenuForwarder({
      baseUrl: 'https://upstream.example',
      timeoutMs: 5000,
      signer,
      fetch: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ outcome: 'ok', data: payload, assessments: [], trust: null, correlationId: 'corr-env' }),
      }),
    }).forward({
      endpointId: 'syn.bars',
      path: '/bars',
      args: { actor: ACTOR, scopes: [], sessionVersion: async () => 'sv-1', context: {}, params: {}, correlationId: 'corr-env' },
      columns: { dictionary: ['state'] },
    });

    const ok = await callForwarder({ count: 2, columns: { ts: [1, 2], state: { values: ['RUN'], at: [0, 0] } } });
    expect(ok.outcome).toBe('ok');
    expect(ok.preColumnar).toBe(true);

    // Wrong column length
    await expect(callForwarder({ count: 2, columns: { ts: [1] } })).rejects.toMatchObject({ kind: 'unavailable' });
    // Dictionary index out of bounds
    await expect(callForwarder({ count: 1, columns: { state: { values: ['RUN'], at: [1] } } })).rejects.toMatchObject({ kind: 'unavailable' });
  });

  it('boots a chunk + columns endpoint without maxRows on an envelope destination and validates its column answer', async () => {
    const bundle: DeclarationBundle = {
      endpoints: [{
        id: 'syn.bars',
        menuId: 'syn',
        paramKeys: ['from', 'to', 'version'],
        permission: 'syn:view',
        requiresScope: true,
        context: { time: 'apply' },
        kinds: ['coverage'],
        mergeTimeDomain: false,
        chunk: { maxMinutes: 30 },
        columns: { dictionary: ['state'] },
      }],
      actions: [],
      permissions: [{ permission: 'syn:view', capability: 'workspace.read' }],
      targets: { 'env-1': { kind: 'http', baseUrl: 'https://upstream.example' } },
      endpointOwners: {
        'syn.bars': {
          unroutedRooms: 'error',
          routes: [{ sites: ['SITE-A'], targets: ['env-1'] }],
          call: { mode: 'envelope' },
        },
      },
    };
    let upstreamPayload: unknown = {
      count: 2,
      columns: { ts: [1000, 2000], state: { values: ['RUN'], at: [0, 0] } },
    };
    const forwarder = createMenuForwarder({
      baseUrl: 'https://default.example',
      timeoutMs: 5000,
      signer: { sign: () => 'tok' },
      fetch: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ outcome: 'ok', data: upstreamPayload, assessments: [], trust: null, correlationId: 'corr-env-chunk' }),
      }),
    });
    const contribution = declaredContribution({
      bundle,
      snapshot: menuSnapshotFor(bundle),
      forwarder,
      checkService: stubCheckService(true),
    });
    const registry = createMenuDispatchRegistry([contribution], { scopeResolver: SCOPE_RESOLVER });
    const shape = judgeQueryShape({
      endpoint: 'syn.bars',
      context: { scopeId: 'SITE-A', ...PERIOD },
      params: { from: '2026-09-25T00:00:00', to: '2026-09-25T00:30:00', version: 'v1' },
    }, registry);
    if (!shape.ok) throw new Error(shape.message);

    const ok = await runQuery(shape, ACTOR, 'corr-env-chunk', undefined, async () => 'sv-1');
    expect(ok.outcome).toBe('ok');
    expect(ok.data).toEqual(upstreamPayload);

    upstreamPayload = { count: 2, columns: { ts: [1000] } };
    await expect(runQuery(shape, ACTOR, 'corr-env-chunk', undefined, async () => 'sv-1')).rejects.toMatchObject({ kind: 'unavailable' });
  });
});

describe('wallclockMs projection', () => {
  const call: Call = {
    statement: 'SELECT ts FROM t',
    params: {},
    response: { fields: { ts: { from: '/ts', type: 'wallclockMs' } } },
  };

  it.each([
    ['no fraction', '2026-09-25 12:34:56', Date.UTC(2026, 8, 25, 12, 34, 56, 0)],
    ['1 digit', '2026-09-25T12:34:56.5', Date.UTC(2026, 8, 25, 12, 34, 56, 500)],
    ['3 digits', '2026-09-25T12:34:56.123', Date.UTC(2026, 8, 25, 12, 34, 56, 123)],
    ['7 digits', '2026-09-25 12:34:56.1234567', Date.UTC(2026, 8, 25, 12, 34, 56, 123)],
    ['999.9ms cut not rounded', '2026-09-25T12:34:56.9999', Date.UTC(2026, 8, 25, 12, 34, 56, 999)],
    ['null preserved', null, null],
  ])('projects %s', (_label, input, expected) => {
    expect(projectRow({ ts: input }, call)).toEqual({ ts: expected });
  });

  it.each([
    ['impossible date 02-30', '2026-02-30T12:00:00'],
    ['UTC Z zone', '2026-09-25T12:34:56Z'],
    ['offset zone', '2026-09-25T12:34:56+09:00'],
    ['trailing dot', '2026-09-25T12:34:56.'],
  ])('refuses %s as unavailable', (_label, input) => {
    expect(() => projectRow({ ts: input }, call)).toThrow(MenuUpstreamError);
  });
});

describe('boot refusals for 1, 2, 3', () => {
  const mkDecl = (spec: EndpointDeclarationSpec): MenuEndpointDeclaration => ({
    spec,
    authorize: async () => true,
    validate: () => ({ ok: true }),
    handle: async () => ({ outcome: 'empty', data: [] }),
  });

  it.each([
    ['chunk without context.time apply', chunkSpec({ context: {} }), /context\.time = apply/],
    ['chunk without from paramKey', chunkSpec({ paramKeys: ['to', 'version'] }), /paramKey from/],
    ['chunk without to paramKey', chunkSpec({ paramKeys: ['from', 'version'] }), /paramKey to/],
    ['chunk without version paramKey', chunkSpec({ paramKeys: ['from', 'to'] }), /paramKey version/],
    ['chunk with paging key', chunkSpec({ paramKeys: ['from', 'to', 'version', 'page'] }), /paged endpoint/],
    ['chunk with non-positive maxMinutes', chunkSpec({ chunk: { maxMinutes: 0 } }), /maxMinutes/],
    ['columns with paging key', {
      id: 'syn.bars',
      menuId: 'syn',
      paramKeys: ['page', 'pageSize'],
      permission: 'syn:view',
      requiresScope: true,
      context: { time: 'apply' },
      mergeTimeDomain: false,
      columns: { dictionary: ['state'] },
    } satisfies EndpointDeclarationSpec, /columns is refused on a paged endpoint/],
  ])('registry refuses %s', (_label, spec, pattern) => {
    expect(() => createMenuDispatchRegistry([{ endpoints: [mkDecl(spec)] }], { scopeResolver: SCOPE_RESOLVER }))
      .toThrowError(MenuDispatchRegistrationError);
    expect(() => createMenuDispatchRegistry([{ endpoints: [mkDecl(spec)] }], { scopeResolver: SCOPE_RESOLVER }))
      .toThrowError(pattern);
  });

  it.each([
    ['core chunk without versionCheck', () => chunkBundle({ versionCheck: undefined }), /needs versionCheck/],
    ['versionCheck on non-chunk endpoint', () => chunkBundle({}, { chunk: undefined }), /versionCheck is only allowed/],
    ['envelope versionCheck.lookup', () => chunkBundle({ versionCheck: { lookup: { mode: 'envelope' }, field: '/ver' } }), /non-envelope/],
    ['chunk with merge', () => chunkBundle({ merge: { sort: [{ field: 'ts', direction: 'asc', unique: true }] } }), /merge is refused on a chunk endpoint/],
    ['chunk with drop-rows', () => chunkBundle({ scopeCheck: { mode: 'drop-rows', roomField: '/room' } }), /drop-rows is refused on a chunk endpoint/],
    ['chunk with >1 target on route', () => {
      const b = chunkBundle({ routes: [{ sites: ['SITE-A'], rooms: ['RA1'], targets: ['tgt-1', 'tgt-2'] }] });
      return { ...b, targets: { ...b.targets, 'tgt-2': b.targets['tgt-1'] } };
    }, /may select only one target/],
    ['chunk with 2 routes for same Site', () => chunkBundle({
      routes: [
        { sites: ['SITE-A'], rooms: ['RA1'], targets: ['tgt-1'] },
        { sites: ['SITE-A'], rooms: ['RA2'], targets: ['tgt-1'] },
      ],
    }), /may select only one target/],
  ])('bundle validation refuses %s', (_label, build, pattern) => {
    expect(() => validateDeclarationBundle(build())).toThrow(pattern);
  });

  it('routedBootProblems refuses postgres procedure in versionCheck.lookup', () => {
    const bundle = validateDeclarationBundle(chunkBundle({
      versionCheck: {
        lookup: { procedure: 'syn.get_version', args: { from: 'params.from' } },
        field: '/ver',
      },
    })) as DeclarationBundle;
    const problems = routedBootProblems(bundle, { sql: () => ({ async *query() {} }) });
    expect(problems.join('\n')).toMatch(/procedure calls are not available for dialect postgres/);
  });
});
