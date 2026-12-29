import type { EChartsCoreOption } from 'echarts/core';
import { isOptionObject } from './chartDrawing';

/** Component main types that `EChartImpl` registers: `replaceMerge` accepts only registered components (a root key such as `textStyle`, or an
 * unregistered `legend`, throws), so any other object key falls back to notMerge. */
const COMPONENT_TYPES = new Set(['series', 'xAxis', 'yAxis', 'tooltip', 'axisPointer', 'toolbox', 'markArea', 'markLine']);
/** Root settings whose value is an object or array but that are not components (merged, never replaced). */
const ROOT_OBJECTS = new Set(['textStyle', 'color']);
/** The grid's roam controller owns the current pan (#705), and the Brush component owns the current Brush drag (#808). */
const DRAG_COMPONENTS = ['grid', 'brush'];
const KEPT = ['dataZoom', ...DRAG_COMPONENTS];
/** Explicit `dataZoom: []` (e.g. rowPitch bars, #3669) is a valid mergeable shape, distinct from an omitted `dataZoom` key. */
const EMPTY_ZOOM_SHAPE = '[]';

/** Matches ECharts' `convertOptionIdName` / `makeComparableKey`: strings stand, numbers stringify, everything else is unset. */
function normalizeIdName(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  return null;
}

function componentEntries(component: unknown): unknown[] {
  if (component == null) return [];
  return Array.isArray(component) ? component : [component];
}

/** Deep key paths through plain option objects only (arrays and class instances such as LinearGradient stay opaque). */
function keyPaths(entry: unknown): string[] {
  const paths: string[] = [];
  const walk = (value: unknown, prefix: string) => {
    if (!isOptionObject(value)) return;
    for (const key of Object.keys(value).sort()) {
      const path = prefix ? `${prefix}.${JSON.stringify(key)}` : JSON.stringify(key);
      paths.push(path);
      walk(value[key], path);
    }
  };
  walk(entry, '');
  return paths;
}

/** Entries and their deep key paths: a merge cannot remove a key at any plain-object depth (orientation adds `containLabel`
 * to the grid and swaps `xAxisIndex`/`yAxisIndex` on the brush; #3644). */
function deepKeyShape(component: unknown): string | null {
  if (component == null) return null;
  return JSON.stringify(componentEntries(component).map(entry => (isOptionObject(entry) ? keyPaths(entry) : null)));
}

/** Normal-merge components (grid, brush) match by id, then name, then index: per-slot `[id, name]` order must stay equal. */
const slotIdentity = (component: unknown): string =>
  JSON.stringify(componentEntries(component).map(entry => (isOptionObject(entry)
    ? [normalizeIdName(entry.id), normalizeIdName(entry.name)]
    : [null, null])));

const zoomShape = (zoom: unknown): string | null => {
  if (!Array.isArray(zoom)) return null;
  if (zoom.length === 0) return EMPTY_ZOOM_SHAPE;
  return JSON.stringify(zoom.map(entry => (isOptionObject(entry)
    ? [normalizeIdName(entry.id), normalizeIdName(entry.name), entry.type, entry.xAxisIndex, entry.yAxisIndex]
    : null)));
};

/**
 * A component array a merge cannot match to a fresh chart: an entry that is not a plain option object (a hole or `null` keeps its
 * slot, so a later entry lands in another slot than a fresh chart gives it, and the engine reads a class instance's own keys, which
 * the walks above skip), or two entries whose engine ids are equal once normalised (the engine then remembers only the last slot of
 * that model id). Such a declaration rebuilds. A plain loop, because `some` skips holes.
 */
function mergeBlocked(component: unknown): boolean {
  if (component == null) return false;
  const entries = componentEntries(component);
  const ids = new Set<string>();
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    if (!isOptionObject(entry)) return true;
    const id = normalizeIdName(entry.id);
    if (id === null) continue;
    if (ids.has(id)) return true;
    ids.add(id);
  }
  return false;
}

/** Whether a replace-merge component must be emptied first so retained same-id entries cannot keep stale keys or slot order (#3644). */
function needsFreshComponent(previous: unknown, next: unknown): boolean {
  const prevEntries = componentEntries(previous);
  if (prevEntries.length === 0) return false;
  const prevById = new Map<string, { index: number; entry: Record<string, unknown> }>();
  prevEntries.forEach((entry, index) => {
    if (!isOptionObject(entry)) return;
    const id = normalizeIdName(entry.id);
    if (id !== null && !prevById.has(id)) prevById.set(id, { index, entry });
  });
  if (prevById.size === 0) return false;
  const nextEntries = componentEntries(next);
  for (let index = 0; index < nextEntries.length; index++) {
    const entry = nextEntries[index];
    if (!isOptionObject(entry)) continue;
    const id = normalizeIdName(entry.id);
    if (id === null) continue;
    const prev = prevById.get(id);
    if (!prev) continue;
    if (prev.index !== index) return true;
    const nextPaths = new Set(keyPaths(entry));
    if (keyPaths(prev.entry).some(path => !nextPaths.has(path))) return true;
  }
  return false;
}

