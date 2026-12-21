import { describe, expect, it } from 'vitest';
import { itemAt, lastAt } from '../itemAt';

describe('itemAt', () => {
  it('returns the element at an in-range index', () => {
    expect(itemAt(['a', 'b'], 1)).toBe('b');
    expect(itemAt(new Uint8Array([3, 4]), 0)).toBe(3);
  });

  it('throws TypeError for an out-of-range index, like an unchecked read would', () => {
    expect(() => itemAt(['a'], 1)).toThrow(TypeError);
    expect(() => itemAt([], 0)).toThrow(TypeError);
    expect(() => lastAt([])).toThrow(TypeError);
  });

  it('returns the last element', () => {
    expect(lastAt(['a', 'b'])).toBe('b');
  });
});
