import { describe, expect, it } from 'vitest';
import { compareFields, keysetPage, mockDigest, signedCursor } from '../index';

// Mock-side keyset paging pieces menus share (#3550): a digest, a signed opaque cursor and a keyset page.
describe('mockDigest', () => {
  it('is FNV-1a over the JSON text, as 8 hex characters by default and padded to a wider width on request', () => {
    expect(mockDigest('a')).toBe('61a1cfea');
    expect(mockDigest('a')).toHaveLength(8);
    expect(mockDigest('a', 64)).toBe('61a1cfea'.padStart(64, '0'));
    expect(mockDigest(['x', 1])).toBe(mockDigest(['x', 1]));
    expect(mockDigest(['x', 1])).not.toBe(mockDigest(['x', 2]));
  });
});

type Payload = { binding: string; n: number };
const isPayload = (binding: string) => (value: unknown): value is Payload =>
  typeof value === 'object' && value !== null && (value as Payload).binding === binding && Number.isInteger((value as Payload).n);

describe('signedCursor', () => {
  const cursor = signedCursor('test-cursor-v1');

  it('round-trips a payload the guard accepts', () => {
    const raw = cursor.encode({ binding: 'b1', n: 3 });
    expect(raw).toMatch(/^[0-9a-f]{8}\./);
    expect(cursor.decode(raw, isPayload('b1'))).toEqual({ binding: 'b1', n: 3 });
  });

  it('refuses a cursor bound to something else, a tampered body, another namespace and malformed text', () => {
    const raw = cursor.encode({ binding: 'b1', n: 3 });
    expect(cursor.decode(raw, isPayload('b2'))).toBeNull();
    const [sig, body] = [raw.slice(0, raw.indexOf('.')), raw.slice(raw.indexOf('.') + 1)];
    expect(cursor.decode(`${sig}.${body.replace('3', '4')}`, isPayload('b1'))).toBeNull();
    expect(signedCursor('other-v1').decode(raw, isPayload('b1'))).toBeNull();
    for (const bad of ['', '.', 'nodot', `.${body}`, `${sig}.%E0%A4%A`, `${mockDigest(['test-cursor-v1', '{'])}.%7B`]) {
      expect(cursor.decode(bad, isPayload('b1'))).toBeNull();
    }
  });
});

type Key = { time: number; id: string };
const rows: Key[] = [{ time: 2, id: 'b' }, { time: 1, id: 'a' }, { time: 2, id: 'a' }, { time: 3, id: 'c' }];

describe('compareFields', () => {
  it('compares field by field, each in its own direction', () => {
    const newest = compareFields<Key>([{ get: k => k.time, direction: -1 }, { get: k => k.id }]);
    expect([...rows].sort(newest)).toEqual([{ time: 3, id: 'c' }, { time: 2, id: 'a' }, { time: 2, id: 'b' }, { time: 1, id: 'a' }]);
    expect(newest({ time: 2, id: 'a' }, { time: 2, id: 'a' })).toBe(0);
  });
});

describe('keysetPage', () => {
  const compare = compareFields<Key>([{ get: k => k.time }, { get: k => k.id }]);
  const page = (after: Key | null, limit = 2) => keysetPage(rows, { limit, key: r => r, compare, after });

  it('returns the first page sorted, with the last key when more rows follow', () => {
    expect(page(null)).toEqual({ page: [{ time: 1, id: 'a' }, { time: 2, id: 'a' }], next: { time: 2, id: 'a' } });
  });

  it('continues strictly after the given key and ends with next null', () => {
    expect(page({ time: 2, id: 'a' })).toEqual({ page: [{ time: 2, id: 'b' }, { time: 3, id: 'c' }], next: null });
    expect(page({ time: 3, id: 'c' })).toEqual({ page: [], next: null });
  });

  it('gives next null when the rows fit the limit exactly', () => {
    expect(page(null, 4).next).toBeNull();
  });
});
