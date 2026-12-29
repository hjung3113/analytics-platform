import { describe, expect, it } from 'vitest';

import { homeNoticesContribution } from '../../menu-query/home-notices.js';
import type { Db } from '../../../db/client.js';
import type { CheckService } from '../../permissions/check-service.js';
import { createMenuDispatchRegistry } from '../registry.js';
import { judgeQueryShape, runQuery } from '../query.js';
import { registryOf, testEndpoint, unvalidatedRegistry } from './test-declarations.js';

const actor = { actor_id: 'a', workspace_id: 'w', role_level: 'user' as const };
const run = (declarationRegistry: Parameters<typeof judgeQueryShape>[1], body: unknown) => {
  const shape = judgeQueryShape(body, declarationRegistry);
  return shape.ok ? runQuery(shape, actor, 'cid') : Promise.resolve(shape);
};

// ── home.notices through the registry: the table of the former `judgeMenuQuery` (shape + params, steps 1–2).
const homeRegistry = createMenuDispatchRegistry([
  homeNoticesContribution({ db: {} as Db, checkService: {} as CheckService }),
]);
const ok = { endpoint: 'home.notices', context: {}, params: { targetScopeId: null } };

describe('judgeQueryShape (home.notices)', () => {
  it('accepts the exact home.notices request, global and site-targeted', () => {
    expect(judgeQueryShape(ok, homeRegistry)).toMatchObject({ ok: true, params: { targetScopeId: null } });
    expect(judgeQueryShape({ ...ok, params: { targetScopeId: 'MEM' } }, homeRegistry)).toMatchObject({
      ok: true,
      params: { targetScopeId: 'MEM' },
    });
  });

  it.each([
    ['null body', null],
    ['array body', []],
    ['extra top-level key', { ...ok, extra: 1 }],
    ['missing context', { endpoint: ok.endpoint, params: ok.params }],
    ['missing params', { endpoint: ok.endpoint, context: {} }],
    ['unknown endpoint', { ...ok, endpoint: 'productivity.summary' }],
    ['analytical endpoint is not proxied', { ...ok, endpoint: 'mem.hwtime' }],
    ['context key outside the declaration', { ...ok, context: { scopeId: null } }],
    ['context from/to', { ...ok, context: { from: '2026-01-01T00:00:00' } }],
    ['context not an object', { ...ok, context: [] }],
    ['unknown param key', { ...ok, params: { targetScopeId: null, other: 1 } }],
    ['missing param key', { ...ok, params: {} }],
    ['params not an object', { ...ok, params: null }],
    ['targetScopeId number', { ...ok, params: { targetScopeId: 1 } }],
    ['targetScopeId undefined value', { ...ok, params: { targetScopeId: undefined } }],
    ['targetScopeId with NUL', { ...ok, params: { targetScopeId: 'A\u0000B' } }],
    ['targetScopeId lone surrogate', { ...ok, params: { targetScopeId: '\ud800' } }],
  ])('rejects %s as an error', (_name, body) => {
    expect(judgeQueryShape(body, homeRegistry)).toMatchObject({ ok: false });
  });
});

// ── generic judgment, DB-free.
// `line` is a stand-in set field; a scope-free endpoint applying it is refused at registration (rule 6), so the judgment runs on a stub registry.
const timeSpec = { context: { time: 'apply', line: 'apply' } as const };
const withLine = (lineNames: unknown, extra: Record<string, unknown> = {}) => ({
  endpoint: 'test.rows',
  context: { from: '2026-10-01T00:00:00', to: '2026-10-02T00:00:00', lineNames, ...extra },
  params: { q: 'x' },
});

