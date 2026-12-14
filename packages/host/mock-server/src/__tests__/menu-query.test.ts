import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { defineEndpoint, type Capability, type ContextKey, type EndpointSpec, type MenuMeta, type MenuQuery, type Permission, groupId, menuPermission } from '@ap/contracts';
import { createMockAdapter } from '../adapter';
import { defineMockEndpoint, MockRegistrationError, MockRequestError, serveEndpoint, type AnyMockEndpoint, type MockEndpoint } from '../query/endpoints';
import { EQUIPMENT, type RoleId } from '../world';
import { getRole, setEndpointOutcome, setRole, setScenario, subscribeServer } from '../server';

type Params = { term: string; page?: number };

it('keeps default endpoint handlers and probe samples synchronous', () => {
  type Endpoint = MockEndpoint<Params, string>;
  expectTypeOf<Endpoint['handle']>().returns.toEqualTypeOf<string>();
  expectTypeOf<NonNullable<Endpoint['probeSample']>>().returns.toEqualTypeOf<string>();
});

const PERIOD = { from: '2026-09-25T09:00:00', to: '2026-09-26T09:00:00' };
const allUnsupported: Record<ContextKey, Capability> = {
  time: 'unsupported', roomNames: 'unsupported', line: 'unsupported', prcGroup: 'unsupported', condition: 'unsupported', selection: 'unsupported',
  lot: 'unsupported', ppid: 'unsupported', recipe: 'unsupported', metric: 'unsupported',
};

function menuMeta(o: Partial<Pick<MenuMeta, 'id' | 'permission' | 'requiresScope' | 'context'>> = {}): MenuMeta {
  return {
    id: o.id ?? 'owner',
    group: groupId('analytics'),
    label: { ko: '메뉴', en: 'Menu' },
    description: { ko: '', en: '' },
    path: '/owner',
    permission: o.permission ?? 'platform:view',
    requiresScope: o.requiresScope ?? true,
    context: { ...allUnsupported, time: 'apply', ...o.context },
    pageType: 'analysis',
    features: { export: false, savedView: false, annotate: false, compare: false },
    pageKeys: [],
  };
}

const registry = {
  menus: [menuMeta(), menuMeta({ id: 'permission-source', permission: 'notice:view', requiresScope: false })],
};

function makeSpec(id = 'analytics.detail', o: Partial<EndpointSpec<Params, unknown>> = {}): EndpointSpec<Params, unknown> {
  return defineEndpoint<Params, unknown>({
    id,
    menuId: 'owner',
    paramKeys: { term: true, page: true },
    permission: 'platform:view',
    requiresScope: true,
    context: { time: 'apply' },
    kinds: ['collection', 'coverage'],
    mergeTimeDomain: false,
    ...o,
  });
}

function mockEndpoint(
  spec: EndpointSpec<Params, unknown>,
  handle: MockEndpoint<Params, unknown>['handle'] = ({ equipment }) => ({ ids: equipment.map(row => row.equipmentId) }),
): AnyMockEndpoint {
  return defineMockEndpoint(spec, { handle });
}

