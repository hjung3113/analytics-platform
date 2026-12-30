/** How many columns make one window, and how many extra columns are drawn on each side for edge marks. */
export const WINDOW_STEPS = 1024, WINDOW_EDGE = 4;

export type WindowPlace = { level: number; index: number };
export const RESTING_LEVEL = Infinity;
type RestingScale = { origin: number; span: number; width: number; edge: number };
/** Width is the current frame's device columns. Only the resting scale uses width to define its steps. */
export type WindowGrid = { domain: readonly [number, number]; width: number; edge?: number; resting?: RestingScale };
type Span = readonly [number, number];

const keyOf = ({ level, index }: WindowPlace) => `${level}:${index}`;
/** A resting window is valid only while its scale is installed in the grid. */
export function restingOf(grid: WindowGrid) {
  if (!grid.resting) throw new Error('Resting timeline scale is missing');
  return grid.resting;
}
export const originOf = (grid: WindowGrid, level: number) =>
  level === RESTING_LEVEL ? restingOf(grid).origin : grid.domain[0];
export const stepOf = (grid: WindowGrid, level: number) => level === RESTING_LEVEL
  ? restingOf(grid).span / restingOf(grid).width : (grid.domain[1] - grid.domain[0]) / (WINDOW_STEPS * 2 ** level);
export const edgeOf = (grid: WindowGrid, level: number) =>
  (level === RESTING_LEVEL ? restingOf(grid).edge : grid.edge) ?? WINDOW_EDGE;

/** A span change of less than a thousandth of a device pixel uses the same resting scale. */
export function atRestingScale(grid: WindowGrid, [from, to]: Span) {
  return grid.resting?.width === grid.width && Math.abs((to - from) / grid.resting.span - 1) * grid.width <= 0.001;
}

/** The finest level whose steps are at least one device pixel wide in this view. */
export function levelFor(grid: WindowGrid, view: Span): number {
  const scaledDomain = (grid.domain[1] - grid.domain[0]) * (grid.width / WINDOW_STEPS);
  const viewSpan = view[1] - view[0];
  if (scaledDomain <= 0 || viewSpan <= 0) return 0;
  // Correct log2 rounding at powers of two against the same pixel-width comparison used for drawing.
  let level = Math.floor(Math.log2(scaledDomain / viewSpan));
  while (viewSpan * 2 ** level > scaledDomain) level--;
  while (viewSpan * 2 ** (level + 1) <= scaledDomain) level++;
  return level;
}

/** The shown and painted intervals, relative to the grid origin. */
export function windowTime(grid: WindowGrid, place: WindowPlace): { shown: [number, number]; made: [number, number] } {
  const step = stepOf(grid, place.level);
  const from = place.index * WINDOW_STEPS, to = from + WINDOW_STEPS, edge = edgeOf(grid, place.level);
  return {
    shown: [from * step, to * step],
    made: [(from - edge) * step, (to + edge) * step],
  };
}

/** The windows of a level that a view touches, in time order. */
export function windowsIn(grid: WindowGrid, level: number, view: Span): WindowPlace[] {
  const origin = originOf(grid, level);
  const from = Math.max(grid.domain[0], view[0]) - origin, to = Math.min(grid.domain[1], view[1]) - origin;
  if (to <= from) return [];
  const windowMs = WINDOW_STEPS * stepOf(grid, level), at = (index: number) => index * windowMs;
  let first = Math.floor(from / windowMs), last = Math.ceil(to / windowMs) - 1;
  if (at(first) > from) first--;
  if (at(first + 1) <= from) first++;
  if (at(last + 1) < to) last++;
  if (last >= first && at(last) >= to) last--;
  const found: WindowPlace[] = [];
  for (let index = first; index <= last; index++) found.push({ level, index });
  return found;
}

/** Windows of `level` in `view`, ordered from the middle of the clamped view outwards. */
function fromMiddle(grid: WindowGrid, level: number, view: Span): WindowPlace[] {
  const from = Math.max(grid.domain[0], view[0]), to = Math.min(grid.domain[1], view[1]);
  const mid = (from - originOf(grid, level)) + (to - from) / 2;
  const centre = (place: WindowPlace) => { const { shown } = windowTime(grid, place); return shown[0] + (shown[1] - shown[0]) / 2; };
  return windowsIn(grid, level, view).sort((a, b) => Math.abs(centre(a) - mid) - Math.abs(centre(b) - mid) || a.index - b.index);
}