describe('judgeQueryShape (applied Context)', () => {
  const registry = unvalidatedRegistry(testEndpoint(timeSpec).declaration);
  it('accepts exactly the applied keys', () => {
    expect(judgeQueryShape(withLine(null), registry)).toMatchObject({ ok: true });
  });

  it.each([
    ['an unapplied key', withLine(null, { roomNames: null })],
    ['a missing applied key', { endpoint: 'test.rows', context: { from: '2026-10-01T00:00:00', to: '2026-10-02T00:00:00' }, params: { q: 'x' } }],
    ['a null time bound', withLine(null, { to: null })],
    ['a non-wall-clock time', withLine(null, { from: '2026-10-01' })],
    ['a non-array set', withLine('LINE1')],
    ['a blank id in a set', withLine([' '])],
    ['a duplicate id in a set', withLine(['A', 'A'])],
  ])('rejects %s', (_name, body) => {
    expect(judgeQueryShape(body, registry)).toMatchObject({ ok: false });
  });

  it('rejects a metricVersion without metricId and asOf without a base', () => {
    const metric = registryOf([testEndpoint({ context: { metric: 'apply' } }).declaration]);
    expect(
      judgeQueryShape({ endpoint: 'test.rows', context: { metricId: null, metricVersion: 'v1' }, params: { q: 1 } }, metric),
    ).toMatchObject({ ok: false });
    const basis = unvalidatedRegistry(testEndpoint({ requiresScope: true, context: { condition: 'apply' } }).declaration);
    expect(
      judgeQueryShape({ endpoint: 'test.rows', context: { condition: null, membershipBasis: 'asOf' }, params: { q: 1 } }, basis),
    ).toMatchObject({ ok: false });
  });

  it('rejects a null required Context key', () => {
    const required = unvalidatedRegistry(testEndpoint({ ...timeSpec, requiredContext: ['line'] }).declaration);
    expect(judgeQueryShape(withLine(null), required)).toMatchObject({ ok: false });
    expect(judgeQueryShape(withLine([]), required)).toMatchObject({ ok: true });
  });

  it('accepts absent optional params; only keys outside paramKeys are an error (F1)', () => {
    const paged = registryOf([testEndpoint({ paramKeys: ['cursor', 'filters'] }).declaration]);
    expect(judgeQueryShape({ endpoint: 'test.rows', context: {}, params: {} }, paged)).toMatchObject({ ok: true });
    expect(
      judgeQueryShape({ endpoint: 'test.rows', context: {}, params: { other: 1 } }, paged),
    ).toMatchObject({ ok: false });
  });

  // F6: the cases createMockAdapter (mock-server query/endpoints.ts) rejects.
  it.each([
    ['a blank required metricId', { metricId: '', metricVersion: null }],
    ['a blank required metricVersion', { metricId: 'm', metricVersion: '' }],
    ['a null required metricId', { metricId: null, metricVersion: null }],
  ])('rejects %s', (_name, context) => {
    const required = registryOf([
      testEndpoint({ context: { metric: 'apply' }, requiredContext: ['metric'] }).declaration,
    ]);
    expect(judgeQueryShape({ endpoint: 'test.rows', context, params: { q: 1 } }, required)).toMatchObject({ ok: false });
  });

  it.each([
    ['from after to', '2026-10-02T00:00:00', '2026-10-01T00:00:00'],
    ['from equal to', '2026-10-01T00:00:00', '2026-10-01T00:00:00'],
    ['a non-calendar date', '2026-02-30T00:00:00', '2026-03-01T00:00:00'],
    ['hour 24', '2026-10-01T24:00:00', '2026-10-02T00:00:00'],
  ])('rejects a required time with %s', (_name, from, to) => {
    const required = registryOf([testEndpoint({ context: { time: 'apply' }, requiredContext: ['time'] }).declaration]);
    expect(judgeQueryShape({ endpoint: 'test.rows', context: { from, to }, params: { q: 1 } }, required)).toMatchObject({ ok: false });
  });

  it('rejects a non-calendar time on a maxHours endpoint and accepts a real one', () => {
    const limited = registryOf([testEndpoint({ context: { time: 'apply' }, limits: { maxHours: 24 } }).declaration]);
    const at = (from: string, to: string) => ({ endpoint: 'test.rows', context: { from, to }, params: { q: 1 } });
    expect(judgeQueryShape(at('2026-02-30T00:00:00', '2026-03-01T00:00:00'), limited)).toMatchObject({ ok: false });
    expect(judgeQueryShape(at('2026-10-01T00:00:00', '2026-10-02T00:00:00'), limited)).toMatchObject({ ok: true });
  });

  it('rejects asOf together with a condition (the mock answers membership_basis_unsupported)', () => {
    const basis = unvalidatedRegistry(
      testEndpoint({ requiresScope: true, context: { condition: 'apply', prcGroup: 'apply' } }).declaration,
    );
    expect(
      judgeQueryShape(
        { endpoint: 'test.rows', context: { condition: { axis: ['A'] }, prcGroups: null, membershipBasis: 'asOf' }, params: { q: 1 } },
        basis,
      ),
    ).toMatchObject({ ok: false });
  });

  it('lets the endpoint refuse a param value as an error', () => {
    const picky = registryOf([
      testEndpoint({}, { validate: () => ({ ok: false, message: 'q is not in the family' }) }).declaration,
    ]);
    expect(judgeQueryShape({ endpoint: 'test.rows', context: {}, params: { q: 'x' } }, picky)).toEqual({
      ok: false,
      message: 'q is not in the family',
    });
  });
});

