// `declarations_stale` (#4459, ADR-0156) through both menu routes: which requests get it, and that it comes after
// authentication and CSRF and before any write.
import { randomUUID } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { COOKIE, CSRF, WORKSPACE, stubSessionService, transportApp } from '../../../test-support/platform-route-stubs.js';
import type { ActionDeclarationSpec, EndpointDeclarationSpec } from '../types.js';
import { menuActionRoutes, menuQueryDispatchRoutes } from '../routes.js';
import { createMenuDispatchRegistry } from '../registry.js';
import { createDeclarationsMismatchRecord } from '../stale-declarations.js';
import { testAction, testEndpoint } from './test-declarations.js';

const { lookup, record } = vi.hoisted(() => ({ lookup: vi.fn(), record: vi.fn() }));
vi.mock('../../core/idempotency/idempotency-service.js', () => ({ createIdempotencyService: () => ({ lookup, record }) }));

const SERVER = `sha256:${'a'.repeat(64)}`;
const WEB = `sha256:${'b'.repeat(64)}`;
const STALE = `declarations_stale: web ${WEB}, server ${SERVER}`;
const HEADER = 'x-platform-declarations';

let app: FastifyInstance | undefined;
beforeEach(() => {
  lookup.mockReset().mockResolvedValue({ kind: 'miss' });
  record.mockReset().mockResolvedValue(undefined);
});
afterEach(async () => { await app?.close(); app = undefined; });

interface Over {
  allow?: boolean;
  digest?: string | undefined;
  endpoint?: Partial<EndpointDeclarationSpec>;
  action?: Partial<ActionDeclarationSpec>;
}
async function build(over: Over = {}) {
  const digest = 'digest' in over ? over.digest : SERVER;
  const endpoint = testEndpoint(over.endpoint, { allow: over.allow ?? true, validate: ({ q }) => (q === 'bad' ? { ok: false, message: 'test.rows: q is not valid' } : { ok: true }) });
  const action = testAction(over.action, { allow: over.allow ?? true, validate: ({ name }) => (name === '' ? [{ path: ['name'], code: 'required' }] : []) });
  const registry = createMenuDispatchRegistry([
    { endpoints: [endpoint.declaration], actions: [action.declaration], unimplementedEndpoints: ['sample.demo.absent'] },
    ...(digest === undefined ? [] : [{ declarationSnapshot: { endpointIds: [], digest } }]),
  ]);
  const warn = vi.fn();
  const options = { sessionService: stubSessionService(), workspaceId: WORKSPACE, registry, onDeclarationsMismatch: createDeclarationsMismatchRecord(warn) };
  // The transaction answers the lock and the pre-commit re-read of the actor's role.
  const tx = { execute: async () => undefined, select: () => ({ from: () => ({ where: async () => [{ roleLevel: 'admin' }] }) }) };
  const db = { transaction: async (run: (handle: unknown) => Promise<unknown>) => run(tx) } as never;
  app = await transportApp(async (scoped) => {
    await scoped.register(menuQueryDispatchRoutes, { ...options, prefix: '/query' });
    await scoped.register(menuActionRoutes, { ...options, prefix: '/action', db, tokenIsActive: async () => true });
  }, null);
  const post = (url: string, base: Record<string, string>) => async (payload: unknown, web?: string, headers = base) => {
    const res = await (app as FastifyInstance).inject({ method: 'POST', url, headers: { ...headers, ...(web === undefined ? {} : { [HEADER]: web }) }, payload: payload as never });
    return { status: res.statusCode, body: res.json(), text: res.body };
  };
  return { query: post('/query', COOKIE), action: post('/action', { ...COOKIE, 'x-csrf-token': CSRF }), endpoint, act: action, warn };
}

const query = { endpoint: 'test.rows', context: {}, params: { q: 'x' } };
const narrowed = { ...query, params: { q: 'x', narrowBy: 'y' } };
const save = () => ({ action: 'test.save', context: {}, input: { name: 'a' }, idempotencyKey: randomUUID() });

