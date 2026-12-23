// `declarations_stale` (#4459, ADR-0156) through both menu routes: which requests get it, and that it comes after
// authentication and CSRF and before any write.
import { randomUUID } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { COOKIE, CSRF, WORKSPACE, stubSessionService, transportApp } from '../../../test-support/platform-route-stubs.js';
import type { ActionDeclarationSpec, EndpointDeclarationSpec } from '../types.js';
import { menuActionRoutes, menuQueryDispatchRoutes } from '../routes.js';
import { registryOf, testAction, testEndpoint } from './test-declarations.js';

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
  digest?: string | undefined;
  endpoint?: Partial<EndpointDeclarationSpec>;
  action?: Partial<ActionDeclarationSpec>;
}
async function build(over: Over = {}) {
  const endpoint = testEndpoint(over.endpoint, { validate: ({ q }) => (q === 'bad' ? { ok: false, message: 'test.rows: q is not valid' } : { ok: true }) });
  const action = testAction(over.action, { validate: ({ name }) => (name === '' ? [{ path: ['name'], code: 'required' }] : []) });
  const registry = registryOf([endpoint.declaration], [action.declaration]);
  const digest = 'digest' in over ? over.digest : SERVER;
  const options = { sessionService: stubSessionService(), workspaceId: WORKSPACE, registry, ...(digest === undefined ? {} : { declarationsDigest: digest }) };
  const db = { transaction: async (run: (tx: unknown) => Promise<unknown>) => run({ execute: async () => undefined }) } as never;
  app = await transportApp(async (scoped) => {
    await scoped.register(menuQueryDispatchRoutes, { ...options, prefix: '/query' });
    await scoped.register(menuActionRoutes, { ...options, prefix: '/action', db, tokenIsActive: async () => true });
  }, null);
  const post = (url: string, base: Record<string, string>) => async (payload: unknown, web?: string, headers = base) => {
    const res = await (app as FastifyInstance).inject({ method: 'POST', url, headers: { ...headers, ...(web === undefined ? {} : { [HEADER]: web }) }, payload: payload as never });
    return { status: res.statusCode, body: res.json(), text: res.body };
  };
  return { query: post('/query', COOKIE), action: post('/action', { ...COOKIE, 'x-csrf-token': CSRF }), endpoint, act: action };
}

const query = { endpoint: 'test.rows', context: {}, params: { q: 'x' } };
const narrowed = { ...query, params: { q: 'x', narrowBy: 'y' } };
const save = () => ({ action: 'test.save', context: {}, input: { name: 'a' }, idempotencyKey: randomUUID() });

describe('declarations_stale', () => {
  it.each([
    ['unknown endpoint', { ...query, endpoint: 'sample.demo.x' }],
    ['new param narrowBy', narrowed],
    ['request it could serve', query],
  ])('answers a query with an %s', async (_name, payload) => {
    const { query: send, endpoint } = await build();
    const { status, body } = await send(payload, WEB);
    expect(status).toBe(200);
    expect(body).toMatchObject({ outcome: 'error', data: null, message: STALE });
    expect(STALE.length).toBeLessThanOrEqual(200);
    expect(endpoint.calls).toEqual({ handled: 0, authorized: 0 });
  });

  it('answers an action it could serve, writing and recording nothing', async () => {
    const { action: send, act } = await build();
    expect((await send(save(), WEB)).body).toMatchObject({ outcome: 'error', message: STALE });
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
