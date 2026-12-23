import * as echarts from 'echarts/core';
import { expect, it } from 'vitest';
import type { ChartSeries } from '../AnalysisChartFrame';
import { baselineInput } from '../__fixtures__/baselineInput';
import { buildChartOption } from '../buildChartOption';
import { engineFor, installTestMeasure, rooted } from './drawnText';

installTestMeasure();

type Part = Record<string, unknown>;
/** What a call answers; nothing when the engine has no such method any more. */
const ask = (owner: unknown, method: string, ...args: unknown[]): unknown => {
  const call = (owner as Part | undefined)?.[method];
  return typeof call === 'function' ? call.apply(owner, args) : undefined;
};
const at = (owner: unknown, ...path: string[]): unknown => path.reduce<unknown>((part, key) => (part as Part | undefined)?.[key], owner);
const isNumber = (value: unknown) => typeof value === 'number' && Number.isFinite(value);
const isBox = (value: unknown) => ['x', 'y', 'width', 'height'].every(key => isNumber(at(value, key)));

/** What the last pass handed to a hook, at the moment `chartTextLayout` reads it. */
let seen: { model: unknown; api: unknown; missing: string[] } | undefined;
let steps: string[] = [];
echarts.registerProcessor(() => { steps.push('processor'); });
echarts.registerUpdateLifecycle('series:transition', (model, api) => { steps.push('series:transition'); seen = { model, api, missing: missingParts(model, api) }; });
echarts.registerUpdateLifecycle('afterupdate', () => { steps.push('afterupdate'); });

/** The parts of ECharts and ZRender that `chartTextLayout` reads, each looked for in what is drawn. */
function missingParts(model: unknown, api: unknown): string[] {
  const series: unknown[] = [];
  ask(model, 'eachSeries', (each: unknown) => { series.push(each); });
  const axes: unknown[] = [];
  for (const type of ['xAxis', 'yAxis']) ask(model, 'eachComponent', type, (each: unknown) => { axes.push(each); });
  const names = axes.find(axis => at(axis, 'option', 'type') === 'category');
  const markerView = (type: string) => { let view: unknown; ask(model, 'eachComponent', type, (each: unknown) => { view ??= ask(api, 'getViewOfComponentModel', each); }); return view; };
  const markerGroup = (type: string) => series.map(each => at(ask(at(markerView(type), 'markerGroupMap'), 'get', at(each, 'id')), 'group')).find(Boolean);
  const hostsOf = (group: unknown) => { const found: unknown[] = []; ask(group, 'traverse', (each: unknown) => { if (ask(each, 'getTextContent')) found.push(each); }); return found; };

  const bar = series.find(each => at(each, 'subType') === 'bar');
  const custom = series.find(each => at(each, 'option', 'stackValues'));
  const data = ask(bar, 'getData');
  // The value of the first bar is selected, and drawn by the custom series.
  const barElement = ask(data, 'getItemGraphicEl', 1);
  const label = ask(barElement, 'getTextContent');
  const grid = at(bar, 'coordinateSystem');
  const list = ask(at(ask(api, 'getZr'), 'storage'), 'getDisplayList', true);
  const drawn: unknown[] = Array.isArray(list) ? list : [];
  const spans = drawn.filter(each => at(each, 'type') === 'tspan');
  const [line] = hostsOf(markerGroup('markLine'));
  const [band] = hostsOf(markerGroup('markArea'));
  // A square without a fill: its commands are those of a ZRender path, a move or a rect first.
  const ring = drawn.find(each => at(each, 'type') === 'rect' && at(each, 'style', 'fill') === 'none');
  ask(ring, 'getBoundingRect');
  const children = ask(ask(ask(custom, 'getData'), 'getItemGraphicEl', 0), 'childrenRef');
  const visited: number[] = [];
  ask(data, 'each', (index: number) => { visited.push(index); });

  const parts: [name: string, there: boolean][] = [
    ['model.eachSeries', series.length > 0],
    ['model.eachComponent of an axis', axes.length > 0],
    ['series.subType', bar !== undefined],
    ['series.option keeps the keys of the SDK', custom !== undefined && at(bar, 'option', 'fitText') === 'segment'],
    ['series.getModel().getShallow', isNumber(ask(ask(bar, 'getModel', 'label'), 'getShallow', 'fontSize'))],
    ['axisModel.getCategories', Array.isArray(ask(names, 'getCategories'))],
    ['axis.getExtent', Array.isArray(ask(at(names, 'axis'), 'getExtent'))],
    ['axis.scale.getExtent', Array.isArray(ask(at(names, 'axis', 'scale'), 'getExtent'))],
    ['axis.toGlobalCoord', isNumber(ask(at(names, 'axis'), 'toGlobalCoord', 0))],
    ['axisModel.getCoordSysModel().coordinateSystem.update', typeof at(ask(names, 'getCoordSysModel'), 'coordinateSystem', 'update') === 'function'],
    ['coordinateSystem.type', at(grid, 'type') === 'cartesian2d'],
    ['coordinateSystem.getArea', isBox(ask(grid, 'getArea'))],
    ['coordinateSystem.getBaseAxis().isHorizontal', ask(ask(grid, 'getBaseAxis'), 'isHorizontal') === false],
    ['coordinateSystem.dataToPoint', [0, 1].every(i => isNumber(at(ask(grid, 'dataToPoint', [1, 0]), String(i))))],
    ['data.each', visited.length > 0],
    ['data.getItemLayout', isBox(ask(data, 'getItemLayout', 0))],
    ['data.getRawDataItem', ask(data, 'getRawDataItem', 0) !== undefined],
    ['data.getItemGraphicEl', barElement !== undefined],
    ['api.getWidth and api.getHeight', isNumber(ask(api, 'getWidth')) && isNumber(ask(api, 'getHeight'))],
    ['zr.storage.getDisplayList', drawn.length > 0],
    ['a line of a text is a tspan', spans.length > 0],
    ['the parent of a tspan is its text', spans.some(each => at(each, 'parent', 'type') === 'text' && isNumber(at(each, 'parent', 'style', 'fontSize')))],
    ['text.childrenRef holds its lines', Array.isArray(ask(ask(line, 'getTextContent'), 'childrenRef')) && (ask(ask(line, 'getTextContent'), 'childrenRef') as unknown[]).some(each => at(each, 'style', 'text') === 'Limit')],
    ['the chip of a text is an element of it', drawn.some(each => at(each, 'type') === 'rect' && at(each, 'parent', 'type') === 'text')],
    ['element.getBoundingRect().clone().applyTransform', spans.every(each => typeof at(ask(ask(each, 'getBoundingRect'), 'clone'), 'applyTransform') === 'function')],
    ['element.transform', spans.some(each => Array.isArray(at(each, 'transform')))],
    ['element.__clipPaths', drawn.some(each => { const clips = at(each, '__clipPaths'); return Array.isArray(clips) && isBox(at(clips[0], 'shape')); })],
    ['element.getTextContent', at(label, 'type') === 'text'],
    ['element.__hostTarget', label !== undefined && at(label, '__hostTarget') === barElement],
    ['element.setTextConfig, setStyle and markRedraw', ['setTextConfig', 'markRedraw'].every(key => typeof at(barElement, key) === 'function') && typeof at(label, 'setStyle') === 'function'],
    ['shape.symbolType', drawn.some(each => at(each, 'shape', 'symbolType') === 'diamond')],
    ['api.getViewOfSeriesModel().group', typeof at(ask(api, 'getViewOfSeriesModel', bar), 'group', 'traverse') === 'function'],
    ['api.getViewOfComponentModel().group', typeof at(ask(api, 'getViewOfComponentModel', names), 'group', 'traverse') === 'function'],
    ['model.eachComponent of every type', (() => { const types = new Set<unknown>(); ask(model, 'eachComponent', (type: unknown) => { types.add(type); }); return ['series', 'xAxis', 'markLine'].every(type => types.has(type)); })()],
    ['the layer of a component on its elements', at(ask(line, 'childOfName', 'line'), 'z') === 5],
    ['path.len and path.data', isNumber(ask(at(ring, 'path'), 'len')) && [1, 7].includes(Number(at(ring, 'path', 'data', '0')))],
    ['view.markerGroupMap of a line', line !== undefined],
    ['view.markerGroupMap of a band', band !== undefined],
    ['childOfName(\'line\').shape', ['x1', 'x2', 'y1', 'y2'].every(key => isNumber(at(ask(line, 'childOfName', 'line'), 'shape', key)))],
    ['text.__position', String(at(ask(line, 'getTextContent'), '__position')).startsWith('inside')],
    ['element.textConfig.position', at(band, 'textConfig', 'position') === 'insideTop'],
    ['the children of a custom item keep `extra`', Array.isArray(children) && children.some(child => at(child, 'extra', 'stackValue') !== undefined)],
  ];
  return parts.filter(([, there]) => !there).map(([name]) => name);
}

