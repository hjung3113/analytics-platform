import * as echarts from 'echarts/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildChartOption } from '../buildChartOption';
import { baselineInput } from '../__fixtures__/baselineInput';
import { setChartTextMeasurer } from '../chartTextMeasure';
import { engineFor, read, rooted } from './drawnText';

/** Bold letters are a px wider than plain ones, for the fitting and for the renderer. */
const widthOf = (text: string, font = '') => [...text].reduce((sum, letter) => sum + (letter === '·' ? 3 : letter === '国' ? 12 : /\b(?:bold|700)\b/.test(font) ? 8 : 7), 0);
beforeEach(() => {
  echarts.setPlatformAPI({ measureText: (text, font) => ({ width: widthOf(text, font) }) });
  setChartTextMeasurer(widthOf);
});

type Input = NonNullable<Parameters<typeof baselineInput>[0]>;
function draw(rows: string[], width: number, height: number, more: Input) {
  const option = buildChartOption(baselineInput({
    displayed: [{ id: 'a', name: 'A', color: 'chart-blue', kind: 'bar', points: rows.map((x, i) => [x, i + 1]) }], categories: rows, chartWidth: width,
    extremes: undefined, markLines: undefined, rowPitch: 24, activeCategory: null, ...more,
  }));
  const chart = engineFor(width, height);
  try {
    chart.setOption(rooted(option));
    const series = option.series as { id?: string; data: { name: string }[] }[];
    return { rows: read(chart).rows.map(({ text }) => text), hover: series.find(({ id }) => id === '__rowLabels')?.data.map(({ name }) => name) };
  } finally { chart.dispose(); }
}
const groupsOf = (rows: string[]) => ({ header: 'Hall', byCategory: new Map(rows.map(row => [row, { group: 'G' }])) });
const LONG = ['A very long category name of line 1', 'A very long category name of line 2', 'Short name'];

describe('the name of a grouped row', () => {
  it('is written whole where its column holds it, though another row could be bold', () => {
    const { rows, hover } = draw(LONG, 340, 132, { rowGroups: groupsOf(LONG) });
    expect(rows).toEqual(LONG);
    expect(hover).toBeUndefined();
  });
  it.each([null, ...LONG])('has its whole name on hover exactly where one is not written whole, active: %s', activeCategory => {
    const seen = new Set<boolean>();
    for (let width = 120; width <= 460; width += 4) {
      const { rows, hover } = draw(LONG, width, 132, { rowGroups: groupsOf(LONG), activeCategory });
      if (!rows.length) continue;
      const whole = LONG.every(name => rows.includes(name));
      seen.add(whole);
      expect(hover, `${width}px: ${rows.join(' | ')}`).toEqual(whole ? undefined : LONG);
    }
    expect(seen).toEqual(new Set([true, false]));
  });
});

it("draws the names of an 'auto' column whole up to its cap, whichever row is bold", () => {
  const rows = ['Station 101', 'Station 1020', 'Line 3'];
  for (const activeCategory of [null, ...rows]) expect(draw(rows, 340, 132, { rowLabelWidth: 'auto', activeCategory }).rows).toEqual(rows);
});
