import { expect, it } from 'vitest';
import { heirOf } from '../settled';

const place = (visible: boolean, group: number) => ({ visible, lone: false, group });
it.each([
  ['the first screen in front', { '': place(true, 1), b: place(true, 0) }, ''],
  ['the one in front of it, not one of another group before it', { '': place(false, 1), b: place(true, 0), c: place(true, 1) }, 'c'],
  ['the one that is seen, where its group is out of sight', { '': place(false, 1), b: place(true, 0), c: place(false, 1) }, 'b'],
  ['the first screen, where nothing is told', {}, ''],
])('gives the focus to %s', (_, places, heir) => { expect(heirOf(places)).toBe(heir); });
