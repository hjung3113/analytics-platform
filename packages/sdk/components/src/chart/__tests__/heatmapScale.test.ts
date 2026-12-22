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
    { values: [0.002, 0.019], expected: [0.004, 0.008, 0.012, 0.016] },
    { values: [0, 0.5, 2], expected: [0.4, 0.8, 1.2, 1.6] },
    { values: [0, 20], expected: [4, 8, 12, 16] },
    { values: [0, 40], expected: [8, 16, 24, 32] },
    { values: [0, 1, 2, 3], expected: [1, 2] },
    { values: [-48000, -1200], expected: [-40000, -30000, -20000, -10000] },
  ])('cuts $values at $expected', ({ values, expected }) => expect(cuts(values)).toEqual(expected));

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
