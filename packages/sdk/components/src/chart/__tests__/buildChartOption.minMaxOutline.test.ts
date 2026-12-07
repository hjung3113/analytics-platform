import { describe, expect, it } from 'vitest';
import { buildChartOption } from '../buildChartOption';
import { baselineInput } from '../__fixtures__/baselineInput';
import type { ChartSeries } from '../AnalysisChartFrame';
import { itemAt } from '../../itemAt';

type Datum = { itemStyle?: { borderColor?: string; borderWidth?: number; borderType?: unknown } };
type Option = { series: { id: string; data: (number | null | Datum)[] }[] };
const ROWS = ['R1', 'R2', 'R3'];
const bar = (id: string, color: ChartSeries['color'], values: number[]): ChartSeries => ({ id, name: id, color, kind: 'bar', points: ROWS.map((x, n) => [x, itemAt(values, n)]) });
const styleOf = (option: Option, id: string, index: number) => (option.series.find(s => s.id === id)!.data[index] as Datum).itemStyle;

// The outline is the only plot cue (#3325): an outline token equal to the piece fill would vanish into it (R-3325 C2).
describe('Min/Max outline on a fill of the same token (#3325)', () => {
  it.each([true, false])('draws a neutral outline in the same shape, stacked=%s', stacked => {
    const displayed = [bar('crit', 'chart-status-critical', [5, 9, 1]), bar('good', 'chart-status-good', [4, 8, 2])];
    const withExtremes = buildChartOption(baselineInput({
      displayed, categories: ROWS, stacked, activeCategory: null, markLines: undefined,
      extremes: new Map([['crit', { min: { x: 'R3', value: 1 }, max: { x: 'R2', value: 9 } }], ['good', { min: { x: 'R1', value: 4 }, max: { x: 'R2', value: 8 } }]]),
    })) as unknown as Option;
    expect(styleOf(withExtremes, 'crit', 1)).toMatchObject({ borderColor: 'neutral', borderWidth: 3, borderType: 'solid' });
    expect(styleOf(withExtremes, 'crit', 2)).toMatchObject({ borderColor: 'min', borderType: [6, 3] });
    expect(styleOf(withExtremes, 'good', 0)).toMatchObject({ borderColor: 'neutral', borderType: [6, 3] });
    expect(styleOf(withExtremes, 'good', 1)).toMatchObject({ borderColor: 'max', borderType: 'solid' });
  });
});
