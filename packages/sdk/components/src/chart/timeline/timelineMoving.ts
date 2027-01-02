import { itemAt } from '../../itemAt';
import type { TimelineChunk, TimelinePaint } from '../timelineTypes';
import type { TimelineLayout } from './timelineLayout';
import { edgeColumns, bandsOf, barLineBox, barSpan, drawStrip, lineBox, rowBars, rankedPixel, rowBox, rowClass, rowWeight, stripWeight, visibleRows, type BarPlace, type Strip, type StripFills, type StripFrame, type Columns } from './timelineStrip';
import { atRestingScale, createWindows, edgeOf, levelFor, originOf, RESTING_LEVEL, restingOf, stepOf, WINDOW_EDGE, WINDOW_STEPS, windowsIn, windowTime, type WindowGrid, type WindowPlace } from './timelineWindows';

const LIMIT = 40_000;
// Keep 40 windows or as many as the shown level needs. At 40, 344 single-line rows use about 13.5 MiB before colour sheets.
const MOST_WINDOWS = 40;

type Line = { line: number; count: number };
type RecordOfRow = { heightClass: number; lines: Line[]; pixels: Uint8Array; scores?: Int32Array; owners?: Uint32Array };
type Records = ReadonlyMap<number, RecordOfRow>;
type Input = { revision: string; layout: TimelineLayout; paint: TimelinePaint; hits: TimelinePaint; frame: StripFrame; keepOwners: boolean };
/** Cached step pixels and the rounded device columns the window stretches across. */
export type MovingWindow = { records: Records; left: number; right: number; edge: number };
type ShownWindow = MovingWindow & { frame: StripFrame };
type Exact = { kind: 'exact'; weighed: number };
export type WindowPicture = {
  kind: 'windows'; level: number; weighed: number; windows: MovingWindow[]; row: (row: number) => Strip;
  nameRows: () => Iterable<Strip>;
  /** The shown pixels of each row, without the bars that own them. */
  fillRows: () => Iterable<StripFills>;
  /** The palette number shown in a column of a row at a CSS y, or -1. */
  fillAt: (row: number, column: number, y: number) => number;
  boxes: (place: BarPlace) => { x: number; y: number; width: number; height: number }[];
  /** The shown columns that sample `edgeColumns` of the windows. */
  edgeColumns: (place: BarPlace, edge: 'start' | 'end') => Columns[];
};
type Work = { place: WindowPlace; records: Records | null; rows: { row: number; weight: number }[] };
const same = <T>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((value, i) => value === b[i]);

const extents = new WeakMap<TimelineChunk, readonly [number, number]>();
function extent(chunk: TimelineChunk) {
  let span = extents.get(chunk);
  if (!span) {
    let from = Infinity, to = -Infinity;
    for (let i = 0; i < chunk.start.length; i++) {
      from = Math.min(from, itemAt(chunk.start, i));
      to = Math.max(to, itemAt(chunk.end, i));
    }
    span = [from, to];
    extents.set(chunk, span);
  }
  return span;
}