describe('declarations_stale', () => {
  it.each([
    ['unknown endpoint', { ...query, endpoint: 'sample.demo.x' }],
    ['new param narrowBy', narrowed],
  ])('answers a query with an %s', async (_name, payload) => {
    const { query: send, endpoint } = await build();
    const { status, body } = await send(payload, WEB);
    expect(status).toBe(200);
    expect(body).toMatchObject({ outcome: 'error', data: null, message: STALE });
    expect(STALE.length).toBeLessThanOrEqual(200);
    expect(endpoint.calls).toEqual({ handled: 0, authorized: 0 });
  });

  it.each([
    ['a Context key the endpoint does not apply', {}, { ...query, context: { lotIds: null } }],
    ['a missing applied Context key', { context: { metric: 'apply' as const } }, query],
  ])('answers a query with %s', async (_name, endpoint, payload) => {
    const { query: send } = await build({ endpoint });
    expect((await send(payload, WEB)).body.message).toBe(STALE);
  });

  it.each([
    ['expectedVersion for an unversioned action', {}, { expectedVersion: '1' }],
    ['no expectedVersion for a versioned action', { concurrency: 'version' as const }, {}],
    ['a Context key the action does not take', {}, { context: { scopeId: null } }],
    ['an input key outside inputKeys', {}, { input: { name: 'a', narrowBy: 'y' } }],
  ])('answers an action with %s, writing and recording nothing', async (_name, action, over) => {
    const { action: send, act } = await build({ action });
    const { status, body } = await send({ ...save(), ...over }, WEB);
    expect(status).toBe(200);
    expect(body).toMatchObject({ outcome: 'error', data: null, fieldErrors: [], message: STALE });
    expect(act.calls.handled).toBe(0);
    expect(record).not.toHaveBeenCalled();
  });

  it('answers an unknown action, writing and recording nothing', async () => {
    const { action: send, act } = await build();
    const { status, body } = await send({ ...save(), action: 'sample.demo.x' }, WEB);
    expect(status).toBe(200);
    expect(body).toMatchObject({ outcome: 'error', data: null, version: null, fieldErrors: [], replayed: false, message: STALE });
    expect(act.calls.handled).toBe(0);
    expect(record).not.toHaveBeenCalled();
  });

  it.each([
    ['no header', undefined, SERVER],
    ['an equal digest', SERVER, SERVER],
    ['a malformed header', 'sha256:not-a-digest', SERVER],
    ['an uppercase digest', WEB.toUpperCase(), SERVER],
    ['a digest with a suffix', `${WEB} x`, SERVER],
    ['a server without a snapshot', WEB, undefined],
  ])("keeps today's answers with %s, never echoing the value", async (_name, web, digest) => {
    const { query: sendQuery, action: sendAction } = await build({ digest });
    expect((await sendQuery({ ...query, endpoint: 'sample.demo.x' }, web)).body.message).toBe('Unknown endpoint');
    const param = await sendQuery(narrowed, web);
    expect(param.body.message).toBe('test.rows takes no param narrowBy');
    if (web !== undefined) expect(param.text).not.toContain(web);
    expect((await sendAction({ ...save(), action: 'sample.demo.x' }, web)).body.message).toBe('Unknown action');
    expect((await sendQuery(query, web)).body.outcome).toBe('ok');
  });

  it('comes after authentication and CSRF', async () => {
    const { query: sendQuery, action: sendAction } = await build();
    expect((await sendQuery(narrowed, WEB, {})).status).toBe(401);
    expect((await sendAction({ ...save(), action: 'sample.demo.x' }, WEB, {})).status).toBe(401);
    expect((await sendAction({ ...save(), action: 'sample.demo.x' }, WEB, COOKIE)).status).toBe(403);
  });
});

