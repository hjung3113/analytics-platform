// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { resolveRowTotals } from '../chartValueLabels';
import { averagePrecision, boundaryPrecision, chartPrecision, exactMean, percentOf, referenceText, roundingShows, sharePrecision, shareText, sharesRound, storedPrecision, valueText, valueWriter } from '../chartNumbers';
import { buildSankey, readSankey } from '../sankeyModel';
import type { SankeySpec } from '../sankeySpec';
import { sankeyText } from '../sankeyText';

const texts = (values: number[]) => { const precision = chartPrecision(values); return values.map(value => valueText(value, precision, 'ko')); };

describe('one precision per chart (#4578)', () => {
  it.each([
    ['ordinary', [337.4667, 194.6, 161.3, 60.1, 8.04], ['337.5', '194.6', '161.3', '60.1', '8.0']],
    ['tiny among large', [337.4, 0.03, 12], ['337.4', '<0.1', '12.0']],
    ['all tiny', [0.0042, 0.00031, 0.0009], ['0.0042', '0.0003', '0.0009']],
    ['negatives', [-3.25, 4.5, -0.004], ['-3.25', '4.50', '>-0.01']],
    ['large', [12345678.4, 2300000, 910.5], ['12,345,678', '2,300,000', '911']],
    ['counts', [12, 7, 0, 3], ['12', '7', '0', '3']],
    ['small beside thousands', [2000.5, 0.3, -0.3], ['2,001', '<1', '>-1']],
    ['no more decimals than the data', [1.5, 2], ['1.5', '2.0']],
    ['float noise is no decimal', [0.1 + 0.2, 0.5], ['0.3', '0.5']],
    ['beyond grouping', [1.234e15, 12], ['1.23e+15', '12']],
    ['below six decimals', [4.2e-7, 1.234e-8, 0], ['4.20e-7', '1.23e-8', '0']],
    ['negative zero', [-0, 1.5], ['0.0', '1.5']],
  ])('%s', (_, values, shown) => { expect(texts(values)).toEqual(shown); });

  it('skips missing and non-finite values', () => {
    expect(chartPrecision([null, undefined, NaN, Infinity, 12.34])).toEqual(chartPrecision([12.34]));
    expect(chartPrecision([])).toEqual(chartPrecision([0]));
  });

  it('writes stored digits at every magnitude, and never a value as zero', () => {
    expect([12345.678, 1e15, 0.001, 0].map(value => valueText(value, storedPrecision(2), 'en'))).toEqual(['12,345.68', '1,000,000,000,000,000.00', '<0.01', '0.00']);
  });

  it.each([
    [[28, 33.9, 24.5, 13.6], ['28.0%', '33.9%', '24.5%', '13.6%']],
    [[28.000000000000004, 72], ['28%', '72%']],
    [[99.98, 0.02], ['>99.9%', '<0.1%']],
    [[100, 0], ['100%', '0%']],
  ])('shares %j', (shares, shown) => { expect(shares.map(share => shareText(share, sharePrecision(shares), 'en'))).toEqual(shown); });
});

it('only the whole is written as the whole, however near a share comes, and the caller may know which one it is', () => {
  expect(shareText(99.7, storedPrecision(0), 'en')).toBe('>99%');
  expect(shareText(99.94, storedPrecision(1), 'en')).toBe('99.9%');
  expect(shareText(99.99999999999997, storedPrecision(1), 'en')).toBe('>99.9%');
  expect(shareText(99.99999999999997, storedPrecision(1), 'en', true)).toBe('100.0%');
  expect(shareText(100, storedPrecision(1), 'en', false)).toBe('>99.9%');
});

it.each([NaN, Infinity, -Infinity])('writes %s as a missing reading and never hands it to a menu format', value => {
  const format = vi.fn(String);
  expect(valueText(value, chartPrecision([-3.25]), 'en')).toBe('—');
  expect(valueWriter(format, chartPrecision([1]), 'en')(value)).toBe('—');
  expect(format).not.toHaveBeenCalled();
});

it('asks a menu format at every use, since its settings can change, and gives it zero without a sign', () => {
  let digits = 0;
  const write = valueWriter(value => Object.is(value, -0) ? '-0' : value.toFixed(digits), chartPrecision([1]), 'en');
  expect([-0, 0, 7].map(write)).toEqual(['0', '0', '7']);
  digits = 2;
  expect(write(7)).toBe('7.00');
});