/** The ordered list of windows a view wants, deduplicated and bounded by `Math.max(most, own.length)`. */
function wantedFor(grid: WindowGrid, view: Span, resting: boolean, most: number): { list: WindowPlace[]; allowed: number } {
  const own = levelFor(grid, view), ownWindows = fromMiddle(grid, own, view);
  const atRestScale = atRestingScale(grid, view), first = atRestScale ? fromMiddle(grid, RESTING_LEVEL, view) : ownWindows;
  const list = [...first], allowed = Math.max(0, most, first.length), seen = new Set(first.map(keyOf));
  const add = (places: readonly WindowPlace[]) => {
    for (const place of places) {
      if (list.length >= allowed) return;
      const key = keyOf(place);
      if (seen.has(key)) continue;
      seen.add(key);
      list.push(place);
    }
  };
  if (atRestScale) {
    const span = restingOf(grid).span;
    add(fromMiddle(grid, RESTING_LEVEL, [view[0] - span, view[1] + span]));
  }
  const whole = levelFor(grid, grid.domain);
  if (resting) add(windowsIn(grid, whole - 1, grid.domain));
  if (atRestScale) add(ownWindows);
  add(fromMiddle(grid, own + 1, view));
  add(fromMiddle(grid, own - 1, view));
  if (resting) for (let level = whole; level <= whole + 2 && list.length < allowed; level++) add(windowsIn(grid, level, grid.domain));
  return { list, allowed };
}

/**
 * Keeps up to `most` windows of one grid, or enough for the shown level. `T` is whatever the caller made; `whole` says whether a value has all that is
 * in sight now. It is asked again on every call, never remembered, as rows that scroll in make a finished window lack them.
 */
export function createWindows<T>(grid: WindowGrid, most: number, whole: (value: T) => boolean) {
  // Insertion order of `entries` tracks use: oldest first, newest last.
  const entries = new Map<string, { place: WindowPlace; value: T }>();
  let begun: string | null = null;
  let pinned = new Set<string>();
  let allowed = Math.max(0, most);

  const touch = (key: string, entry: { place: WindowPlace; value: T }) => {
    entries.delete(key);
    entries.set(key, entry);
  };

  function trim() {
    while (entries.size > allowed) {
      let victim: string | null = null;
      for (const candidate of entries.keys()) if (!pinned.has(candidate)) { victim = candidate; break; }
      if (victim === null) break;
      entries.delete(victim);
      if (victim === begun) begun = null;
    }
  }

  return {
    show(places: readonly WindowPlace[]) {
      pinned = new Set(places.map(keyOf));
      allowed = Math.max(most, places.length);
      for (const key of pinned) {
        const entry = entries.get(key);
        if (entry) touch(key, entry);
      }
      trim();
    },
    values: () => entries.values(),
    get(place: WindowPlace): T | null {
      return entries.get(keyOf(place))?.value ?? null;
    },
    /** The window to work on now and what there is of it already; null when nothing is missing. `resting` also prepares the whole-domain level and its neighbours. */
    next(view: Span, resting: boolean, showing?: readonly WindowPlace[]): { place: WindowPlace; value: T | null } | null {
      const { list, allowed: capacity } = wantedFor(grid, view, resting, most);
      pinned = new Set(showing?.map(keyOf));
      allowed = showing ? Math.max(most, showing.length) : capacity;
      const wanted = list.filter(place => {
        const key = keyOf(place);
        if (!pinned.has(key) && pinned.size >= allowed) return false;
        pinned.add(key);
        return true;
      });
      trim();
      const active = begun === null ? undefined : entries.get(begun);
      const pending = active && !whole(active.value) ? active : undefined;
      if (!pending) begun = null;
      // Finish begun work within its priority. A zoom skips the dormant resting scale.
      if (pending && (pending.place.level === RESTING_LEVEL ? pinned.has(keyOf(pending.place)) : wanted[0]?.level !== RESTING_LEVEL)) {
        return pending;
      }
      for (const place of wanted) {
        if (place.level !== RESTING_LEVEL && pending && pending.place.level !== RESTING_LEVEL) return pending;
        const entry = entries.get(keyOf(place));
        if (!entry) return { place, value: null };
        if (!whole(entry.value)) return { place: entry.place, value: entry.value };
      }
      return null;
    },
    /** Keeps a value, finished or not. */
    put(place: WindowPlace, value: T): void {
      const key = keyOf(place);
      touch(key, { place: { level: place.level, index: place.index }, value });
      if (!whole(value)) begun = key;
      else if (begun === key) begun = null;
      trim();
    },
    /** A new resting scale retires only the windows indexed in the previous one. */
    setResting(scale: RestingScale | undefined) {
      for (const [key, { place }] of entries) {
        if (place.level !== RESTING_LEVEL) continue;
        entries.delete(key);
        if (key === begun) begun = null;
      }
      grid.resting = scale;
    },
    /** Forgets the windows made from any of this time, also one that is begun. */
    dropTouching(time: Span): void {
      const from = Math.min(...time), to = Math.max(...time);
      for (const [key, { place }] of entries) {
        const { made } = windowTime(grid, place), origin = originOf(grid, place.level);
        if (made[0] > to - origin || made[1] < from - origin) continue;
        entries.delete(key);
        if (key === begun) begun = null;
      }
    },
    clear(): void {
      entries.clear();
      begun = null;
      pinned.clear();
      allowed = Math.max(0, most);
    },
    size(): number { return entries.size; },
  };
}
