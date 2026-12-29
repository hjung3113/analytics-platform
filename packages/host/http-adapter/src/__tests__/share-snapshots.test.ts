import { RESULT_FAILURE_REASONS, SHARE_SNAPSHOT_TTL_MS } from '@ap/contracts';
import { shareSnapshotCommandSchema, shareSnapshotResponseSchemas } from '@ap/contract-schemas/source';
import { describe, expect, it } from 'vitest';
import { createTransport } from '../calls/transport.js';
import { bootstrapHttpAdapter } from '../index.js';
import { BOOTSTRAP_PATH, createSessionStore } from '../session/session.js';
import type { Raw, SendRequest } from '../calls/transport.js';
import { createHttpShareSnapshots } from '../share-snapshots/store.js';
import { toBootstrap } from '../validate.js';
import { bootstrapBody, hang, json, server, type Handler } from './test-support.js';

const path = '/api/v1/platform/share-snapshots/commands';
const input = { menuId: 'home', href: '/home?v=1&scopeId=example' };
const id = '0123456789abcdef';
const issuedAt = 1_800_000_000_000;
const expiresAt = issuedAt + SHARE_SNAPSHOT_TTL_MS;
const unavailable = { ok: false, reason: 'unavailable' };

async function connect(handler: Handler) {
  const transport = server(call => call.path.endsWith('/bootstrap') ? json(bootstrapBody()) : handler(call));
  const result = await bootstrapHttpAdapter({ fetch: transport.fetch });
  if (result.kind !== 'ready') throw new Error('bootstrap failed');
  return { ...transport, snapshots: result.shareSnapshots };
}

