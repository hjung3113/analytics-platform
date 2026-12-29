/** Value evaluation, median, min/max, Lot grouping, sorting, and selection retention (#4922). */
import {
  barIdAtPlace,
  compareCodeUnits,
  placeKey,
  typeVisitKey,
  unionDurationMs,
  type ComparePlace,
  type CompareRow,
} from './rows';

export type CompareValueMode = 'same-place' | 'all-occurrences';

export type CompareCellValue =
  | { readonly kind: 'value'; readonly ms: number; readonly count: number; readonly barIds: readonly string[] }
  | { readonly kind: 'none' }
  | { readonly kind: 'unknown' };

export type CompareLotMedian = {
  readonly lotId: string | null;
  readonly rowCount: number;
  readonly valueCount: number;
  readonly medianMs: number | null;
};

export type CompareSummary = {
  readonly place: ComparePlace;
  readonly mode: CompareValueMode;
  readonly values: ReadonlyMap<string, CompareCellValue>;
  readonly valueCount: number;
  readonly medianMs: number | null;
  readonly lotMedians: readonly CompareLotMedian[];
  readonly minMs: number | null;
  readonly maxMs: number | null;
  readonly minVisitIds: readonly string[];
  readonly maxVisitIds: readonly string[];
};

export type CompareSortBy = 'entry' | 'route' | 'total' | 'value';

export type CompareSelection = {
  readonly place: ComparePlace;
  readonly visitId: string | null;
  readonly barId: string | null;
};

/** Evaluates one row for the chosen place in `same-place` or `all-occurrences` mode (Rules 4 & 5). */
export function compareValueOfRow(row: CompareRow, place: ComparePlace, mode: CompareValueMode): CompareCellValue {
  if (mode === 'same-place') {
    const bar = row.barByPlace.get(placeKey(place));
    if (bar !== undefined) {
      return { kind: 'value', ms: bar.durationMs, count: 1, barIds: [bar.id] };
    }
    const stay = row.stayByTypeVisit.get(typeVisitKey(place.moduleType, place.visit));
    if (stay !== undefined) {
      return stay.hasNotKnown ? { kind: 'unknown' } : { kind: 'none' };
    }
    return row.hasRouteBreak ? { kind: 'unknown' } : { kind: 'none' };
  }

  // `all-occurrences`: union of every bar of that Motion in the wafer; unknown if anything not-known could hide one.
  if (row.hasRouteBreak || row.hasAnyNotKnown) {
    return { kind: 'unknown' };
  }
  const matched = row.bars.filter(b => b.motion === place.motion);
  if (matched.length === 0) return { kind: 'none' };
  return {
    kind: 'value',
    ms: unionDurationMs(matched),
    count: matched.length,
    barIds: matched.map(b => b.id),
  };
}

function medianOf(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const hi = sorted[mid];
  if (hi === undefined) return null;
  if (sorted.length % 2 === 1) return hi;
  const lo = sorted[mid - 1];
  return lo === undefined ? hi : (lo + hi) / 2;
}

/** Computes per-row values, overall and per-Lot medians, and global min/max across all shown rows (Rule 6). */
export function summarizeCompare(rows: readonly CompareRow[], place: ComparePlace, mode: CompareValueMode): CompareSummary {
  const values = new Map<string, CompareCellValue>();
  const allNumbers: number[] = [];
  const lotOrder: (string | null)[] = [];
  const lotRowCount = new Map<string | null, number>();
  const lotNumbers = new Map<string | null, number[]>();

  let minVal = Infinity;
  let maxVal = -Infinity;

  for (const row of rows) {
    let nums = lotNumbers.get(row.lotId);
    if (!nums) {
      lotOrder.push(row.lotId);
      lotRowCount.set(row.lotId, 0);
      nums = [];
      lotNumbers.set(row.lotId, nums);
    }
    lotRowCount.set(row.lotId, (lotRowCount.get(row.lotId) ?? 0) + 1);

    const cell = compareValueOfRow(row, place, mode);
    values.set(row.visitId, cell);
    if (cell.kind === 'value') {
      allNumbers.push(cell.ms);
      nums.push(cell.ms);
      if (cell.ms < minVal) minVal = cell.ms;
      if (cell.ms > maxVal) maxVal = cell.ms;
    }
  }

  const lotMedians: CompareLotMedian[] = lotOrder.map(lotId => {
    const nums = lotNumbers.get(lotId) ?? [];
    return {
      lotId,
      rowCount: lotRowCount.get(lotId) ?? 0,
      valueCount: nums.length,
      medianMs: medianOf(nums),
    };
  });

  const markMinMax = allNumbers.length >= 2 && minVal < maxVal;
  const minVisitIds: string[] = [];
  const maxVisitIds: string[] = [];
  if (markMinMax) {
    for (const row of rows) {
      const cell = values.get(row.visitId);
      if (cell?.kind !== 'value') continue;
      if (cell.ms === minVal) minVisitIds.push(row.visitId);
      if (cell.ms === maxVal) maxVisitIds.push(row.visitId);
    }
  }

  return {
    place,
    mode,
    values,
    valueCount: allNumbers.length,
    medianMs: medianOf(allNumbers),
    lotMedians,
    minMs: markMinMax ? minVal : null,
    maxMs: markMinMax ? maxVal : null,
    minVisitIds,
    maxVisitIds,
  };
}

