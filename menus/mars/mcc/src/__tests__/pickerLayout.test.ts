import { describe, expect, it } from 'vitest';
import {
  PICKER_BORDER_PX,
  PICKER_CHOSEN_MIN_HEIGHT,
  PICKER_KINDS_HEIGHT,
  PICKER_RESULTS_MIN_HEIGHT,
  chosenBlockHeight,
  chosenBlockWantedHeight,
} from '../pickerLayout';

describe('chosenBlockHeight (C13 / C16)', () => {
  const rooms = [0, 12, 48, 80, 100, 112, 136, 140, 180, 220, 260, 320, 480, 720];
  const wanteds = [
    0,
    chosenBlockWantedHeight(1, false),
    chosenBlockWantedHeight(2, false),
    chosenBlockWantedHeight(4, false),
    chosenBlockWantedHeight(10, false),
    chosenBlockWantedHeight(0, true),
  ];

  it('stays between min and wanted, reserves kinds and 1.5 result rows, and ignores messages', () => {
    for (const room of rooms) {
      for (const wanted of wanteds) {
        const height = chosenBlockHeight(room, wanted);
        if (wanted === 0) {
          expect(height).toBe(0);
          continue;
        }
        const chosenMin = Math.min(wanted, PICKER_CHOSEN_MIN_HEIGHT);
        expect(height).toBeGreaterThanOrEqual(chosenMin);
        expect(height).toBeLessThanOrEqual(wanted);
        const innerRoom = Math.max(0, room - PICKER_BORDER_PX);
        if (innerRoom >= PICKER_KINDS_HEIGHT + PICKER_RESULTS_MIN_HEIGHT + chosenMin) {
          expect(height + PICKER_KINDS_HEIGHT + PICKER_RESULTS_MIN_HEIGHT).toBeLessThanOrEqual(innerRoom);
        } else {
          expect(height).toBe(chosenMin);
        }
      }
    }
  });
});
