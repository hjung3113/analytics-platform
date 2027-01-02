import { describe, expect, it } from 'vitest';
import { chosenBlockWantedHeight, PICKER_ROW_HEIGHT } from '../pickerLayout';

describe('chosenBlockWantedHeight', () => {
  it('reserves the opening space during loading and fits all known names', () => {
    expect(chosenBlockWantedHeight(0, false)).toBe(0);
    expect(chosenBlockWantedHeight(0, true)).toBe(134);
    expect(chosenBlockWantedHeight(4, true)).toBe(134);
    expect(chosenBlockWantedHeight(3_000, false)).toBe(3_000 * PICKER_ROW_HEIGHT + 9);
    expect(chosenBlockWantedHeight(3_000, true)).toBe(chosenBlockWantedHeight(3_000, false));
  });
});
