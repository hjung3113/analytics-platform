import { formatNumber } from '@ap/contracts';
import { formatText, type Lang } from '@ap/kernel';
import { itemAt } from '../itemAt';
import { COMPONENTS_MESSAGES } from '../messages';

/** A row is drawn in bins when the median width of its visible positive-length intervals is below this many px. */
export const DENSE_MEDIAN_PX = 4;
/** Width of one dense bin on screen, in px. */
export const DENSE_BIN_PX = 8;
/** Minimum neutral track height (px) for a bin that holds only zero-length intervals. */
export const DENSE_ZERO_TRACK_PX = 2;
/** Neutral track colour token for dense bins (same CSS variable as `fill-border-subtle` in the legend sample). */
// eslint-disable-next-line shadcn/no-raw-colors -- CSS variable name for readColorToken(), not a Tailwind class
export const DENSE_TRACK_TOKEN = 'border-subtle' as const;

/**
 * Per-row interval data prepared once per model:
 * - `piece*`: disjoint, start-sorted positive-length pieces resolved by the chart's front rule (shares never exceed 100%).
 * - `int*`: original intervals (including zero-length), start-sorted with running max-end
 *   (prunes the backward scan: O(log n + visible) without long spanning intervals, O(n) worst case).
 */
export type DenseRowPieces = {
  pieceStart: Float64Array;
  pieceEnd: Float64Array;
  pieceState: Int32Array;
  pieceCount: number;
  intStart: Float64Array;
  intEnd: Float64Array;
  intMaxEnd: Float64Array;
  intCount: number;
};

export const EMPTY_DENSE_ROW_PIECES: DenseRowPieces = {
  pieceStart: new Float64Array(0),
  pieceEnd: new Float64Array(0),
  pieceState: new Int32Array(0),
  pieceCount: 0,
  intStart: new Float64Array(0),
  intEnd: new Float64Array(0),
  intMaxEnd: new Float64Array(0),
  intCount: 0,
};

/** Value equality for two prepared rows, so metadata-only item refreshes do not invalidate painted caches. */
export function sameDenseRowPieces(a: DenseRowPieces, b: DenseRowPieces): boolean {
  if (a === b) return true;
  if (a.intCount !== b.intCount || a.pieceCount !== b.pieceCount) return false;
  for (let i = 0; i < a.intCount; i++) {
    if (a.intStart[i] !== b.intStart[i] || a.intEnd[i] !== b.intEnd[i]) return false;
  }
  for (let i = 0; i < a.pieceCount; i++) {
    if (a.pieceStart[i] !== b.pieceStart[i] || a.pieceEnd[i] !== b.pieceEnd[i] || a.pieceState[i] !== b.pieceState[i]) {
      return false;
    }
  }
  return true;
}

/**
 * Prepares the flattened front-winner pieces and start-indexed intervals of one row, once per model.
 * `comparePriority(a, b) > 0` means interval `a` is drawn in front of interval `b` (default: later index wins).
 */
