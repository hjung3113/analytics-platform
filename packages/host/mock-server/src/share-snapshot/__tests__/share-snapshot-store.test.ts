import { describe, expect, it } from 'vitest';
import { createLocalShareSnapshotStore } from '../share-snapshot-store';

const issuer = { userId: 'issuer', workspaceId: 'workspace', permissions: [] };
const admin = { ...issuer, userId: 'admin', permissions: ['console:access'] };
const input = { menuId: 'report', href: '/report?v=1' };

describe('queued share snapshot writes', () => {
  it.each([
    ['user changes', { ...admin, userId: 'other-admin' }],
    ['workspace changes', { ...admin, workspaceId: 'other-workspace' }],
    ['admin permission is removed', { ...admin, permissions: [] }],
  ])('refuses revoke and preserves the row when %s before the lock is granted', async (_label, nextActor) => {
    let actor: typeof admin = issuer;
    const rows = new Map<string, string>();
    const storage = {
      getItem: (key: string) => rows.get(key) ?? null,
      setItem: (key: string, value: string) => { rows.set(key, value); },
    };
    let lock = Promise.resolve();
    const store = createLocalShareSnapshotStore({
      getActor: () => actor,
      getStorage: () => storage,
      locks: { request: (_name, callback) => lock.then(callback) },
    });
    const issued = await store.issue(input);
    if (!issued.ok) throw new Error('Expected a snapshot from the issuer');
    const { id } = issued.value;
    const original = await store.open(id);
    expect(original.ok).toBe(true);

    actor = admin;
    let release!: () => void;
    lock = new Promise<void>(resolve => { release = resolve; });
    const pending = store.revoke(id);
    actor = nextActor;
    release();
    const result = await pending;
    actor = issuer;

    expect({ result, opened: await store.open(id) }).toEqual({
      result: { ok: false, reason: 'unavailable' },
      opened: original,
    });
  });
});

describe('stored rows from earlier mock builds', () => {
  it('drops only rows whose text the contract now refuses and keeps the bucket usable', async () => {
    const now = 1_800_000_000_000;
    const row = (id: string, menuId: string) => ({ id, ownerId: 'issuer', menuId, href: '/report?v=1', issuedAt: now, expiresAt: now + 60_000 });
    const key = 'platform:share-snapshots:v1:' + JSON.stringify('workspace');
    const rows = new Map([[key, JSON.stringify({ version: 1, rows: [row('Bad0000000000000', 'report\uD800'), row('Good000000000000', 'report')] })]]);
    const storage = {
      getItem: (k: string) => rows.get(k) ?? null,
      setItem: (k: string, value: string) => { rows.set(k, value); },
    };
    const store = createLocalShareSnapshotStore({
      getActor: () => issuer, getStorage: () => storage, now: () => now,
      locks: { request: (_name, callback) => Promise.resolve().then(callback) },
    });

    expect(await store.open('Good000000000000')).toEqual({ ok: true, value: { menuId: 'report', href: '/report?v=1', issuedAt: now, expiresAt: now + 60_000 } });
    expect(await store.open('Bad0000000000000')).toEqual({ ok: false, reason: 'unavailable' });
    expect((await store.issue(input)).ok).toBe(true);
    const stored = JSON.parse(rows.get(key) ?? '') as { rows: { id: string }[] };
    expect(stored.rows.map(r => r.id)).not.toContain('Bad0000000000000');
    expect(stored.rows.map(r => r.id)).toContain('Good000000000000');
  });
});
