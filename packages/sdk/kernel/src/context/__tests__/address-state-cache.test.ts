import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { addressStateId } from '@ap/contracts';
import { createAddressStateCache, type AddressCacheRow } from '../address-state-cache';

// #3625: a write walked every stored key by `key(index)` (O(n) per call in some engines) and re-parsed every row, so filling the cache
// cost far more than O(n²) and the address-state timing test ran out its 5 s budget under load. The walk stays exact (another tab's write
// is always seen); these tests pin what it must keep doing while it gets cheaper.
const LIMITS = { entries: 3, bytes: 1024 * 1024 };
const idOf = (index: number) => addressStateId('/p?v=1&tag=' + index);
const row = (usedAt: number): AddressCacheRow => ({ href: '/p?v=1&tag=' + usedAt, usedAt, acknowledgedAt: null, pending: true });
const open = (user = 'cache-user', limits = LIMITS) => createAddressStateCache('https://app.test/', user, limits);

beforeEach(() => localStorage.clear());
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); localStorage.clear(); });

it('evicts the oldest rows past the entry limit, in order, and keeps the newest', () => {
  const cache = open();
  const evicted = [1, 2, 3, 4, 5].flatMap(n => cache.set(idOf(n), row(n)));
  expect(evicted).toEqual([idOf(1), idOf(2)]);
  expect(cache.all().map(entry => entry.id).sort()).toEqual([idOf(3), idOf(4), idOf(5)].sort());
});

it('evicts past the byte limit', () => {
  const sample = open('bytes-user', { entries: 100, bytes: Infinity });
  sample.set(idOf(1), row(1));
  const rowBytes = sample.all()[0]!.bytes;
  sample.clear();
  const cache = open('bytes-user', { entries: 100, bytes: rowBytes * 2 });
  expect([1, 2, 3].flatMap(n => cache.set(idOf(n), row(n)))).toEqual([idOf(1)]);
});

it('lists the stored keys in bulk, not by index, on real Web Storage', () => {
  const key = vi.spyOn(Storage.prototype, 'key');
  const cache = open('walk-user', { entries: 500, bytes: 1024 * 1024 });
  for (let n = 0; n < 200; n++) cache.set(idOf(n), row(n));
  expect(cache.all()).toHaveLength(200);
  // Only the check that the bulk listing agrees with the interface (`key(0)`) may call it: never the walk by index.
  expect(key.mock.calls.every(([index]) => index === 0)).toBe(true);
});

it('does not parse an unchanged row again, and reads a changed row from storage', () => {
  const cache = open();
  cache.set(idOf(1), row(1));
  const parse = vi.spyOn(JSON, 'parse');
  expect(cache.all()[0]?.row.usedAt).toBe(1);
  expect(cache.all()[0]?.row.usedAt).toBe(1);
  expect(parse).not.toHaveBeenCalled();
  // Another tab rewrites the same key: the key count is unchanged and the new text is still seen.
  localStorage.setItem(Object.keys(localStorage)[0]!, JSON.stringify(row(9)));
  expect(cache.all()[0]?.row.usedAt).toBe(9);
});

it('forgets what it decoded when it is cleared (sign-out)', () => {
  const cache = open();
  cache.set(idOf(1), row(1));
  const [key] = Object.keys(localStorage);
  const raw = localStorage.getItem(key!)!;
  cache.clear();
  // The same text coming back is read as new: nothing of the cleared address is kept in the instance.
  localStorage.setItem(key!, raw);
  const parse = vi.spyOn(JSON, 'parse');
  expect(cache.all()).toHaveLength(1);
  expect(parse).toHaveBeenCalledTimes(1);
});

it('forgets a row another tab removed when it is cleared (sign-out)', () => {
  const cache = open();
  cache.set(idOf(1), row(1));
  const [key] = Object.keys(localStorage);
  const raw = localStorage.getItem(key!)!;
  localStorage.removeItem(key!);
  cache.clear();
  localStorage.setItem(key!, raw);
  const parse = vi.spyOn(JSON, 'parse');
  expect(cache.all()).toHaveLength(1);
  expect(parse).toHaveBeenCalledTimes(1);
});

it('forgets what it decoded when it evicts a row', () => {
  const cache = open('evict-user', { entries: 1, bytes: 1024 * 1024 });
  cache.set(idOf(1), row(1));
  const [key] = Object.keys(localStorage);
  const raw = localStorage.getItem(key!)!;
  expect(cache.set(idOf(2), row(2))).toEqual([idOf(1)]);
  localStorage.setItem(key!, raw);
  const parse = vi.spyOn(JSON, 'parse');
  expect(cache.all()).toHaveLength(2);
  expect(parse).toHaveBeenCalledTimes(1);
});

/** A storage that implements only the interface (`key`, `length`), as the repo's `memoryStorage()` doubles do. */
function stubKeyLengthStorage() {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
    key: (index: number) => Array.from(data.keys())[index] ?? null,
    get length() { return data.size; },
  });
}

