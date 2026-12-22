// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { resolveRowTotals } from '../chartValueLabels';
import { averagePrecision, boundaryPrecision, chartPrecision, referenceText, roundingShows, sharePrecision, shareText, sharesRound, storedPrecision, valueText, valueWriter } from '../chartNumbers';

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

it('a share below the whole is not written as the whole, except for float noise', () => {
  expect(shareText(99.7, storedPrecision(0), 'en')).toBe('>99%');
  expect(shareText(99.94, storedPrecision(1), 'en')).toBe('99.9%');
  expect(shareText(99.99999999999997, storedPrecision(1), 'en')).toBe('100.0%');
});

it.each([NaN, Infinity, -Infinity])('writes %s as a missing reading and never hands it to a menu format', value => {
  const format = vi.fn(String);
  expect(valueText(value, chartPrecision([-3.25]), 'en')).toBe('—');
  expect(valueWriter(format, chartPrecision([1]), 'en')(value)).toBe('—');
  expect(format).not.toHaveBeenCalled();
});

it('writes a value once per writer, and zero without a sign', () => {
  const format = vi.fn((value: number) => Object.is(value, -0) ? '-0' : String(value));
  const write = valueWriter(format, chartPrecision([1]), 'en');
  expect([-0, 0, 7, 7].map(write)).toEqual(['0', '0', '7', '7']);
  expect(format).toHaveBeenCalledTimes(2);
});

it.each([
  [10.04, '10.04'], [80.04, '80.04'], [1000.25, '1,000.25'], [8, '8'], [0, '0'], [1 / 3, '0.33'], [12.3456789012, '12.3'], [1.2345e-8, '1.2345e-8'],
])('a declared reference %d keeps its own digits', (value, text) => { expect(referenceText(value, 'en')).toBe(text); });

it.each([
  [[12, 13], 12.5, '12.5'], [[1.5, 2.5], 2, '2.0'], [[337.4, 0.1], 0.034, '0.034'], [[1, 1, 0], 2 / 3, '0.67'], [[0.3, -0.3], 1e-17, '<0.1'],
])('an average of %j keeps its own digits', (values, average, text) => {
  expect(valueText(average, averagePrecision(average, chartPrecision(values)), 'en')).toBe(text);
});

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
  ['far below the largest', [1e-30, 2e-30, 1], ['1.00e-30', '2.00e-30', '1.00e+0']],
])('two different boundaries never read alike: %s', (_, steps, shown) => {
  expect(steps.map(step => valueText(step, boundaryPrecision(steps), 'en'))).toEqual(shown);
});

it('exponent parts that miss their exponent total are a rounding matter', () => {
  const parts = [1.23e15, 1e12];
  expect(roundingShows(parts, 1.231e15, chartPrecision([...parts, 1.231e15]))).toBe(true);
});

it.each([NaN, Infinity])('a total skips %s as a missing part', bad => {
  const part = (id: string, value: number | null) => ({ id, name: id, color: 'chart-blue' as const, unit: 's', points: [['x', value]] as [string, number | null][] });
  const totals = (displayed: ReturnType<typeof part>[], serverTotals?: Map<string, number>) =>
    resolveRowTotals({ displayed, categories: ['x'], mayClientSum: !serverTotals, allShown: true, serverTotals }).get('x');
  expect(totals([part('a', 3), part('b', bad)])).toEqual({ value: 3, partial: true, missing: ['b'] });
  expect(totals([part('b', bad)])).toBeUndefined();
  expect(totals([part('a', 3)], new Map([['x', bad]]))).toBeUndefined();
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
  ])('%s', (_, parts, total, digits, note) => { expect(roundingShows(parts, total, storedPrecision(digits))).toBe(note); });
});
