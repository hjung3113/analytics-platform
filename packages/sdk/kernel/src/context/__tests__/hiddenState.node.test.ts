import { expect, it } from 'vitest';
import { hiddenKeysOf } from '../hiddenState';

const menu = { hiddenPageKeys: ['filter'] };

it.each([
  { mode: 'main', addressStateMode: false, keys: ['filter'] },
  { mode: 'main', addressStateMode: true, keys: [] },
  { mode: 'pane', addressStateMode: false, keys: ['filter'] },
  { mode: 'pane', addressStateMode: true, keys: ['filter'] },
] as const)('uses $keys as hidden keys in $mode with addressStateMode=$addressStateMode', ({ keys, ...options }) => {
  expect(hiddenKeysOf(menu, options)).toEqual(keys);
});