function request(
  endpoint = 'analytics.detail',
  context: Record<string, unknown> = { scopeId: 'MEM', ...PERIOD },
  params: Record<string, unknown> = { term: 'probe' },
) {
  return { endpoint, context, params };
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

it('applies an endpoint fixed-equipment cap after checking access and leaves an uncapped endpoint alone', async () => {
  const context = { time: 'apply', selection: 'apply' } as const;
  const spec = makeSpec('analytics.detail', { context, permission: menuPermission('analytics:view') });
  const endpoint = { ...mockEndpoint(spec), maxFixedEquipment: 1 };
  const uncapped = mockEndpoint(makeSpec('analytics.uncapped', { context }));
  const endpoints = new Map([[spec.id, endpoint], [uncapped.spec.id, uncapped]]);
  const selection = ['PHOTO0103', 'PHOTO0105'];
  const cappedRequest = request(spec.id, { scopeId: 'MEM', ...PERIOD, selection });
  const options = { role: 'engineer', latency: 0 } as const;
  const refused = await serveEndpoint(endpoints, cappedRequest, undefined, options);
  expect(refused).toMatchObject({ outcome: 'too_large', data: null, message: 'fixed_equipment_limit: 2/1' });
  expect(await serveEndpoint(endpoints, cappedRequest, undefined, { ...options, role: 'viewer' })).toMatchObject({ outcome: 'forbidden' });
  const unrestricted = await serveEndpoint(endpoints, { ...cappedRequest, endpoint: uncapped.spec.id }, undefined, options);
  expect(unrestricted).toMatchObject({ outcome: 'ok', data: { ids: selection } });
});

it('judges a declared limits.maxEquipment on the equipment the server resolved when the named Selection is within it (#4057)', async () => {
  const context = { time: 'apply', selection: 'apply' } as const;
  const spec = makeSpec('analytics.detail', { context, limits: { maxEquipment: 2 } });
  const endpoints = new Map([[spec.id, mockEndpoint(spec)]]);
  const read = (selection: string[] | null) => serveEndpoint(endpoints, request(spec.id, { scopeId: 'MEM', ...PERIOD, selection }), undefined, { role: 'engineer', latency: 0 });
  const two = ['PHOTO0103', 'PHOTO0105'];
  expect(await read(two)).toMatchObject({ outcome: 'ok', data: { ids: two } });
  expect(await read([...two, 'PHOTO0107'])).toMatchObject({ outcome: 'too_large', data: null, message: 'fixed_equipment_limit: 3/2' });
  // No selection: every granted equipment is resolved, far over the limit.
  const all = await read(null);
  expect(all).toMatchObject({ outcome: 'too_large', data: null });
  expect(all.message).toMatch(/^fixed_equipment_limit: \d+\/2$/);
});

it('refuses a named Selection over limits.maxEquipment even when the condition narrows it within the limit (#4057)', async () => {
  const context = { time: 'apply', selection: 'apply', line: 'apply' } as const;
  const spec = makeSpec('analytics.detail', { context, limits: { maxEquipment: 2 } });
  const endpoints = new Map([[spec.id, mockEndpoint(spec)]]);
  // Three named units; no line selected resolves none of them, which the Platform core cannot know before refusing.
  const selection = ['PHOTO0103', 'PHOTO0105', 'PHOTO0107'];
  const read = (lineNames: string[]) => serveEndpoint(endpoints, request(spec.id, { scopeId: 'MEM', ...PERIOD, selection, lineNames }), undefined, { role: 'engineer', latency: 0 });
  expect(await read([])).toMatchObject({ outcome: 'too_large', data: null, message: 'fixed_equipment_limit: 3/2' });
});

it.each(['empty', 'too_large', 'forbidden'] as const)('overrides only the named endpoint with %s until cleared', async outcome => {
  const target = makeSpec();
  const peer = makeSpec('analytics.peer');
  const endpoints = new Map([[target.id, mockEndpoint(target)], [peer.id, { ...mockEndpoint(peer), mart: false }]]);
  const read = (id: string) => serveEndpoint(endpoints, request(id), undefined, { role: 'engineer', latency: 0 });
  const listener = vi.fn();
  const unsubscribe = subscribeServer(listener);
  try {
    setEndpointOutcome(peer.id, outcome);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(await read(peer.id)).toMatchObject({ outcome, data: null });
    expect((await read(target.id)).outcome).toBe('ok');
    if (outcome === 'empty') {
      expect((await read(peer.id)).assessments.map(assessment => assessment.kind)).toEqual(peer.kinds);
    }
    setScenario('error');
    expect((await read(peer.id)).outcome).toBe(outcome);
    expect((await read(target.id)).outcome).toBe('error');
    setScenario('normal');
    listener.mockClear();
    setEndpointOutcome(peer.id, null);
    expect(listener).toHaveBeenCalledTimes(1);
    expect((await read(peer.id)).outcome).toBe('ok');
  } finally {
    unsubscribe();
    setEndpointOutcome(peer.id, null);
  }
});

it.each(['ok', 'error'] as const)('preserves the next mart read when forcing over a partial %s turn', async turn => {
  const target = makeSpec();
  const peer = makeSpec('analytics.peer');
  const endpoints = new Map([[target.id, mockEndpoint(target)], [peer.id, mockEndpoint(peer)]]);
  const read = async (id: string) => (await serveEndpoint(endpoints, request(id), undefined, { role: 'engineer', latency: 0 })).outcome;
  setScenario('partial');
  // The global counter may already be on either turn.
  if (await read(target.id) !== turn) expect(await read(target.id)).toBe(turn);
  const next = await read(peer.id);
  expect([turn, next].sort()).toEqual(['error', 'ok']);
  try {
    setEndpointOutcome(target.id, 'forbidden');
    expect(await read(target.id)).toBe('forbidden');
    expect(await read(peer.id)).toBe(next);
  } finally {
    setEndpointOutcome(target.id, null);
  }
});

it('keeps the explicit empty-set envelope when empty is forced on a declared mart read', async () => {
  const spec = makeSpec('analytics.detail', { context: { time: 'apply', selection: 'apply' } });
  const handle = vi.fn(() => ({ ids: [] }));
  const endpoints = new Map([[spec.id, mockEndpoint(spec, handle)]]);
  try {
    setEndpointOutcome(spec.id, 'empty');
    const reply = await serveEndpoint(endpoints, request(spec.id, { scopeId: 'MEM', ...PERIOD, selection: [] }), undefined, { role: 'engineer', latency: 0 });
    expect(reply).toMatchObject({ outcome: 'empty', data: null, assessments: [], trust: null });
    expect(handle).not.toHaveBeenCalled();
  } finally {
    setEndpointOutcome(spec.id, null);
  }
});

describe('serveEndpoint request validation', () => {
  const endpoint = mockEndpoint(makeSpec());
  const endpoints = new Map<string, AnyMockEndpoint>([[endpoint.spec.id, endpoint]]);

  it.each(['permission', 'kinds'])('rejects a top-level %s key', async key => {
    const result = await serveEndpoint(endpoints, { ...request(), [key]: 'client-controlled' }, undefined, { role: 'engineer', latency: 0 });
    expect(result.outcome).toBe('error');
    expect(result.message).toContain(key);
    expect(result.data).toBeNull();
    expect(result.assessments).toEqual([]);
    expect(result.trust).toBeNull();
    expect(result.correlationId).toMatch(/^corr-/);
  });

  it('rejects an unregistered endpoint id', async () => {
    const result = await serveEndpoint(endpoints, request('analytics.missing'), undefined, { role: 'engineer', latency: 0 });
    expect(result.outcome).toBe('error');
    expect(result.message).toContain('unknown endpoint analytics.missing');
  });

  it('rejects params and Context keys outside their allow-lists', async () => {
    const badParams = await serveEndpoint(endpoints, request('analytics.detail', { scopeId: 'MEM' }, { term: 'probe', debug: true }), undefined, { role: 'engineer', latency: 0 });
    expect(badParams.outcome).toBe('error');
    expect(badParams.message).toContain('debug');

    const badContext = await serveEndpoint(endpoints, request('analytics.detail', { scopeId: 'MEM', foo: 'bar' }), undefined, { role: 'engineer', latency: 0 });
    expect(badContext.outcome).toBe('error');
    expect(badContext.message).toContain('foo');
  });

  it('rejects a non-applied roomNames key on a scope-required reference-only endpoint before permission', async () => {
    const spec = makeSpec('analytics.execution-detail', { permission: menuPermission('analytics:view'), context: {} });
    const handle = vi.fn(() => ({ ok: true }));
    const endpoint = mockEndpoint(spec, handle);
    const result = await serveEndpoint(
      new Map([[spec.id, endpoint]]),
      request(spec.id, { scopeId: 'MEM', roomNames: ['X'] }),
      undefined,
      { role: 'viewer', latency: 200 },
    );

    expect(result.outcome).toBe('error');
    expect(result.message).toContain('context key roomNames is not applied by analytics.execution-detail');
    expect(handle).not.toHaveBeenCalled();
  });

  it('rejects a non-applied selection key on an endpoint that applies only time', async () => {
    const spec = makeSpec('analytics.time-only');
    const result = await serveEndpoint(
      new Map([[spec.id, mockEndpoint(spec)]]),
      request(spec.id, { scopeId: 'MEM', ...PERIOD, selection: [] }),
      undefined,
      { role: 'engineer', latency: 0 },
    );

    expect(result.outcome).toBe('error');
    expect(result.message).toContain('context key selection is not applied by analytics.time-only');
  });

  it('rejects scopeId on an endpoint that does not require scope', async () => {
    const spec = makeSpec('analytics.unscoped', { requiresScope: false, context: {} });
    const result = await serveEndpoint(
      new Map([[spec.id, mockEndpoint(spec)]]),
      request(spec.id, { scopeId: 'MEM' }),
      undefined,
      { role: 'engineer', latency: 0 },
    );

    expect(result.outcome).toBe('error');
    expect(result.message).toContain('context key scopeId is not applied by analytics.unscoped');
  });

  it('rejects an applied time key that is absent', async () => {
    const spec = makeSpec('analytics.missing-to');
    const result = await serveEndpoint(
      new Map([[spec.id, mockEndpoint(spec)]]),
      request(spec.id, { scopeId: 'MEM', from: PERIOD.from }),
      undefined,
      { role: 'engineer', latency: 0 },
    );

    expect(result.outcome).toBe('error');
    expect(result.message).toContain('to');
  });

  it('rejects an absent from key when time is applied', async () => {
    const spec = makeSpec('analytics.missing-from');
    const result = await serveEndpoint(
      new Map([[spec.id, mockEndpoint(spec)]]),
      request(spec.id, { scopeId: 'MEM', to: PERIOD.to }),
      undefined,
      { role: 'engineer', latency: 0 },
    );

    expect(result.outcome).toBe('error');
    expect(result.message).toContain('from');
  });

  it('rejects a null to key when time is applied', async () => {
    const spec = makeSpec('analytics.null-to');
    const result = await serveEndpoint(
      new Map([[spec.id, mockEndpoint(spec)]]),
      request(spec.id, { scopeId: 'MEM', from: PERIOD.from, to: null }),
      undefined,
      { role: 'engineer', latency: 0 },
    );

    expect(result.outcome).toBe('error');
    expect(result.message).toContain('to');
  });

  it('rejects an absent scopeId key on a scope-required endpoint', async () => {
    const spec = makeSpec('analytics.missing-scope');
    const result = await serveEndpoint(
      new Map([[spec.id, mockEndpoint(spec)]]),
      request(spec.id, PERIOD),
      undefined,
      { role: 'engineer', latency: 0 },
    );

    expect(result.outcome).toBe('error');
    expect(result.message).toContain('scopeId');
  });

  it('allows a present null scopeId to reach the scope check', async () => {
    const spec = makeSpec('analytics.null-scope');
    const result = await serveEndpoint(
      new Map([[spec.id, mockEndpoint(spec)]]),
      request(spec.id, { scopeId: null, ...PERIOD }),
      undefined,
      { role: 'engineer', latency: 0 },
    );

    expect(result.outcome).toBe('forbidden');
  });

  it('rejects an absent applied roomNames key', async () => {
    const spec = makeSpec('analytics.missing-room', { context: { roomNames: 'apply' } });
    const result = await serveEndpoint(
      new Map([[spec.id, mockEndpoint(spec)]]),
      request(spec.id, { scopeId: 'MEM' }),
      undefined,
      { role: 'engineer', latency: 0 },
    );

    expect(result.outcome).toBe('error');
    expect(result.message).toContain('roomNames');
  });

  it('allows null roomNames when the applied key is present', async () => {
    const spec = makeSpec('analytics.null-room', { context: { roomNames: 'apply' } });
    const result = await serveEndpoint(
      new Map([[spec.id, mockEndpoint(spec)]]),
      request(spec.id, { scopeId: 'MEM', roomNames: null }),
      undefined,
      { role: 'engineer', latency: 0 },
    );

    expect(result.outcome).toBe('ok');
  });

  it('requires both projected metric keys', async () => {
    const spec = makeSpec('analytics.partial-metric', { context: { metric: 'apply' } });
    const result = await serveEndpoint(
      new Map([[spec.id, mockEndpoint(spec)]]),
      request(spec.id, { scopeId: 'MEM', metricId: 'cycleTime' }),
      undefined,
      { role: 'engineer', latency: 0 },
    );

    expect(result.outcome).toBe('error');
    expect(result.message).toContain('metricVersion');
  });

  it('rejects a metric version without a metric id', async () => {
    const spec = makeSpec('analytics.version-without-id', { context: { metric: 'apply' } });
    const result = await serveEndpoint(
      new Map([[spec.id, mockEndpoint(spec)]]),
      request(spec.id, { scopeId: 'MEM', metricId: null, metricVersion: '3' }),
      undefined,
      { role: 'engineer', latency: 0 },
    );

    expect(result.outcome).toBe('error');
    expect(result.message).toContain('context key metricVersion requires metricId');
  });

  it('allows a metric id with a null version (initialization entry)', async () => {
    const spec = makeSpec('analytics.id-without-version', { context: { metric: 'apply' } });
    const result = await serveEndpoint(
      new Map([[spec.id, mockEndpoint(spec)]]),
      request(spec.id, { scopeId: 'MEM', metricId: 'cycleTime', metricVersion: null }),
      undefined,
      { role: 'engineer', latency: 0 },
    );

    expect(result.outcome).toBe('ok');
  });

  it('rejects an in-process undefined applied key like an absent wire key', async () => {
    const spec = makeSpec('analytics.undefined-scope');
    const result = await serveEndpoint(
      new Map([[spec.id, mockEndpoint(spec)]]),
      request(spec.id, { scopeId: undefined, ...PERIOD }),
      undefined,
      { role: 'engineer', latency: 0 },
    );

    expect(result.outcome).toBe('error');
    expect(result.message).toContain('missing context key scopeId');
  });
});

describe('serveEndpoint declaration pipeline', () => {
  it('keeps non-applied Context neutral when a request matches the endpoint projection', async () => {
    const spec = makeSpec('analytics.execution-detail', { context: {} });
    const handle = vi.fn(({ equipment }: Parameters<MockEndpoint<Params, unknown>['handle']>[0]) => ({ ids: equipment.map(row => row.equipmentId) }));
    const endpoint = mockEndpoint(spec, handle);
    const endpoints = new Map<string, AnyMockEndpoint>([[spec.id, endpoint]]);

    const response = await serveEndpoint(endpoints, request(spec.id, { scopeId: 'MEM' }), undefined, { role: 'engineer', latency: 0 });

    expect(response.outcome).toBe('ok');
    const received = handle.mock.calls[0][0];
    expect(received.context.roomNames).toBeNull();
    expect(received.context.condition).toBeNull();
    expect(received.context.selection).toBeNull();
  });

  it('resolves declared applied keys and forbids a denied room', async () => {
    const spec = makeSpec('analytics.room-filter', { context: { time: 'apply', roomNames: 'apply' } });
    const endpoint = mockEndpoint(spec);
    const result = await serveEndpoint(new Map([[spec.id, endpoint]]), request(spec.id, { scopeId: 'MEM', ...PERIOD, roomNames: ['DIFF'] }), undefined, { role: 'engineer', latency: 0 });
    expect(result.outcome).toBe('forbidden');
  });

  it('returns one assessment for each declared kind in the declared order', async () => {
    const spec = makeSpec('analytics.ordered-assessments', { kinds: ['coverage', 'collection', 'processing_delay'] });
    const endpoint = mockEndpoint(spec);
    const result = await serveEndpoint(new Map([[spec.id, endpoint]]), request(spec.id), undefined, { role: 'engineer', latency: 0 });
    expect(result.assessments.map(assessment => assessment.kind)).toEqual(spec.kinds);
  });

  it.each(['error', 'too_large'] as const)('checks endpoint permission before the %s scenario', async scenario => {
    const spec = makeSpec('analytics.permission-first', { permission: menuPermission('analytics:view') });
    const endpoint = mockEndpoint(spec);
    setScenario(scenario);
    const result = await serveEndpoint(new Map([[spec.id, endpoint]]), request(spec.id), undefined, { role: 'viewer', latency: 0 });
    expect(result.outcome).toBe('forbidden');
    expect(result.message).toContain('analytics:view');
  });

  it('rejects a params value the endpoint validate hook refuses, before the handler runs (#123)', async () => {
    const spec = makeSpec('analytics.validated', { requiresScope: false, context: {} });
    const handle = vi.fn(() => ({ ok: true }));
    const endpoint = defineMockEndpoint(spec, { handle, validate: ({ params }) => (params.term === 'bad' ? `term ${params.term} is not allowed` : null) });
    const map = new Map([[spec.id, endpoint as AnyMockEndpoint]]);
    const rejected = await serveEndpoint(map, request(spec.id, {}, { term: 'bad' }), undefined, { role: 'engineer', latency: 0 });
    expect(rejected).toMatchObject({ outcome: 'error', message: 'term bad is not allowed', data: null, trust: null, assessments: [] });
    expect(handle).not.toHaveBeenCalled();
    const accepted = await serveEndpoint(map, request(spec.id, {}, { term: 'good' }), undefined, { role: 'engineer', latency: 0 });
    expect(accepted.outcome).toBe('ok');
  });

  it('keeps a throwing validate hook inside the response boundary as an error envelope (#140 review)', async () => {
    const spec = makeSpec('analytics.validate-throws', { requiresScope: false, context: {} });
    const endpoint = defineMockEndpoint(spec, {
      handle: () => ({ ok: true }),
      validate: ({ params }) => ((params as unknown as { term: { trim(): string } }).term.trim() === '' ? 'blank' : null),
    });
    const result = await serveEndpoint(new Map([[spec.id, endpoint as AnyMockEndpoint]]), request(spec.id, {}, { term: 42 }), undefined, { role: 'engineer', latency: 0 });
    expect(result).toMatchObject({ outcome: 'error', data: null, trust: null, assessments: [] });
  });

  it('answers a non-mart endpoint without Data Trust and passes the pinned actor to the handler (#131)', async () => {
    const spec = makeSpec('analytics.nonmart', { requiresScope: false, context: {}, kinds: [] });
    const endpoint = defineMockEndpoint(spec, { mart: false, handle: ({ actor }) => ({ actor }) });
    const result = await serveEndpoint(new Map([[spec.id, endpoint as AnyMockEndpoint]]), request(spec.id, {}, {}), undefined, { role: 'admin', latency: 0 });
    expect(result).toMatchObject({ outcome: 'ok', data: { actor: 'admin' }, trust: null, assessments: [] });
  });

  it('ignores mart dev scenarios on a non-mart endpoint but keeps transport ones', async () => {
    const spec = makeSpec('analytics.nonmart-scenario', { requiresScope: false, context: {}, kinds: [] });
    const map = new Map([[spec.id, defineMockEndpoint(spec, { mart: false, handle: () => ({ rows: 1 }) }) as AnyMockEndpoint]]);
    for (const s of ['empty', 'partial', 'too_large'] as const) {
      setScenario(s);
      expect((await serveEndpoint(map, request(spec.id, {}, {}), undefined, { role: 'engineer', latency: 0 })).outcome).toBe('ok');
    }
    setScenario('error');
    expect((await serveEndpoint(map, request(spec.id, {}, {}), undefined, { role: 'engineer', latency: 0 })).outcome).toBe('error');
    setScenario('normal');
  });

  it('does not quote the period against the limit in the forced too_large scenario (#740 UX-1)', async () => {
    const spec = makeSpec('analytics.forced-too-large', { requiresScope: false, context: {}, kinds: [] });
    const map = new Map([[spec.id, defineMockEndpoint(spec, { handle: () => ({ rows: 1 }) }) as AnyMockEndpoint]]);
    setScenario('too_large');
    const result = await serveEndpoint(map, request(spec.id, {}, {}), undefined, { role: 'engineer', latency: 0 });
    setScenario('normal');
    expect(result).toMatchObject({ outcome: 'too_large', message: '조회 범위가 한도를 넘습니다(시나리오)' });
  });

  it('turns a MockRequestError from the handler into an error envelope with its message', async () => {
    const spec = makeSpec('analytics.refuse', { requiresScope: false, context: {} });
    const endpoint = defineMockEndpoint(spec, { handle: () => { throw new MockRequestError('Invalid cursor'); } });
    const result = await serveEndpoint(new Map([[spec.id, endpoint as AnyMockEndpoint]]), request(spec.id, {}, {}), undefined, { role: 'engineer', latency: 0 });
    expect(result).toMatchObject({ outcome: 'error', message: 'Invalid cursor', data: null, trust: null });
  });

  it('passes params to the handler without changing them', async () => {
    const spec = makeSpec('analytics.params', { requiresScope: false, context: {} });
    const params = { term: 'untouched', page: 4 };
    const handle = vi.fn(({ params: received }: Parameters<MockEndpoint<Params, unknown>['handle']>[0]) => received);
    const endpoint = mockEndpoint(spec, handle);
    const result = await serveEndpoint(new Map([[spec.id, endpoint]]), request(spec.id, {}, params), undefined, { role: 'engineer', latency: 0 });
    expect(result.outcome).toBe('ok');
    expect(handle.mock.calls[0][0].params).toBe(params);
    expect(result.data).toBe(params);
  });

  it('returns an error envelope when an applied roomNames value throws in serve', async () => {
    const spec = makeSpec('analytics.invalid-room-names', { context: { time: 'apply', roomNames: 'apply' } });
    const endpoint = mockEndpoint(spec);
    const result = await serveEndpoint(
      new Map([[spec.id, endpoint]]),
      request(spec.id, { scopeId: 'MEM', ...PERIOD, roomNames: 'PHOTO' }),
      undefined,
      { role: 'engineer', latency: 0 },
    );

    expect(result.outcome).toBe('error');
    expect(result.message).toBe('invalid request context');
    expect(result.data).toBeNull();
    expect(result.assessments).toEqual([]);
    expect(result.trust).toBeNull();
    expect(result.correlationId).toMatch(/^corr-/);
  });

  it('returns an error envelope when an applied invalid time value throws in serve', async () => {
    const spec = makeSpec('analytics.invalid-time', { context: { time: 'apply' } });
    const endpoint = mockEndpoint(spec);
    const result = await serveEndpoint(
      new Map([[spec.id, endpoint]]),
      request(spec.id, { scopeId: 'MEM', from: 'x', to: '2026-09-26T09:00:00' }),
      undefined,
      { role: 'engineer', latency: 0 },
    );

    expect(result.outcome).toBe('error');
    expect(result.message).toBe('invalid request context');
    expect(result.data).toBeNull();
    expect(result.assessments).toEqual([]);
    expect(result.trust).toBeNull();
    expect(result.correlationId).toMatch(/^corr-/);
  });

  it('continues to reject an AbortError from the request signal', async () => {
    const endpoint = mockEndpoint(makeSpec('analytics.aborted'));
    const controller = new AbortController();
    const pending = serveEndpoint(
      new Map([[endpoint.spec.id, endpoint]]),
      request(endpoint.spec.id),
      controller.signal,
      { role: 'engineer', latency: 0 },
    );
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('does not expose scopeId to an unscoped handler when the request matches its projection', async () => {
    const spec = makeSpec('analytics.unscoped', { requiresScope: false, context: {} });
    const handle = vi.fn(({ context }: Parameters<MockEndpoint<Params, unknown>['handle']>[0]) => ({ scopeId: context.scopeId }));
    const endpoint = mockEndpoint(spec, handle);
    const result = await serveEndpoint(
      new Map([[spec.id, endpoint]]),
      request(spec.id, {}),
      undefined,
      { role: 'engineer', latency: 0 },
    );

    expect(result.outcome).toBe('ok');
    expect(handle.mock.calls[0][0].context.scopeId).toBeNull();
  });

  it('attaches endpoint source and metricVersion to the successful trust envelope', async () => {
    const spec = makeSpec('analytics.trusted');
    const endpoint = defineMockEndpoint(spec, {
      handle: () => ({ ok: true }),
      source: 'analytics.hourly',
      metricVersion: () => 'v7',
    });
    const result = await serveEndpoint(
      new Map([[spec.id, endpoint]]),
      request(spec.id),
      undefined,
      { role: 'engineer', latency: 0 },
    );

    expect(result.outcome).toBe('ok');
    expect(result.trust).toMatchObject({ source: 'analytics.hourly', metricVersion: 'v7' });
  });

  it('returns forbidden before evaluating metricVersion for a caller without permission', async () => {
    const spec = makeSpec('analytics.bad-metric-version-forbidden', { permission: menuPermission('analytics:view') });
    const endpoint = defineMockEndpoint(spec, {
      handle: () => ({ ok: true }),
      metricVersion: () => { throw new Error('bad pair'); },
    });
    const result = await serveEndpoint(
      new Map([[spec.id, endpoint]]),
      request(spec.id),
      undefined,
      { role: 'viewer', latency: 0 },
    );

    expect(result.outcome).toBe('forbidden');
    expect(result.message).toContain('analytics:view');
  });

  it('evaluates a throwing metricVersion after the authorized endpoint handler', async () => {
    const spec = makeSpec('analytics.bad-metric-version-authorized', { permission: menuPermission('analytics:view') });
    const handle = vi.fn(() => ({ ok: true }));
    const endpoint = defineMockEndpoint(spec, {
      handle,
      metricVersion: () => { throw new Error('bad pair'); },
    });
    const result = await serveEndpoint(
      new Map([[spec.id, endpoint]]),
      request(spec.id),
      undefined,
      { role: 'engineer', latency: 0 },
    );

    expect(result.outcome).toBe('error');
    expect(result.data).toBeNull();
    expect(handle).toHaveBeenCalledOnce();
  });

  it('passes the request params to metricVersion', async () => {
    const spec = defineEndpoint<{ v: string }, unknown>({
      id: 'analytics.versioned',
      menuId: 'owner',
      paramKeys: { v: true },
      permission: 'platform:view',
      requiresScope: true,
      context: { time: 'apply' },
      kinds: ['collection', 'coverage'],
      mergeTimeDomain: false,
    });
    const endpoint = defineMockEndpoint(spec, {
      handle: () => ({ ok: true }),
      metricVersion: ({ params }) => `v${params.v}`,
    });
    const result = await serveEndpoint(
      new Map([[spec.id, endpoint]]),
      request(spec.id, { scopeId: 'MEM', ...PERIOD }, { v: '9' }),
      undefined,
      { role: 'engineer', latency: 0 },
    );

    expect(result.outcome).toBe('ok');
    expect(result.trust?.metricVersion).toBe('v9');
  });

  describe('sourceLogicVersions', () => {
    const spec = makeSpec('analytics.logic-versions');
    const send = (hook: MockEndpoint<Params, unknown>['sourceLogicVersions'], extra: Partial<MockEndpoint<Params, unknown>> = {}) =>
      serveEndpoint(
        new Map<string, AnyMockEndpoint>([[spec.id, defineMockEndpoint(spec, { handle: () => ({ ok: true }), sourceLogicVersions: hook, ...extra })]]),
        request(spec.id),
        undefined,
        { role: 'engineer', latency: 0 },
      );

    it('attaches the hook value to a mart trust and passes context and params', async () => {
      const hook = vi.fn(() => ['v1.2', 'v1.3']);
      const result = await send(hook);
      expect(result.trust?.sourceLogicVersions).toEqual(['v1.2', 'v1.3']);
      expect(hook).toHaveBeenCalledWith({ context: expect.objectContaining(PERIOD), params: { term: 'probe' } });
    });

    it('omits the key when the endpoint has no hook or the hook returns undefined', async () => {
      for (const hook of [undefined, () => undefined]) {
        const result = await send(hook);
        expect(result.trust).not.toBeNull();
        expect(result.trust).not.toHaveProperty('sourceLogicVersions');
      }
    });

    it('omits the key on an empty answer and on a non-mart endpoint (trust null)', async () => {
      const empty = await send(() => ['v1.2'], { isEmpty: () => true });
      expect(empty.outcome).toBe('empty');
      expect(empty.trust).not.toHaveProperty('sourceLogicVersions');
      const nonMart = await send(() => ['v1.2'], { mart: false });
      expect(nonMart.trust).toBeNull();
    });

    it('omits the key on the malformed dev scenario', async () => {
      setScenario('malformed');
      const result = await send(() => ['v1.2']);
      expect(result.trust).not.toHaveProperty('sourceLogicVersions');
    });
  });

  it('preserves malformed endpoint data without calling its empty predicate', async () => {
    const spec = makeSpec('analytics.malformed-empty-check');
    const isEmpty = vi.fn((data: unknown) => (data as { total: number }).total === 0);
    const endpoint = defineMockEndpoint(spec, {
      handle: () => ({ total: 7 }),
      isEmpty,
    });
    const endpoints = new Map([[spec.id, endpoint]]);
    setScenario('malformed');

    const result = await serveEndpoint(
      endpoints,
      request(spec.id),
      undefined,
      { role: 'engineer', latency: 0 },
    );

    expect(result.outcome).toBe('ok');
    expect(result.data).toEqual({});
    expect(isEmpty).not.toHaveBeenCalled();
  });
});

describe('serveEndpoint declared limits.maxRows (#175)', () => {
  // Non-paged row-array endpoint shape; the cap is judged on what the handler returns, not on the page.
  const spec = defineEndpoint<{ term: string }, unknown>({
    id: 'analytics.row-capped',
    menuId: 'owner',
    paramKeys: { term: true },
    permission: 'platform:view',
    requiresScope: true,
    context: { time: 'apply', selection: 'apply' },
    kinds: ['collection', 'coverage'],
    mergeTimeDomain: false,
    limits: { maxRows: 2 },
  });
  const request = (context: Record<string, unknown> = { scopeId: 'MEM', selection: null, ...PERIOD }, params: Record<string, unknown> = { term: 'probe' }): MenuQuery =>
    ({ endpoint: spec.id, context, params });
  const endpointsWith = (handle: MockEndpoint<{ term: string }, unknown>['handle']): ReadonlyMap<string, AnyMockEndpoint> =>
    new Map<string, AnyMockEndpoint>([[spec.id, defineMockEndpoint(spec, { handle })]]);
  const send = (endpoints: ReadonlyMap<string, AnyMockEndpoint>, req: MenuQuery) =>
    serveEndpoint(endpoints, req, undefined, { role: 'engineer', latency: 0 });

  it('answers too_large with no data when the whole handler result exceeds maxRows', async () => {
    const result = await send(endpointsWith(({ equipment }) => equipment.map(e => e.equipmentId)), request());
    expect(result.outcome).toBe('too_large'); // the MEM grant alone resolves to more than 2 rows
    expect(result.data).toBeNull();
    expect(result.message).toContain('over the declared maxRows 2');
  });

  it('answers ok when the handler returns exactly maxRows rows', async () => {
    const selection = EQUIPMENT.filter(e => e.site === 'MEM').slice(0, 2).map(e => e.equipmentId);
    const result = await send(endpointsWith(({ equipment }) => equipment.map(e => e.equipmentId)), request({ scopeId: 'MEM', selection, ...PERIOD }));
    expect(result.outcome).toBe('ok');
    expect(result.data as string[]).toHaveLength(2);
  });

  it('judges what the handler returns, not the resolved equipment count (narrowed through Context selection)', async () => {
    // Three selected rows, the handler narrows to two: 2 rows pass a maxRows of 2 even though the resolved set was 3.
    const selection = EQUIPMENT.filter(e => e.site === 'MEM').slice(0, 3).map(e => e.equipmentId);
    const result = await send(endpointsWith(({ equipment }) => equipment.slice(0, 2).map(e => e.equipmentId)), request({ scopeId: 'MEM', selection, ...PERIOD }));
    expect(result.outcome).toBe('ok');
    expect(result.data as string[]).toHaveLength(2);
  });

  // #173 selection export: the ids travel in params and the handler filters on them; the cap judges the filtered
  // handler output, not the resolved set behind the grant (which alone exceeds the cap here).
  it('judges the ids-filtered handler output, not the resolved equipment count (ids in params)', async () => {
    const idsSpec = defineEndpoint<{ ids: string[] }, unknown>({
      id: 'analytics.ids-capped',
      menuId: 'owner',
      paramKeys: { ids: true },
      permission: 'platform:view',
      requiresScope: true,
      context: { time: 'apply' },
      kinds: ['collection', 'coverage'],
      mergeTimeDomain: false,
      limits: { maxRows: 2 },
    });
    const idsRequest = (params: { ids: string[] }): MenuQuery =>
      ({ endpoint: idsSpec.id, context: { scopeId: 'MEM', ...PERIOD }, params });
    const ids = EQUIPMENT.filter(e => e.site === 'MEM').slice(0, 2).map(e => e.equipmentId);
    const endpoints = new Map<string, AnyMockEndpoint>([[
      idsSpec.id,
      defineMockEndpoint(idsSpec, { handle: ({ equipment, params }) => equipment.filter(e => params.ids.includes(e.equipmentId)).map(e => e.equipmentId) }),
    ]]);
    const result = await serveEndpoint(endpoints, idsRequest({ ids }), undefined, { role: 'engineer', latency: 0 });
    expect(result.outcome).toBe('ok');
    expect(result.data as string[]).toEqual(ids);
  });

  it('leaves the malformed dev scenario alone: the client still receives the malformed ok envelope (#101 boundary drills)', async () => {
    setScenario('malformed');
    const result = await send(endpointsWith(({ equipment }) => equipment.map(e => e.equipmentId)), request());
    expect(result.outcome).toBe('ok');
    expect(result.data).toEqual({});
  });

  it('answers contract error when a maxRows endpoint returns a non-array', async () => {
    const result = await send(endpointsWith(() => ({ rows: [] })), request());
    expect(result.outcome).toBe('error');
    expect(result.data).toBeNull();
    expect(result.message).toContain('maxRows');
  });
});

describe('createMockAdapter registration', () => {
  it('rejects duplicate endpoint ids', () => {
    const spec = makeSpec('analytics.duplicate');
    expect(() => createMockAdapter({ endpoints: [mockEndpoint(spec), mockEndpoint(spec)], registry })).toThrow(MockRegistrationError);
    expect(() => createMockAdapter({ endpoints: [mockEndpoint(spec), mockEndpoint(spec)], registry })).toThrow('analytics.duplicate');
  });

  it('rejects an endpoint whose menu is not registered', () => {
    const spec = makeSpec('analytics.unknown-menu', { menuId: 'missing-menu' });
    expect(() => createMockAdapter({ endpoints: [mockEndpoint(spec)], registry })).toThrow(MockRegistrationError);
    expect(() => createMockAdapter({ endpoints: [mockEndpoint(spec)], registry })).toThrow('analytics.unknown-menu');
  });

  it('rejects a permission name that no menu declares', () => {
    const spec = makeSpec('analytics.unknown-permission', { permission: menuPermission('analytics:view') });
    expect(() => createMockAdapter({ endpoints: [mockEndpoint(spec)], registry })).toThrow(MockRegistrationError);
    expect(() => createMockAdapter({ endpoints: [mockEndpoint(spec)], registry })).toThrow('analytics.unknown-permission');
  });

  it('rejects applied Context that the owning manifest does not apply', () => {
    const spec = makeSpec('analytics.context-mismatch', { context: { time: 'apply', roomNames: 'apply' } });
    expect(() => createMockAdapter({ endpoints: [mockEndpoint(spec)], registry })).toThrow(MockRegistrationError);
    expect(() => createMockAdapter({ endpoints: [mockEndpoint(spec)], registry })).toThrow('analytics.context-mismatch');
  });

  it('rejects an endpoint that removes its owning manifest scope requirement', () => {
    const spec = makeSpec('analytics.scope-weakened', { requiresScope: false });
    expect(() => createMockAdapter({ endpoints: [mockEndpoint(spec)], registry })).toThrow(MockRegistrationError);
    expect(() => createMockAdapter({ endpoints: [mockEndpoint(spec)], registry })).toThrow('analytics.scope-weakened');
  });

  it.each(['roomNames', 'condition', 'selection', 'lot', 'recipe', 'ppid'] as const)(
    'rejects a scope-free endpoint that applies site-bound %s', key => {
      const context = { [key]: 'apply' } as EndpointSpec<Params, unknown>['context'];
      const spec = makeSpec(`analytics.unscoped-${key}`, { requiresScope: false, context });
      const owner = menuMeta({ requiresScope: false, context: { ...allUnsupported, ...context } });

      expect(() => createMockAdapter({ endpoints: [mockEndpoint(spec)], registry: { menus: [owner] } }))
        .toThrow(MockRegistrationError);
      expect(() => createMockAdapter({ endpoints: [mockEndpoint(spec)], registry: { menus: [owner] } }))
        .toThrow(new RegExp(`analytics\\.unscoped-${key}.*${key}`));
    },
  );

  it('rejects maxRows declared on a paged endpoint', () => {
    const spec = makeSpec('analytics.paged-maxrows', { limits: { maxRows: 50_000 } });
    expect(() => createMockAdapter({ endpoints: [mockEndpoint(spec)], registry })).toThrow(MockRegistrationError);
    expect(() => createMockAdapter({ endpoints: [mockEndpoint(spec)], registry })).toThrow(/analytics\.paged-maxrows.*paged/);
  });

  it('rejects maxRows declared on an endpoint with pageSize but no page', () => {
    const spec = makeSpec('analytics.pagesize-maxrows', {
      paramKeys: { term: true, pageSize: true } as unknown as EndpointSpec<Params, unknown>['paramKeys'],
      limits: { maxRows: 50_000 },
    });
    expect(() => createMockAdapter({ endpoints: [mockEndpoint(spec)], registry })).toThrow(MockRegistrationError);
    expect(() => createMockAdapter({ endpoints: [mockEndpoint(spec)], registry })).toThrow(/analytics\.pagesize-maxrows.*paged/);
  });

  // #175 review P3-1: cursor paging bounds rows just like page paging, so the cap is equally meaningless there.
  it('rejects maxRows declared on a cursor-paged endpoint', () => {
    const spec = makeSpec('analytics.cursor-maxrows', {
      paramKeys: { term: true, cursor: true } as unknown as EndpointSpec<Params, unknown>['paramKeys'],
      limits: { maxRows: 50_000 },
    });
    expect(() => createMockAdapter({ endpoints: [mockEndpoint(spec)], registry })).toThrow(MockRegistrationError);
    expect(() => createMockAdapter({ endpoints: [mockEndpoint(spec)], registry })).toThrow(/analytics\.cursor-maxrows.*paged/);
  });

  // Non-paged paramKeys (same as the "accepts" test) so the value check is the only thing these pin (#175 review P3-2c).
  it.each([0, -3, 2.5])('rejects a maxRows that is not a positive integer (%s)', maxRows => {
    const spec = makeSpec('analytics.bad-maxrows', {
      paramKeys: { term: true } as EndpointSpec<Params, unknown>['paramKeys'],
      limits: { maxRows },
    });
    expect(() => createMockAdapter({ endpoints: [mockEndpoint(spec)], registry })).toThrow(MockRegistrationError);
    expect(() => createMockAdapter({ endpoints: [mockEndpoint(spec)], registry })).toThrow('positive integer');
  });

  it('accepts maxRows on a non-paged endpoint', () => {
    const spec = makeSpec('analytics.export-maxrows', {
      paramKeys: { term: true } as EndpointSpec<Params, unknown>['paramKeys'],
      limits: { maxRows: 50_000 },
    });
    expect(() => createMockAdapter({ endpoints: [mockEndpoint(spec)], registry })).not.toThrow();
  });

  it.each([
    [{ limits: { maxEquipment: 0 } }, 'positive integer'],
    [{ limits: { maxEquipment: 1.5 } }, 'positive integer'],
    [{ limits: { maxEquipment: 5 }, requiresScope: false, context: {} }, 'needs requiresScope'],
  ] as const)('rejects maxEquipment declared as %o (#4057)', (over, message) => {
    const spec = makeSpec('analytics.bad-maxequipment', over);
    const owner = menuMeta({ requiresScope: false });
    expect(() => createMockAdapter({ endpoints: [mockEndpoint(spec)], registry: { menus: [owner, ...registry.menus.slice(1)] } })).toThrow(message);
  });

  it('accepts a scope-free endpoint that applies only time', () => {
    const spec = makeSpec('analytics.unscoped-time', { requiresScope: false, context: { time: 'apply' } });
    const owner = menuMeta({ requiresScope: false });
    expect(() => createMockAdapter({ endpoints: [mockEndpoint(spec)], registry: { menus: [owner] } })).not.toThrow();
  });

  it('accepts a scope-free endpoint that applies only metric', () => {
    const context = { metric: 'apply' } as EndpointSpec<Params, unknown>['context'];
    const spec = makeSpec('analytics.unscoped-metric', { requiresScope: false, context });
    const owner = menuMeta({ requiresScope: false, context: { ...allUnsupported, time: 'apply', ...context } });
    expect(() => createMockAdapter({ endpoints: [mockEndpoint(spec)], registry: { menus: [owner] } })).not.toThrow();
  });

  it('accepts an endpoint permission declared by a menu other than its owner', () => {
    const spec = makeSpec('analytics.cross-permission', { permission: 'notice:view' });
    expect(() => createMockAdapter({ endpoints: [mockEndpoint(spec)], registry })).not.toThrow();
  });

  it('routes menuQuery through the same declared endpoint engine', async () => {
    const spec = makeSpec('analytics.adapter-smoke');
    const endpoint = mockEndpoint(spec, ({ params, equipment }) => ({ term: params.term, count: equipment.length }));
    const adapter = createMockAdapter({ endpoints: [endpoint], registry });
    const result = await adapter.menuQuery({ endpoint: spec.id, context: { scopeId: 'MEM', ...PERIOD }, params: { term: 'smoke' } });
    expect(result.outcome).toBe('ok');
    expect(result.data).toEqual({ term: 'smoke', count: expect.any(Number) });
  });
});


describe('endpoint provisional ownership', () => {
  it.each([
    { from: PERIOD.from, to: PERIOD.to, provisional: false },
    { from: '2026-09-01T09:00:00', to: PERIOD.to, provisional: true },
  ])('uses the hook instead of the period verdict: $provisional', async ({ from, to, provisional }) => {
    const spec = makeSpec('analytics.provisional');
    const data = { total: 7 };
    const hook = vi.fn(() => provisional);
    const endpoint = defineMockEndpoint(spec, { handle: () => data, provisional: hook });
    const result = await serveEndpoint(new Map([[spec.id, endpoint]]), request(spec.id, { scopeId: 'MEM', from, to }), undefined, { latency: 0 });
    expect(result.outcome).toBe('ok');
    expect(result.trust?.provisional).toBe(provisional);
    expect(hook).toHaveBeenCalledExactlyOnceWith({ data, params: { term: 'probe' }, context: expect.objectContaining({ scopeId: 'MEM', from, to, selection: null }) });
  });

  it.each([
    { context: { scopeId: 'MEM', ...PERIOD }, applied: true, expected: true },
    { context: { scopeId: 'MEM', from: '2026-09-01T09:00:00', to: PERIOD.to }, applied: true, expected: false },
    { context: { scopeId: 'MEM' }, applied: false, expected: false },
  ])('keeps the period verdict without a hook: $expected ($applied)', async ({ context, applied, expected }) => {
    const spec = makeSpec('analytics.default-provisional', { context: applied ? { time: 'apply' } : {} });
    const endpoint = mockEndpoint(spec);
    const result = await serveEndpoint(new Map([[spec.id, endpoint]]), request(spec.id, context), undefined, { latency: 0 });
    expect(result.outcome).toBe('ok');
    expect(result.trust?.provisional).toBe(expected);
  });

  it.each(['predicate-empty', 'empty', 'error', 'malformed'] as const)('does not call the hook for %s', async scenario => {
    const spec = makeSpec('analytics.skipped-provisional');
    const hook = vi.fn(() => false);
    const endpoint = defineMockEndpoint(spec, { handle: () => ({ total: 0 }), isEmpty: () => scenario === 'predicate-empty', provisional: hook });
    if (scenario !== 'predicate-empty') setScenario(scenario);
    const result = await serveEndpoint(new Map([[spec.id, endpoint]]), request(spec.id), undefined, { latency: 0 });
    expect(result.outcome).toBe(scenario === 'predicate-empty' ? 'empty' : scenario === 'malformed' ? 'ok' : scenario);
    expect(hook).not.toHaveBeenCalled();
    expect(result.trust?.provisional).toBe(scenario === 'error' ? undefined : true);
  });

  it('does not call the hook on a non-mart endpoint, even with the mart empty scenario on', async () => {
    const spec = makeSpec('analytics.nonmart-provisional', { requiresScope: false, context: {}, kinds: [] });
    const hook = vi.fn(() => false);
    const endpoint = defineMockEndpoint(spec, { mart: false, handle: () => ({ total: 7 }), provisional: hook });
    setScenario('empty');
    const result = await serveEndpoint(new Map([[spec.id, endpoint]]), request(spec.id, {}, {}), undefined, { latency: 0 });
    expect(result.outcome).toBe('ok');
    expect(result.data).toEqual({ total: 7 });
    expect(result.trust).toBeNull();
    expect(hook).not.toHaveBeenCalled();
  });
});

describe('Line/PRC and membership basis request filtering (#552)', () => {
  const spec = makeSpec('analytics.multi-axis', { context: { condition: 'apply', line: 'apply', prcGroup: 'apply' } });
  const endpoint = mockEndpoint(spec);
  const endpoints = new Map([[spec.id, endpoint]]);
  it.each([
    ['array Condition', { condition: [] }, 'invalid_condition'],
    ['scalar axis', { condition: { maker: 'X' } }, 'invalid_condition'],
    ['empty Condition', { condition: {} }, 'invalid_condition'],
    ['empty axis array', { condition: { maker: [] } }, 'invalid_condition'],
    ['blank axis value', { condition: { maker: [' '] } }, 'invalid_condition'],
    ['non-string axis value', { condition: { maker: [1] } }, 'invalid_condition'],
    ['scalar Line', { lineNames: 'L10' }, 'invalid request context'],
    ['scalar PRC', { prcGroups: 'P10' }, 'invalid request context'],
    ['blank Line ID', { lineNames: [' '] }, 'invalid request context'],
    ['non-string PRC ID', { prcGroups: [1] }, 'invalid request context'],
    ['invalid basis', { membershipBasis: 'current' }, 'invalid_membership_basis'],
    ['orphan basis', { membershipBasis: 'asOf' }, 'membership_basis_pair'],
  ])('rejects malformed runtime Context: %s', async (_label, patch, message) => {
    const context = { scopeId: 'MEM', condition: null, lineNames: null, prcGroups: null, membershipBasis: null, ...patch };
    const result = await serveEndpoint(endpoints, request(spec.id, context), undefined, { role: 'engineer', latency: 0 });
    expect(result).toMatchObject({ outcome: 'error', data: null, assessments: [], trust: null, message });
    expect(result.correlationId).toBeTruthy();
  });
  it('filters Line and PRC together with a multi-axis map', async () => {
    const row = EQUIPMENT.find(e => e.site === 'MEM' && e.room === 'PHOTO')!;
    const context = { scopeId: 'MEM', condition: { maker: [row.maker], model: [row.model] }, lineNames: [row.line], prcGroups: [row.prcGroup], membershipBasis: null };
    const result = await serveEndpoint(endpoints, request(spec.id, context), undefined, { role: 'engineer', latency: 0 });
    expect(result.outcome).toBe('ok');
    const ids = (result.data as { ids: string[] }).ids;
    expect(ids).toContain(row.equipmentId);
    expect(ids.every(id => EQUIPMENT.some(e => e.equipmentId === id && e.line === row.line && e.prcGroup === row.prcGroup && e.maker === row.maker && e.model === row.model))).toBe(true);
  });
  it('rejects asOf with Condition, accepts PRC-only as current, and rejects orphaned basis', async () => {
    const row = EQUIPMENT.find(e => e.site === 'MEM' && e.room === 'PHOTO')!;
    const context = { scopeId: 'MEM', condition: null, lineNames: null, prcGroups: [row.prcGroup], membershipBasis: 'asOf' };
    const current = await serveEndpoint(endpoints, request(spec.id, { ...context, membershipBasis: null }), undefined, { role: 'engineer', latency: 0 });
    const asOf = await serveEndpoint(endpoints, request(spec.id, context), undefined, { role: 'engineer', latency: 0 });
    expect(asOf.outcome).toBe('ok');
    expect(asOf.data).toEqual(current.data);
    const unsupported = await serveEndpoint(endpoints, request(spec.id, { ...context, condition: { team: [row.team] } }), undefined, { role: 'engineer', latency: 0 });
    expect(unsupported.outcome).toBe('error');
    expect(unsupported.data).toBeNull();
    const orphan = await serveEndpoint(endpoints, request(spec.id, { ...context, prcGroups: null }), undefined, { role: 'engineer', latency: 0 });
    expect(orphan.outcome).toBe('error');
    const empty = await serveEndpoint(endpoints, request(spec.id, { ...context, lineNames: [], membershipBasis: null }), undefined, { role: 'engineer', latency: 0 });
    expect(empty.outcome).toBe('empty');
    expect(empty.assessments).toEqual([]);
  });
});

it('requires declared non-null Context, preserving explicit-empty and the structural projection rule', async () => {
  const spec = makeSpec('required.query', { context: { time: 'apply', selection: 'apply' }, requiredContext: ['selection'] });
  const handle = vi.fn(() => ['result']);
  const endpoints = new Map([[spec.id, mockEndpoint(spec, handle)]]);
  const context = { scopeId: 'MEM', ...PERIOD, selection: null };
  const send = (value: Record<string, unknown>) => serveEndpoint(endpoints, { endpoint: spec.id, context: value, params: { term: '' } }, undefined, { role: 'engineer', latency: 0 });
  expect(await send(context)).toMatchObject({ outcome: 'error', data: null, assessments: [], trust: null, message: expect.stringContaining('required') });
  const { selection: _selection, ...omitted } = context;
  expect(await send(omitted)).toMatchObject({ outcome: 'error', message: expect.stringContaining('missing context key selection') });
  expect(await send({ ...context, selection: [] })).toMatchObject({ outcome: 'empty', assessments: [], trust: null });
  expect(handle).not.toHaveBeenCalled();
  const equipment = EQUIPMENT[0];
  expect(await send({ ...context, scopeId: equipment.site, selection: [equipment.equipmentId] })).toMatchObject({ outcome: 'ok' });
  expect(handle).toHaveBeenCalledTimes(1);
});

it.each(['selection', 'unknown'])('rejects required Context %s outside endpoint apply capabilities', key => {
  const endpoint = mockEndpoint(makeSpec('required.invalid', { requiredContext: [key] as never }));
  expect(() => createMockAdapter({ registry, endpoints: [endpoint] })).toThrow(/required Context.*must be applied/);
});

it('checks required Context for shared projections without imposing equality on auxiliary endpoint subsets', () => {
  const owner = { ...menuMeta(), context: { ...allUnsupported, time: 'apply' as const, selection: 'apply' as const }, query: { mode: 'apply' as const, required: { context: ['selection'] as const } } };
  const list = makeSpec('required.owner', { context: { time: 'apply', selection: 'apply' } });
  expect(() => createMockAdapter({ registry: { menus: [owner] }, endpoints: [mockEndpoint(list)] })).toThrow(/required Context.*selection.*menu/);
  expect(() => createMockAdapter({ registry: { menus: [owner] }, endpoints: [mockEndpoint({ ...list, requiredContext: ['selection'] })] })).not.toThrow();
  expect(() => createMockAdapter({ registry: { menus: [owner] }, endpoints: [mockEndpoint(makeSpec('auxiliary', { context: { time: 'apply' } }))] })).not.toThrow();
});

it('checks requiredAnyContext at registration and before invoking a handler', async () => {
  const owner = {
    ...menuMeta(), context: { ...allUnsupported, time: 'apply', selection: 'apply', roomNames: 'apply' } as const,
    query: { mode: 'apply', required: { anyContext: ['selection', 'roomNames'] } } as const,
  };
  const spec = makeSpec('required.target', { context: { time: 'apply', selection: 'apply', roomNames: 'apply' } });
  const register = (...endpoints: Parameters<typeof createMockAdapter>[0]['endpoints']) =>
    createMockAdapter({ registry: { menus: [owner] }, endpoints });
  expect(() => register(mockEndpoint(spec))).toThrow(/requiredAnyContext.*differs/);
  expect(() => register(mockEndpoint({ ...spec, requiredAnyContext: ['selection'] }))).toThrow(/requiredAnyContext.*differs/);
  expect(() => register(mockEndpoint({ ...spec, context: { time: 'apply', selection: 'apply' } }))).not.toThrow();
  expect(() => register(mockEndpoint({ ...spec, requiredAnyContext: ['roomNames', 'selection'] }))).not.toThrow();

  const handle = vi.fn(() => ['result']);
  const endpoints = new Map([[spec.id, mockEndpoint({ ...spec, requiredAnyContext: ['selection', 'roomNames'] }, handle)]]);
  const send = (selection: string[] | null) => serveEndpoint(endpoints, {
    endpoint: spec.id, context: { scopeId: 'MEM', ...PERIOD, selection, roomNames: null }, params: { term: '' },
  }, undefined, { role: 'engineer', latency: 0 });
  expect(await send(null)).toMatchObject({ outcome: 'error', data: null, assessments: [], trust: null, message: expect.stringContaining('required') });
  expect(await send([])).toMatchObject({ outcome: 'empty' });
  expect(handle).not.toHaveBeenCalled();
});

it('enforces endpoint.requires in addition to spec.permission', async () => {
  const extra = menuPermission('lifecycle:item-decide');
  const spec = defineEndpoint<Record<string, never>, { ok: boolean }>({
    id: 'owner.extraGate', menuId: 'owner', paramKeys: {}, permission: 'platform:view', requiresScope: false,
    context: {}, kinds: [], mergeTimeDomain: false,
  });
  const adapter = createMockAdapter({
    registry: { menus: [menuMeta({ permission: 'platform:view', requiresScope: false })] },
    permissions: ['platform:view', extra],
    endpoints: [defineMockEndpoint(spec, { mart: false, requires: extra, handle: () => ({ ok: true }) })],
    latency: 0,
  });
  const query = { endpoint: spec.id, context: {}, params: {} };

  setRole('engineer');
  expect(await adapter.menuQuery(query)).toMatchObject({ outcome: 'ok', data: { ok: true } });

  setRole('viewer');
  expect(await adapter.menuQuery(query)).toMatchObject({ outcome: 'forbidden', data: null });

  setRole('engineer');
  const perms = adapter.session().user.permissions as Permission[];
  const kept = [...perms];
  perms.splice(0, perms.length, ...kept.filter(p => p !== 'platform:view'));
  try {
    expect(await adapter.menuQuery(query)).toMatchObject({ outcome: 'forbidden', data: null });
  } finally {
    perms.splice(0, perms.length, ...kept);
  }
});

it('uses endpoint response metadata only for a well-formed answer and masks unknown status', async () => {
  const spec = makeSpec('analytics.synthetic');
  const trust = { updatedAt: '2026-09-25T00:00:00Z', dataThrough: null, coverage: 0, provisional: false, source: 'synthetic' };
  const assessments = [
    { kind: 'collection', state: 'unknown', reason: 'source_unavailable' },
    { kind: 'coverage', state: 'clear', statusSource: 'synthetic', observedAt: trust.updatedAt },
  ] as const;
  const responseMetadata = vi.fn(() => ({ trust, assessments: [...assessments] }));
  const endpoint = defineMockEndpoint(spec, { handle: () => ({ rows: [null] }), responseMetadata });
  const map = new Map<string, AnyMockEndpoint>([[spec.id, endpoint]]);
  const ask = () => serveEndpoint(map, request(spec.id));

  expect(await ask()).toMatchObject({ trust, assessments });
  expect(responseMetadata).toHaveBeenCalledWith({ rows: [null] });
  setScenario('unknown_status');
  expect(await ask()).toMatchObject({
    trust: { ...trust, coverage: null },
    assessments: spec.kinds.map(kind => ({ kind, state: 'unknown', reason: 'source_unavailable' })),
  });
  responseMetadata.mockClear();
  setScenario('malformed');
  expect(await ask()).toMatchObject({ outcome: 'ok', trust: null });
  expect(responseMetadata).not.toHaveBeenCalled();
});

it('keeps the engine envelope when a metadata callback returns a wider response', async () => {
  const spec = makeSpec('analytics.wide-metadata');
  const data = { rows: [42] };
  const widerResponse = {
    outcome: 'error', data: null, correlationId: 'callback-id', message: 'callback message', trust: null, assessments: [],
  };
  const endpoint = defineMockEndpoint(spec, { handle: () => data, responseMetadata: () => widerResponse });
  const result = await serveEndpoint(new Map([[spec.id, endpoint]]), request(spec.id), undefined, { latency: 0 });

  expect(result.outcome).toBe('ok');
  expect(result.data).toEqual(data);
  expect(result.correlationId).toMatch(/^corr-/);
  expect(result).not.toHaveProperty('message');
});

it.each(['normal', 'unknown_status'] as const)('uses each declared kind once with incomplete or duplicate evidence (%s)', async scenario => {
  setScenario(scenario);
  const spec = makeSpec('analytics.incomplete-evidence');
  const coverage = { kind: 'coverage', state: 'clear', statusSource: 'synthetic', observedAt: '2026-09-25T00:00:00Z' } as const;
  const assessments = [
    coverage,
    { ...coverage, statusSource: 'duplicate' },
    { kind: 'processing_delay', state: 'unknown', reason: 'check_failed' } as const,
  ];
  const endpoint = defineMockEndpoint(spec, { handle: () => ({ rows: [42] }), responseMetadata: () => ({ trust: null, assessments }) });
  const result = await serveEndpoint(new Map([[spec.id, endpoint]]), request(spec.id), undefined, { latency: 0 });

  expect(result.assessments).toEqual([
    { kind: 'collection', state: 'unknown', reason: 'source_unavailable' },
    scenario === 'normal' ? coverage : { kind: 'coverage', state: 'unknown', reason: 'source_unavailable' },
  ]);
});