describe('HTTP share snapshot store', () => {
  it.each([
    { op: 'issue', fields: { input }, value: { id, expiresAt } },
    { op: 'open', fields: { id }, value: { ...input, issuedAt, expiresAt } },
    { op: 'revoke', fields: { id }, value: null },
  ] as const)('posts strict $op commands with session credentials and CSRF', async ({ op, fields, value }) => {
    const response = { ok: true, value };
    const { snapshots, sent } = await connect(() => json(response));
    const result = await (op === 'issue' ? snapshots.issue(input) : snapshots[op](id));
    expect(result).toEqual(response);
    expect(shareSnapshotResponseSchemas[op].safeParse(response).success).toBe(true);
    expect(sent()).toHaveLength(1);
    const [call] = sent();
    expect(call).toMatchObject({ method: 'POST', path, body: { version: 1, op, ...fields }, init: { credentials: 'same-origin' } });
    expect(new Headers(call?.headers).get('x-csrf-token')).toBe('t1');
    expect(shareSnapshotCommandSchema.safeParse(call?.body).success).toBe(true);
  });

  it('preserves the domain refusal and skips the call for an invalid id', async () => {
    const remote = await connect(() => json(unavailable));
    await expect(remote.snapshots.open(id)).resolves.toEqual(unavailable);
    await expect(remote.snapshots.open('short')).resolves.toEqual(unavailable);
    await expect(remote.snapshots.revoke('short')).resolves.toEqual(unavailable);
    expect(remote.sent()).toHaveLength(1);
  });

  it.each([
    ['HTTP refusal', () => json(unavailable, { status: 404 }), 'http_404'],
    ['malformed response', () => json({ ...unavailable, reason: 'unexpected' }), 'invalid_response'],
    ['unsafe href', () => json({ ok: true, value: { ...input, href: '//elsewhere.test?v=1', issuedAt, expiresAt } }), 'invalid_response'],
  ] as const)('rejects open on %s', async (_name, handler, message) => {
    const { snapshots } = await connect(handler);
    await expect(snapshots.open(id)).rejects.toMatchObject({ message });
  });

  it('drops a key the open refusal does not declare (#3246)', async () => {
    const { snapshots } = await connect(() => json({ ...unavailable, detail: 'unexpected' }));
    await expect(snapshots.open(id)).resolves.toStrictEqual(unavailable);
  });

  it.each([
    ['HTTP refusal', () => json(unavailable, { status: 422 })],
    ['malformed response', () => json({ ok: true, value: {} })],
  ] as const)('resolves issue and revoke as unavailable on %s', async (_name, handler) => {
    const { snapshots } = await connect(handler);
    await expect(snapshots.issue(input)).resolves.toEqual(unavailable);
    await expect(snapshots.revoke(id)).resolves.toEqual(unavailable);
  });

  it('forwards the open cancellation signal', async () => {
    const controller = new AbortController();
    const { snapshots, sent } = await connect(call => {
      queueMicrotask(() => controller.abort());
      return hang(call);
    });
    await expect(snapshots.open(id, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(sent()[0]?.init.signal?.aborted).toBe(true);
  });

  it.each([
    ['confirmed loss', () => new Response(null, { status: 401 }), true],
    ['actor and revision change', () => {
      const body = bootstrapBody('v2');
      return json({ ...body, session: { ...body.session, user: { ...body.session.user, id: 'u2' } } });
    }, true],
    ['revision change', () => json(bootstrapBody('v2')), false],
    ['CSRF rotation', () => json(bootstrapBody('v1', 't2')), false],
  ] as const)('discards in-flight replies after %s', async (_event, rebootstrap, lost) => {
    let release = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    const values = { issue: { id, expiresAt }, open: { ...input, issuedAt, expiresAt }, revoke: null };
    const remote = server(async call => {
      if (call.path.endsWith('/bootstrap')) return rebootstrap();
      await gate;
      const { op } = call.body as { op: keyof typeof values };
      return json({ ok: true, value: values[op] });
    });
    const initial = toBootstrap(bootstrapBody());
    if (!initial) throw new Error('invalid bootstrap fixture');
    const transport = createTransport({ fetch: remote.fetch, base: '' });
    const store = createSessionStore(initial, { transport, pollMs: 300_000, timeoutMs: 30_000 });
    const snapshots = createHttpShareSnapshots({ transport, store, timeoutMs: 30_000, fireAndForgetTimeoutMs: 10_000 });
    const replies = Promise.allSettled([snapshots.open(id), snapshots.issue(input), snapshots.revoke(id)]);
    expect(remote.sent()).toHaveLength(3);
    await store.recheck();
    release();
    expect(await replies).toEqual([
      { status: 'rejected', reason: expect.objectContaining({ message: 'session_expired' }) },
      { status: 'fulfilled', value: unavailable },
      { status: 'fulfilled', value: unavailable },
    ]);

    if (lost) {
      await expect(snapshots.open(id)).rejects.toMatchObject({ message: 'session_expired' });
      await expect(snapshots.issue(input)).resolves.toEqual(unavailable);
      await expect(snapshots.revoke(id)).resolves.toEqual(unavailable);
      expect(remote.sent()).toHaveLength(3);
    } else {
      await expect(snapshots.open(id)).resolves.toEqual({ ok: true, value: values.open });
    }
  });

  it.each(RESULT_FAILURE_REASONS)('preserves the write refusal %s', async reason => {
    const failure = { ok: false, reason, detail: 'fixture' };
    const { snapshots } = await connect(() => json(failure));
    await expect(snapshots.issue(input)).resolves.toEqual(failure);
    await expect(snapshots.revoke(id)).resolves.toEqual(failure);
  });

  /** A real session store and share store over a fake transport whose command and bootstrap replies the test releases. */
  function released() {
    const pending = new Map<'command' | 'bootstrap', (raw: Raw) => void>();
    const send = (request: SendRequest) => new Promise<Raw>(resolve => { pending.set(request.path === BOOTSTRAP_PATH ? 'bootstrap' : 'command', resolve); });
    const initial = toBootstrap(bootstrapBody());
    if (!initial) throw new Error('invalid bootstrap fixture');
    const sessionStore = createSessionStore(initial, { transport: { send }, pollMs: 300_000, timeoutMs: 30_000 });
    const snapshots = createHttpShareSnapshots({ transport: { send }, store: sessionStore, timeoutMs: 30_000, fireAndForgetTimeoutMs: 30_000 });
    const reply = (path: 'command' | 'bootstrap', body: unknown) => {
      const resolve = pending.get(path);
      if (!resolve) throw new Error(`no ${path} request in flight`);
      resolve({ kind: 'response', status: 200, ok: true, correlationId: `srv-${path}`, text: JSON.stringify(body) });
    };
    return { sessionStore, snapshots, reply };
  }
  const opened = { ok: true, value: { ...input, issuedAt, expiresAt } };

  // The store checks the reply and settles in one continuation: a session change committed right after the reply
  // is checked must reach the caller after the snapshot, never before it (an extra await here once let it win).
  it('open settles before a session change that commits right after its reply is checked', async () => {
    const { sessionStore, snapshots, reply } = released();
    let changed = (_marker: string) => {};
    const sessionChanged = new Promise<string>(resolve => { changed = resolve; });
    const unsubscribe = sessionStore.subscribe(() => changed('session changed'));
    const open = snapshots.open(id);
    const rechecked = sessionStore.recheck();
    const first = Promise.race([open, sessionChanged]);
    reply('command', opened);
    queueMicrotask(() => reply('bootstrap', bootstrapBody('v2')));
    await expect(first).resolves.toEqual(opened);
    await rechecked;
    unsubscribe();
  });

  it('open rejects with an abort when the caller stops waiting after the reply arrived', async () => {
    const { snapshots, reply } = released();
    const controller = new AbortController();
    const open = snapshots.open(id, controller.signal);
    reply('command', opened);
    queueMicrotask(() => controller.abort());
    await expect(open).rejects.toMatchObject({ name: 'AbortError' });
  });
});
