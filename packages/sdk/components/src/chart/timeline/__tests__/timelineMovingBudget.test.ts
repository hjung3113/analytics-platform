import { expect, it, vi } from 'vitest';
import { layoutTimeline } from '../timelineLayout';
import { createTimelineMoving, type MovingWindow } from '../timelineMoving';
import type { StripFrame } from '../timelineStrip';
import * as windowCache from '../timelineWindows';
import { RESTING_LEVEL } from '../timelineWindows';
import type { TimelineChunk, TimelinePaint } from '../../timelineTypes';

const domain: [number, number] = [0, 4096];
const wide: StripFrame = { view: domain, columns: 1024, height: 48 * 4, scroll: 0, rowHeight: 4, dpr: 1 };

it.each([1, 2, 4])('keeps warm frame preparation within 40000 bars at %ix density', density => {
  // A 48-row viewport still needs the window path at every density on the full domain.
  const count = 460_000 * density, rowCount = 345;
  const start = new Float64Array(count), end = new Float64Array(count), placement = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    const from = 4090 * i / count;
    start[i] = from;
    end[i] = from + 0.001;
    placement[i] = i % rowCount;
  }
  const chunk: TimelineChunk = { key: 'a', from: 0, to: 4096, carried: 0, start, end, barId: String };
  const layout = layoutTimeline({ revision: 'r', domain, chunks: [chunk] }, {
    rows: Array.from({ length: rowCount }, (_, row) => ({ id: String(row), label: String(row) })),
    placements: new Map([['a', { row: placement }]]),
  });
  const paint: TimelinePaint = { palette: [], colorOf: new Map() };
  const moving = createTimelineMoving();
  moving.update('r', domain, layout, paint, wide);
  expect(moving.plan(wide, true).kind).toBe('windows');
  for (const [from, to, scroll] of [[0, 2048, 0], [256, 2304, 0], [0, 4096, 0], [0, 4096, 4]] as const) {
    expect(moving.plan({ ...wide, view: [from, to], scroll }, true).weighed).toBeLessThanOrEqual(40000);
  }
});

it.each([1, 0.9])('bounds work across width drags with %s of the domain in view', fraction => {
  const count = 460_000, rowCount = 344, limit = 40_000;
  const start = Float64Array.from({ length: count }, (_, i) => 4090 * i / count);
  const chunk: TimelineChunk = { key: 'a', from: 0, to: 4096, carried: 0, start, end: start.map(from => from + 0.001), barId: String };
  const layout = layoutTimeline({ revision: 'r', domain, chunks: [chunk] }, {
    rows: Array.from({ length: rowCount }, (_, row) => ({ id: String(row), label: String(row) })),
    placements: new Map([['a', { row: Uint32Array.from(start, (_, i) => i % rowCount) }]]),
  });
  const paint: TimelinePaint = { palette: [], colorOf: new Map() };
  const frame: StripFrame = { ...wide, view: [0, 4096 * fraction] };
  const moving = createTimelineMoving();
  const plan = (width: number) => {
    const at = { ...frame, columns: width };
    moving.update('r', domain, layout, paint, at);
    return moving.plan(at, true);
  };
  moving.update('r', domain, layout, paint, frame);
  moving.plan(frame, false);
  expect(moving.warm(() => false)).toBe(false);

  for (const scale of [0.5, 4]) for (let i = 1; i <= 60; i++) {
    const width = Math.round(frame.columns * (1 + (scale - 1) * i / 60));
    expect(plan(width).weighed, `width ${width}`).toBeLessThanOrEqual(limit);
  }
  // A single large drag step gets there before moving preparation can fill the new level.
  const narrow = Math.round(frame.columns / 10);
  const cold = plan(narrow);
  expect(cold).toMatchObject({ kind: 'windows', level: -4, weighed: 64_224 });
  for (let i = 0; i < 59; i++) expect(plan(narrow + i % 4).weighed).toBeLessThanOrEqual(limit);
});

it.each([0.9, 0.25])('keeps the windows for a %s-domain rest within the shared cap', fraction => {
  const rowCount = 344, count = 200 * rowCount;
  const start = Float64Array.from({ length: count }, (_, i) => 4090 * i / count);
  const chunk: TimelineChunk = { key: 'a', from: 0, to: 4096, carried: 0, start, end: start.map(from => from + 0.001), barId: String };
  const layout = layoutTimeline({ revision: 'r', domain, chunks: [chunk] }, {
    rows: Array.from({ length: rowCount }, (_, row) => ({ id: String(row), label: String(row) })),
    placements: new Map([['a', { row: Uint32Array.from(start, (_, i) => i % rowCount) }]]),
  });
  const span = domain[1] * fraction;
  const frame: StripFrame = { ...wide, columns: 2520, height: rowCount * 4, dpr: 2, view: [(4096 - span) / 2, (4096 + span) / 2] };
  const create = windowCache.createWindows;
  let read: ReturnType<typeof create>['values'] | undefined;
  const cache = vi.spyOn(windowCache, 'createWindows').mockImplementation((...args) => {
    const instance = create(...args);
    read = instance.values;
    return instance;
  });
  try {
    const moving = createTimelineMoving();
    moving.update('r', domain, layout, { palette: [], colorOf: new Map() }, frame);
    expect(moving.plan(frame, false).kind).toBe('exact');
    expect(moving.warm(() => false)).toBe(false);
    expect(cache).toHaveBeenCalledTimes(1);
    const windows = [...(read?.() ?? [])];
    expect(windows.some(({ place }) => place.level === RESTING_LEVEL)).toBe(true);
    expect(windows.length).toBeLessThanOrEqual(40);
    const bytes = windows.reduce((total, { value }) => total + [...(value as MovingWindow['records']).values()]
      .reduce((size, row) => size + row.pixels.byteLength + (row.scores?.byteLength ?? 0), 0), 0);
    expect(bytes).toBe(windows.length * rowCount * 1032);
  } finally {
    cache.mockRestore();
  }
});
