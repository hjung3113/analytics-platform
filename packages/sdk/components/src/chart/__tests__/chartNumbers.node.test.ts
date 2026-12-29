// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { resolveRowTotals } from '../chartValueLabels';
import { addsUp, averagePrecision, boundaryPrecision, chartPrecision, exactMean, partialTotalPrecision, percentOf, referenceText, roundingShows, shareNumber, sharePrecision, shareText, sharesRound, storedPrecision, valueText, valueWriter, type ChartPrecision } from '../chartNumbers';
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

it.each([
  ['one digit is enough', 1000, 0.4, '0.4'],
  ['more decimals for a smaller part', 1000, 0.06, '0.06'],
  ['no digit past the first', 1000, 0.0123, '0.01'],
  ['a first digit that rounds up a decade', 10.5, 0.0096, '0.01'],
  ['float noise', 1000, 3 - 2.6, '0.4'],
  ['past six decimals', 1000, 4.2e-8, '4.20e-8'],
  ['a part the chart can write', 1000, 0.6, '1'],
  ['zero', 1000, 0, '0'],
  ['a small negative part', 1000, -0.4, '>-1'],
  ['a chart in exponent form', 1e-7, 4e-9, '4.00e-9'],
])('the known part of a partial total: %s', (_, largest, value, text) => {
  const chart = chartPrecision([largest]);
  expect(valueText(value, partialTotalPrecision(value, chart), 'en')).toBe(text);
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

describe('exact sums (#4578)', () => {
  // The plain way: every number read from its own text and added in BigInt, at one scale wide enough for any double.
  const SCALE = 340;
  const read = (text: string) => {
    const [coefficient = '', exponent = '0'] = text.split('e');
    const [whole = '', fraction = ''] = coefficient.split('.');
    return BigInt(whole + fraction) * 10n ** BigInt(SCALE - fraction.length + Number(exponent));
  };
  const add = (values: bigint[]) => values.reduce((sum, value) => sum + value, 0n);
  const plainSum = (values: number[]) => add(values.map(value => read(String(value))));
  const plainMean = (values: number[]) => {
    const sum = plainSum(values);
    const written = values.map(value => { const [c = '', e = '0'] = String(value).split('e'); return (c.split('.')[1]?.length ?? 0) - Number(e); });
    const unit = 10n ** BigInt(SCALE - Math.max(6, ...written));
    const count = BigInt(values.length);
    return sum / unit % count === 0n ? Number(`${sum / count}e-${SCALE}`) : Number(`${sum}e-${SCALE}`) / values.length;
  };
  const plainAddsUp = (values: number[], total: number) => {
    const sum = Number(`${plainSum(values)}e-${SCALE}`);
    return Math.abs(sum - total) <= values.length * Number.EPSILON * Math.max(Math.abs(sum), Math.abs(total));
  };
  const plainMisses = (values: number[], total: number, precision: ChartPrecision, share: boolean) => {
    const step = read(`1e-${precision.digits}`);
    const range = (value: number) => {
      const text = share ? shareNumber(value, precision, 'en') : valueText(value, precision, 'en');
      const end = read(text.replace(/[<>,]/g, ''));
      return { low: text.startsWith('<') ? end - step : end, high: text.startsWith('>') ? end + step : end };
    };
    const ranges = values.map(range);
    const whole = range(total);
    return whole.high < add(ranges.map(({ low }) => low)) || add(ranges.map(({ high }) => high)) < whole.low;
  };

  // One sequence of 6,000 cases in four parts, as the whole comes near the time limit on a slow machine. Each part starts from the
  // state in which the part before it ends.
  it.each([[0, 4578], [1500, 241253972], [3000, 305832375], [4500, 599201163]])('in ordinary numbers agree with BigInt on seeded random cases from %i', (first, seed) => {
    let state = seed;
    // mulberry32
    const next = () => {
      state = (state + 0x6d2b79f5) | 0;
      let bits = Math.imul(state ^ (state >>> 15), state | 1);
      bits ^= bits + Math.imul(bits ^ (bits >>> 7), bits | 61);
      return ((bits ^ (bits >>> 14)) >>> 0) / 2 ** 32;
    };
    const int = (below: number) => Math.floor(next() * below);
    const sign = () => next() < 0.3 ? -1 : 1;
    const LIMIT = Number.MAX_SAFE_INTEGER;
    const kinds: (() => number)[] = [
      () => sign() * int(5000),
      () => sign() * int(1_000_000) / 100,
      () => sign() * int(100_000) / 10 ** int(8),
      // Halves at some digit: 1.005, 2.5, 0.05.
      () => sign() * (int(20_000) * 10 + 5) / 10 ** (1 + int(5)),
      () => sign() * next() * 10 ** (int(8) - 3),
      () => sign() * next() / 100,
      () => sign() * (LIMIT - int(4)) / 10 ** int(5),
      () => sign() * Math.round(LIMIT / (2 + int(4)) + int(5) - 2) / 10 ** int(4),
      () => sign() * (1e14 + int(9) - 4 + int(2) / 2) / 10 ** int(3),
      () => 0,
    ];
    const wrong: unknown[] = [];
    const seen = { miss: 0, fit: 0, adds: 0, inequality: 0 };
    for (let run = first; run < first + 1500; run++) {
      const kind = kinds[int(kinds.length)]!;
      // A long list of large parts takes the written sum past the limit and back to a small total.
      const large = run % 20 === 0 ? Array.from({ length: 100 }, () => 1e14 - 1 - int(1e12)) : [];
      const parts = large.length ? [...large, ...large.map(value => int(3) - 1 - value)]
        : Array.from({ length: 2 + int(6) }, () => (next() < 0.8 ? kind : kinds[int(kinds.length)]!)());
      if (next() < 0.25) parts.push(-parts[0]!);
      const float = parts.reduce((a, b) => a + b, 0);
      const total = [float, Number(`${plainSum(parts)}e-${SCALE}`), float + sign() * int(3) / 10 ** int(3)][int(3)]!;
      const precision = next() < 0.5 ? chartPrecision([...parts, total]) : storedPrecision(int(5));
      const check = (what: string, fast: unknown, plain: unknown) => { if (!Object.is(fast, plain)) wrong.push({ what, parts, total, precision, fast, plain }); };
      const misses = plainMisses(parts, total, precision, false);
      const adds = plainAddsUp(parts, total);
      check('mean', exactMean(parts), plainMean(parts));
      check('adds up', addsUp(parts, total), adds);
      check('chart note', roundingShows(parts, total, precision, { madeBy: 'chart' }), misses);
      check('server note', roundingShows(parts, total, precision, { madeBy: 'server' }), misses && adds);
      const size = parts.reduce((sum, part) => sum + Math.abs(part), 0) || 1;
      const shares = next() < 0.1 ? [99.96 + next() / 25, next() / 25] : parts.map(part => Math.abs(part) / size * 100);
      const shareDigits = next() < 0.5 ? sharePrecision(shares) : storedPrecision(int(4));
      check('share note', sharesRound(shares, shareDigits), shares.some(share => share !== 0) && plainMisses(shares, 100, shareDigits, true));
      seen[misses ? 'miss' : 'fit']++;
      if (adds) seen.adds++;
      if (parts.some(part => /[<>]/.test(valueText(part, precision, 'en')))) seen.inequality++;
    }
    expect(wrong.slice(0, 3)).toEqual([]);
    // The cases reach every kind of answer.
    for (const count of Object.values(seen)) expect(count).toBeGreaterThan(125);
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
