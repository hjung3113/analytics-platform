// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { chartPrecision, roundingShows, sharePrecision, shareText, sharesRound, stepPrecision, storedPrecision, valueText } from '../chartNumbers';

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
    [[99.98, 0.02], ['100.0%', '<0.1%']],
  ])('shares %j', (shares, shown) => { expect(shares.map(share => shareText(share, sharePrecision(shares), 'en'))).toEqual(shown); });
});

it.each([
  ['whole ticks', [0, 50, 100], ['0', '50', '100']],
  ['fractional ticks', [0, 0.5, 1], ['0.0', '0.5', '1.0']],
  ['steps finer than the value digits', [100, 100.25, 100.5], ['100.00', '100.25', '100.50']],
  ['a start off the step', [0.37, 1.37, 2.37], ['0.37', '1.37', '2.37']],
  ['a divided range', [0, 10 / 3, 20 / 3, 10], ['0.0', '3.3', '6.7', '10.0']],
  ['one value', [12.5], ['12.5']],
])('steps use the digits of their own step: %s', (_, steps, shown) => {
  expect(steps.map(step => valueText(step, stepPrecision(steps), 'en'))).toEqual(shown);
});

describe('rounding note', () => {
  it.each([
    ['three thirds', [100 / 3, 100 / 3, 100 / 3], true],
    ['shares that add up', [28, 33.9, 24.5, 13.6], false],
    ['whole shares', [25, 75], false],
    ['a share under the last digit', [99.98, 0.02], false],
    ['no shares', [0, 0], false],
  ])('%s', (_, shares, note) => { expect(sharesRound(shares, sharePrecision(shares))).toBe(note); });

  it.each([
    ['rounded parts', [10.04, 10.04, 10.04], 30.12, 1, true],
    ['the same parts with their own digits', [10.04, 10.04, 10.04], 30.12, 2, false],
    ['a total that is not the sum', [10.04, 10.04], 25.5, 1, false],
    ['one part', [10.04], 10.04, 1, false],
    ['thousands', [1000.4, 1000.4, 1000.4], 3001.2, 0, true],
  ])('%s', (_, parts, total, digits, note) => { expect(roundingShows(parts, total, storedPrecision(digits))).toBe(note); });
});