it('works on a storage that only implements key() and length (test doubles, stubs)', () => {
  stubKeyLengthStorage();
  const cache = open();
  expect([1, 2, 3, 4, 5].flatMap(n => cache.set(idOf(n), row(n)))).toEqual([idOf(1), idOf(2)]);
  expect(cache.all()).toHaveLength(3);
});

it('does not mistake such a storage for Web Storage when its member count equals its row count', () => {
  stubKeyLengthStorage();
  const cache = open('stub-user', { entries: 100, bytes: 1024 * 1024 });
  // The stub has five enumerable members, so five stored rows make `Object.keys` the same length as `length`.
  for (let n = 0; n < 5; n++) cache.set(idOf(n), row(n));
  expect(cache.all()).toHaveLength(5);
});

it('walks by index when the bulk listing leaves a stored key out (a key shadowed by a Storage member)', () => {
  const data = new Map<string, string>();
  const target = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
    key: (index: number) => Array.from(data.keys())[index] ?? null,
    get length() { return data.size; },
  };
  // Lists every key but the last, as an engine does for a stored key that shares a name with a Storage member.
  vi.stubGlobal('localStorage', new Proxy(target, {
    ownKeys: () => Array.from(data.keys()).slice(0, -1),
    getOwnPropertyDescriptor: (_, name) => (data.has(String(name)) ? { enumerable: true, configurable: true, value: data.get(String(name)) } : undefined),
  }));
  const cache = open('partial-user', { entries: 100, bytes: 1024 * 1024 });
  for (let n = 0; n < 4; n++) cache.set(idOf(n), row(n));
  expect(cache.all()).toHaveLength(4);
});

it('counts a row another cache instance (another tab) stored since its last write', () => {
  const cache = open();
  cache.set(idOf(1), row(1));
  cache.set(idOf(2), row(2));
  open().set(idOf(3), row(3));
  expect(cache.set(idOf(4), row(4))).toEqual([idOf(1)]);
  expect(cache.all().map(entry => entry.id).sort()).toEqual([idOf(2), idOf(3), idOf(4)].sort());
});

it('does not count rows another instance cleared (sign-out) since its last write', () => {
  const cache = open();
  for (const n of [1, 2, 3]) cache.set(idOf(n), row(n));
  open().clear();
  expect(cache.set(idOf(4), row(4))).toEqual([]);
  expect(cache.all().map(entry => entry.id)).toEqual([idOf(4)]);
});

it('keeps to the limit when two instances evict in turn and the key count never changes', () => {
  const a = open();
  const b = open();
  for (const n of [1, 2, 3]) a.set(idOf(n), row(n));
  expect(b.set(idOf(4), row(4))).toEqual([idOf(1)]);
  expect(a.set(idOf(5), row(5))).toEqual([idOf(2)]);
  expect(a.all().map(entry => entry.id).sort()).toEqual([idOf(3), idOf(4), idOf(5)].sort());
});

it('reconsiders a row it could not remove at the next write', () => {
  const cache = open('remove-user', { entries: 2, bytes: 1024 * 1024 });
  cache.set(idOf(1), row(1));
  cache.set(idOf(2), row(2));
  const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementationOnce(() => { throw new Error('blocked'); });
  expect(cache.set(idOf(3), row(3))).toEqual([idOf(1)]);
  expect(remove).toHaveBeenCalledTimes(1);
  expect(cache.get(idOf(1))?.usedAt).toBe(1);
  expect(cache.set(idOf(4), row(4))).toEqual([idOf(1), idOf(2)]);
  expect(cache.all().map(entry => entry.id).sort()).toEqual([idOf(3), idOf(4)].sort());
});

it('evicts a row held only in the runtime cache before a stored row of the same time', () => {
  const cache = open('tie-user', { entries: 2, bytes: 1024 * 1024 });
  cache.set(idOf(1), row(5));
  const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw new Error('quota'); });
  cache.set(idOf(2), row(5));
  expect(set).toHaveBeenCalledTimes(1);
  expect(cache.set(idOf(3), row(6))).toEqual([idOf(2)]);
});

it('keeps rows in the runtime cache when storage refuses writes, and still enforces the limits', () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
  const cache = open();
  expect([1, 2, 3, 4].flatMap(n => cache.set(idOf(n), row(n)))).toEqual([idOf(1)]);
  expect(cache.get(idOf(4))?.usedAt).toBe(4);
  expect(cache.get(idOf(1))).toBeUndefined();
});

it('ignores an id that is not a snapshot id when counting', () => {
  const cache = open();
  cache.set('not-an-id', row(1));
  for (const n of [1, 2, 3]) expect(cache.set(idOf(n), row(10 + n))).toEqual([]);
  expect(cache.all()).toHaveLength(3);
});
