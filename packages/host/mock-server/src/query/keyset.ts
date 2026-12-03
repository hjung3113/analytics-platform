/**
 * Mock-side pieces for keyset (cursor) paging (#3550). They imitate a server's opaque, signed cursors with no cryptography: a
 * mock cursor only has to round-trip and refuse what a server would refuse (another binding, a tampered body).
 */

/** FNV-1a (32-bit) over `JSON.stringify(value)`, as hex padded to `width` characters. A synthetic equality token, not a hash to trust. */
export function mockDigest(value: unknown, width = 8): string {
  let hash = 2166136261;
  for (const char of JSON.stringify(value)) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return (hash >>> 0).toString(16).padStart(width, '0');
}

export type SignedCursor = {
  /** `<digest>.<url-encoded JSON>`, the digest taken over the namespace and the body. */
  encode(payload: unknown): string;
  /** The payload when the text is well formed, the digest matches and `accept` takes the parsed body; otherwise `null`. */
  decode<P>(raw: string, accept: (value: unknown) => value is P): P | null;
};

/** An opaque cursor codec for one list. `namespace` names the list and its cursor version, so a cursor of another list is refused. */
export function signedCursor(namespace: string): SignedCursor {
  const sign = (body: string) => mockDigest([namespace, body]);
  return {
    encode: payload => {
      const body = JSON.stringify(payload);
      return `${sign(body)}.${encodeURIComponent(body)}`;
    },
    decode: (raw, accept) => {
      const dot = raw.indexOf('.');
      if (dot <= 0) return null;
      let body: string;
      try {
        body = decodeURIComponent(raw.slice(dot + 1));
      } catch {
        return null;
      }
      if (raw.slice(0, dot) !== sign(body)) return null;
      let parsed: unknown;
      try {
        parsed = JSON.parse(body);
      } catch {
        return null;
      }
      return accept(parsed) ? parsed : null;
    },
  };
}

export type CompareField<K> = { get: (key: K) => string | number; direction?: 1 | -1 };

/** A comparator over keys: the first field that differs decides, in that field's direction (ascending by default). */
export function compareFields<K>(fields: readonly CompareField<K>[]): (a: K, b: K) => number {
  return (a, b) => {
    for (const { get, direction = 1 } of fields) {
      const [x, y] = [get(a), get(b)];
      if (x !== y) return (x < y ? -1 : 1) * direction;
    }
    return 0;
  };
}

/**
 * One keyset page: the entries strictly after `after` in `compare` order, at most `limit` of them. `next` is the last
 * returned entry's key when more entries follow, else `null`; the caller puts it in its cursor.
 */
export function keysetPage<E, K>(
  entries: readonly E[],
  { limit, key, compare, after }: { limit: number; key: (entry: E) => K; compare: (a: K, b: K) => number; after: K | null },
): { page: E[]; next: K | null } {
  const window = entries
    .filter(entry => after === null || compare(key(entry), after) > 0)
    .sort((a, b) => compare(key(a), key(b)))
    .slice(0, limit + 1);
  const hasMore = window.length > limit;
  if (hasMore) window.pop();
  const last = window.at(-1);
  return { page: window, next: hasMore && last !== undefined ? key(last) : null };
}
