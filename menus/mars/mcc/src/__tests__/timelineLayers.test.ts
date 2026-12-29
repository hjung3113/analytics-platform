import { expect, it } from 'vitest';
import type { MccSummary } from '../summary';
import { motionPalette } from '../timelineLayers';

it('shares one legend entry and paint index for the load-lock cycle, reserving neutral for overflow', () => {
  const kinds = ['Process', 'Get', 'Stabilize', 'Purge', 'Pumping', 'Vent', 'Inspect'].map(motion => ({ moduleId: 'synthetic', motion }));
  const summary: MccSummary = { chunks: [], modules: [], kinds, kindOf: () => undefined, revision: 'synthetic' };
  const { palette, colors } = motionPalette(summary, 'ko');
  expect(palette.map(entry => entry.label)).toEqual(['Process', 'Get', 'Stabilize', 'Purge', 'Vent, Pumping', '기타 Motion (Inspect)']);
  expect(Array.from(colors)).toEqual([0, 1, 2, 3, 4, 4, 5]);
  expect(palette[4]?.colorToken).not.toBe('chart-remainder');
  expect(palette[5]?.colorToken).toBe('chart-remainder');
});
