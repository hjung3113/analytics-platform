import {
  isShareSnapshotHref, randomShareSnapshotId, SHARE_SNAPSHOT_ID_PATTERN, SHARE_SNAPSHOT_LIVE_LIMIT, SHARE_SNAPSHOT_TTL_MS,
  type ShareSnapshotOpened, type ShareSnapshotStore,
} from '@ap/contracts';

type Actor = { userId: string; workspaceId?: string; permissions?: readonly string[] };
type Row = { ownerId: string; workspaceId: string; snapshot: ShareSnapshotOpened };
export type FakeShareSnapshotStore = ShareSnapshotStore & { forActor(actor: Actor | null): ShareSnapshotStore };

const unavailable = Object.freeze({ ok: false, reason: 'unavailable' } as const);

/** All actor facades share the same rows and clock. */
export function createFakeShareSnapshotStore({ now = Date.now }: { now?: () => number } = {}): FakeShareSnapshotStore {
  const rows = new Map<string, Row>();
  const forActor = (actor: Actor | null): ShareSnapshotStore => {
    const workspaceId = actor?.workspaceId ?? 'test-workspace';
    const find = (id: string) => {
      if (!actor || !SHARE_SNAPSHOT_ID_PATTERN.test(id)) return undefined;
      const row = rows.get(id);
      if (row?.workspaceId !== workspaceId) return undefined;
      if (row.snapshot.expiresAt <= now()) {
        rows.delete(id);
        return undefined;
      }
      return row;
    };
    return {
      async issue({ menuId, href }) {
        if (!actor) return unavailable;
        if (typeof menuId !== 'string' || !menuId.trim() || !isShareSnapshotHref(href)) return { ok: false, reason: 'invalid' };
        const issuedAt = now();
        let own = 0;
        const expired: string[] = [];
        for (const [id, row] of rows) {
          if (row.workspaceId !== workspaceId) continue;
          if (row.snapshot.expiresAt <= issuedAt) expired.push(id);
          else if (row.ownerId === actor.userId) own++;
        }
        if (own >= SHARE_SNAPSHOT_LIVE_LIMIT) return { ok: false, reason: 'conflict' };
        let id = randomShareSnapshotId();
        while (rows.has(id)) id = randomShareSnapshotId();
        for (const expiredId of expired) rows.delete(expiredId);
        const expiresAt = issuedAt + SHARE_SNAPSHOT_TTL_MS;
        rows.set(id, { ownerId: actor.userId, workspaceId, snapshot: { menuId, href, issuedAt, expiresAt } });
        return { ok: true, value: { id, expiresAt } };
      },
      async open(id, signal) {
        signal?.throwIfAborted();
        const row = find(id);
        return row ? { ok: true, value: { ...row.snapshot } } : unavailable;
      },
      async revoke(id) {
        const row = find(id);
        if (!row || (row.ownerId !== actor?.userId && !actor?.permissions?.includes('console:access'))) return unavailable;
        rows.delete(id);
        return { ok: true, value: null };
      },
    };
  };
  return { ...forActor({ userId: 'issuer' }), forActor };
}