/** Plans budgeted moving frames and keeps completed window rows for the current grid. */
export function createTimelineMoving(limit = LIMIT) {
  let input: Input;
  let grid: WindowGrid;
  let windows: ReturnType<typeof createWindows<Records>>;
  let first = 0, last = 0;
  let fullWeight: { key: readonly number[]; layout: TimelineLayout; weight: number } | undefined;

  function setFrame(frame: StripFrame) {
    const visible = visibleRows(frame, input.layout.rows.length);
    first = visible.first;
    last = visible.last;
    input.frame = frame;
    if (grid) grid.width = frame.columns;
  }
  function heightClass(row: number) {
    return rowClass(rowBars(input.layout, row), input.frame, row);
  }
  function valid(records: Records | null, row: number) {
    const record = records?.get(row);
    return record !== undefined && record.heightClass === heightClass(row);
  }
  function whole(records: Records) {
    for (let row = first; row < last; row++) if (!valid(records, row)) return false;
    return true;
  }
  function windowFrame(place: WindowPlace, frame: StripFrame): StripFrame {
    const resting = place.level === RESTING_LEVEL;
    const dpr = resting ? frame.dpr : frame.dpr / Math.SQRT2, edge = edgeOf(grid, place.level);
    return { ...frame, view: windowTime(grid, place).made, viewOrigin: originOf(grid, place.level), columns: WINDOW_STEPS + 2 * edge, dpr };
  }
  function work(place: WindowPlace, records = windows.get(place)): Work {
    const { made } = windowTime(grid, place), origin = originOf(grid, place.level), rows: Work['rows'] = [];
    for (let row = first; row < last; row++) {
      if (!valid(records, row)) rows.push({ row, weight: rowWeight(rowBars(input.layout, row), made, origin) });
    }
    return { place, records, rows };
  }
  function finish({ place, records, rows }: Work, budget: number, enough?: () => boolean) {
    let weighed = 0, next: Map<number, RecordOfRow> | undefined;
    const frame = windowFrame(place, input.frame);
    for (const { row, weight } of rows) {
      if (weight > budget - weighed || enough?.()) break;
      const { width, lines, pixels, scores, owners, weighed: turns } = drawStrip(input.layout, input.hits, frame, undefined, undefined, row);
      next ??= new Map(records);
      const size = lines.length * width;
      next.set(row, {
        heightClass: heightClass(row), lines: lines.map(({ line, count }) => ({ line, count })),
        pixels: pixels.length === size ? pixels : pixels.slice(0, size),
        ...(input.keepOwners ? { owners: owners.length === size ? owners : owners.slice(0, size) } : {}),
        ...(lines.length > 1 ? { scores: scores.length === size ? scores : scores.slice(0, size) } : {}),
      });
      weighed += turns;
    }
    if (next) {
      if (whole(next)) for (const row of next.keys()) if (row < first || row >= last) next.delete(row);
      windows.put(place, next);
    }
    return { records: next ?? records, weighed, progressed: next !== undefined };
  }
  function prepare(resting: boolean, budget: number, showing: readonly WindowPlace[], enough?: () => boolean) {
    let weighed = 0;
    while (!enough?.()) {
      const next = windows.next(input.frame.view, resting, showing);
      if (!next) return { weighed, remaining: false };
      const part = finish(work(next.place, next.value), budget - weighed, enough);
      if (!part.progressed) break;
      weighed += part.weighed;
    }
    return { weighed, remaining: true };
  }
  function heavy() {
    const key = [first, last];
    if (!fullWeight || fullWeight.layout !== input.layout || !same(key, fullWeight.key)) {
      fullWeight = { key, layout: input.layout, weight: stripWeight(input.layout, input.paint, { ...input.frame, view: grid.domain }, undefined, limit) };
    }
    return fullWeight.weight > limit;
  }
  /** Rebinds data and paint, retiring records whose steps or ranks have changed. */
  function update(revision: string, domain: WindowGrid['domain'], layout: TimelineLayout, paint: TimelinePaint, frame: StripFrame, keepOwners = false) {
    const width = frame.columns, old = input;
    const reset = !old || old.revision !== revision || !same(grid.domain, domain) || old.frame.dpr !== frame.dpr
      // An owner is an index into this layout's row, so only that layout can reuse it.
      || old.keepOwners !== keepOwners || (keepOwners && old.layout !== layout)
      || (old.layout.rows !== layout.rows && (old.layout.rows.length !== layout.rows.length || old.layout.rows.some((row, i) => {
        const next = layout.rows[i];
        return row.id !== next?.id || row.group !== next.group || row.heading?.folded !== next.heading?.folded;
      })));
    const hits = old?.paint === paint ? old.hits : {
      palette: paint.palette.map(entry => ({ ...entry })),
      colorOf: new Map(paint.colorOf),
    };
    input = { revision, layout, paint, hits, frame, keepOwners };
    setFrame(frame);
    if (reset) {
      // The painter can push an edge mark inward by its least width.
      const edge = Math.max(WINDOW_EDGE, Math.round(1.5 * frame.dpr / Math.SQRT2));
      grid = { width, domain, edge };
      windows = createWindows(grid, MOST_WINDOWS, whole);
      fullWeight = undefined;
      return true;
    }
    if (old.layout === layout && old.paint === paint) return false;
    const flags = (value: TimelinePaint) => value.palette.map(entry => entry.emphasis);
    const ranksChanged = !same(flags(old.hits), flags(hits));
    let changed = ranksChanged || old.layout !== layout;
    if (ranksChanged) windows.clear();
    else {
      const previous = new Map(old.layout.chunks.map(part => [part.chunk.key, part]));
      const current = new Map(layout.chunks.map(part => [part.chunk.key, part]));
      const chunks = new Set<TimelineChunk>();
      for (const key of new Set([...previous.keys(), ...current.keys()])) {
        const a = previous.get(key), b = current.get(key);
        const samePlacement = a?.chunk === b?.chunk && a?.placement === b?.placement
          && (a === undefined || b === undefined || (a.elsewhere.size === b.elsewhere.size && [...a.elsewhere].every(bar => b.elsewhere.has(bar))));
        if (samePlacement && old.hits.colorOf.get(key) === hits.colorOf.get(key)) continue;
        if (a) chunks.add(a.chunk);
        if (b) chunks.add(b.chunk);
      }
      if (chunks.size) {
        changed = true;
        const retainedRows = new Set<number>();
        for (const { value } of windows.values()) for (const row of value.keys()) retainedRows.add(row);
        // A changed overlap group can turn an unsplit row into a split row beyond the chunk.
        if ([...windows.values()].some(({ value }) => [...value.values()].some(record => record.lines.length > 1))
          || (old.layout !== layout && [...retainedRows].some(row => rowBars(old.layout, row).overlaps || rowBars(layout, row).overlaps))) windows.clear();
        else for (const chunk of chunks) if (chunk.start.length) windows.dropTouching(extent(chunk));
      }
    }
    return changed;
  }

  /** Chooses the exact strip or finishes the finest windows the frame budget allows. */
  function plan(frame: StripFrame, moving: boolean, past?: Strip): Exact | WindowPicture {
    setFrame(frame);
    if (!moving) {
      windows.show([]);
      if (grid.resting && wholeDomain(frame.view)) windows.setResting(undefined);
      return { kind: 'exact', weighed: 0 };
    }
    const exact = stripWeight(input.layout, input.paint, frame, past, limit);
    if (exact <= limit) {
      windows.show([]);
      const extra = heavy() ? prepare(false, Math.min(limit - exact, limit / 4), []).weighed : 0;
      return { kind: 'exact', weighed: exact + extra };
    }

    const own = levelFor(grid, frame.view), coarsest = levelFor(grid, grid.domain);
    let level = atRestingScale(grid, frame.view) ? RESTING_LEVEL : own, jobs: Work[], cost: number;
    for (;;) {
      jobs = windowsIn(grid, level, frame.view).map(place => work(place));
      cost = jobs.reduce((total, job) => total + job.rows.reduce((sum, row) => sum + row.weight, 0), 0);
      if (cost <= limit || level <= coarsest) break;
      level = level === RESTING_LEVEL ? own : level - 1;
    }
    const places = jobs.map(job => job.place);
    windows.show(places);
    let weighed = 0;
    const width = grid.width, span = frame.view[1] - frame.view[0];
    const origin = frame.view[0] - originOf(grid, level), firstIndex = jobs[0]?.place.index ?? 0;
    const firstEdge = level === RESTING_LEVEL
      ? firstIndex * WINDOW_STEPS - origin * width / restingOf(grid).span
      : (firstIndex * WINDOW_STEPS * stepOf(grid, level) - origin) * width / span;
    const stepPx = level === RESTING_LEVEL ? 1 : (grid.domain[1] - grid.domain[0]) * (width / WINDOW_STEPS) / (span * 2 ** level);
    // Add the whole source width outside rounding so a step of exactly one pixel cannot disappear.
    const edgeAt = (index: number) => {
      const steps = (index - firstIndex) * WINDOW_STEPS;
      return steps + Math.round(firstEdge + steps * (stepPx - 1));
    };
    const shown = jobs.map(job => {
      const { records, weighed: turns } = finish(job, Infinity);
      weighed += turns;
      if (!records) throw new Error('Visible timeline window has no rows');
      const { index } = job.place;
      return { records, edge: edgeOf(grid, level), left: edgeAt(index), right: edgeAt(index + 1), frame: windowFrame(job.place, frame) };
    });
    if (cost <= limit) weighed += prepare(false, Math.min(limit - weighed, limit / 4), places).weighed;

    const { layout, hits, keepOwners } = input;
    const visible = { first, last };
    let kept: Strip | undefined;
    return {
      kind: 'windows', level, windows: shown, weighed,
      row(row: number) {
        if (kept?.lines[0]?.row !== row) kept = sampleRow(layout, hits, frame, shown, row);
        return kept;
      },
      *nameRows() {
        if (!keepOwners) return;
        for (let row = visible.first; row < visible.last; row++) yield sampleRow(layout, hits, frame, shown, row);
      },
      *fillRows() {
        for (let row = visible.first; row < visible.last; row++) yield sampleRow(layout, hits, frame, shown, row, false);
      },
      fillAt(row, column, y) {
        const window = shown.find(({ left, right }) => column >= left && column < right), record = window?.records.get(row);
        if (!window || !record) return -1;
        const at = y * frame.dpr;
        const band = bandsOf(record.lines.map(({ line, count }) => ({ row, line, count, ...lineBox(frame, row, line, count) })))
          .find(({ top, height }) => at >= top && at < top + height);
        if (!band) return -1;
        return (record.pixels[rankedPixel(record.pixels, record.scores ?? NO_SCORES, WINDOW_STEPS + 2 * window.edge, band.lines, sourceAt(window, column))] ?? 0) - 1;
      },
      boxes: place => windowBoxes(layout, frame, shown, place),
      edgeColumns: (place, edge) => windowEdge(frame.columns, shown, place, edge),
    };
  }
  const wholeDomain = (view: StripFrame['view']) => view[1] - view[0] >= grid.domain[1] - grid.domain[0];

  function warm(enough: () => boolean) {
    const { view, dpr } = input.frame, span = view[1] - view[0];
    if (!heavy()) return false;
    // The whole time cannot be panned, so only the levels are prepared for it.
    if (!wholeDomain(view)) {
      const shift = grid.resting ? (view[0] - grid.resting.origin) * grid.resting.width / grid.resting.span : NaN;
      // Epoch ms hold a pan by whole pixels only to about a millionth of a pixel.
      if (!atRestingScale(grid, view) || !(Math.abs(shift - Math.round(shift)) <= 0.001)) {
        windows.setResting({ origin: view[0], span, width: grid.width, edge: Math.max(WINDOW_EDGE, Math.round(1.5 * dpr)) });
      }
    }
    return prepare(true, Infinity, [], enough).remaining;
  }
  return {
    update, plan, heavy, warm,
    clear: () => windows?.clear(),
    size: () => windows.size(),
  };
}

