import { describe, expect, it } from 'vitest';
import { assignNoteLevels, noteLabelWidths, selectionLabelRow } from '../annotationLayout';

describe('annotation label layout (#399 AC-2)', () => {
  it('stacks labels of notes over the same or overlapping range, one row each', () => {
    expect(assignNoteLevels([{ from: 0, to: 10 }, { from: 0, to: 10 }, { from: 5, to: 20 }, { from: 30, to: 40 }])).toEqual([0, 1, 2, 0]);
  });

  it('reuses a free row once the earlier note ended', () => {
    expect(assignNoteLevels([{ from: 0, to: 10 }, { from: 5, to: 8 }, { from: 11, to: 12 }])).toEqual([0, 1, 0]);
  });

  it('truncates to the area width, never beyond the plot and never below a readable minimum', () => {
    expect(noteLabelWidths([{ from: 0, to: 10 }, { from: 0, to: 1000 }, { from: 0, to: 0 }], 10, 400)).toEqual([100, 400, 24]);
  });
});

it('gives the selection label the first row no overlapping note takes (#4522)', () => {
  const notes = [{ from: 2, to: 4 }, { from: 3, to: 5 }, { from: 8, to: 9 }];
  const levels = [0, 1, 0];
  const row = (from: number, to: number, pad = 0) => selectionLabelRow({ from, to }, notes, levels, { edge: 0.5, pad });
  expect(row(2, 4)).toBe(2);
  expect(row(4, 2)).toBe(2);
  expect(row(6, 7)).toBe(0);
  // The label of a narrow range is wider than the range: it can still reach the note beside it.
  expect(row(6, 7, 1)).toBe(2);
  expect(row(9, 9)).toBe(1);
});
