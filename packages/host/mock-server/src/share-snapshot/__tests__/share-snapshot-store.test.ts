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
