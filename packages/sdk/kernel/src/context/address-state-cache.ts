import { ADDRESS_STATE_ID_PATTERN, isRecord } from '@ap/contracts';

export type AddressCacheRow = { href: string; usedAt: number; acknowledgedAt: number | null; pending: boolean };
/** Per user and deployment. Tests inject smaller limits to exercise eviction without filling the cache. */
export type AddressCacheLimits = { entries: number; bytes: number };
export const ADDRESS_CACHE_LIMITS: AddressCacheLimits = { entries: 500, bytes: 1024 * 1024 };
const encoder = new TextEncoder();

function decode(raw: string | null): AddressCacheRow | undefined {
  if (raw === null) return;
  try {
    const row: unknown = JSON.parse(raw);
    if (isRecord(row) && typeof row.href === 'string' && typeof row.usedAt === 'number'
      && (row.acknowledgedAt === null || typeof row.acknowledgedAt === 'number') && typeof row.pending === 'boolean') {
      return { href: row.href, usedAt: row.usedAt, acknowledgedAt: row.acknowledgedAt, pending: row.pending };
    }
  } catch {
    // An unreadable row is a cache miss. The entry state or server can still resolve the address.
  }
}

export function createAddressStateCache(deployment: string, userId: string, limits: AddressCacheLimits = ADDRESS_CACHE_LIMITS) {
  const prefix = 'platform:address-state:v1:' + JSON.stringify([deployment, userId]) + ':';
  // Entry-level keys let two tabs write different addresses without replacing each other's outbox.
  const fallback = new Map<string, string>();

  function keys(): Set<string> {
    const result = new Set(fallback.keys());
    try {
      for (let index = 0; index < localStorage.length; index++) {
        const key = localStorage.key(index);
        if (key?.startsWith(prefix)) result.add(key);
      }
    } catch {
      // Privacy mode can disable storage altogether. Use the bounded runtime cache for this visit.
    }
    return result;
  }

  function read(key: string) {
    try {
      return fallback.get(key) ?? localStorage.getItem(key);
    } catch {
      return fallback.get(key) ?? null;
    }
  }

  function remove(key: string) {
    fallback.delete(key);
    try { localStorage.removeItem(key); } catch {
      // Browser storage can be disabled while the host is running.
    }
  }

  function all() {
    return Array.from(keys()).flatMap(key => {
      const id = key.slice(prefix.length);
      const raw = read(key);
      const row = decode(raw);
      return raw !== null && row && ADDRESS_STATE_ID_PATTERN.test(id)
        ? [{ id, key, row, bytes: encoder.encode(key + raw).length }] : [];
    });
  }

  return {
    get: (id: string) => decode(read(prefix + id)),
    all,
    set(id: string, row: AddressCacheRow) {
      const key = prefix + id;
      const raw = JSON.stringify(row);
      try {
        localStorage.setItem(key, raw);
        fallback.delete(key);
      } catch {
        // The address stays usable in this visit. Entry state still supports Back and Forward.
        fallback.set(key, raw);
      }
      const entries = all().sort((a, b) => a.row.usedAt - b.row.usedAt || Number(a.key === key) - Number(b.key === key));
      let bytes = entries.reduce((total, entry) => total + entry.bytes, 0);
      let count = entries.length;
      const evicted: string[] = [];
      for (const entry of entries) {
        if (count <= limits.entries && bytes <= limits.bytes) break;
        remove(entry.key);
        evicted.push(entry.id);
        bytes -= entry.bytes;
        count--;
      }
      return evicted;
    },
    clear() { for (const key of keys()) remove(key); },
  };
}
