import { describe, expect, it } from 'vitest';
import { drawnColumns } from '../geometry';

describe('pane layout columns', () => {
  it('stacks at the existing equal-share 692px threshold regardless of unequal stored ratios', () => {
    expect(drawnColumns(2, 692)).toBe(2);
    expect(drawnColumns(2, 691)).toBe(1);
  });
});
