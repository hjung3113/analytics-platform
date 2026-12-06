import {
  isRecord, isShareSnapshotHref, isShareSnapshotInput, randomShareSnapshotId, SHARE_SNAPSHOT_ID_PATTERN, SHARE_SNAPSHOT_LIVE_LIMIT, SHARE_SNAPSHOT_TTL_MS,
  type Result, type ShareSnapshotOpened, type ShareSnapshotStore,
} from '@ap/contracts';

type Actor = { userId: string; workspaceId: string; permissions: readonly string[] };
type StoragePort = Pick<Storage, 'getItem' | 'setItem'>;
type Locks = { request<T>(name: string, callback: () => T | Promise<T>): Promise<T> };
type Options = {
  getActor: () => Actor | null;
  getStorage?: () => StoragePort;
  locks?: Locks;
  now?: () => number;
};
type Row = ShareSnapshotOpened & { id: string; ownerId: string };
const KEY = 'platform:share-snapshots:v1';
const unavailable = Object.freeze({ ok: false, reason: 'unavailable' } as const);

function readRows(storage: StoragePort, key: string): Row[] {
  const raw = storage.getItem(key);
  if (raw === null) return [];
  const envelope: unknown = JSON.parse(raw);
  if (!isRecord(envelope) || envelope.version !== 1 || !Array.isArray(envelope.rows) || !envelope.rows.every(isStoredRow)) {
    throw new Error('Invalid share snapshot storage');
  }
  // Earlier mock builds issued text the contract now refuses. Drop only those rows so the bucket stays usable;
  // the next successful write persists the cleaned list.
  return envelope.rows.filter(row => isShareSnapshotInput(row));
}

function isStoredRow(value: unknown): value is Row {
  return isRecord(value) && typeof value.id === 'string' && SHARE_SNAPSHOT_ID_PATTERN.test(value.id)
    && typeof value.ownerId === 'string' && typeof value.menuId === 'string' && value.menuId.trim() !== ''
    && isShareSnapshotHref(value.href) && typeof value.issuedAt === 'number' && Number.isSafeInteger(value.issuedAt)
    && typeof value.expiresAt === 'number' && Number.isSafeInteger(value.expiresAt) && value.expiresAt > value.issuedAt;
}

/** Workspace buckets share one origin lock, so concurrent tabs cannot lose a write. */
export function createLocalShareSnapshotStore({
  getActor, getStorage = () => localStorage, locks = typeof navigator === 'undefined' ? undefined : navigator.locks, now = Date.now,
}: Options): ShareSnapshotStore {
  const keyFor = (actor: Actor) => KEY + ':' + JSON.stringify(actor.workspaceId);

  async function write<T>(change: (rows: Row[], actor: Actor) => Result<T>): Promise<Result<T>> {
    if (!locks) return unavailable;
    try {
      const caller = getActor();
      if (!caller) return unavailable;
      const { userId, workspaceId } = caller;
      return await locks.request(KEY, () => {
        const actor = getActor();
        if (!actor || actor.userId !== userId || actor.workspaceId !== workspaceId) return unavailable;
        const storage = getStorage();
        const key = keyFor(actor);
        const rows = readRows(storage, key);
        const result = change(rows, actor);
        if (result.ok) storage.setItem(key, JSON.stringify({ version: 1, rows }));
        return result;
      });
    } catch {
      // Writes surface storage, lock and RNG failures as unavailable. Open failures reject so the host can retry.
      return unavailable;
    }
  }

  return {
    issue: input => write((rows, actor) => {
      if (!isShareSnapshotInput(input)) return { ok: false, reason: 'invalid' };
      const { menuId, href } = input;
      const issuedAt = now();
      const live = rows.filter(row => row.expiresAt > issuedAt);
      if (live.filter(row => row.ownerId === actor.userId).length >= SHARE_SNAPSHOT_LIVE_LIMIT) return { ok: false, reason: 'conflict' };
      let id = randomShareSnapshotId();
      while (rows.some(row => row.id === id)) id = randomShareSnapshotId();
      const expiresAt = issuedAt + SHARE_SNAPSHOT_TTL_MS;
      rows.length = 0;
      for (const row of live) rows.push(row);
      rows.push({ id, ownerId: actor.userId, menuId, href, issuedAt, expiresAt });
      return { ok: true, value: { id, expiresAt } };
    }),
    async open(id, signal) {
      signal?.throwIfAborted();
      const actor = getActor();
      if (!actor || !SHARE_SNAPSHOT_ID_PATTERN.test(id)) return unavailable;
      let row: Row | undefined;
      try {
        row = readRows(getStorage(), keyFor(actor)).find(row => row.id === id);
      } catch {
        // A thrown error is retryable. Keep browser storage and parsing details in the mock.
        throw new Error('Share snapshot storage is unavailable');
      }
      if (!row || row.expiresAt <= now()) return unavailable;
      const { menuId, href, issuedAt, expiresAt } = row;
      return { ok: true, value: { menuId, href, issuedAt, expiresAt } };
    },
    revoke: id => write((rows, actor) => {
      if (!SHARE_SNAPSHOT_ID_PATTERN.test(id)) return unavailable;
      const index = rows.findIndex(row => row.id === id && row.expiresAt > now());
      if (index < 0 || (rows[index].ownerId !== actor.userId && !actor.permissions.includes('console:access'))) return unavailable;
      rows.splice(index, 1);
      return { ok: true, value: null };
    }),
  };
}
