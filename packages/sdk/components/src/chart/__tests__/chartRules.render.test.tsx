import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import { itemAt } from '../../itemAt';
import type { AnalysisChartProps } from '../AnalysisChart';
import type { ChartSeries } from '../AnalysisChartFrame';
import { LaneTimeline } from '../LaneTimeline';
import { OrderedIntervalTrack } from '../OrderedIntervalTrack';
import { SmallMultiplesGrid } from '../SmallMultiplesGrid';
import { AXIS_CHARTS, beside, engines, frame, installUnitCharts, kind, mount, NAMES, painted, press, series, type PanelSize } from './unitCharts';

/** The engine and these tests wait for frames. A frame that comes at once leaves their order and saves the waiting. */
vi.hoisted(() => {
  const waiting = new Map<number, ReturnType<typeof setTimeout>>();
  let last = 0;
  window.requestAnimationFrame = done => { const id = last += 1; waiting.set(id, setTimeout(() => { waiting.delete(id); done(performance.now()); }, 0)); return id; };
  window.cancelAnimationFrame = id => { clearTimeout(waiting.get(id)); waiting.delete(id); };
});

/** The rules that every chart kind follows (#4560). A rule runs over all the kinds it applies to, so a new kind goes into the lists below. */
installUnitCharts();

const SIZE: PanelSize = [560, 320];
const NULL = '미측정';
const NONE = '데이터 없음';
/** The word for a name that is not known. It never stands for a value. */
const UNKNOWN = '미확인';

type Spec = AnalysisChartProps['spec'];
type More = Partial<AnalysisChartProps>;
type Frame = Parameters<typeof frame>[1];
const cells = (values: readonly (number | null | undefined)[]) => values.flatMap((value, i) => value === undefined ? [] : [{ x: itemAt(NAMES, i % 3), y: i < 3 ? 'Day' : 'Night', value }]);
const heatmap = (values: readonly (number | null | undefined)[], more: Partial<Extract<Spec, { kind: 'heatmap' }>> = {}): Spec => ({ kind: 'heatmap', xLabels: NAMES, yLabels: ['Day', 'Night'], cells: cells(values), ...more });
const donut: Spec = { kind: 'donut', slices: NAMES.map((label, i) => ({ id: label, label, value: i + 1 })) };
const flow = (values: readonly number[], more: object = {}): Spec => ({ kind: 'sankey', items: ['Etch', 'Clean', 'Polish', 'Ship'].map(id => ({ id, label: id })),
  paths: values.map((value, i) => ({ steps: [itemAt(['Etch', 'Clean', 'Polish'], i), 'Ship'], value })), ...more }) as Spec;
const scatter = (y: number | null): Spec => ({ kind: 'scatter', xLabel: 'Hours', xUnit: 'h', yLabel: 'Y', points: [{ id: 'P1', x: 1, y: 2 }, { id: 'P2', x: 2, y }] });
const stats = { min: 0, q1: 1, median: 2, q3: 3, max: 4, n: 9 };
const boxes = (last: typeof stats | null): Spec => ({ kind: 'boxPlot', whisker: 'minMax', groups: NAMES.map((label, i) => ({ id: label, label, stats: i === 2 ? last : stats })) });
const bins = [{ start: 0, end: 1, count: 3 }, { start: 1, end: 2, count: 5 }];
const histogram: Spec = { kind: 'histogram', xLabel: 'Hours', xUnit: 'h', bins };
const ranked = (kindOf: 'topNBar' | 'pareto'): Spec => ({ kind: kindOf, defaultExpanded: true, items: NAMES.map((label, i) => ({ id: label, label, value: 3 - i, colorToken: 'chart-series-1' as const })) }) as Spec;
const TIMES = ['2026-01-05T00:00:00', '2026-01-06T00:00:00', '2026-01-07T00:00:00', '2026-01-08T00:00:00'];
const over = (xs: readonly string[], values: readonly (number | null)[], more: Partial<ChartSeries> = {}): ChartSeries => ({ id: 'a', name: 'Runs', color: 'chart-series-1', kind: 'line', points: xs.map((x, i) => [x, itemAt(values, i)]), ...more });
const inTime = (all: Frame['series'], more: Partial<Frame> = {}) => frame('ea', { xType: 'time', series: all, ...more });
const tiles = (all: readonly (readonly (number | null)[])[], more: Partial<Parameters<typeof SmallMultiplesGrid>[0]> = {}) => <SmallMultiplesGrid title="Tiles" unit="ea"
  series={all.map((values, i) => ({ id: `t${i}`, label: `Tile ${i}`, points: values.map((y, n) => ({ x: itemAt(TIMES, n), y })) }))} {...more} />;

