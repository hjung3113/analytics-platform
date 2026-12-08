import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { createSealedCursor } from '../sealed-cursor.js';

const schema = z.object({ after: z.string().uuid(), expires: z.number().int() }).strict();
const AFTER = '00000000-0000-4000-8000-000000000001';
const binding = ['workspace', 'actor', 'list', 50] as const;

afterEach(() => vi.useRealTimers());

describe('createSealedCursor', () => {
  it('round-trips a payload for the same binding, as a tuple or as bytes', () => {
    const codec = createSealedCursor(schema);
    const value = { after: AFTER, expires: Date.now() + 60_000 };
    expect(codec.decode(binding, codec.encode(binding, value))).toEqual(value);
    const bytes = Buffer.from('bound');
    expect(codec.decode(bytes, codec.encode(bytes, value))).toEqual(value);
  });

  it('refuses another binding, another instance, a tampered or non-canonical token', () => {
    const codec = createSealedCursor(schema);
    const token = codec.encode(binding, { after: AFTER, expires: Date.now() + 60_000 });
    expect(codec.decode(['workspace', 'actor', 'list', 51], token)).toBeNull();
    expect(createSealedCursor(schema).decode(binding, token)).toBeNull();
    const flipped = Buffer.from(token, 'base64url');
    flipped[flipped.length - 1] = (flipped[flipped.length - 1] ?? 0) ^ 1;
    expect(codec.decode(binding, flipped.toString('base64url'))).toBeNull();
    expect(codec.decode(binding, `${token}=`)).toBeNull();
    expect(codec.decode(binding, 'short')).toBeNull();
  });

  it('refuses an authentic payload of the wrong shape', () => {
    const codec = createSealedCursor(schema);
    const token = codec.encode(binding, { after: 'not-a-uuid', expires: Date.now() + 60_000 } as never);
    expect(codec.decode(binding, token)).toBeNull();
  });

  it('expires', () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const codec = createSealedCursor(schema);
    const token = codec.encode(binding, { after: AFTER, expires: 1_000_500 });
    vi.setSystemTime(1_000_499);
    expect(codec.decode(binding, token)).not.toBeNull();
    vi.setSystemTime(1_000_500);
    expect(codec.decode(binding, token)).toBeNull();
  });
});