// A record of one line has nothing to rank.
const NO_SCORES = new Int32Array();
/** The source column of a window that a shown column samples. */
const sourceAt = ({ left, right, edge }: MovingWindow, x: number) => edge + Math.floor((x + 0.5 - left) * WINDOW_STEPS / (right - left));

/** A row as it is shown. Without kept owners the windows are painted again for it, unless only its fills are asked for. */
function sampleRow(layout: TimelineLayout, paint: TimelinePaint, frame: StripFrame, windows: readonly ShownWindow[], row: number, owned = true): Strip {
  const { columns: width } = frame;
  const lines: Strip['lines'] = [], offsets = new Map<number, number>();
  const parts = windows.map(window => {
    const record = window.records.get(row);
    const strip = record && (record.owners || !owned) ? {
      ...record, width: WINDOW_STEPS + 2 * window.edge,
    } : drawStrip(layout, paint, window.frame, undefined, undefined, row);
    const slots = strip.lines.map(({ line, count }) => {
      const key = count * 256 + line;
      let slot = offsets.get(key);
      if (slot === undefined) {
        slot = lines.length;
        offsets.set(key, slot);
        lines.push({ row, line, count, ...lineBox(frame, row, line, count) });
      }
      return slot * width;
    });
    return { window, strip, slots };
  });
  const pixels = new Uint8Array(lines.length * width), scores = new Int32Array(pixels.length), owners = new Uint32Array(owned ? pixels.length : 0);
  for (const { window, strip, slots } of parts) for (const [line, dest] of slots.entries()) {
    const source = line * strip.width;
    for (let x = Math.max(0, window.left), end = Math.min(width, window.right); x < end; x++) {
      const at = source + sourceAt(window, x);
      pixels[dest + x] = itemAt(strip.pixels, at);
      scores[dest + x] = strip.scores?.[at] ?? 0;
      if (owned) owners[dest + x] = strip.owners?.[at] ?? 0;
    }
  }
  const sample = (px: number) => {
    const window = windows.find(({ left, right }) => px >= left && px < right);
    return window ? { frame: window.frame, px: sourceAt(window, px) } : null;
  };
  return { layout, paint, frame, width, lines, pixels, scores, owners, bands: bandsOf(lines), whole: true, sample, spare: null, spareScores: null, spareOwners: null };
}