describe('runQuery order (steps 3–10)', () => {
  const body = { endpoint: 'test.rows', context: {}, params: { q: 'x' } };

  it('judges permission before the handler: forbidden, handler never reached', async () => {
    const { declaration, calls } = testEndpoint({}, { allow: false });
    expect(await run(registryOf([declaration]), body)).toMatchObject({ outcome: 'forbidden', data: null });
    expect(calls.handled).toBe(0);
  });

  it('answers ok with the handler data and the default assessments/trust', async () => {
    const { declaration } = testEndpoint();
    expect(await run(registryOf([declaration]), body)).toEqual({
      outcome: 'ok',
      data: [{ id: 1 }],
      assessments: [],
      trust: null,
    });
  });

  it('passes the handler-owned assessments, trust and message through', async () => {
    const { declaration } = testEndpoint(
      {},
      { result: { outcome: 'ok', data: [], assessments: [{ kind: 'x' }], trust: { y: 1 }, message: 'm' } },
    );
    expect(await run(registryOf([declaration]), body)).toMatchObject({
      assessments: [{ kind: 'x' }],
      trust: { y: 1 },
      message: 'm',
    });
  });

  it('answers an explicit empty set as empty without reading the source', async () => {
    const { declaration, calls } = testEndpoint(timeSpec);
    expect(await run(unvalidatedRegistry(declaration), withLine([]))).toMatchObject({ outcome: 'empty', data: null });
    expect(calls.handled).toBe(0);
  });

  it('judges maxHours before the empty set, and a narrowing Selection lifts it', async () => {
    // Scope is judged before limits; a granted site reaches the maxHours and Selection checks.
    const spec = { requiresScope: true, context: { time: 'apply', selection: 'apply' } as const, limits: { maxHours: 24 } };
    const { declaration, calls } = testEndpoint(spec);
    const registry = createMenuDispatchRegistry([{ endpoints: [declaration] }], {
      scopeResolver: { resolve: async () => [{ site: 'MEM', rooms: ['R1'] }] },
    });
    const wide = (selection: string[] | null) => ({
      endpoint: 'test.rows',
      context: { scopeId: 'MEM', from: '2026-10-01T00:00:00', to: '2026-10-03T00:00:00', selection },
      params: { q: 'x' },
    });
    expect(await run(registry, wide(null))).toMatchObject({ outcome: 'too_large', data: null });
    expect(await run(registry, wide([]))).toMatchObject({ outcome: 'too_large' });
    expect(calls.handled).toBe(0);
    expect(await run(registry, wide(['E1']))).toMatchObject({ outcome: 'ok' });
  });

  // #4057: the core knows only the equipment the request names; a condition is resolved and judged upstream.
  it('judges limits.maxEquipment on an explicit Selection, after Scope', async () => {
    const spec = { requiresScope: true, context: { selection: 'apply' } as const, limits: { maxEquipment: 2 } };
    const { declaration, calls } = testEndpoint(spec);
    const registry = createMenuDispatchRegistry([{ endpoints: [declaration] }], {
      scopeResolver: { resolve: async () => [{ site: 'MEM', rooms: ['R1'] }] },
    });
    const pick = (selection: string[] | null, scopeId = 'MEM') => ({ endpoint: 'test.rows', context: { scopeId, selection }, params: { q: 'x' } });
    expect(await run(registry, pick(['E1', 'E2']))).toMatchObject({ outcome: 'ok' });
    expect(await run(registry, pick(null))).toMatchObject({ outcome: 'ok' });
    expect(calls.handled).toBe(2);
    expect(await run(registry, pick(['E1', 'E2', 'E3']))).toMatchObject({ outcome: 'too_large', data: null, message: 'fixed_equipment_limit: 3/2' });
    expect(await run(registry, pick(['E1', 'E2', 'E3'], 'XIA'))).toMatchObject({ outcome: 'forbidden' });
    expect(calls.handled).toBe(2);
  });

  // The named count is judged before any narrowing; the mock and the conformance kit hold a resolving server to the same.
  it.each([[[]], [['L1']]])('refuses an over-limit Selection whatever another applied set narrows it to (%j)', async lineNames => {
    const spec = { requiresScope: true, context: { line: 'apply', selection: 'apply' } as const, limits: { maxEquipment: 2 } };
    const { declaration, calls } = testEndpoint(spec);
    const registry = createMenuDispatchRegistry([{ endpoints: [declaration] }], {
      scopeResolver: { resolve: async () => [{ site: 'MEM', rooms: ['R1'] }] },
    });
    const request = { endpoint: 'test.rows', context: { scopeId: 'MEM', lineNames, selection: ['E1', 'E2', 'E3'] }, params: { q: 'x' } };
    expect(await run(registry, request)).toMatchObject({ outcome: 'too_large', message: 'fixed_equipment_limit: 3/2' });
    expect(calls.handled).toBe(0);
  });

  it.each([
    ['at the cap', 2, 'ok'],
    ['over the cap', 3, 'too_large'],
  ])('judges maxRows on the whole result, %s', async (_name, rows, outcome) => {
    const { declaration } = testEndpoint(
      { limits: { maxRows: 2 } },
      { result: { outcome: 'ok', data: Array.from({ length: rows }, (_, i) => ({ i })) } },
    );
    const answer = await run(registryOf([declaration]), body);
    expect(answer).toMatchObject({ outcome });
    if (outcome === 'too_large') expect(answer).toMatchObject({ data: null });
  });

  it('turns a declared maxRows with a non-array result into an error', async () => {
    const { declaration } = testEndpoint({ limits: { maxRows: 2 } }, { result: { outcome: 'ok', data: { x: 1 } } });
    expect(await run(registryOf([declaration]), body)).toMatchObject({ outcome: 'error', data: null });
  });
});