it.each([
  [10.04, '10.04'], [80.04, '80.04'], [1000.25, '1,000.25'], [8, '8'], [0, '0'], [1 / 3, '0.33'], [12.3456789012, '12.3'], [1.2345e-8, '1.23e-8'],
  [1000000.100001, '1,000,000.100001'], [1000000.100002, '1,000,000.100002'], [1234567890123456, '1,234,567,890,123,456'], [0.0000123, '0.000012'], [0.000001, '0.000001'],
])('a declared reference %d keeps its own digits', (value, text) => { expect(referenceText(value, 'en')).toBe(text); });

it('a share a menu declares reads in percent with the decimals it wrote', () => {
  const wrong = Array.from({ length: 10_000 }, (_, i) => i + 1).filter(n => referenceText(percentOf(n / 10_000), 'en') !== String(n / 100));
  expect(wrong).toEqual([]);
});

it.each([
  [[12, 13], 12.5, '12.5'], [[1.5, 2.5], 2, '2.0'], [[337.4, 0.1], 0.034, '0.034'], [[1000, 1001], 1000.5, '1,000.5'], [[100000, 100001, 100001, 100001], 100000.75, '100,000.75'],
  // No short decimal form: one decimal more than the readings.
  [[1, 1, 0], 2 / 3, '0.7'], [[1000, 1000, 1001], 3001 / 3, '1,000.3'], [[0.3, -0.3], 1e-17, '<0.01'],
  [[1e15, 1.0001e15], 1.00005e15, '1.00005e+15'], [[1e-8, 1e-8, 2e-8], 4e-8 / 3, '1.333e-8'],
])('an average of %j keeps its own digits', (values, average, text) => {
  expect(valueText(average, averagePrecision(average, chartPrecision(values)), 'en')).toBe(text);
});

it.each([
  [[0.1, 0.2], 0.15], [[1000.1, 1001.2], 1000.65], [[1e15, 1.02, -1e15], 0.34], [[1, 1, 0], 2 / 3], [[-1.5, -2.5], -2], [[5e-324, 1e308], 5e307],
])('the mean of %j is taken in decimals: %d', (values, mean) => { expect(exactMean(values)).toBe(mean); });

it.each([
  ['whole ticks', [0, 50, 100], ['0', '50', '100']],
  ['fractional ticks', [0, 0.5, 1], ['0.0', '0.5', '1.0']],
  ['ordinary digits that already differ', [100, 100.25, 100.5], ['100.0', '100.3', '100.5']],
  ['a start off the step', [0.37, 1.37, 2.37], ['0.37', '1.37', '2.37']],
  ['a divided range', [0, 10 / 3, 20 / 3, 10], ['0.0', '3.3', '6.7', '10.0']],
  ['one value', [12.5], ['12.5']],
  ['equal neighbours', [2.5, 2.5, 3], ['2.5', '2.5', '3.0']],
  ['steps the ordinary digits merge', [100, 100.02, 100.04], ['100.00', '100.02', '100.04']],
  ['more than six decimals', [1, 1.0000001], ['1.0000000', '1.0000001']],
  ['beyond grouping', [1e15, 1e15 + 1], ['1.000000000000000e+15', '1.000000000000001e+15']],
  ['below six decimals', [-1e-8, -9.999e-9], ['-1.000e-8', '-9.999e-9']],
  ['neighbours of one double', [1, 1 + Number.EPSILON], ['1.0000000000000000', '1.0000000000000002']],
  ['fixed and exponent neighbours together', [-1e15 - 0.125, -1e15, 1, 1.0000001], ['-1.0000000000000001e+15', '-1.0000000000000000e+15', '1.0000000', '1.0000001']],
  ['far below the largest', [1e-30, 2e-30, 1], ['1.00e-30', '2.00e-30', '1.00e+0']],
])('two different boundaries never read alike: %s', (_, steps, shown) => {
  expect(steps.map(step => valueText(step, boundaryPrecision(steps), 'en'))).toEqual(shown);
});

it('exponent parts that miss their exponent total are a rounding matter', () => {
  const parts = [1.23e15, 1e12];
  expect(roundingShows(parts, 1.231e15, chartPrecision([...parts, 1.231e15]), { madeBy: 'server' })).toBe(true);
});