/** The first shown column that samples this source column or a later one. */
const shownAt = ({ left, right, edge }: MovingWindow, step: number) => Math.ceil(left + (step - edge) * (right - left) / WINDOW_STEPS - 0.5);

function windowEdge(columns: number, windows: readonly ShownWindow[], place: BarPlace, edge: 'start' | 'end'): Columns[] {
  const start = itemAt(place.chunk.start, place.bar), end = itemAt(place.chunk.end, place.bar);
  return windows.flatMap(window => {
    const source = edgeColumns(window.frame, start, end, edge);
    if (!source) return [];
    const from = Math.max(0, window.left, shownAt(window, source.from)), to = Math.min(columns, window.right, shownAt(window, source.to));
    return from < to ? [{ from, to }] : [];
  });
}

/** Project the marked bar's source span through the same nearest-neighbour sampling as its window. */
function windowBoxes(layout: TimelineLayout, frame: StripFrame, windows: readonly ShownWindow[], place: BarPlace) {
  const { dpr, height, columns } = frame, row = rowBox(frame, place.row);
  if (row.top >= height * dpr || row.top + row.height <= 0) return [];
  const start = itemAt(place.chunk.start, place.bar), end = itemAt(place.chunk.end, place.bar);
  const spans: { left: number; right: number }[] = [];
  for (const window of windows) {
    const span = barSpan(window.frame, start, end);
    if (!span) continue;
    const { left, right } = window;
    const from = Math.max(0, left, shownAt(window, span.from)), to = Math.min(columns, right, shownAt(window, span.to));
    if (from >= to) continue;
    const previous = spans.at(-1);
    if (previous?.right === from) previous.right = to;
    else spans.push({ left: from, right: to });
  }
  if (!spans.length) return [];
  const { top, height: high } = barLineBox(layout, frame, place);
  return spans.map(({ left, right }) => ({ x: left / dpr, y: top / dpr, width: (right - left) / dpr, height: high / dpr }));
}
