import { describe, expect, it } from 'vitest';
import { heatmapRamp } from '../heatmapOption';
import type { HeatmapSpec } from '../heatmapOption';

const ramp = (values: number[], scale?: HeatmapSpec['scale']) =>
  heatmapRamp({ scale, validThreshold: true, cells: values.map((value, index) => ({ x: `X${index}`, y: 'Y', value })) });
const cuts = (...args: Parameters<typeof ramp>) => ramp(...args).ticks.slice(1, -1).map(tick => tick.value);

describe('readable colour steps (#4577)', () => {
  it.each([
    { values: [0.375, 51.4], expected: [10, 20, 30, 40] },
    { values: [1200, 48000], expected: [10000, 20000, 30000, 40000] },
    { values: [0.002, 0.019], expected: [0.006, 0.009, 0.012, 0.015] },
    { values: [0, 0.5, 2], expected: [0.4, 0.8, 1.2, 1.6] },
    { values: [0, 20], expected: [4, 8, 12, 16] },
    { values: [0, 40], expected: [8, 16, 24, 32] },
    { values: [0, 1, 2, 3], expected: [1, 2] },
    { values: [-48000, -1200], expected: [-40000, -30000, -20000, -10000] },
  ])('cuts $values at $expected', ({ values, expected }) => expect(cuts(values)).toEqual(expected));

  it.each([
    { name: 'a range away from 0', values: [3, 18], expected: [6, 9, 12, 15] },
    { name: 'the same range below 0', values: [-18, -3], expected: [-15, -12, -9, -6] },
    { name: 'a range across 0', values: [-6, 9], expected: [-3, 0, 3, 6] },
    { name: 'a diverging range', values: [0], scale: { type: 'diverging', pivot: 0, domain: [-10, 10] } as const, expected: [-6, -2, 2, 6] },
  ])('cuts $name into five equal bands where a step allows it', ({ values, scale, expected }) => {
    const { steps } = ramp(values, scale as HeatmapSpec['scale']);
    expect(cuts(values, scale as HeatmapSpec['scale'])).toEqual(expected);
    for (const { from, to } of steps) expect(to - from).toBeCloseTo(0.2, 12);
  });

  it('counts the cuts of a decimal pivot from the pivot as declared', () => {
    const { ticks, steps } = ramp([0], { type: 'diverging', pivot: 0.4, domain: [-1.2, 2] });
    expect(ticks.map(tick => tick.value)).toEqual([-1.2, -0.8, 0, 0.8, 1.6, 2]);
    expect(steps.map(step => Number((step.to - step.from).toFixed(6)))).toEqual([0.125, 0.25, 0.25, 0.25, 0.125]);
    expect(cuts([0], { type: 'diverging', pivot: 0.41, domain: [-1.2, 2] })).toEqual([-1.09, -0.09, 0.91, 1.91]);
  });

  it.each([
    { name: 'neighbouring numbers', low: 1, high: 1 + Number.EPSILON },
    { name: 'neighbouring whole numbers', low: 2 ** 53, high: 2 ** 53 + 2 },
    { name: 'the smallest number', low: 0, high: Number.MIN_VALUE },
    { name: 'a few of the smallest numbers', low: 0, high: 3 * Number.MIN_VALUE },
    { name: 'huge numbers', low: 1e307, high: 1.5e308 },
  ])('keeps the ends and every legend boundary apart, rising and falling: $name', ({ low, high }) => {
    for (const domain of [[low, high], [high, low]] as [number, number][]) {
      const { colorFor, steps, ticks } = ramp([], { type: 'sequential', domain });
      expect(colorFor(domain[0])).toBe('chart-heat-seq-0');
      expect(colorFor(domain[1])).toBe('chart-heat-seq-4');
      const values = ticks.map(tick => tick.value);
      expect(new Set(values).size).toBe(values.length);
      expect(values).toEqual([...values].sort((a, b) => domain[0] < domain[1] ? a - b : b - a));
      for (const { from, to } of steps) expect(to).toBeGreaterThan(from);
      // A labelled boundary opens the colour that the legend draws after it.
      for (const { value, fraction } of ticks.slice(1, -1)) expect(colorFor(value)).toBe(steps.find(step => step.from === fraction)?.color);
    }
  });

  it.each([NaN, Infinity, -Infinity])('gives one middle colour for a pivot of %s', pivot => {
    const { steps, colorFor } = ramp([0, 10], { type: 'diverging', pivot, domain: [0, 10] });
    expect(steps).toEqual([{ color: 'chart-heat-div-2', from: 0, to: 1 }]);
    expect([0, 5, 10].map(colorFor)).toEqual(Array(3).fill('chart-heat-div-2'));
  });

  it.each([
    { name: 'the smallest numbers', pivot: 0, domain: [-Number.MIN_VALUE, Number.MIN_VALUE] },
    { name: 'neighbouring numbers', pivot: 1 + Number.EPSILON, domain: [1, 1 + 2 * Number.EPSILON] },
    { name: 'a cut that rounds onto the pivot', pivot: 1, domain: [1 - Number.EPSILON, 1 + Number.EPSILON] },
  ] as { name: string; pivot: number; domain: [number, number] }[])('gives one middle colour when a diverging range has no room for a cut: $name', ({ pivot, domain }) => {
    const { steps, colorFor, ticks } = ramp([pivot], { type: 'diverging', pivot, domain });
    expect(steps).toEqual([{ color: 'chart-heat-div-2', from: 0, to: 1 }]);
    expect([domain[0], pivot, domain[1]].map(colorFor)).toEqual(Array(3).fill('chart-heat-div-2'));
    expect(ticks.map(tick => tick.value)).toEqual(domain);
  });

  it('still tells -1, 0 and 1 apart about a pivot of 0', () => {
    const { colorFor, ticks } = ramp([-1, 0, 1], { type: 'diverging', pivot: 0 });
    expect([-1, 0, 1].map(colorFor)).toEqual(['chart-heat-div-0', 'chart-heat-div-2', 'chart-heat-div-4']);
    expect(ticks.map(tick => tick.value)).toEqual([-1, 1]);
  });

  it('cuts whole numbers only at whole numbers', () => {
    for (let max = 2; max <= 60; max++) expect(cuts([0, max]).every(Number.isInteger)).toBe(true);
  });

  it('keeps the pivot in the middle of the middle colour', () => {
    const scale = { type: 'diverging', pivot: 10, domain: [-20, 40] as [number, number] } as const;
    expect(cuts([0], scale)).toEqual([-5, 5, 15, 25]);
    expect(cuts([0], { type: 'diverging', pivot: 0, domain: [-16, 16] })).toEqual([-12, -4, 4, 12]);
    const { colorFor } = ramp([0], scale);
    expect(colorFor(5)).toBe(colorFor(14));
    expect(colorFor(4)).not.toBe(colorFor(5));
  });

  it('uses fewer colours, still from end to end, when whole numbers leave fewer cuts', () => {
    const scale = ramp([0, 1, 2, 3]);
    expect(scale.steps.map(step => step.color)).toEqual(['chart-heat-seq-0', 'chart-heat-seq-2', 'chart-heat-seq-4']);
    expect(scale.colorFor(0)).toBe('chart-heat-seq-0');
    expect(scale.colorFor(1)).toBe('chart-heat-seq-2');
    expect(scale.colorFor(3)).toBe('chart-heat-seq-4');
  });

  it('separates 0 and 1 without printing a cut that no value can have', () => {
    const scale = ramp([0, 1]);
    expect(scale.ticks.map(tick => tick.value)).toEqual([0, 1]);
    expect(scale.colorFor(0)).toBe('chart-heat-seq-0');
    expect(scale.colorFor(1)).toBe('chart-heat-seq-4');
  });

  it('puts a cut in the upper step and follows a falling domain', () => {
    const rising = ramp([], { type: 'sequential', domain: [0, 100] });
    expect(rising.colorFor(20)).toBe('chart-heat-seq-1');
    expect(rising.colorFor(19.9)).toBe('chart-heat-seq-0');
    const falling = ramp([], { type: 'sequential', domain: [100, 0] });
    expect(falling.ticks.map(tick => tick.value)).toEqual([100, 80, 60, 40, 20, 0]);
    expect(falling.colorFor(100)).toBe('chart-heat-seq-0');
    expect(falling.colorFor(80)).toBe('chart-heat-seq-1');
    expect(falling.colorFor(0)).toBe('chart-heat-seq-4');
  });
});