it('requires one complete alternative and accepts an explicit empty set', () => {
  const registry = unvalidatedRegistry(testEndpoint({
    context: { line: 'apply', metric: 'apply' }, requiredAnyContext: ['line', 'metric'],
  }).declaration);
  const body = { endpoint: 'test.rows', params: { q: 'x' }, context: { lineNames: null, metricId: null, metricVersion: null } };
  expect(judgeQueryShape(body, registry)).toMatchObject({ ok: false, message: expect.stringContaining('required context') });
  expect(judgeQueryShape({ ...body, context: { ...body.context, metricId: 'M' } }, registry)).toMatchObject({ ok: false });
  expect(judgeQueryShape({ ...body, context: { ...body.context, lineNames: [] } }, registry)).toMatchObject({ ok: true });
});

describe('unimplemented endpoints (#4035 item 10)', () => {
  it('returns endpoint_not_implemented for declared unimplemented endpoints while keeping Unknown endpoint for typos', () => {
    const { declaration } = testEndpoint({ id: 'test.implemented' });
    const registry = createMenuDispatchRegistry([{ endpoints: [declaration], unimplementedEndpoints: ['test.unimplemented'] }]);
    expect(judgeQueryShape({ endpoint: 'test.unimplemented', context: {}, params: {} }, registry)).toEqual({ ok: false, message: 'endpoint_not_implemented' });
    expect(judgeQueryShape({ endpoint: 'test.typo', context: {}, params: {} }, registry)).toEqual({ ok: false, message: 'Unknown endpoint', undeclared: true });
    expect(registry.endpointIds).toEqual(['test.implemented']);
  });

  it('lets a later contribution implement an endpoint marked unimplemented by another contribution', () => {
    const { declaration } = testEndpoint({ id: 'eqv.topview-context' });
    const unimplementedOnly = createMenuDispatchRegistry([{ unimplementedEndpoints: ['eqv.topview-context'] }]);
    expect(unimplementedOnly.isUnimplementedEndpoint?.('eqv.topview-context')).toBe(true);
    expect(judgeQueryShape({ endpoint: 'eqv.topview-context', context: {}, params: { q: 'x' } }, unimplementedOnly)).toEqual({
      ok: false,
      message: 'endpoint_not_implemented',
    });

    const overridden = createMenuDispatchRegistry([{ unimplementedEndpoints: ['eqv.topview-context'] }, { endpoints: [declaration] }]);
    expect(overridden.isUnimplementedEndpoint?.('eqv.topview-context')).toBe(false);
    expect(judgeQueryShape({ endpoint: 'eqv.topview-context', context: {}, params: { q: 'x' } }, overridden)).toMatchObject({ ok: true });
  });
});