export function prepareDenseRowPieces(
  count: number,
  start: (i: number) => number,
  end: (i: number) => number,
  state: (i: number) => number,
  comparePriority: (a: number, b: number) => number = (a, b) => a - b,
): DenseRowPieces {
  if (count <= 0) return EMPTY_DENSE_ROW_PIECES;

  // Sort original intervals by start ascending (stable by index).
  const order = new Uint32Array(count);
  let sorted = true;
  let prevStart = -Infinity;
  for (let i = 0; i < count; i++) {
    order[i] = i;
    const s = start(i);
    if (s < prevStart) sorted = false;
    prevStart = s;
  }
  if (!sorted) order.sort((a, b) => start(a) - start(b) || a - b);

  const intStart = new Float64Array(count);
  const intEnd = new Float64Array(count);
  const intMaxEnd = new Float64Array(count);
  const posIndices = new Uint32Array(count);
  let posCount = 0;
  let maxEnd = -Infinity;
  let hasOverlap = false;
  let lastPosEnd = -Infinity;

  for (let k = 0; k < count; k++) {
    const i = itemAt(order, k);
    const a = start(i);
    const b = end(i);
    intStart[k] = a;
    intEnd[k] = b;
    if (b > maxEnd) maxEnd = b;
    intMaxEnd[k] = maxEnd;
    if (b > a) {
      if (a < lastPosEnd) hasOverlap = true;
      if (b > lastPosEnd) lastPosEnd = b;
      posIndices[posCount++] = i;
    }
  }

  if (posCount === 0) {
    return {
      pieceStart: EMPTY_DENSE_ROW_PIECES.pieceStart,
      pieceEnd: EMPTY_DENSE_ROW_PIECES.pieceEnd,
      pieceState: EMPTY_DENSE_ROW_PIECES.pieceState,
      pieceCount: 0,
      intStart,
      intEnd,
      intMaxEnd,
      intCount: count,
    };
  }

  // Fast path: non-overlapping positive-length intervals need no heap.
  if (!hasOverlap) {
    const pieceStart = new Float64Array(posCount);
    const pieceEnd = new Float64Array(posCount);
    const pieceState = new Int32Array(posCount);
    let pc = 0;
    for (let k = 0; k < posCount; k++) {
      const i = itemAt(posIndices, k);
      const a = start(i);
      const b = end(i);
      const st = state(i);
      if (pc > 0 && itemAt(pieceEnd, pc - 1) === a && itemAt(pieceState, pc - 1) === st) {
        pieceEnd[pc - 1] = b;
      } else {
        pieceStart[pc] = a;
        pieceEnd[pc] = b;
        pieceState[pc] = st;
        pc++;
      }
    }
    return {
      pieceStart: pc === posCount ? pieceStart : pieceStart.subarray(0, pc),
      pieceEnd: pc === posCount ? pieceEnd : pieceEnd.subarray(0, pc),
      pieceState: pc === posCount ? pieceState : pieceState.subarray(0, pc),
      pieceCount: pc,
      intStart,
      intEnd,
      intMaxEnd,
      intCount: count,
    };
  }

  // General path: sweep-line with max-heap ordered by `comparePriority`.
  let cap = Math.max(posCount * 2, 16);
  let pStart = new Float64Array(cap);
  let pEnd = new Float64Array(cap);
  let pState = new Int32Array(cap);
  let pc = 0;

  const grow = () => {
    cap *= 2;
    const ns = new Float64Array(cap); ns.set(pStart); pStart = ns;
    const ne = new Float64Array(cap); ne.set(pEnd); pEnd = ne;
    const nt = new Int32Array(cap); nt.set(pState); pState = nt;
  };
  const emit = (a: number, b: number, st: number) => {
    if (pc > 0 && itemAt(pEnd, pc - 1) === a && itemAt(pState, pc - 1) === st) {
      pEnd[pc - 1] = b;
      return;
    }
    if (pc === cap) grow();
    pStart[pc] = a;
    pEnd[pc] = b;
    pState[pc] = st;
    pc++;
  };

  const heap = new Uint32Array(posCount);
  let heapSize = 0;
  const push = (idx: number) => {
    let i = heapSize++;
    heap[i] = idx;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      const pIdx = itemAt(heap, parent);
      if (comparePriority(idx, pIdx) <= 0) break;
      heap[i] = pIdx;
      heap[parent] = idx;
      i = parent;
    }
  };
  const pop = () => {
    heapSize--;
    if (heapSize === 0) return;
    const last = itemAt(heap, heapSize);
    heap[0] = last;
    let i = 0;
    for (;;) {
      const left = (i << 1) + 1;
      const right = left + 1;
      let best = i;
      if (left < heapSize && comparePriority(itemAt(heap, left), itemAt(heap, best)) > 0) best = left;
      if (right < heapSize && comparePriority(itemAt(heap, right), itemAt(heap, best)) > 0) best = right;
      if (best === i) break;
      const tmp = itemAt(heap, i);
      heap[i] = itemAt(heap, best);
      heap[best] = tmp;
      i = best;
    }
  };

  let nextIdx = 0;
  let x = -Infinity;
  while (nextIdx < posCount || heapSize > 0) {
    if (heapSize === 0) {
      x = start(itemAt(posIndices, nextIdx));
      while (nextIdx < posCount && start(itemAt(posIndices, nextIdx)) <= x) {
        push(itemAt(posIndices, nextIdx++));
      }
    }
    while (heapSize > 0 && end(itemAt(heap, 0)) <= x) pop();
    if (heapSize === 0) continue;
    const top = itemAt(heap, 0);
    const topEnd = end(top);
    const nextEvent = nextIdx < posCount ? Math.min(topEnd, start(itemAt(posIndices, nextIdx))) : topEnd;
    if (nextEvent > x) {
      emit(x, nextEvent, state(top));
      x = nextEvent;
    }
    while (nextIdx < posCount && start(itemAt(posIndices, nextIdx)) <= x) {
      push(itemAt(posIndices, nextIdx++));
    }
  }

  return {
    pieceStart: pStart.subarray(0, pc),
    pieceEnd: pEnd.subarray(0, pc),
    pieceState: pState.subarray(0, pc),
    pieceCount: pc,
    intStart,
    intEnd,
    intMaxEnd,
    intCount: count,
  };
}