/** Stacked segments, one selected, under a limit and a band, with the mark of a category: each part is drawn here. */
const drawing = () => {
  const categories = ['R0', 'R1'];
  const displayed = ['a', 'b'].map((id): ChartSeries => ({ id, name: id, color: 'chart-blue', kind: 'bar', points: categories.map(x => [x, 50]) }));
  const { palette } = baselineInput();
  return buildChartOption(baselineInput({
    palette: { ...palette, theme: { ...palette.theme, referenceBand: { color: 'band', opacity: 0.12 } } }, displayed, categories, stacked: true, valueLabels: 'segment', chartWidth: 550, extremes: undefined, activeCategory: undefined, markLines: undefined, rowPitch: undefined,
    selectedPointKeys: [JSON.stringify(['a', 'R0'])], categoryValueMarks: { label: 'Median', byCategory: new Map([['R1', 50]]) },
    pointStatus: ({ seriesId, x }) => seriesId === 'b' && x === 'R1' ? { tone: 'warning', label: 'Attention', marker: '!' } : undefined,
    referenceMarks: [{ type: 'line', axis: 'x', value: 30, label: 'Limit' }, { type: 'band', axis: 'x', from: 60, to: 90, label: 'Band' }],
  }));
};

it('finds in the engine every part that the layout of texts reads', () => {
  const chart = engineFor(550, 320);
  try {
    chart.setOption(rooted(drawing()));
    expect(seen?.missing ?? ['registerUpdateLifecycle: series:transition'], 'missing in this version of ECharts or ZRender').toEqual([]);
    expect([...new Set(steps)], 'the steps of a draw, in their order').toEqual(['processor', 'series:transition', 'afterupdate']);
    // While a Brush is dragged, the last step alone runs.
    expect(steps.at(-1)).toBe('afterupdate');
  } finally { chart.dispose(); }
});