function entrySortKey(row: CompareRow): number | null {
  return row.enteredState === 'known' && row.enteredAt !== null ? row.enteredAt : row.originMs;
}

function compareNullableAsc(a: number | null, b: number | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a - b;
}

function compareTie(a: CompareRow, b: CompareRow): number {
  return compareNullableAsc(entrySortKey(a), entrySortKey(b)) || compareCodeUnits(a.visitId, b.visitId);
}

function compareRoutes(a: CompareRow, b: CompareRow): number {
  const len = Math.min(a.routeSignature.length, b.routeSignature.length);
  for (let i = 0; i < len; i++) {
    const ra = a.routeSignature[i] ?? '';
    const rb = b.routeSignature[i] ?? '';
    const cmp = compareCodeUnits(ra, rb);
    if (cmp !== 0) return cmp;
  }
  if (a.routeSignature.length !== b.routeSignature.length) {
    return a.routeSignature.length - b.routeSignature.length;
  }
  if (a.hasRouteBreak !== b.hasRouteBreak) {
    return a.hasRouteBreak ? 1 : -1;
  }
  return 0;
}

/** Orders rows by entry, route, total elapsed time (longest first), or chosen value (longest first, missing last) with ties by entry then id (Rule 8). */
export function sortCompareRows(rows: readonly CompareRow[], by: CompareSortBy, summary?: CompareSummary | null): CompareRow[] {
  const out = [...rows];
  out.sort((a, b) => {
    if (by === 'entry') return compareTie(a, b);
    if (by === 'route') return compareRoutes(a, b) || compareTie(a, b);
    if (by === 'total') return b.elapsedMs - a.elapsedMs || compareTie(a, b);
    // by === 'value'
    const va = summary?.values.get(a.visitId);
    const vb = summary?.values.get(b.visitId);
    const hasA = va?.kind === 'value';
    const hasB = vb?.kind === 'value';
    if (hasA !== hasB) return hasA ? -1 : 1;
    if (hasA && hasB) {
      const diff = vb.ms - va.ms;
      if (diff !== 0) return diff;
    }
    return compareTie(a, b);
  });
  return out;
}

/** Chooses a bar in `rows` and records its place and owner (Rules 9 & 10). */
export function chooseBar(rows: readonly CompareRow[], visitId: string, barId: string): CompareSelection | null {
  const row = rows.find(r => r.visitId === visitId);
  if (!row) return null;
  const bar = row.bars.find(b => b.id === barId);
  if (!bar || bar.place === null) return null;
  return { place: bar.place, visitId: row.visitId, barId: bar.id };
}

/**
 * Removes wafers and/or a Lot while preserving the chosen place (Rule 9).
 * If the chosen bar was removed, moves to the next remaining row (in order, wrapping) that has the same place;
 * if none has it, keeps `place` with `visitId: null` and `barId: null`.
 */
export function removeFromCompare(
  rows: readonly CompareRow[],
  selection: CompareSelection | null,
  remove: { readonly visitIds?: ReadonlySet<string> | readonly string[]; readonly lotId?: string | null },
): { readonly rows: CompareRow[]; readonly selection: CompareSelection | null } {
  const removedIds =
    remove.visitIds instanceof Set ? remove.visitIds : new Set(remove.visitIds ?? []);
  const hasLotFilter = Object.hasOwn(remove, 'lotId');
  const isRemoved = (row: CompareRow): boolean =>
    removedIds.has(row.visitId) || (hasLotFilter && row.lotId === remove.lotId);

  const remaining = rows.filter(r => !isRemoved(r));
  if (selection === null) return { rows: remaining, selection: null };

  if (selection.visitId !== null) {
    const stillHere = remaining.find(r => r.visitId === selection.visitId);
    if (stillHere !== undefined) {
      const barId = barIdAtPlace(stillHere, selection.place);
      if (barId !== null) {
        return { rows: remaining, selection: { place: selection.place, visitId: stillHere.visitId, barId } };
      }
    }
  }

  // Find the next remaining row after the old owner's index (wrapping around) that has `selection.place`.
  const oldIdx = selection.visitId !== null ? rows.findIndex(r => r.visitId === selection.visitId) : -1;
  const startIdx = oldIdx >= 0 ? oldIdx + 1 : 0;
  for (let offset = 0; offset < rows.length; offset++) {
    const candidate = rows[(startIdx + offset) % rows.length];
    if (!candidate || isRemoved(candidate)) continue;
    const barId = barIdAtPlace(candidate, selection.place);
    if (barId !== null) {
      return {
        rows: remaining,
        selection: { place: selection.place, visitId: candidate.visitId, barId },
      };
    }
  }

  return {
    rows: remaining,
    selection: { place: selection.place, visitId: null, barId: null },
  };
}
