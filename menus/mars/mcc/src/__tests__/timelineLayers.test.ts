// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { MccSummary } from '../summary';
import { motionPalette, useTimelineLayers, type MccChunkPart } from '../timelineLayers';

it('uses separate paired shades for the load-lock and transfer motions, reserving neutral for overflow', () => {
  const kinds = ['Process', 'Get', 'Stabilize', 'Purge', 'Pumping', 'Vent', 'Inspect', 'Put'].map(motion => ({ moduleId: 'synthetic', motion }));
  const summary: MccSummary = { chunks: [], modules: [], kinds, kindOf: () => undefined, revision: 'synthetic' };
  const { palette, colors } = motionPalette(summary, 'ko');
  expect(palette.map(entry => entry.label)).toEqual(['Process', 'Get', 'Put', 'Stabilize', 'Purge', 'Pumping', 'Vent', '기타 Motion (Inspect)']);
  expect(Array.from(colors)).toEqual([0, 1, 3, 4, 5, 6, 7, 2]);
  expect(palette[2]).toMatchObject({ colorToken: palette[1]?.colorToken, soft: true });
  expect(palette[6]).toMatchObject({ colorToken: palette[5]?.colorToken, soft: true });
  expect(palette[7]?.colorToken).toBe('chart-remainder');
});

it('keeps the overview on the same Module lanes when the chart basis changes', () => {
  const params = { from: '1970-01-01T00:00:00', to: '1970-01-01T00:00:01', version: 'fixture' };
  const domain: [number, number] = [0, 1000];
  const chunk = { key: 'fixture', from: 0, to: 1000, carried: 0, start: Float64Array.of(10), end: Float64Array.of(20), barId: () => 'synthetic' };
  const parts = new Map<string, MccChunkPart>([[chunk.key, {
    status: 'ready',
    data: { chunk, columns: { kind: Uint16Array.of(0) }, gaps: [] },
    response: { outcome: 'ok', data: { count: 1, columns: {} }, assessments: [], trust: null, correlationId: 'fixture' },
  }]]);
  const summary: MccSummary = {
    chunks: [{ key: chunk.key, params }], kinds: [{ moduleId: 'b', motion: 'Get' }], revision: 'test', kindOf: () => undefined,
    modules: [{ id: 'a', name: 'A', type: 'PM' }, { id: 'b', name: 'B', type: 'PM' }],
  };
  const root = createRoot(document.createElement('div'));
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let timeline: ReturnType<typeof useTimelineLayers>['timeline'] | undefined;
  function Probe({ basis }: { basis: 'module' | 'type-motion' }) {
    timeline = useTimelineLayers(parts, summary, domain, 'test', basis, 'en').timeline;
    return null;
  }
  try {
    act(() => root.render(createElement(Probe, { basis: 'module' })));
    const overview = timeline?.overview;
    expect(overview?.rows.map(row => row.label)).toEqual(['A', 'B']);
    expect(overview?.placements.get(chunk.key)?.row).toEqual(Uint32Array.of(1));
    act(() => root.render(createElement(Probe, { basis: 'type-motion' })));
    expect(timeline?.rows.rows.map(row => row.label)).toEqual(['PM Get']);
    expect(timeline?.rows.placements.get(chunk.key)?.row).toEqual(Uint32Array.of(0));
    expect(timeline?.overview?.placements.get(chunk.key)?.row).toEqual(Uint32Array.of(1));
    expect(timeline?.overview).toBe(overview);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
