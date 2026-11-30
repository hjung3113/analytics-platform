import {
  addressStateId, isAddressStateHref, ADDRESS_STATE_ID_PATTERN, ADDRESS_STATE_TTL_MS, type AddressStateOpened, type AddressStateStore,
} from '@ap/contracts';

type Actor = { userId: string; workspaceId: string };
type Row = AddressStateOpened & { createdAt: number; lastUsedAt: number };
type Options = { now?: () => number; menuIdFor: (pathname: string) => string | undefined };

const PUTS_PER_HOUR = 600;
const HOUR_MS = 60 * 60 * 1000;
const unavailable = { ok: false, reason: 'unavailable' } as const;
const invalid = { ok: false, reason: 'invalid' } as const;
const rowKey = (workspaceId: string, id: string) => JSON.stringify([workspaceId, id]);

/** One mock server instance can serve several sessions, including several browsers in the same workspace. */
export function createMockAddressStateServer({ menuIdFor, now = Date.now }: Options) {
  const rows = new Map<string, Row>();
  const usage = new Map<string, { hour: number; puts: number }>();
  let nextSweep = -Infinity;
  const expired = (row: Row, time: number) => time - row.lastUsedAt >= ADDRESS_STATE_TTL_MS;

  function sweep(time: number) {
    if (time < nextSweep) return;
    nextSweep = time + HOUR_MS;
    for (const [key, row] of rows) if (expired(row, time)) rows.delete(key);
    const hour = Math.floor(time / HOUR_MS);
    for (const [key, counter] of usage) if (counter.hour < hour) usage.delete(key);
  }

  function connect(getActor: () => Actor | null): AddressStateStore {
    return {
      async put(href, options) {
        options?.signal?.throwIfAborted();
        const actor = getActor();
        if (!actor) return unavailable;
        const time = now();
        sweep(time);
        const hour = Math.floor(time / HOUR_MS);
        const key = rowKey(actor.workspaceId, actor.userId);
        let counter = usage.get(key);
        if (counter?.hour !== hour) {
          counter = { hour, puts: 0 };
          usage.set(key, counter);
        }
        if (counter.puts >= PUTS_PER_HOUR) return { ok: false, reason: 'conflict' };
        counter.puts++;
        if (!isAddressStateHref(href)) return invalid;
        const id = addressStateId(href);
        if (options?.id !== undefined && options.id !== id) return invalid;
        const menuId = menuIdFor(href.slice(0, href.indexOf('?')));
        if (!menuId) return invalid;
        const storageKey = rowKey(actor.workspaceId, id);
        const previous = rows.get(storageKey);
        const live = previous && !expired(previous, time);
        if (live && previous.href !== href) return { ok: false, reason: 'conflict' };
        rows.set(storageKey, { menuId, href, createdAt: live ? previous.createdAt : time, lastUsedAt: time });
        return { ok: true, value: { id } };
      },
      async open(id, signal) {
        signal?.throwIfAborted();
        const actor = getActor();
        if (!actor || !ADDRESS_STATE_ID_PATTERN.test(id)) return unavailable;
        const time = now();
        sweep(time);
        const key = rowKey(actor.workspaceId, id);
        const row = rows.get(key);
        if (!row) return unavailable;
        if (expired(row, time)) {
          rows.delete(key);
          return unavailable;
        }
        row.lastUsedAt = time;
        return { ok: true, value: { menuId: row.menuId, href: row.href } };
      },
    };
  }

  return { connect };
}