// Narrows the answer to bodies of the shared request shape that this declaration refuses first; remove this block to go back to «any differing digest».
describe('declarations_stale only where the declaration decides (#4459, proposal)', () => {
  it.each([
    ['malformed body', { ...query, extra: 1 }, 'Malformed menu query'],
    ['endpoint that is not a string', { ...query, endpoint: 7 }, 'Unknown endpoint'],
    ['wrong param value', { ...query, params: { q: 'bad' } }, 'test.rows: q is not valid'],
    ['deliberately absent endpoint', { ...query, endpoint: 'sample.demo.absent' }, 'endpoint_not_implemented'],
  ])('keeps the answer to a query with a %s', async (_name, payload, message) => {
    const { query: send } = await build();
    expect((await send(payload, WEB)).body).toMatchObject({ outcome: 'error', message });
  });

  it.each([
    ['malformed body', {}, { extra: 1 }, { outcome: 'error', message: 'test.save: unexpected request key extra' }],
    ['context that is not an object', {}, { context: [] }, { outcome: 'error', message: 'test.save takes no context' }],
    ['non-string expectedVersion', { concurrency: 'version' as const }, { expectedVersion: 1 }, { outcome: 'error', message: 'test.save needs expectedVersion' }],
    ['wrong input value', {}, { input: { name: '' } }, { outcome: 'invalid', fieldErrors: [{ path: ['name'], code: 'required' }] }],
  ])('keeps the answer to an action with a %s', async (_name, action, over, expected) => {
    const { action: send } = await build({ action });
    expect((await send({ ...save(), ...over }, WEB)).body).toMatchObject(expected);
  });

  it('keeps the permission answer, and answers it before an unknown input key', async () => {
    const { query: sendQuery, action: sendAction } = await build({ allow: false });
    expect((await sendQuery(query, WEB)).body.outcome).toBe('forbidden');
    expect((await sendAction({ ...save(), input: { narrowBy: 'y' } }, WEB)).body.outcome).toBe('forbidden');
  });

  it('serves what it can judge although the digests differ, recording the pair once across both ports', async () => {
    const { query: sendQuery, action: sendAction, warn, act } = await build();
    expect((await sendQuery(query, WEB)).body.outcome).toBe('ok');
    expect((await sendAction(save(), WEB)).body.outcome).toBe('ok');
    expect((await sendQuery(narrowed, WEB)).body.message).toBe(STALE);
    expect(act.calls.handled).toBe(1);
    expect(warn.mock.calls).toEqual([[{ web: WEB, server: SERVER }]]);
  });

  it('records nothing for an equal or malformed header, or before authentication', async () => {
    const { query: send, warn } = await build();
    await send(query, SERVER);
    await send(query, 'sha256:not-a-digest');
    await send(query);
    expect((await send(query, WEB, {})).status).toBe(401);
    expect(warn).not.toHaveBeenCalled();
  });

  it('stops recording at the bound, since the client chooses the value', () => {
    const warn = vi.fn();
    const note = createDeclarationsMismatchRecord(warn);
    const web = (n: number) => `sha256:${n.toString(16).padStart(64, '0')}`;
    for (let round = 0; round < 2; round += 1) for (let n = 0; n < 60; n += 1) note({ web: web(n), server: SERVER });
    expect(warn).toHaveBeenCalledTimes(50);
    expect(warn).toHaveBeenLastCalledWith({ web: web(49), server: SERVER });
  });

  const time = { from: '2026-10-01T00:00:00', to: '2026-10-02T00:00:00' };
  const metric = { metricId: null, metricVersion: null };

  it.each([
    ['a Context key outside the wire contract', {}, { ...query, context: { typo: 1 } }, 'test.rows does not apply context typo'],
    ['an unknown param beside a Context key outside the wire contract', {}, { ...narrowed, context: { typo: 1 } }, 'test.rows does not apply context typo'],
    ['a wrong value under a Context key it does not apply', {}, { ...query, context: { lotIds: 7 } }, 'test.rows does not apply context lotIds'],
    ['a missing Context key beside params that are not an object', { context: { metric: 'apply' as const } }, { ...query, params: [] }, 'test.rows needs context metricId'],
    ['an unknown endpoint beside a wrong Context value', {}, { ...query, endpoint: 'sample.demo.x', context: { lotIds: 7 } }, 'Unknown endpoint'],
    ['an unknown endpoint beside params that are not an object', {}, { ...query, endpoint: 'sample.demo.x', params: null }, 'Unknown endpoint'],
    ['a null required value beside params that are not an object', { context: { metric: 'apply' as const }, requiredContext: ['metric' as const] }, { ...query, context: metric, params: [] }, 'test.rows: required context metric is missing'],
    ['a required period that does not increase', { context: { time: 'apply' as const }, requiredContext: ['time' as const] }, { ...query, context: { from: time.to, to: time.from } }, 'test.rows: required context time is not an increasing period'],
    ['a required period that does not increase, before an unknown param', { context: { time: 'apply' as const }, requiredContext: ['time' as const] }, { ...narrowed, context: { from: time.to, to: time.from } }, 'test.rows: required context time is not an increasing period'],
    ['a null applied period, before an unknown param', { context: { time: 'apply' as const } }, { ...narrowed, context: { from: null, to: null } }, 'test.rows: time needs from and to'],
    ['a metricVersion without its metricId, before an unknown param', { context: { metric: 'apply' as const } }, { ...narrowed, context: { metricId: null, metricVersion: '1' } }, 'test.rows: metricVersion needs metricId'],
  ])('keeps the answer to a query with %s', async (_name, endpoint, payload, message) => {
    const { query: send } = await build({ endpoint });
    expect((await send(payload, WEB)).body).toMatchObject({ outcome: 'error', message });
  });

  it.each([
    ['requiredContext', { requiredContext: ['metric' as const] }],
    ['requiredAnyContext', { requiredAnyContext: ['metric' as const] }],
  ])('answers a query whose null value only %s refuses', async (_name, required) => {
    const { query: send } = await build({ endpoint: { context: { metric: 'apply' }, ...required } });
    const payload = { ...query, context: metric };
    expect((await send(payload, WEB)).body.message).toBe(STALE);
    expect((await send(payload)).body.message).toMatch(/^test\.rows: required context/);
  });

  // Rules between Context fields are not part of the shared shape: the versions differ and this declaration refuses the body first.
  it.each([
    ['a Site-bound Context key without its Scope', {}, { lotIds: ['LOT-1'] }, 'test.rows does not apply context lotIds'],
    ['half of a Context pair it does not apply', {}, { from: time.from }, 'test.rows does not apply context from'],
    ['half of a Context pair it applies', { context: { time: 'apply' as const } }, { from: time.from }, 'test.rows needs context to'],
    ['a null period it does not apply', {}, { from: null, to: null }, 'test.rows does not apply context from'],
    ['membershipBasis without its partner', {}, { membershipBasis: 'asOf' }, 'test.rows does not apply context membershipBasis'],
    ['a missing required value before a period that does not increase', { context: { metric: 'apply' as const, time: 'apply' as const }, requiredContext: ['metric' as const, 'time' as const] }, { ...metric, from: time.to, to: time.from }, 'test.rows: required context metric is missing'],
  ])('answers a query with %s', async (_name, endpoint, context, message) => {
    const { query: send } = await build({ endpoint });
    const payload = { ...query, context, params: {} };
    expect((await send(payload, WEB)).body.message).toBe(STALE);
    expect((await send(payload)).body.message).toBe(message);
  });

  const none = {};
  const version = { concurrency: 'version' as const };
  it.each([
    ['a non-string expectedVersion it does not take', none, { expectedVersion: 7 }, 'test.save: unexpected request key expectedVersion'],
    ['expectedVersion beside a key outside the wire contract', none, { expectedVersion: '1', extra: 1 }, 'test.save: unexpected request key expectedVersion'],
    ['a Context key outside the wire contract', none, { context: { typo: 1 } }, 'test.save takes no context'],
    ['a scopeId that is not a string', none, { context: { scopeId: 7 } }, 'test.save takes no context'],
    ['a missing expectedVersion beside an input that is not an object', version, { input: [] }, 'test.save: input must be an object'],
    ['an unknown action beside a wrong value', none, { action: 'sample.demo.x', expectedVersion: 7 }, 'Unknown action'],
    ['an unknown action beside a malformed idempotencyKey', none, { action: 'sample.demo.x', idempotencyKey: 'no' }, 'Unknown action'],
    ['a missing expectedVersion beside a malformed idempotencyKey', version, { idempotencyKey: 'no' }, 'test.save needs expectedVersion'],
  ])('keeps the answer to an action with %s', async (_name, action, over, message) => {
    const { action: send } = await build({ action });
    expect((await send({ ...save(), ...over }, WEB)).body).toMatchObject({ outcome: 'error', message });
  });
});
