import { expect, it } from 'vitest';
import { presetRoot } from '../preset';
import type { WorkspacePreset } from '../types';
import { UNIT } from '../../../dock/engine/shares';

// Bounded declared weights
{
it('converts exactly the declared number of preset shares', () => {
  // Seal the mapped vector so an out-of-bounds write fails immediately and
  // the mutant cannot keep growing the array to the JS length limit.
  const sizes = [1, 3];
  sizes.map = <Value>(callback: (value: number, index: number, array: number[]) => Value, thisArg?: unknown) =>
    Object.seal(Array.prototype.map.call(sizes, callback, thisArg) as Value[]);
  const preset: WorkspacePreset = {
    id: 'base',
    layout: {
      type: 'branch',
      dir: 'row',
      sizes,
      children: [
        { type: 'group', panels: ['p'], active: 'p' },
        { type: 'group', panels: ['a'], active: 'a' },
      ],
    },
  };

  expect(presetRoot(preset, ['p', 'a'], 'p')).toEqual({
    ...preset.layout,
    sizes: [250_000, 750_000],
  });
});
}


// Weight normalization before engine conversion
{
const leaf = { type: 'group', panels: ['p'], active: 'p' } as const;
const children = [{ ...leaf, panels: ['p'] }, { type: 'group', panels: ['a'], active: 'a' }];

function readSizes(value: unknown) {
  const declaration = { id: 'base', layout: { type: 'branch', dir: 'row', sizes: value, children } };
  return presetRoot(declaration as WorkspacePreset, ['p', 'a'], 'p');
}

it.each([
  { label: 'scalar', value: 10 },
  { label: 'wrong array length', value: [5, 95, 1] },
  { label: 'zero', value: [100, 0] },
  { label: 'negative', value: [5, -7] },
  { label: 'non-number', value: [5, '95'] },
  { label: 'infinite', value: [1, Infinity] },
  { label: 'underflowing ratio', value: [Number.MIN_VALUE, Number.MAX_VALUE] },
])('keeps both children with equal weights for a $label declaration', ({ value }) => {
  expect(readSizes(value)).toEqual({ type: 'branch', dir: 'row', children, sizes: [UNIT, UNIT] });
});

it('normalizes large finite weights without overflowing the sum', () => {
  expect(readSizes([Number.MAX_VALUE, Number.MAX_VALUE / 2])).toEqual({
    type: 'branch', dir: 'row', children, sizes: [666_667, 333_333],
  });
});
}
