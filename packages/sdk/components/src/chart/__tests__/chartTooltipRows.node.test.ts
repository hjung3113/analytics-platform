import { describe, expect, it, vi } from 'vitest';
import { cutTooltipLines } from '../chartTooltipRows';

const rows = [
  { value: 1, html: 'pointed' }, { value: null, html: 'unknown' },
  { value: 9, html: 'highest' }, { value: 3, html: 'middle' }, { value: 5, html: 'next' },
];
const summary = (count: number) => `+${count}`;

describe('cutTooltipLines', () => {
  it('measures the full content first and returns it in given order at exact fit', () => {
    const fits = vi.fn((lines: readonly string[]) => lines.length <= 6);
    const pin = vi.fn(() => 0);
    const full = ['pointed', 'unknown', 'highest', 'middle', 'next', 'mark'];
    expect(cutTooltipLines(rows, { fits, pin, summary, fixed: ['mark'] })).toEqual(full);
    expect(fits.mock.calls).toEqual([[full]]);
    expect(pin).not.toHaveBeenCalled();
  });

  it('sorts overflow, keeps the low pin and measures the final rows with their summary and mark', () => {
    const fits = vi.fn((lines: readonly string[]) => lines.length <= 5 && !lines.includes('next'));
    const result = ['highest', 'pointed', '+3', 'mark'];
    expect(cutTooltipLines(rows, { fits, pin: () => 0, summary, fixed: ['mark'] })).toEqual(result);
    expect(fits).toHaveBeenLastCalledWith(result);
  });
});
