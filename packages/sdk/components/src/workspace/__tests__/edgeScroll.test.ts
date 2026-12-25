import { describe, expect, it } from 'vitest';
import { edgeScrollDelta } from '../edgeScroll';

const [BAND, PADDING, GAP] = [28, 6, 4];

/** A strip that jumps to each stop and is held at its ends, as a browser holds it. */
function strip(widths: readonly number[], width: number) {
  let x = PADDING;
  const content = widths.map(size => { const span = { left: x, right: x + size }; x += size + GAP; return span; });
  const max = x - GAP + PADDING - width;
  let scroll = 0;
  const chips = () => content.map(chip => ({ left: chip.left - scroll, right: chip.right - scroll }));
  return {
    max,
    get scroll() { return scroll; },
    canScroll: (side: 'left' | 'right') => side === 'left' ? scroll > 1 : max - scroll > 1,
    press(side: 'left' | 'right') { scroll = Math.max(0, Math.min(max, scroll + edgeScrollDelta(side, chips(), width, BAND))); },
    /** Chips inside the strip and clear of the band of each button now shown. */
    clear: () => chips().flatMap((chip, index) => chip.left >= (scroll > 1 ? BAND : 0) - 1
      && chip.right <= width - (max - scroll > 1 ? BAND : 0) + 1 ? [index] : []),
  };
}

describe('edgeScrollDelta', () => {
  it.each([
    { name: 'five icon chips in 96px', widths: Array<number>(5).fill(32), width: 96 },
    { name: '27 icon chips in 760px', widths: Array<number>(27).fill(32), width: 760 },
    { name: 'chips at fractions of a pixel', widths: Array<number>(12).fill(32.4), width: 200.3 },
    { name: 'labelled chips of different widths', widths: [120, 60, 144, 80, 90, 140, 70], width: 210 },
  ])('shows every chip clear of the buttons at some stop, both ways: $name', ({ widths, width }) => {
    const row = strip(widths, width);
    for (const side of ['right', 'left'] as const) {
      const seen = new Set(row.clear());
      for (let press = 0; row.canScroll(side); press += 1) {
        expect(press).toBeLessThan(widths.length);
        row.press(side);
        for (const index of row.clear()) seen.add(index);
      }
      expect([...seen].sort((a, b) => a - b)).toEqual(widths.map((_, index) => index));
      expect(row.scroll).toBeCloseTo(side === 'right' ? row.max : 0, 0);
    }
  });

  it('brings the first covered chip to the near edge of the space between the buttons', () => {
    const row = strip(Array<number>(5).fill(32), 96);
    row.press('right');
    // Chip 1 starts at 42 px and now stands at the 28 px band.
    expect(row.scroll).toBe(14);
    row.press('right');
    expect(row.scroll).toBe(50);
  });

  it('still moves on past chips wider than the space between the buttons', () => {
    const row = strip([32, 200, 200, 32], 96);
    for (const side of ['right', 'left'] as const) {
      for (let press = 0; row.canScroll(side); press += 1) {
        expect(press).toBeLessThan(5);
        const before = row.scroll;
        row.press(side);
        expect(Math.abs(row.scroll - before)).toBeGreaterThan(1);
      }
    }
    expect(row.scroll).toBe(0);
  });
});