/** Whether a root setting loses an entry (a shorter palette) or a key path (`textStyle`): a merge would keep the old one (#3672). */
function dropsRootKeys(previous: unknown, next: unknown): boolean {
  if (previous === next) return false;
  const current = componentEntries(next);
  return componentEntries(previous).some((entry, index) => {
    if (index >= current.length) return true;
    const paths = new Set(keyPaths(current[index]));
    return keyPaths(entry).some(path => !paths.has(path));
  });
}

/** A dataZoom merge keeps the live bound at an omitted end. Reset the zoom models to take the declaration's default there. */
function zoomOmitsEnd(option: EChartsCoreOption): boolean {
  return componentEntries(option.dataZoom).some(zoom => isOptionObject(zoom)
    && ((zoom.start == null && zoom.startValue == null) || (zoom.end == null && zoom.endValue == null)));
}

/**
 * Keep the grid and Brush models during compatible redraws so active drags survive. Replace the other components, with
 * dataZoom merging by default; any replace-merge component whose retained id changes slot or drops a key path (and
 * dataZoom when its deep keys change or live bounds would survive at omitted ends) is listed in `fresh` to be emptied first.
 * Changes to root keys, root nullish resets, a root setting that loses an entry or key path (`dropsRootKeys`), zoom shape, or grid/Brush deep keys or slot identities require a full rebuild,
 * and so does a component array a merge cannot match to a fresh chart (`mergeBlocked`).
 * Unrecognized object or array keys also require one so components outside the replaceMerge list cannot linger.
 */
export function setOptionMode(
  previous: EChartsCoreOption | null, next: EChartsCoreOption, { wasZoomed = false } = {},
): { notMerge: true; fresh?: never } | { replaceMerge: string[]; fresh?: string[] } {
  if (!previous) return { notMerge: true };
  // The option manager keeps its media list until a rebuild, so a merge would keep re-applying a dropped branch (#3658).
  if (previous.media != null && next.media == null) return { notMerge: true };
  if ([...KEPT, ...COMPONENT_TYPES].some(key => key !== 'series' && (mergeBlocked(previous[key]) || mergeBlocked(next[key])))) return { notMerge: true };
  const keys = Object.keys(next);
  const shape = zoomShape(next.dataZoom);
  if (shape === null || shape !== zoomShape(previous.dataZoom)) return { notMerge: true };
  if (DRAG_COMPONENTS.some(key => deepKeyShape(next[key]) !== deepKeyShape(previous[key]) || slotIdentity(next[key]) !== slotIdentity(previous[key]))) {
    return { notMerge: true };
  }
  if (keys.length !== Object.keys(previous).length || keys.some(key => !(key in previous))) return { notMerge: true };
  if (keys.some(key => !KEPT.includes(key) && !COMPONENT_TYPES.has(key) && (
    (previous[key] != null && next[key] == null)
    || (ROOT_OBJECTS.has(key) ? dropsRootKeys(previous[key], next[key]) : typeof next[key] === 'object' && next[key] !== null)
  ))) return { notMerge: true };
  const replaceMerge = keys.filter(key => COMPONENT_TYPES.has(key));
  const fresh = replaceMerge.filter(key => key !== 'series' && needsFreshComponent(previous[key], next[key]));
  if (deepKeyShape(next.dataZoom) !== deepKeyShape(previous.dataZoom) || (wasZoomed && zoomOmitsEnd(next))) {
    fresh.push('dataZoom');
  }
  return fresh.length > 0 ? { replaceMerge, fresh } : { replaceMerge };
}

/** Whether every series keeps its slot, id, type and keys, so a merge can reuse the drawn marks. */
function keepsSeries(previous: unknown, next: unknown) {
  const old = componentEntries(previous);
  const current = componentEntries(next);
  return old.length === current.length && !mergeBlocked(current) && current.every((entry, index) => {
    const before = old[index];
    return isOptionObject(entry) && isOptionObject(before) && normalizeIdName(entry.id) !== null
      && normalizeIdName(entry.id) === normalizeIdName(before.id) && entry.type === before.type;
  }) && !needsFreshComponent(previous, next);
}

/** Whether an update planned as a merge may keep its drawn marks: no zoom to restore, and series that all match. */
export function keepsMarks(previous: EChartsCoreOption, next: EChartsCoreOption): boolean {
  return zoomShape(next.dataZoom) === EMPTY_ZOOM_SHAPE && keepsSeries(previous.series, next.series);
}
