import { describe, expect, it } from 'vitest';
import { changeRange, settleRange } from '../directRange';

describe('direct category range', () => {
  it('sweeps in either direction and snaps to a category', () => {
    expect(changeRange('sweep', [3, 3], 3, 0.8, 8)).toEqual([0.8, 3]);
    expect(settleRange('sweep', [3, 3], 3, 0.8, 8, 0)).toEqual([1, 3]);
  });

  it('constrains the handles and slides the band without changing its width', () => {
    expect(changeRange('start', [2, 4], 2, 7, 8)).toEqual([4, 4]);
    expect(changeRange('end', [2, 4], 4, 0, 8)).toEqual([2, 2]);
    expect(changeRange('band', [2, 4], 3, 0, 8)).toEqual([0, 2]);
    expect(changeRange('band', [2, 4], 3, 8, 8)).toEqual([5, 7]);
  });

  it('settles a moving band farther in the direction of travel', () => {
    expect(settleRange('band', [2, 4], 3, 3.2, 8, 0.02)).toEqual([4, 6]);
  });
});