export type DenseRow = {
  /** Axis units per bin. */
  size: number;
  /** Fixed axis anchor (domain start), so panning keeps bins at fixed coordinates. */
  origin: number;
  /** Integer bin index of slot 0. */
  k0: number;
  /** Number of bins covering the current view. */
  bins: number;
  /** Number of states in `shares`. */
  stateCount: number;
  /** Count of intervals touching each bin (including zero-length intervals). */
  counts: Int32Array;
  /** Normalized share in [0, 1] for `(bin * stateCount + state)`. */
  shares: Float64Array;
  /** Known data range on the axis: the full domain, or the loaded view when range-loaded. */
  clip: [number, number];
  /** Set per bin when non-gap known length is 0, so uncovered share is 0 rather than 100%. */
  noKnown?: Uint8Array;
};

function mergeGaps(gaps: readonly { orderStart: number; orderEnd: number }[], c0: number, c1: number): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < gaps.length; i++) {
    const g = itemAt(gaps, i);
    if (!Number.isFinite(g.orderStart) || !Number.isFinite(g.orderEnd) || g.orderEnd <= g.orderStart) continue;
    const a = Math.max(g.orderStart, c0), b = Math.min(g.orderEnd, c1);
    if (b > a) out.push([a, b]);
  }
  if (out.length <= 1) return out;
  out.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [itemAt(out, 0)];
  for (let i = 1; i < out.length; i++) {
    const cur = itemAt(out, i), last = itemAt(merged, merged.length - 1);
    if (cur[0] <= last[1]) last[1] = Math.max(last[1], cur[1]);
    else merged.push(cur);
  }
  return merged;
}

function overlapWithGaps(gaps: readonly [number, number][], a: number, b: number): number {
  let total = 0;
  for (let i = 0; i < gaps.length; i++) {
    const g = itemAt(gaps, i);
    if (g[0] >= b) break;
    if (g[1] > a) total += Math.min(b, g[1]) - Math.max(a, g[0]);
  }
  return total;
}

