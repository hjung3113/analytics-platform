import { describe, expect, it } from 'vitest';
import { buildChartOption } from '../buildChartOption';
import { baselineInput } from '../__fixtures__/baselineInput';

type Tip = (params: { seriesId: string; dataIndex: number }[]) => string;
const tooltipOf = (extra: Parameters<typeof baselineInput>[0] = {}) =>
  (buildChartOption(baselineInput(extra)) as unknown as { tooltip: { formatter?: Tip } }).tooltip.formatter;
/** #3499: header line, then one row per series with a marker dot and a bold value; the text without that markup. */
const lines = (html: string | undefined) => (html ?? '').replace(/<span[^>]*><\/span>/g, '').replace(/<\/?strong>/g, '').split('<br/>');
const row = (dataIndex: number) => [{ seriesId: 'a', dataIndex }, { seriesId: 'b', dataIndex }];

// The outlines carry no text (#3325): the axis tooltip names the minimum and maximum, next to the selection summary.
describe('Min/Max words in the axis tooltip (#3325)', () => {
  it.each([true, false])('names each series extreme on its row, stacked=%s', stacked => {
    const tip = tooltipOf({ stacked });
    expect(lines(tip?.(row(0)))).toEqual(['R1', 'A: 800 s · 최대', 'B: 100 s']);
    expect(lines(tip?.(row(1)))).toEqual(['R2', 'A: 20 s · 최소', 'B: 0 s · 최소']);
    expect(lines(tip?.(row(3)))).toEqual(['R4', 'A: 600 s', 'B: 400 s · 최대']);
  });

  it('uses the English words', () => {
    expect(lines(tooltipOf({ lang: 'en' })?.(row(0))).slice(0, 2)).toEqual(['R1', 'A: 800 s · Max']);
  });

  it('shows SDK rows without Min/Max words when Min/Max is off', () => {
    expect(tooltipOf({ extremes: undefined })?.(row(0)).replace(/<span[^>]*><\/span>/g, '').split('<br/>')).toEqual(['R1', 'A: <strong>800 s</strong>', 'B: <strong>100 s</strong>']);
  });
});