it.each<[string, number[], number, 'chart' | 'server', boolean]>([
  ['the chart added them', [1e15, -1e15, 0.51, 0.51], 1.02, 'chart', true],
  ['a server total that is their sum', [1e14, -1e14, 0.51, 0.51], 1.02, 'server', true],
  ['a server total that is not their sum', [1e14, -1e14, 1.4], 1.6, 'server', false],
  ['a server total that floats would miss', [1e16, 1.4, 1.4, -1e16], 2.8, 'server', true],
  ['a server total as far off as the parts are large', [1e16, 1.4, 1.4, -1e16], 6, 'server', false],
  ['a chart total that floats missed', [1e16, 1.4, 1.4, -1e16], 4, 'chart', true],
  ['the written parts reach the written total', [1e14, -1e14, 1.4], 1.4, 'chart', false],
])('large parts that cancel hide nothing: %s', (_, parts, total, madeBy, note) => {
  expect(roundingShows(parts, total, chartPrecision([...parts, total]), { madeBy })).toBe(note);
});

it.each([NaN, Infinity])('a total skips %s as a missing part', bad => {
  const part = (id: string, value: number | null) => ({ id, name: id, color: 'chart-blue' as const, unit: 's', points: [['x', value]] as [string, number | null][] });
  const totals = (displayed: ReturnType<typeof part>[], serverTotals?: Map<string, number>) =>
    resolveRowTotals({ displayed, categories: ['x'], mayClientSum: !serverTotals, allShown: true, serverTotals }).get('x');
  expect(totals([part('a', 3), part('b', bad)])).toEqual({ value: 3, partial: true, missing: ['b'] });
  expect(totals([part('b', bad)])).toBeUndefined();
  expect(totals([part('a', 3)], new Map([['x', bad]]))).toBeUndefined();
});

describe('sankey shares (#4578)', () => {
  const items = ['in', 'a', 'b', 'c'].map(id => ({ id, label: id }));
  const wordsOf = (values: number[]) => {
    const spec: SankeySpec = { kind: 'sankey', items, paths: values.map((value, i) => ({ value, steps: [{ item: 'in' }, { item: ['a', 'b', 'c'][i] ?? 'a' }] })) };
    const graph = buildSankey(readSankey(spec), { maxSteps: 6, maxItems: 8, minShare: 1, isSplit: () => false });
    const { describe: words } = sankeyText(graph, spec, 'ko', '');
    return { graph, group: graph.nodes.filter(node => node.kind === 'other').map(node => words(node.key).join(' ')) };
  };

  it('a group that holds everything is the whole, in whatever order it was added', () => {
    const { graph, group } = wordsOf([0.1, 0.2, 0.3]);
    expect(graph.nodes.find(node => node.kind === 'other')?.value).toBeLessThan(graph.total);
    expect(group).toHaveLength(1);
    expect(group[0]).toMatch(/100(\.0)?%/);
    expect(group[0]).not.toContain('>');
  });
});

describe('rounding note', () => {
  it.each([
    ['three thirds', [100 / 3, 100 / 3, 100 / 3], true],
    ['shares that add up', [28, 33.9, 24.5, 13.6], false],
    ['whole shares', [25, 75], false],
    ['inequalities that can reach 100%', [99.98, 0.02], false],
    ['an inequality beside parts that pass 100%', [50.06, 49.92, 0.02], false],
    ['an inequality beside parts that cannot reach 100%', [12.54, 12.54, 12.54, 12.54, 49.83, 0.01], true],
    ['no shares', [0, 0], false],
  ])('%s', (_, shares, note) => { expect(sharesRound(shares, sharePrecision(shares))).toBe(note); });

  it.each([
    ['rounded parts', [10.04, 10.04, 10.04], 30.12, 1, true],
    ['the same parts with their own digits', [10.04, 10.04, 10.04], 30.12, 2, false],
    ['a total that is not the sum', [10.04, 10.04], 25.5, 1, false],
    ['one part', [10.04], 10.04, 1, false],
    ['thousands', [1000.4, 1000.4, 1000.4], 3001.2, 0, true],
    ['a server total under one off a large sum', [1e9, 0.04], 1e9 + 0.6, 0, false],
    ['a server total under one off, with every part written out', [1e9, 1.04], 1e9 + 1.6, 0, false],
    ['float noise in the sum', [0.1, 0.2, 0.34], 0.64, 1, false],
  ])('%s', (_, parts, total, digits, note) => { expect(roundingShows(parts, total, storedPrecision(digits), { madeBy: 'server' })).toBe(note); });
});