/** First index in `sorted` with `sorted[i] > value`. */
function upperBound(sorted: Float64Array, length: number, value: number): number {
  let lo = 0;
  let hi = length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (itemAt(sorted, mid) <= value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** First index in `sorted` with `sorted[i] > value` (strictly greater). */
function firstEndingAfter(pieceEnd: Float64Array, length: number, value: number): number {
  let lo = 0;
  let hi = length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (itemAt(pieceEnd, mid) <= value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Computes dense bins for one row, or returns `null` when the row should be drawn one by one:
 * - view is already at the smallest possible span (`minSpan`) or narrower than one bin,
 * - the row has no positive-length visible intervals (empty or only zero-length intervals),
 * - the median width of visible positive-length intervals is >= 4 px.
 */
export function computeDenseRow(
  pieces: DenseRowPieces,
  stateCount: number,
  view: readonly [number, number],
  plotWidth: number,
  origin: number,
  clip: readonly [number, number],
  minSpan: number,
  domainEnd: number = clip[1],
  gaps?: readonly { orderStart: number; orderEnd: number }[],
): DenseRow | null {
  const span = view[1] - view[0];
  if (
    pieces.intCount === 0 ||
    !(span > 0) ||
    !(plotWidth > DENSE_BIN_PX) ||
    span <= minSpan * (1 + 1e-9)
  ) {
    return null;
  }

  const perPx = span / plotWidth;
  const threshold = DENSE_MEDIAN_PX * perPx;
  const { intStart, intEnd, intMaxEnd, intCount } = pieces;

  // Check exact median width of visible positive-length intervals in O(1) space
  // (O(log n + visible) without long spanning intervals; a long spanning interval can hold the prefix-max scan open to O(n)).
  const visLimit = upperBound(intStart, intCount, view[1]);
  const v0 = view[0];
  let positiveCount = 0;
  let narrow = 0;
  let maxNarrow = -Infinity;
  let minWide = Infinity;
  for (let i = visLimit - 1; i >= 0; i--) {
    if ((intMaxEnd[i] ?? -Infinity) < v0) break;
    const b = intEnd[i] ?? 0;
    if (b < v0) continue;
    const len = b - (intStart[i] ?? 0);
    if (len <= 0) continue; // Zero-length intervals are excluded from the median.
    positiveCount++;
    if (len < threshold) {
      narrow++;
      if (len > maxNarrow) maxNarrow = len;
    } else if (len < minWide) {
      minWide = len;
    }
  }
  if (positiveCount === 0) return null;
  if (narrow * 2 < positiveCount) return null;
  if (narrow * 2 === positiveCount && (maxNarrow + minWide) / 2 >= threshold) return null;

  const size = DENSE_BIN_PX * perPx;
  const invSize = 1 / size;
  const k0 = Math.floor((v0 - origin) * invSize + 1e-9);
  const k1 = Math.ceil((view[1] - origin) * invSize - 1e-9);
  const bins = Math.max(1, k1 - k0);
  const counts = new Int32Array(bins);
  const shares = new Float64Array(bins * stateCount);
  const c0 = clip[0];
  const c1 = clip[1];
  const mergedGaps = gaps?.length && c1 > c0 ? mergeGaps(gaps, c0, c1) : [];
  const covIn = mergedGaps.length ? new Float64Array(bins) : null;

  const binWindowStart = Math.max(c0, origin + k0 * size);
  const binWindowEnd = Math.min(c1, origin + (k0 + bins) * size);
  if (c1 > c0 && binWindowEnd >= binWindowStart) {
    // 1. Count original intervals touching each bin (including zero-length intervals).
    const countLimit = upperBound(intStart, intCount, binWindowEnd);
    const eps = size * 1e-9;
    for (let i = countLimit - 1; i >= 0; i--) {
      if ((intMaxEnd[i] ?? -Infinity) < binWindowStart) break;
      const rawB = intEnd[i] ?? 0;
      if (rawB < binWindowStart) continue;
      const rawA = intStart[i] ?? 0;
      if (rawB > rawA) {
        const a = rawA > c0 ? rawA : c0;
        const b = rawB < c1 ? rawB : c1;
        if (b <= a) continue;
        const rawFrom = Math.floor((a - origin) * invSize) - k0;
        const rawTo = Math.floor((b - origin) * invSize) - k0;
        const from = rawFrom > 0 ? rawFrom : 0;
        const to = rawTo < bins - 1 ? rawTo : bins - 1;
        for (let k = from; k <= to; k++) {
          const lo = origin + (k0 + k) * size;
          if (Math.min(b, lo + size) - Math.max(a, lo) > 0) {
            counts[k] = (counts[k] ?? 0) + 1;
          }
        }
      } else {
        if (rawA < c0 || rawA > c1) continue;
        let absK = Math.floor((rawA - origin) * invSize);
        if (rawA >= domainEnd - eps && Math.abs((rawA - origin) - absK * size) <= eps && absK > 0) {
          absK -= 1;
        }
        const k = absK - k0;
        if (k >= 0 && k < bins) {
          const lo = origin + (k0 + k) * size;
          if (Math.min(lo + size, c1) - Math.max(lo, c0) > 0) {
            counts[k] = (counts[k] ?? 0) + 1;
          }
        }
      }
    }

    // 2. Accumulate non-overlapping front-winner shares from pre-flattened pieces.
    if (stateCount > 0 && pieces.pieceCount > 0) {
      const { pieceStart, pieceEnd, pieceState, pieceCount } = pieces;
      const pFirst = firstEndingAfter(pieceEnd, pieceCount, binWindowStart);
      for (let p = pFirst; p < pieceCount; p++) {
        const rawA = pieceStart[p] ?? 0;
        if (rawA >= binWindowEnd) break;
        const rawB = pieceEnd[p] ?? 0;
        const a = rawA > c0 ? rawA : c0;
        const b = rawB < c1 ? rawB : c1;
        if (b <= a) continue;
        const st = pieceState[p] ?? -1;
        if (st < 0 || st >= stateCount) continue;
        const rawFrom = Math.floor((a - origin) * invSize) - k0;
        const rawTo = Math.floor((b - origin) * invSize) - k0;
        const from = rawFrom > 0 ? rawFrom : 0;
        const to = rawTo < bins - 1 ? rawTo : bins - 1;
        for (let k = from; k <= to; k++) {
          const lo = origin + (k0 + k) * size;
          const p0 = Math.max(a, lo);
          const p1 = Math.min(b, lo + size);
          const covered = p1 - p0;
          if (covered > 0) {
            const slot = k * stateCount + st;
            shares[slot] = (shares[slot] ?? 0) + covered;
            if (covIn) covIn[k] = (covIn[k] ?? 0) + overlapWithGaps(mergedGaps, p0, p1);
          }
        }
      }
    }
  }

  // Normalize each bin by its effective known length inside `clip` minus uncovered declared gaps.
  let noKnown: Uint8Array | undefined;
  for (let k = 0; k < bins; k++) {
    const lo = origin + (k0 + k) * size;
    const b0 = Math.max(lo, c0);
    const b1 = Math.min(lo + size, c1);
    const rawLen = b1 - b0;
    const uncovIn = covIn && rawLen > 0 ? Math.max(0, overlapWithGaps(mergedGaps, b0, b1) - (covIn[k] ?? 0)) : 0;
    const knownLen = rawLen - uncovIn;
    const base = k * stateCount;
    if (knownLen > 0) {
      const invLen = 1 / knownLen;
      for (let s = 0; s < stateCount; s++) {
        shares[base + s] = (shares[base + s] ?? 0) * invLen;
      }
    } else {
      for (let s = 0; s < stateCount; s++) shares[base + s] = 0;
      if ((counts[k] ?? 0) > 0) {
        noKnown ??= new Uint8Array(bins);
        noKnown[k] = 1;
      }
    }
  }

  return { size, origin, k0, bins, stateCount, counts, shares, clip: [clip[0], clip[1]], ...(noKnown ? { noKnown } : {}) };
}

export type DenseBinWinner = {
  bestState: number;
  bestShare: number;
  coveredShare: number;
};

/** Winning state (longest share; ties go to the smaller state index) and total covered share for bin `k`. */
export function denseBinWinner(row: DenseRow, k: number): DenseBinWinner {
  const base = k * row.stateCount;
  let bestState = -1;
  let bestShare = 0;
  let coveredShare = 0;
  for (let s = 0; s < row.stateCount; s++) {
    const share = itemAt(row.shares, base + s);
    coveredShare += share;
    if (share > bestShare + 1e-12) {
      bestShare = share;
      bestState = s;
    }
  }
  return { bestState, bestShare: Math.min(1, bestShare), coveredShare: Math.min(1, coveredShare) };
}

export type DenseBinHit = {
  binIndex: number;
  range: [number, number];
  count: number;
  coveredShare: number;
  uncoveredShare: number;
};

/** Formats undeclared colour-state names collected from a bin: 0 -> neutral wording, 1 -> A, 2 -> A, B, 3+ -> A, B 외 n. */
export function formatUndeclaredStateNames(names: readonly string[], lang: Lang): string {
  if (names.length === 0) return formatText(COMPONENTS_MESSAGES.denseBinUnnamedState, lang);
  if (names.length === 1) return itemAt(names, 0);
  if (names.length === 2) return `${itemAt(names, 0)}, ${itemAt(names, 1)}`;
  return formatText(COMPONENTS_MESSAGES.denseBinStateMore, lang, {
    first: itemAt(names, 0),
    second: itemAt(names, 1),
    rest: names.length - 2,
  });
}

function formatSharePercent(share: number, lang: Lang): string {
  if (share < 0.01) return formatText(COMPONENTS_MESSAGES.denseBinUnderOnePercent, lang);
  return `${Math.round(share * 100)}%`;
}

/** Formats the multi-line hover tooltip for a dense bin in ko/en. */
export function formatDenseBinTooltip(
  row: DenseRow,
  hit: DenseBinHit,
  options: {
    laneName: string;
    formatAxis: (value: number) => string;
    stateLabel: (stateIndex: number) => string;
    lang: Lang;
  },
): string {
  const { laneName, formatAxis, stateLabel, lang } = options;
  const header = `${laneName} · ${formatAxis(hit.range[0])}–${formatAxis(hit.range[1])}`;
  const countLine =
    hit.count === 1
      ? formatText(COMPONENTS_MESSAGES.denseBinCountOne, lang)
      : formatText(COMPONENTS_MESSAGES.denseBinCount, lang, { count: formatNumber(hit.count, lang) });
  const parts: string[] = [];
  const base = hit.binIndex * row.stateCount;
  for (let s = 0; s < row.stateCount; s++) {
    const share = itemAt(row.shares, base + s);
    if (share > 0) parts.push(`${stateLabel(s)} ${formatSharePercent(share, lang)}`);
  }
  if (hit.uncoveredShare > 1e-6) {
    parts.push(`${formatText(COMPONENTS_MESSAGES.denseBinNoInterval, lang)} ${formatSharePercent(hit.uncoveredShare, lang)}`);
  }
  const hint = formatText(COMPONENTS_MESSAGES.denseBinZoomHint, lang);
  return parts.length > 0 ? `${header}\n${countLine}\n${parts.join(' · ')}\n${hint}` : `${header}\n${countLine}\n${hint}`;
}

export type DenseRowLayout = {
  y: number;
  height: number;
  left: number;
  right: number;
  top?: number;
  bottom?: number;
  x: (value: number) => number;
};

export type PaintedDenseBin = DenseBinHit & {
  bestState: number;
  /** Painted left edge on canvas (snapped & clipped to plot). */
  x: number;
  /** Painted width on canvas (> 0; excludes the 1 px seam when another painted bin follows). */
  width: number;
  /** Right hit edge on canvas (includes the 1 px seam at the right of this column). */
  hitRight: number;
  trackTop: number;
  trackHeight: number;
  barTop: number;
  barHeight: number;
};

export type PaintedDenseRow = {
  row: DenseRow;
  bandTop: number;
  bandBottom: number;
  bins: PaintedDenseBin[];
};

/**
 * Turns a computed dense row into its painted bins (snapped & clipped screen edges, track and bar heights).
 * Both painting and hit testing read this single result so visible columns and pointer targets never diverge.
 */
export function layoutDenseRow(row: DenseRow, layout: DenseRowLayout): PaintedDenseRow {
  const edge = (k: number) =>
    Math.max(layout.left, Math.min(layout.right, Math.round(layout.x(row.origin + (row.k0 + k) * row.size))));
  const snap = (v: number) => Math.round(v * 2) / 2;
  const bottom = layout.y + layout.height;
  const snappedBottom = snap(bottom);
  const viewTop = layout.top ?? -Infinity;
  const viewBottom = layout.bottom ?? Infinity;
  const minTrackHeight = Math.min(DENSE_ZERO_TRACK_PX, layout.height);
  const minTrackTop = snap(bottom - minTrackHeight);
  const bins: PaintedDenseBin[] = [];

  for (let k = 0; k < row.bins; k++) {
    const count = itemAt(row.counts, k);
    if (count <= 0) continue;
    const x0 = edge(k);
    const x1 = edge(k + 1);
    if (x1 <= x0) continue;
    const hasNext = k + 1 < row.bins && itemAt(row.counts, k + 1) > 0 && edge(k + 2) > x1;
    const width = x1 - x0 - (hasNext ? 1 : 0);
    if (width <= 0) continue;

    const lo = row.origin + (row.k0 + k) * row.size;
    const range: [number, number] = [Math.max(lo, row.clip[0]), Math.min(lo + row.size, row.clip[1])];
    const { bestState, bestShare, coveredShare } = denseBinWinner(row, k);
    const rawTrackTop = coveredShare > 0 ? snap(bottom - coveredShare * layout.height) : snappedBottom;
    const trackTop = Math.min(rawTrackTop, minTrackTop);
    const trackHeight = snappedBottom - trackTop;
    if (snappedBottom <= viewTop || trackTop >= viewBottom) continue;
    const barTop = bestState >= 0 && bestShare > 0 ? snap(bottom - bestShare * layout.height) : snappedBottom;
    const barHeight = snappedBottom - barTop;

    bins.push({
      binIndex: k,
      range,
      count,
      coveredShare,
      uncoveredShare: row.noKnown?.[k] ? 0 : Math.max(0, 1 - coveredShare),
      bestState,
      x: x0,
      width,
      hitRight: x1,
      trackTop,
      trackHeight,
      barTop,
      barHeight,
    });
  }

  return { row, bandTop: Math.max(layout.y, viewTop), bandBottom: Math.min(bottom, viewBottom), bins };
}

/** Hit-tests a painted dense row anywhere in its row band (including the 1 px seam at a column's right). */
export function hitPaintedDenseRow(painted: PaintedDenseRow, px: number, py: number): PaintedDenseBin | null {
  if (py < painted.bandTop || py > painted.bandBottom) return null;
  const { bins } = painted;
  let lo = 0;
  let hi = bins.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const bin = itemAt(bins, mid);
    if (px < bin.x) hi = mid - 1;
    else if (px >= bin.hitRight) lo = mid + 1;
    else return bin;
  }
  return null;
}

/** Paints a pre-laid-out dense row onto a 2D canvas (variant B). */
export function paintDenseBins(
  ctx: CanvasRenderingContext2D,
  painted: PaintedDenseRow,
  colors: readonly string[],
  neutral: string,
): void {
  for (let i = 0; i < painted.bins.length; i++) {
    const bin = itemAt(painted.bins, i);
    ctx.fillStyle = neutral;
    ctx.fillRect(bin.x, bin.trackTop, bin.width, bin.trackHeight);
    if (bin.bestState >= 0 && bin.barHeight > 0) {
      ctx.fillStyle = colors[bin.bestState] ?? neutral;
      ctx.fillRect(bin.x, bin.barTop, bin.width, bin.barHeight);
    }
  }
}
