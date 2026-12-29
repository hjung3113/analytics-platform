// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { MccSummary } from '../summary';
import { motionPalette, useTimelineLayers } from '../timelineLayers';

it('shares one legend entry and paint index for the load-lock cycle, reserving neutral for overflow', () => {
  const kinds = ['Process', 'Get', 'Stabilize', 'Purge', 'Pumping', 'Vent', 'Inspect'].map(motion => ({ moduleId: 'synthetic', motion }));
  const summary: MccSummary = { chunks: [], modules: [], kinds, kindOf: () => undefined, revision: 'synthetic' };
  const { palette, colors } = motionPalette(summary, 'ko');
  expect(palette.map(entry => entry.label)).toEqual(['Process', 'Get', 'Stabilize', 'Purge', 'Vent, Pumping', '기타 Motion (Inspect)']);
  expect(Array.from(colors)).toEqual([0, 1, 2, 3, 4, 4, 5]);
  expect(palette[4]?.colorToken).not.toBe('chart-remainder');
  expect(palette[5]?.colorToken).toBe('chart-remainder');
});

it('keeps the overview on the same Module lanes when the chart basis changes', () => {
  const summary: MccSummary = {
    chunks: [], kinds: [{ moduleId: 'b', motion: 'Get' }], revision: 'test', kindOf: () => undefined,
    modules: [{ id: 'a', name: 'A', type: 'PM' }, { id: 'b', name: 'B', type: 'PM' }],
  };
  const domain: [number, number] = [0, 100];
  const root = createRoot(document.createElement('div'));
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let timeline: ReturnType<typeof useTimelineLayers>['timeline'] | undefined;
  function Probe({ basis }: { basis: 'module' | 'type-motion' }) {
    timeline = useTimelineLayers(undefined, summary, domain, 'test', basis, 'en').timeline;
    return null;
  }
  try {
    act(() => root.render(createElement(Probe, { basis: 'module' })));
    const overview = timeline?.overview;
    expect(overview?.rows.map(row => row.label)).toEqual(['A', 'B']);
    act(() => root.render(createElement(Probe, { basis: 'type-motion' })));
    expect(timeline?.rows.rows.map(row => row.label)).toEqual(['PM Get']);
    expect(timeline?.overview).toBe(overview);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
