import { describe, expect, it } from 'vitest';
import { sameParams } from '../preferences';

// #3510: params are compared by own keys; an inherited Object.prototype member is never a value.
const own = (key: string, value: string): Record<string, string> => JSON.parse(`{"${key}":"${value}"}`);

describe('sameParams (#3510)', () => {
  it.each(['__proto__', 'constructor'])('distinguishes own %s values and matches equal ones', key => {
    expect(sameParams(own(key, 'a'), own(key, 'b'))).toBe(false);
    expect(sameParams(own(key, 'a'), own(key, 'a'))).toBe(true);
    expect(sameParams({}, {})).toBe(true);
  });

  it('an own value differs from a record that lacks the key', () => {
    expect(sameParams(own('constructor', 'Function'), {})).toBe(false);
    expect(sameParams({}, own('constructor', 'Function'))).toBe(false);
  });
});