/** What a person sees beside the plot, as one text. */
const seen = () => beside().join('|');
const legend = () => screen.queryByRole('group', { name: '범례' }) ?? screen.queryByRole('list', { name: '범례' });
/** Everything a reader can get, hidden texts included. */
const everything = () => [document.body.textContent, ...[...document.querySelectorAll('[aria-label],[aria-description],[title]')].flatMap(node => ['aria-label', 'aria-description', 'title'].map(name => node.getAttribute(name) ?? ''))].join('|');
const plot = () => itemAt(engines(), 0).getDom();
const follows = (first: Node, second: Node) => !!(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
/** The tooltip over one item or, on a Frame, over one category of every series. */
const tooltip = (params: unknown) => {
  const [{ formatter } = { formatter: (): string => '' }] = [itemAt(engines(), 0).getOption().tooltip].flat() as { formatter: (params: unknown) => string }[];
  return formatter(params);
};

describe('A1 a unit is said once', () => {
  it.each(Object.keys(AXIS_CHARTS))('%s: at the value axis, and in no legend row', async name => {
    await mount(itemAt([AXIS_CHARTS[name]], 0)!('min', [3, 2, 1], 'min'), [560, 320]);
    const narrow = ['rows with a measured gutter', 'rows with labels'].includes(name);
    // Those two promise their axis less than the three letters; every other axis has the room.
    if (!narrow) expect(painted().filter(({ text, axisName }) => axisName && text.includes('min')).length).toBeGreaterThan(0);
    expect(beside().filter(text => text.includes('min'))).toHaveLength(narrow ? 1 : 0);
  });
  it.each<[string, Spec]>([['donut', donut], ['heatmap', heatmap([1, 2, 3, 4, 5, 6])], ['Sankey', flow([3, 2, 1])]])('%s has no value axis: one line above the plot', async (_, spec) => {
    await mount(kind('ea', spec), SIZE);
    const said = document.querySelector('[title="단위: ea"]');
    expect(beside().filter(text => /\bea\b/.test(text))).toHaveLength(1);
    expect(follows(said!, plot())).toBe(true);
  });
  it('small multiples say it once, above the tiles', async () => {
    await mount(tiles([[1, 2]]), SIZE);
    expect(beside().filter(text => /\bea\b/.test(text))).toHaveLength(1);
  });
  it.each(['standard', 'full'] as const)('the summary of a Sankey gives the total without it (%s)', async chrome => {
    await mount(kind('ea', flow([3, 2, 1]), { chrome }), SIZE);
    const said = everything().match(/전체 \d[^|·]*/g) ?? [];
    expect(said.length).toBeGreaterThan(0);
    expect([...new Set(said.map(text => text.trim()))]).toEqual(['전체 6']);
  });
  it.each(['standard', 'full'] as const)('a Sankey with a unit-appending formatter still gives the total without the unit (%s)', async chrome => {
    await mount(kind('ea', flow([3, 2, 1], { valueFormat: (v: number) => `${v} ea` }), { chrome }), SIZE);
    const said = everything().match(/전체 \d[^|·]*/g) ?? [];
    expect(said.length).toBeGreaterThan(0);
    expect([...new Set(said.map(text => text.trim()))]).toEqual(['전체 6']);
  });
});

describe('A2 digits and the rounding note', () => {
  it('small multiples write every value with the digits of all tiles', async () => {
    await mount(tiles([[1, 2.5], [3.25, 4]], { table: true, showAxisControl: true }), SIZE);
    await press('표로 보기');
    const values = screen.getAllByRole('row').slice(1).map(row => within(row).getAllByRole('cell')[2]?.textContent);
    expect(values).toEqual(['1.00', '2.50', '3.25', '4.00']);
  });
  const NOTE = '반올림해 합계와 다를 수 있음';
  const skippedColumn: Spec = {
    kind: 'sankey',
    items: ['A', 'B', 'C', 'D', 'F'].map(id => ({ id, label: id })),
    totals: [
      { from: 'A', to: 'B', value: 1 }, { from: 'A', to: 'C', value: 1 }, { from: 'A', to: 'D', value: 1 }, { from: 'A', to: 'F', value: 3 },
      { from: 'B', to: 'F', value: 1 }, { from: 'C', to: 'F', value: 1 }, { from: 'D', to: 'F', value: 1 },
    ],
  };
  it.each<[string, Spec, number]>([
    ['donut', { kind: 'donut', slices: NAMES.map(label => ({ id: label, label, value: 1 })) }, 1],
    ['Sankey', flow([1, 1, 1]), 1],
    ['donut that adds up', { kind: 'donut', slices: NAMES.slice(0, 2).map(label => ({ id: label, label, value: 1 })) }, 0],
    ['Sankey that adds up', flow([1, 1]), 0],
    ['Sankey column that misses a part', skippedColumn, 0],
  ])('%s', async (_, spec, times) => {
    await mount(kind('ea', spec), SIZE);
    expect(seen().split(NOTE)).toHaveLength(times + 1);
    if (times > 0 && spec.kind === 'sankey') expect(follows(plot(), screen.getByText(NOTE))).toBe(true);
  });
});

describe('A3 one word for a value that is null, one for no record', () => {
  const hover = (...params: object[]) => () => tooltip(params.length > 1 ? params : params[0]);
  const values = [over(NAMES, [1, null, 3]), over(NAMES, [2, 2, 2], { id: 'b', name: 'Lots' })];
  /** Each kind with a null, and the words of its tooltip there. */
  const kinds: Record<string, [ReactElement, (() => string) | undefined]> = {
    'vertical bars': [frame('ea', { series: values.map(item => ({ ...item, kind: 'bar' as const })) }), hover({ seriesId: 'a', dataIndex: 1, name: NAMES[1] }, { seriesId: 'b', dataIndex: 1, name: NAMES[1] })],
    'lines': [frame('ea', { series: values }), hover({ seriesId: 'a', dataIndex: 1, name: NAMES[1] }, { seriesId: 'b', dataIndex: 1, name: NAMES[1] })],
    'rows': [frame('ea', { orientation: 'horizontal', series: values.map(item => ({ ...item, kind: 'bar' as const })) } as Frame), hover({ seriesId: 'a', dataIndex: 1, name: NAMES[1] }, { seriesId: 'b', dataIndex: 1, name: NAMES[1] })],
    'times': [inTime([over(TIMES, [1, null, 3, 4])]), hover({ seriesId: 'a', dataIndex: 1 }, { seriesId: 'none' })],
    'heatmap': [kind('ea', heatmap([1, null, 3, 4, 5, 6])), hover({ dataIndex: 1, seriesIndex: 0 })],
    'scatter': [kind('ea', scatter(null)), undefined],
    'box plot': [kind('ea', boxes(null)), hover({ dataIndex: 2, seriesIndex: 0 })],
    'small multiples': [tiles([[1, null, 3]], { table: true }), undefined],
  };
  it.each(Object.keys(kinds))('%s: null', async name => {
    const [chart, tip] = itemAt([kinds[name]], 0)!;
    await mount(chart, SIZE);
    if (tip) expect(tip()).toContain(NULL);
    const table = screen.queryByRole('button', { name: /표로 보기/ });
    if (table) {
      await press(table.getAttribute('aria-label') ?? table.textContent ?? '');
      expect(within(screen.getByRole('table')).getAllByRole('cell').some(cell => cell.textContent === NULL)).toBe(true);
    }
    expect(everything()).not.toContain(UNKNOWN);
    expect(painted().filter(({ text }) => text.includes(UNKNOWN))).toEqual([]);
  });
  it.each<[string, Spec, RegExp]>([['scatter', scatter(null), /1개 미측정/], ['box plot', boxes(null), /1개 미측정/], ['heatmap', heatmap([1, null, 3, 4]), /2칸 데이터 없음 · 1칸 미측정/]])('%s: the counts of the summary', async (_, spec, counts) => {
    await mount(kind('ea', spec), SIZE);
    expect(everything()).toMatch(counts);
  });
  const partly = [over(NAMES, [1, null, 3]), over(NAMES.slice(0, 2), [2, 2], { id: 'b', name: 'Lots' })];
  it.each<[string, Frame]>([['lines', { series: partly }], ['vertical bars', { series: partly.map(item => ({ ...item, kind: 'bar' as const })) }]])('%s: no record', async (_, props) => {
    await mount(frame('ea', props), SIZE);
    const third = tooltip([{ seriesId: 'a', dataIndex: 2, name: NAMES[2] }, { seriesId: 'b', dataIndex: 2, name: NAMES[2] }]);
    expect(third).toContain(NONE);
    expect(third).not.toContain(NULL);
    await press('표로 보기');
    expect(within(screen.getByRole('table')).getAllByRole('cell').map(cell => cell.textContent)).toEqual([NAMES[0], '1', '2', NAMES[1], NULL, '2', NAMES[2], '3', NONE]);
  });
  it('small multiples: no record in one tile and in all', async () => {
    await mount(tiles([[1, 2], []]), SIZE);
    expect(screen.getByRole('button', { name: 'Tile 1' })).toHaveAccessibleDescription(NONE);
    expect(seen()).toContain(NONE);
  });
  it('small multiples without a tile', async () => {
    await mount(tiles([]), SIZE);
    expect(seen()).toContain(NONE);
  });
  it('a menu\'s word for null wins, and an undeclared category keeps the word for a name', async () => {
    await mount(kind('ea', heatmap([1, null, 3, 4, 5, 6], { nullLabel: 'Skipped' })), SIZE);
    expect(tooltip({ dataIndex: 1, seriesIndex: 0 })).toContain('Skipped');
    expect(everything()).not.toContain(NULL);
  });
  it('a category that no list declares is not known, and that is not a value', async () => {
    await mount(kind('ea', { kind: 'heatmap', xLabels: [NAMES[0]!], yLabels: ['Day'], categories: [{ id: 'run', label: { ko: '가동', en: 'Run' }, tone: 'success' }], cells: [{ x: NAMES[0]!, y: 'Day', value: 1, category: 'other' }] } as Spec), SIZE);
    expect(tooltip({ dataIndex: 0, seriesIndex: 0 })).toContain(UNKNOWN);
  });
});

describe('A4 a key stands only for what is in the data', () => {
  /** The words of absent values among the keys. */
  const absent = () => (beside().filter(text => !/\d칸/.test(text)).join('|').match(/미측정 · 데이터 없음|미측정|데이터 없음/g) ?? []);
  const lines = (points: readonly (readonly [readonly string[], readonly (number | null)[]])[], more: Partial<Frame> = {}) => frame('ea', { series: points.map(([xs, ys], i) => over(xs, ys, { id: `s${i}`, name: `S${i}` })), ...more });
  const cases: [string, ReactElement, string[]][] = [
    ['heatmap, null', kind('ea', heatmap([1, null, 3, 4, 5, 6])), [NULL]],
    ['heatmap, no record', kind('ea', heatmap([1, undefined, 3, 4, 5, 6])), [NONE]],
    ['heatmap, both', kind('ea', heatmap([1, undefined, 3, null, 5, 6])), [NULL, NONE]],
    ['heatmap, neither', kind('ea', heatmap([1, 2, 3, 4, 5, 6])), []],
    ['heatmap of full chrome, both', kind('ea', heatmap([1, undefined, 3, null, 5, 6]), { chrome: 'full' }), [NULL, NONE]],
    ['heatmap of full chrome, neither', kind('ea', heatmap([1, 2, 3, 4, 5, 6]), { chrome: 'full' }), []],
    ['lines, null', lines([[NAMES, [1, null, 3]]]), [NULL]],
    ['lines, no record', lines([[NAMES, [1, 2, 3]], [NAMES.slice(0, 2), [1, 2]]]), [NONE]],
    ['lines, both', lines([[NAMES, [1, null, 3]], [NAMES.slice(0, 2), [1, 2]]]), [`${NULL} · ${NONE}`]],
    ['lines, neither', lines([[NAMES, [1, 2, 3]]]), []],
    ['lines of full chrome, null', lines([[NAMES, [1, null, 3]]], { chrome: 'full' }), [NULL]],
    ['lines without a legend', lines([[NAMES, [1, null, 3]]], { legend: false }), []],
    ['lines, null in a hidden series', lines([[NAMES, [1, 2, 3]], [NAMES, [1, null, 3]]], { visibleSeriesIds: ['s0'] }), []],
    ['lines, percent with undrawable series (C3)', lines([[NAMES, [0, null, 0]], [NAMES, [0, 1, 0]]], { stackMode: 'percent', reaggregation: 'sum' }), []],
    ['lines, percent with visible gaps of each origin (C3)', lines([[NAMES, [1, null, 0]], [NAMES.slice(0, 2), [1, 1]]], { stackMode: 'percent', reaggregation: 'sum' }), [`${NULL} · ${NONE}`]],
    ['lines that do not apply there', frame('ea', { series: [over(NAMES, [1, null, 3], { notApplicable: new Set([NAMES[1]!]) })] }), []],
    ['lines in time, null', inTime([over(TIMES, [1, null, 3, 4])]), [NULL]],
    ['lines in time, each with its own times', inTime([over(TIMES.slice(0, 2), [1, 2]), over(TIMES.slice(2), [1, 2], { id: 'b', name: 'Lots' })]), []],
    ['bars, both', frame('ea', { series: [over(NAMES.slice(0, 2), [1, null], { kind: 'bar' }), over(NAMES.slice(0, 1), [1], { id: 'b', kind: 'bar' })] }), []],
    ['small multiples, null', tiles([[1, null, 3], [1, 2, 3]]), [NULL]],
    ['small multiples, neither', tiles([[1, 2, 3], [1, 2]]), []],
    ['box plot, null', kind('ea', boxes(null)), [NULL]],
    ['box plot, neither', kind('ea', boxes(stats)), []],
    ['scatter, null', kind('ea', scatter(null)), []],
    ['donut', kind('ea', donut), []], ['Top N', kind('ea', ranked('topNBar')), []], ['Pareto', kind('ea', ranked('pareto')), []], ['histogram', kind('', histogram), []],
  ];
  it.each(cases)('%s', async (_, chart, words) => {
    await mount(chart, SIZE);
    expect(absent()).toEqual(words);
  });
  it('a zoomed line keeps the key of what it holds', async () => {
    await mount(lines([[NAMES, [1, null, 3]]], { chrome: 'full' }), SIZE);
    const plotNode = plot();
    expect(painted().some(({ text }) => text === NAMES[1])).toBe(true);
    act(() => { itemAt(engines(), 0).dispatchAction({ type: 'dataZoom', start: 80, end: 100 }); });
    await waitFor(() => {
      const texts = painted().map(({ text }) => text);
      expect(texts).not.toContain(NAMES[1]);
      expect(texts).toContain(NAMES[2]);
    });
    expect(absent()).toEqual([NULL]);
    expect(plot()).toBe(plotNode);
    await press('초기화');
    await waitFor(() => {
      expect(painted().map(({ text }) => text)).toContain(NAMES[1]);
    });
    expect(absent()).toEqual([NULL]);
    expect(plot()).toBe(plotNode);
  });
  const segment = { id: 'x', start: Date.parse('2026-01-05T00:00:00Z'), end: Date.parse('2026-01-06T00:00:00Z') };
  it.each<[string, object, string[]]>([['neither', {}, []], ['unknown start', { startBoundary: 'orphan' }, ['시작 미확인']], ['unknown end', { endBoundary: 'open' }, ['종료 미확인']], ['both', { startBoundary: 'orphan', endBoundary: 'open' }, ['시작 미확인', '종료 미확인']]])('lanes, %s', async (_, edges, words) => {
    await mount(<LaneTimeline ariaLabel="Lanes" lanes={[{ id: 'a', label: 'A', segments: [{ ...segment, ...edges }] }]} />, SIZE);
    // The words of the segment itself say it as well.
    expect([...new Set(everything().match(/시작 미확인|종료 미확인/g))]).toEqual(words);
  });
  const item = { id: 'i', laneKey: 'a', orderStart: 1, state: 'ok', label: 'Item' };
  it.each<[string, object, string[]]>([['neither', { orderEnd: 5 }, []], ['point event', { kind: 'point' }, ['점 이벤트']], ['unknown end', {}, ['종료 미확인']], ['carry-over', { orderEnd: 5, carryover: true }, ['파일 경계 이월']]])('ordered track, %s', async (_, more, words) => {
    await mount(<OrderedIntervalTrack ariaLabel="Track" domain={[0, 10]} lanes={[{ laneKey: 'a', label: 'A' }]} states={{ ok: { label: '완료', colorToken: 'chart-series-1' } }} items={[{ ...item, ...more } as never]} />, SIZE);
    expect(seen()).toContain('완료');
    expect(seen().match(/점 이벤트|종료 미확인|파일 경계 이월/g) ?? []).toEqual(words);
  });
});

describe('A5 the legend stands before the plot', () => {
  const colours = { legend: [{ label: 'Machines', colorToken: 'chart-series-1' as const }] };
  const kinds: Record<string, (more: { chrome?: 'standard' | 'full'; legendPlacement?: 'top' | 'bottom' | 'side' }) => ReactElement> = {
    'vertical bars': more => frame('ea', { series: [series([1, 2, 3])], ...more }),
    'lines': more => frame('ea', { series: [series([1, 2, 3], { kind: 'line' })], ...more }),
    'rows': more => frame('ea', { orientation: 'horizontal', series: [series([1, 2, 3])], ...more } as Frame),
    'heatmap': more => kind('ea', heatmap([1, 2, null, 4, 5, 6]), more as More),
    'donut': more => kind('ea', donut, more as More),
    'scatter': more => kind('ea', scatter(3), more as More),
    'box plot': more => kind('ea', boxes(null), more as More),
    'Pareto': more => kind('ea', ranked('pareto'), more as More),
    'Top N': more => kind('ea', { ...ranked('topNBar'), ...colours } as Spec, more as More),
    'histogram': more => kind('', { ...histogram, binStatus: () => ({ tone: 'warning', label: 'Late' }) } as Spec, more as More),
  };
  /** The keys of a heatmap are no list in full chrome, so its word for null tells where they stand. */
  const keysOf = (name: string) => legend() ?? (name === 'heatmap' ? screen.getByText(NULL) : null)!;
  it.each(Object.keys(kinds).flatMap(name => [[name, 'standard'], [name, 'full']] as const))('%s of %s chrome', async (name, chrome) => {
    await mount(kinds[name]!({ chrome }), SIZE);
    expect(follows(keysOf(name), plot())).toBe(true);
  });
  it.each(Object.keys(kinds))('%s: a place that the menu names holds', async name => {
    await mount(kinds[name]!({ legendPlacement: 'bottom' }), SIZE);
    expect(follows(plot(), keysOf(name))).toBe(true);
  });
  it.each<[string, ReactElement, string]>([

    ['the unit line of a Sankey', kind('ea', flow([3, 2, 1])), '단위: ea'],
    ['the caption of a Frame', frame('ea', { series: [series([1, 2, 3])], legend: false, legendCaption: 'Caption' }), 'Caption'],
  ])('%s alone stands there too, as plain text', async (_, chart, text) => {
    await mount(chart, SIZE);
    expect(follows(document.querySelector(`[title="${text}"]`)!, plot())).toBe(true);
    expect(legend()).toBeNull();
  });
});

describe('A6 a legend repeats no name that the plot says', () => {
  const status = { tone: 'warning', label: 'Late' } as const;
  it.each<[string, Spec, 'standard' | 'full', string | null]>([
    ['box plot', boxes(stats), 'standard', null], ['box plot', boxes(stats), 'full', null], ['box plot with a null', boxes(null), 'standard', NULL], ['box plot with a null', boxes(null), 'full', NULL],
    ['Sankey', flow([3, 2, 1]), 'standard', null], ['Sankey', flow([3, 2, 1]), 'full', null],
    ['histogram', histogram, 'standard', null], ['histogram', histogram, 'full', null],
    ['histogram with a status', { ...histogram, binStatus: () => status } as Spec, 'standard', 'Late'], ['histogram with a status', { ...histogram, binStatus: () => status } as Spec, 'full', 'Late'],
    ['Top N', ranked('topNBar'), 'standard', null], ['Top N', ranked('topNBar'), 'full', null],
  ])('%s (%s, %s)', async (_, spec, chrome, keys) => {
    await mount(kind('', spec, { chrome }), SIZE);
    if (keys === null) {
      expect(legend()).toBeNull();
      // Nothing stands beside the plot, not even an empty row.
      expect(document.querySelector('[data-testid="chart-legend-layout"]')?.childElementCount ?? 1).toBe(1);
      expect([...document.querySelectorAll('ul')].filter(list => !list.children.length)).toEqual([]);
    } else expect(legend()?.textContent?.replace('▲', '').trim()).toContain(keys);
    for (const name of [...NAMES, '개수', 'Etch', 'Ship']) expect(seen()).not.toContain(name);
  });
});

describe('A7 a date is written as the tooltip writes it', () => {
  const RAW = /\d{4}-\d\d-\d\dT\d\d/;
  const bounded = { vertical: { bounds: new Map(TIMES.map(time => [time, { upper: 5 }])) } } as Partial<Frame>;
  it.each<[string, Partial<Frame>]>([['limits', bounded], ['a status', { pointStatus: () => ({ tone: 'warning', label: 'Late' }) } as Partial<Frame>]])('the summary and the point picker of a chart with %s', async (_, more) => {
    await mount(inTime([over(TIMES, [1, 2, 3, 4])], { ...more, chrome: 'full' }), SIZE);
    const picker = screen.getByRole('combobox', { name: '차트 지점 선택' });
    expect(picker.textContent).toContain('2026-01-05');
    expect(everything()).not.toMatch(RAW);
    const written = tooltip([{ seriesId: 'a', dataIndex: 0, axisValueLabel: undefined }, { seriesId: 'none' }]);
    expect(written).not.toMatch(RAW);
  });
});
