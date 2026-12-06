import { ADDRESS_STATE_ID_PATTERN, isRecord } from '@ap/contracts';

export type AddressCacheRow = { href: string; usedAt: number; acknowledgedAt: number | null; pending: boolean };
/** Per user and deployment. Tests inject smaller limits to exercise eviction without filling the cache. */
export type AddressCacheLimits = { entries: number; bytes: number };
export const ADDRESS_CACHE_LIMITS: AddressCacheLimits = { entries: 500, bytes: 1024 * 1024 };
const encoder = new TextEncoder();

type CacheEntry = { id: string; key: string; row: AddressCacheRow; bytes: number };

/**
 * Every stored key name. Real Web Storage lists its keys as own enumerable names, which costs O(n); `key(index)` costs O(n) per call
 * in some engines, so a walk by index is O(n²). The listing is trusted only when it agrees with the interface a test double or a stub
 * implements (`length` and `key`): same count, and the first key `key(0)` is in it. Otherwise (those doubles list their methods) the
 * walk goes by index. Storage that reports no `length` has no keys.
 */
function storedKeyNames(): string[] {
  const count = localStorage.length;
  if (typeof count !== 'number') return [];
  const listed = Object.keys(localStorage);
  const first = count > 0 ? localStorage.key(0) : null;
  if (listed.length === count && (first === null || listed.includes(first))) return listed;
  const names: string[] = [];
  for (let index = 0; index < count; index++) {
    const key = localStorage.key(index);
    if (key !== null) names.push(key);
  }
  return names;
}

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
      for (const key of storedKeyNames()) if (key.startsWith(prefix)) result.add(key);
    } catch {
      // Privacy mode can disable storage altogether. Use the bounded runtime cache for this visit.
    }
    return result;
  }

  // Parsing a row and sizing it in UTF-8 are pure functions of its stored text, so a row whose text did not change since the last walk
  // keeps its entry. The walk itself still reads every row, so another tab's write is always seen. Entries are shared with this memo:
  // callers read them and never change them. A row that is removed or cleared leaves the memo with it: a signed-out instance keeps no address.
  let decoded = new Map<string, { raw: string; entry: CacheEntry | null }>();

  function read(key: string) {
    try {
      return fallback.get(key) ?? localStorage.getItem(key);
    } catch {
      return fallback.get(key) ?? null;
    }
  }

  function remove(key: string) {
    fallback.delete(key);
    decoded.delete(key);
    try { localStorage.removeItem(key); } catch {
      // Browser storage can be disabled while the host is running.
    }
  }

  function all(): CacheEntry[] {
    const next = new Map<string, { raw: string; entry: CacheEntry | null }>();
    const entries: CacheEntry[] = [];
    for (const key of keys()) {
      const raw = read(key);
      if (raw === null) continue;
      let hit = decoded.get(key);
      if (hit?.raw !== raw) {
        const id = key.slice(prefix.length);
        const row = decode(raw);
        hit = { raw, entry: row && ADDRESS_STATE_ID_PATTERN.test(id) ? { id, key, row, bytes: encoder.encode(key + raw).length } : null };
      }
      next.set(key, hit);
      if (hit.entry) entries.push(hit.entry);
    }
    decoded = next;
    return entries;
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
      const entries = all();
      let bytes = entries.reduce((total, entry) => total + entry.bytes, 0);
      let count = entries.length;
      const evicted: string[] = [];
      if (count <= limits.entries && bytes <= limits.bytes) return evicted;
      entries.sort((a, b) => a.row.usedAt - b.row.usedAt || Number(a.key === key) - Number(b.key === key));
      for (const entry of entries) {
        if (count <= limits.entries && bytes <= limits.bytes) break;
        remove(entry.key);
        evicted.push(entry.id);
        bytes -= entry.bytes;
        count--;
      }
      return evicted;
    },
    clear() {
      try { for (const key of keys()) remove(key); } finally { decoded = new Map(); }
    },
  };
}
