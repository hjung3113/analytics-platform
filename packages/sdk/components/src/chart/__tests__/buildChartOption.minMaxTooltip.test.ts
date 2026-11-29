import { describe, expect, it } from 'vitest';
import { buildChartOption } from '../buildChartOption';
import { baselineInput } from '../__fixtures__/baselineInput';

type Tip = (params: { seriesId: string; dataIndex: number }[]) => string;
const tooltipOf = (extra: Parameters<typeof baselineInput>[0] = {}) =>
  (buildChartOption(baselineInput(extra)) as unknown as { tooltip: { formatter?: Tip } }).tooltip.formatter;
const row = (dataIndex: number) => [{ seriesId: 'a', dataIndex }, { seriesId: 'b', dataIndex }];

// The outlines carry no text (#3325): the axis tooltip names the minimum and maximum, next to the selection summary.
describe('Min/Max words in the axis tooltip (#3325)', () => {
  it.each([true, false])('names each series extreme on its row, stacked=%s', stacked => {
    const tip = tooltipOf({ stacked });
    expect(tip?.(row(0)).split('<br/>')).toEqual(['R1 · A: 800 s · 최대', 'R1 · B: 100 s']);
    expect(tip?.(row(1)).split('<br/>')).toEqual(['R2 · A: 20 s · 최소', 'R2 · B: 0 s · 최소']);
    expect(tip?.(row(3)).split('<br/>')).toEqual(['R4 · A: 600 s', 'R4 · B: 400 s · 최대']);
  });

  it('uses the English words', () => {
    expect(tooltipOf({ lang: 'en' })?.(row(0)).split('<br/>')[0]).toBe('R1 · A: 800 s · Max');
  });

  it('keeps the default tooltip when Min/Max is off', () => {
    expect(tooltipOf({ extremes: undefined })).toBeUndefined();
  });
});
