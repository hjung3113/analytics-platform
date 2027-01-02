import { describe, expect, it } from 'vitest';
import { oklab, rgbOf } from '@ap/ui/theme';
import type { HighlightTarget } from '../barHighlight';
import {
  EMPTY_HIGHLIGHT_LIST,
  MAX_HIGHLIGHT_LINES,
  addHighlight,
  addHighlights,
  moveHighlight,
  recolorHighlight,
  removeHighlight,
  setHighlightGrey,
  setHighlightOff,
} from '../highlightList';

const target = (
  field: HighlightTarget['field'],
  value: string,
  name = value,
): HighlightTarget => ({ field, value, name });

describe('highlightList', () => {
  it('adds new targets on top with unused/least-used colour, handles duplicates, off targets, same name with other value, and 50-line cap', () => {
    expect(EMPTY_HIGHLIGHT_LIST).toEqual({ lines: [], grey: false });

    const r1 = addHighlight(EMPTY_HIGHLIGHT_LIST, target('Module', 'M1', 'PM1'));
    expect(r1.status).toBe('added');
    expect(r1.line).toMatchObject({ target: target('Module', 'M1', 'PM1'), color: 1, off: false });
    expect(r1.list.lines).toHaveLength(1);

    // Same target twice (while on) -> already there, same reference
    const r1Dup = addHighlight(r1.list, target('Module', 'M1', 'Different Name'));
    expect(r1Dup.status).toBe('existing');
    expect(r1Dup.line).toBe(r1.line);
    expect(r1Dup.list).toBe(r1.list);

    // Same name, different value -> new line on top with next colour
    const r2 = addHighlight(r1.list, target('Module', 'M2', 'PM1'));
    expect(r2.status).toBe('added');
    expect(r2.line?.color).toBe(2);
    expect(r2.list.lines.map(l => l.target.value)).toEqual(['M2', 'M1']);

    // Turn M1 off, then re-add M1 -> turns on at its place and colour
    const withM1Off = setHighlightOff(r2.list, r1.line!.id, true);
    expect(withM1Off.lines[1]?.off).toBe(true);
    const r1Shown = addHighlight(withM1Off, target('Module', 'M1', 'Other Name'));
    expect(r1Shown.status).toBe('shown');
    expect(r1Shown.line?.id).toBe(r1.line!.id);
    expect(r1Shown.line?.color).toBe(1);
    expect(r1Shown.line?.off).toBe(false);
    expect(r1Shown.list.lines.map(l => l.id)).toEqual([r2.line!.id, r1.line!.id]);

    // Off lines still count toward used colours when picking next colour
    const withM2Off = setHighlightOff(r1Shown.list, r2.line!.id, true);
    const r3 = addHighlight(withM2Off, target('Motion', 'Transfer'));
    expect(r3.status).toBe('added');
    expect(r3.line?.color).toBe(3);

    const r4 = addHighlight(r3.list, target('Lot', 'L1'));
    expect(r4.line?.color).toBe(4);
    const r5 = addHighlight(r4.list, target('wafer', 'W1'));
    expect(r5.line?.color).toBe(5);

    // Sixth line: the original five are used, so the next palette colour is chosen.
    const r6 = addHighlight(r5.list, target('Motion', 'Process'));
    expect(r6.status).toBe('added');
    expect(r6.line?.color).toBe(24); // Pink is farthest from the five colours in use.

    // Fill up to 50 lines
    let list = r6.list;
    const seenIds = new Set(list.lines.map(l => l.id));
    for (let i = list.lines.length; i < MAX_HIGHLIGHT_LINES; i++) {
      const added = addHighlight(list, target('Motion', `M-${i}`));
      expect(added.status).toBe('added');
      expect(seenIds.has(added.line!.id)).toBe(false);
      seenIds.add(added.line!.id);
      list = added.list;
    }
    expect(list.lines).toHaveLength(50);

    // 51st line is refused and returns the same reference
    const refused = addHighlight(list, target('Motion', 'M-51'));
    expect(refused.status).toBe('full');
    expect(refused.line).toBeUndefined();
    expect(refused.list).toBe(list);

    // Re-adding an existing off target at 50 lines still turns it on
    const offAt50 = setHighlightOff(list, r1.line!.id, true);
    const turnedOnAt50 = addHighlight(offAt50, target('Module', 'M1'));
    expect(turnedOnAt50.status).toBe('shown');
    expect(turnedOnAt50.line?.off).toBe(false);

    // Removing a line and adding a new one produces a fresh unique id
    const removed = removeHighlight(list, r6.line!.id);
    const readded = addHighlight(removed, target('Motion', 'Process'));
    expect(readded.status).toBe('added');
    expect(seenIds.has(readded.line!.id)).toBe(false);
  });

  it('returns the exact same reference for every command that changes nothing', () => {
    const r1 = addHighlight(EMPTY_HIGHLIGHT_LIST, target('Module', 'A'));
    const r2 = addHighlight(r1.list, target('Module', 'B'));
    const r3 = addHighlight(r2.list, target('Module', 'C'));
    // Order: [C, B, A]
    const list = r3.list;
    const [c, b, a] = list.lines;

    expect(addHighlight(list, target('Module', 'B')).list).toBe(list);
    expect(moveHighlight(list, 'missing', null)).toBe(list);
    expect(moveHighlight(list, c!.id, 'missing')).toBe(list);
    expect(moveHighlight(list, b!.id, b!.id)).toBe(list);
    expect(moveHighlight(list, c!.id, b!.id)).toBe(list); // already right before B
    expect(moveHighlight(list, a!.id, null)).toBe(list); // already at end
    expect(recolorHighlight(list, 'missing', 5)).toBe(list);
    expect(recolorHighlight(list, c!.id, c!.color)).toBe(list);
    expect(setHighlightOff(list, 'missing', true)).toBe(list);
    expect(setHighlightOff(list, c!.id, false)).toBe(list);
    expect(removeHighlight(list, 'missing')).toBe(list);
    expect(setHighlightGrey(list, false)).toBe(list);

    const greyOn = setHighlightGrey(list, true);
    expect(greyOn).not.toBe(list);
    expect(setHighlightGrey(greyOn, true)).toBe(greyOn);
  });

  it('adds several unique targets in one command, turns on off ones, deduplicates, and enforces the 50-line cap', () => {
    const r1 = addHighlights(EMPTY_HIGHLIGHT_LIST, [
      target('Module', 'M1', 'PM1'),
      target('Motion', 'Transfer'),
      target('Module', 'M1', 'PM1'),
    ]);
    expect(r1.full).toBe(false);
    expect(r1.list.lines.map(l => l.target.value)).toEqual(['M1', 'Transfer']);
    expect(r1.added).toHaveLength(2);
    expect(r1.lines).toHaveLength(2);

    // Same targets again while on -> exact same list reference
    const rDup = addHighlights(r1.list, [target('Module', 'M1', 'PM1'), target('Motion', 'Transfer')]);
    expect(rDup.list).toBe(r1.list);
    expect(rDup.added).toHaveLength(0);

    // Off line turned back on along with a new line
    const withOff = setHighlightOff(r1.list, r1.list.lines[1]!.id, true);
    const r2 = addHighlights(withOff, [target('Motion', 'Transfer'), target('Lot', 'L01')]);
    expect(r2.list.lines.map(l => l.target.value)).toEqual(['L01', 'M1', 'Transfer']);
    expect(r2.list.lines[2]?.off).toBe(false);
    expect(r2.added.map(l => l.target.value)).toEqual(['L01']);
    expect(r2.shown.map(l => l.target.value)).toEqual(['Transfer']);

    // 50-line cap: adding 49 more adds 47 and marks full
    const batch = Array.from({ length: 49 }, (_, i) => target('Motion', `Batch-${i}`));
    const rCap = addHighlights(r2.list, batch);
    expect(rCap.list.lines).toHaveLength(MAX_HIGHLIGHT_LINES);
    expect(rCap.full).toBe(true);
    expect(rCap.added).toHaveLength(MAX_HIGHLIGHT_LINES - 3);
  });
});

it('uses all 24 palette colours before repeating and defers colours already in the chart', () => {
  const result = addHighlights(
    EMPTY_HIGHLIGHT_LIST,
    Array.from({ length: 26 }, (_, i) => target('Motion', String(i))),
    ['#0b7f75', '#2e6bd9'].map(hex => oklab(rgbOf(hex))),
  );
  const colors = result.added.map(line => line.color);
  expect(colors.slice(0, 5)).toEqual([1, 2, 3, 4, 5]);
  expect(new Set(colors.slice(0, 24)).size).toBe(24);
  expect(colors.slice(5, 9)).toEqual([24, 9, 23, 14]);
  expect(colors.slice(22)).toEqual([16, 19, 1, 2]);
});
