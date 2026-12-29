import { describe, expect, it } from 'vitest';
import { ALONE, heirOf, pairPlaces, settledOf, type DockAnswer, type Target } from '../settled';

const place = (visible: boolean, group: number) => ({ visible, lone: false, group });
const SHOWN = { '': place(false, 0), old: place(true, 0) }, REPORT = { '': place(true, 0), x: place(false, 0) }, PAIR = pairPlaces('x');
const scope = { owner: "owner", tab: "tab", name: "target" };
const targets = {
  one: { ...scope, kind: 'one' }, 'pair, final': { ...scope, kind: 'pair', share: 50, side: 'x', final: true }, 'pair, stand-in': { ...scope, kind: 'pair', share: 50, side: 'x', final: false },
  dock: { ...scope, kind: 'dock', dock: null }, 'unknown, one side': { ...scope, kind: 'unknown', several: false }, 'unknown, several': { ...scope, kind: 'unknown', several: true },
} satisfies Record<string, Target>;
const answers = [{ kind: 'coming' }, { kind: 'failed' }, { kind: 'broke' }, { kind: 'old' }, { kind: 'now', places: REPORT }] satisfies DockAnswer[];

/** Every combination, in the order of `answers`: the table of the design. */
const TABLE = {
  one: [ALONE, ALONE, ALONE, ALONE, ALONE],
  'pair, final': [PAIR, PAIR, PAIR, PAIR, PAIR],
  'pair, stand-in': [null, null, null, null, null],
  dock: [null, SHOWN, SHOWN, null, REPORT],
  'unknown, one side': [null, null, null, null, null],
  'unknown, several': [null, SHOWN, null, null, null],
} satisfies Record<keyof typeof targets, unknown[]>;

describe.each(Object.keys(TABLE) as (keyof typeof TABLE)[])('%s', name => {
  it.each(answers.map((dock, at) => [dock.kind, dock, TABLE[name][at]] as const))('dock %s', (_, dock, expected) => {
    expect(settledOf(targets[name], dock, true, SHOWN)).toEqual(expected);
    expect(settledOf(targets[name], dock, false, SHOWN)).toBe(SHOWN);
  });
});

it.each([
  ['the first screen in front', { '': place(true, 1), b: place(true, 0) }, ''],
  ['the one in front of it, not one of another group before it', { '': place(false, 1), b: place(true, 0), c: place(true, 1) }, 'c'],
  ['the one that is seen, where its group is out of sight', { '': place(false, 1), b: place(true, 0), c: place(false, 1) }, 'b'],
  ['the first screen, where nothing is told', {}, ''],
])('gives the focus to %s', (_, places, heir) => { expect(heirOf(places)).toBe(heir); });
