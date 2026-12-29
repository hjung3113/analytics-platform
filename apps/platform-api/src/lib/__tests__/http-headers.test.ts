import { describe, expect, it } from 'vitest';
import { optionalIdempotencyKey, requireIdempotencyKey } from '../http-headers.js';

describe('Idempotency-Key UUID identity', () => {
  it.each([
    ['optional', optionalIdempotencyKey],
    ['required', requireIdempotencyKey],
  ] as const)('canonicalizes the %s key to lowercase', (_name, parse) => {
    const key = 'abcdef01-abcd-4abc-abcd-abcdef012345';
    expect(parse({ 'idempotency-key': key.toUpperCase() })).toBe(key);
  });
});
