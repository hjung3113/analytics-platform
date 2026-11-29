import { SHARE_SNAPSHOT_TTL_MS } from '@ap/contracts';
import { shareSnapshotCommandSchema, shareSnapshotResponseSchemas } from '@ap/contract-schemas/source';
import { describe, expect, it } from 'vitest';
import { bootstrapHttpAdapter } from '../index.js';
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
    ['malformed response', () => json({ ...unavailable, detail: 'unexpected' }), 'invalid_response'],
    ['unsafe href', () => json({ ok: true, value: { ...input, href: '//elsewhere.test?v=1', issuedAt, expiresAt } }), 'invalid_response'],
  ] as const)('rejects open on %s', async (_name, handler, message) => {
    const { snapshots } = await connect(handler);
    await expect(snapshots.open(id)).rejects.toMatchObject({ message });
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
});
