import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { sameDrawing } from '../chartDrawing';

it('U4 compares equal records across realms and keeps class instances opaque', () => {
  const formatter = () => 'label';
  const left: unknown = runInNewContext('({ label: { formatter }, data: [3] })', { formatter });
  const right: unknown = runInNewContext('({ label: { formatter }, data: [3] })', { formatter });
  class Series {
    label = { formatter };
    data = [3];
  }

  expect(sameDrawing(left, right, { compareFunctions: true })).toBe(true);
  expect(sameDrawing(left, new Series(), { compareFunctions: true })).toBe(false);
});
