/** Pure wafer row construction for MCC wafer / Lot comparison (#4922). */

export type CompareTimeState = 'known' | 'outside' | 'unknown';

export type CompareBarInput = {
  readonly id: string;
  readonly start: number;
  readonly end: number;
  readonly moduleId: string;
  readonly motion: string;
  readonly fromId: string | null;
  readonly toId: string | null;
};

export type CompareNotKnownInterval = {
  readonly from: number;
  readonly to: number;
  /** `null` covers the whole equipment. */
  readonly moduleId: string | null;
};

export type CompareWaferInput = {
  readonly visitId: string;
  readonly lotId: string | null;
  readonly enteredAt: number | null;
  readonly enteredState: CompareTimeState;
  readonly leftAt: number | null;
  readonly leftState: CompareTimeState;
  readonly bars: readonly CompareBarInput[];
  readonly notKnown: readonly CompareNotKnownInterval[];
  readonly moduleTypeOf: Readonly<Record<string, string>>;
};

export type ComparePlace = {
  readonly moduleType: string;
  /** 1-based visit number of `moduleType` along the wafer's route. */
  readonly visit: number;
  readonly motion: string;
  /** 1-based occurrence of `motion` inside that visit. */
  readonly occurrence: number;
};

export type CompareBar = {
  readonly id: string;
  readonly start: number;
  readonly end: number;
  readonly elapsedStartMs: number;
  readonly elapsedEndMs: number;
  readonly durationMs: number;
  readonly subLane: number;
  readonly moduleId: string;
  readonly moduleType: string;
  readonly motion: string;
  readonly fromId: string | null;
  readonly toId: string | null;
  /** `null` when the bar comes after a route break so no visit number is guessed. */
  readonly place: ComparePlace | null;
};

export type CompareStay = {
  readonly moduleId: string;
  readonly moduleType: string;
  readonly visit: number;
  readonly isTransfer: boolean;
  readonly from: number | null;
  readonly to: number | null;
  readonly hasNotKnown: boolean;
};

export type CompareRow = {
  readonly visitId: string;
  readonly lotId: string | null;
  readonly enteredAt: number | null;
  readonly enteredState: CompareTimeState;
  readonly leftAt: number | null;
  readonly leftState: CompareTimeState;
  /** Origin (t = 0) of elapsed times: the first Motion's `start`, or `null` when the wafer has no bars. */
  readonly originMs: number | null;
  /** Span from first start to last end (`0` when the wafer has no bars). */
  readonly elapsedMs: number;
  /** Union length of all Motion intervals (overlapping Motions never add up). */
  readonly busyMs: number;
  readonly subLaneCount: number;
  readonly hasRouteBreak: boolean;
  readonly hasAnyNotKnown: boolean;
  /** Sequence of Module types along the confirmed route (before any break). */
  readonly routeSignature: readonly string[];
  readonly stays: readonly CompareStay[];
  readonly bars: readonly CompareBar[];
  readonly barByPlace: ReadonlyMap<string, CompareBar>;
  readonly stayByTypeVisit: ReadonlyMap<string, CompareStay>;
};

export function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function placeKey(place: ComparePlace): string {
  return `${place.moduleType}\u0000${place.visit}\u0000${place.motion}\u0000${place.occurrence}`;
}

export function placesEqual(a: ComparePlace, b: ComparePlace): boolean {
  return (
    a.moduleType === b.moduleType &&
    a.visit === b.visit &&
    a.motion === b.motion &&
    a.occurrence === b.occurrence
  );
}

export function typeVisitKey(moduleType: string, visit: number): string {
  return `${moduleType}\u0000${visit}`;
}

/** Union length of `[start, end]` intervals in ms; overlaps are counted once. */
export function unionDurationMs(intervals: readonly { readonly start: number; readonly end: number }[]): number {
  const valid: { start: number; end: number }[] = [];
  for (const iv of intervals) {
    if (iv.end > iv.start) valid.push({ start: iv.start, end: iv.end });
  }
  const first = valid[0];
  if (!first) return 0;
  valid.sort((a, b) => a.start - b.start || a.end - b.end);
  const head = valid[0] ?? first;
  let total = 0;
  let curStart = head.start;
  let curEnd = head.end;
  for (let i = 1; i < valid.length; i++) {
    const next = valid[i];
    if (!next) continue;
    if (next.start <= curEnd) {
      if (next.end > curEnd) curEnd = next.end;
    } else {
      total += curEnd - curStart;
      curStart = next.start;
      curEnd = next.end;
    }
  }
  return total + (curEnd - curStart);
}

type Span = { readonly from: number; readonly to: number };

function mergeSpans(spans: readonly Span[]): Span[] {
  if (spans.length === 0) return [];
  const sorted = [...spans].sort((a, b) => a.from - b.from || a.to - b.to);
  const first = sorted[0];
  if (!first) return [];
  const merged: Span[] = [];
  let curFrom = first.from;
  let curTo = first.to;
  for (let i = 1; i < sorted.length; i++) {
    const s = sorted[i];
    if (!s) continue;
    if (s.from <= curTo) {
      if (s.to > curTo) curTo = s.to;
    } else {
      merged.push({ from: curFrom, to: curTo });
      curFrom = s.from;
      curTo = s.to;
    }
  }
  merged.push({ from: curFrom, to: curTo });
  return merged;
}

function spansOverlap(spans: readonly Span[] | undefined, from: number, to: number): boolean {
  if (!spans || spans.length === 0 || to <= from) return false;
  for (const s of spans) {
    if (s.from < to && s.to > from) return true;
    if (s.from >= to) break;
  }
  return false;
}

function spansOverlapOpen(spans: readonly Span[] | undefined, from: number, to: number): boolean {
  if (!spans || spans.length === 0) return false;
  for (const s of spans) {
    if (s.from < to && s.to > from) return true;
    if (s.from >= to) break;
  }
  return false;
}

function assignSubLanes(bars: readonly CompareBarInput[]): { readonly lanes: number[]; readonly count: number } {
  if (bars.length === 0) return { lanes: [], count: 0 };
  const laneEnds: number[] = [];
  const laneStarts: number[] = [];
  const lanes = new Array<number>(bars.length);
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    if (!b) continue;
    let placed = -1;
    for (let l = 0; l < laneEnds.length; l++) {
      const prevEnd = laneEnds[l] ?? -Infinity;
      const prevStart = laneStarts[l] ?? -Infinity;
      if (prevEnd < b.start || (prevEnd === b.start && (b.end > b.start || prevStart < b.start))) {
        placed = l;
        break;
      }
    }
    if (placed === -1) {
      placed = laneEnds.length;
      laneEnds.push(b.end);
      laneStarts.push(b.start);
    } else {
      laneEnds[placed] = b.end;
      laneStarts[placed] = b.start;
    }
    lanes[i] = placed;
  }
  return { lanes, count: laneEnds.length };
}

type TransferBar = CompareBarInput & { readonly fromId: string; readonly toId: string };

type DraftStay = {
  readonly moduleId: string;
  readonly arriving: TransferBar | null;
  readonly leaving: TransferBar | null;
  readonly capEnd: number | null;
  readonly bars: CompareBarInput[];
};

function isTransferBar(bar: CompareBarInput): bar is TransferBar {
  return bar.fromId !== null && bar.toId !== null;
}

/**
 * Builds one wafer's comparison row from its bars, not-known intervals, entry/exit state, and Module types.
 * Origin (t = 0) is the first Motion's `start` for every row so elapsed times never depend on whether `enteredAt` is known.
 */
export function buildCompareRow(input: CompareWaferInput): CompareRow {
  // Deduplicate carried bars by id and normalize to (start, id) order so chunk order changes nothing.
  const deduped: CompareBarInput[] = [];
  const seenIds = new Set<string>();
  for (const b of input.bars) {
    if (seenIds.has(b.id)) continue;
    seenIds.add(b.id);
    deduped.push(b);
  }
  deduped.sort((a, b) => a.start - b.start || compareCodeUnits(a.id, b.id));

  // Normalize not-known intervals per moduleId (null = whole equipment).
  const wholeEqRaw: Span[] = [];
  const byModuleRaw = new Map<string, Span[]>();
  for (const nk of input.notKnown) {
    if (nk.to <= nk.from) continue;
    if (nk.moduleId === null) {
      wholeEqRaw.push({ from: nk.from, to: nk.to });
    } else {
      const list = byModuleRaw.get(nk.moduleId);
      if (list) list.push({ from: nk.from, to: nk.to });
      else byModuleRaw.set(nk.moduleId, [{ from: nk.from, to: nk.to }]);
    }
  }
  const wholeEqSpans = mergeSpans(wholeEqRaw);
  const moduleSpans = new Map<string, Span[]>();
  for (const [mod, list] of byModuleRaw) moduleSpans.set(mod, mergeSpans(list));

  const typeOf = (moduleId: string): string => input.moduleTypeOf[moduleId] ?? moduleId;

  const firstBar = deduped[0];
  if (!firstBar) {
    const hasAnyNotKnown = wholeEqSpans.length > 0;
    return {
      visitId: input.visitId,
      lotId: input.lotId,
      enteredAt: input.enteredAt,
      enteredState: input.enteredState,
      leftAt: input.leftAt,
      leftState: input.leftState,
      originMs: null,
      elapsedMs: 0,
      busyMs: 0,
      subLaneCount: 0,
      hasRouteBreak: false,
      hasAnyNotKnown,
      routeSignature: [],
      stays: [],
      bars: [],
      barByPlace: new Map(),
      stayByTypeVisit: new Map(),
    };
  }

  const originMs = firstBar.start;
  let lastEnd = firstBar.end;
  for (let i = 1; i < deduped.length; i++) {
    const item = deduped[i];
    if (item && item.end > lastEnd) lastEnd = item.end;
  }
  const elapsedMs = Math.max(0, lastEnd - originMs);
  const busyMs = unionDurationMs(deduped);
  const subLaneAssignment = assignSubLanes(deduped);

  const transfers: TransferBar[] = [];
  const chamberBars: CompareBarInput[] = [];
  for (const b of deduped) {
    if (isTransferBar(b)) transfers.push(b);
    else chamberBars.push(b);
  }

  let hasRouteBreak = false;
  const draftStays: DraftStay[] = [];
  let validTransferCount = 0;

  const firstTransfer = transfers[0];
  if (!firstTransfer) {
    const firstChamber = chamberBars[0];
    if (firstChamber) {
      const firstMod = firstChamber.moduleId;
      const stay: DraftStay = { moduleId: firstMod, arriving: null, leaving: null, capEnd: null, bars: [] };
      draftStays.push(stay);
      for (const b of chamberBars) {
        if (b.moduleId === firstMod) {
          stay.bars.push(b);
        } else {
          hasRouteBreak = true;
          break;
        }
      }
    }
  } else {
    let transferBreakTime = Infinity;
    draftStays.push({
      moduleId: firstTransfer.fromId,
      arriving: null,
      leaving: firstTransfer,
      capEnd: null,
      bars: [],
    });
    for (let i = 0; i < transfers.length; i++) {
      const curr = transfers[i];
      if (!curr) continue;
      validTransferCount = i + 1;
      const next = transfers[i + 1];
      if (!next) {
        draftStays.push({
          moduleId: curr.toId,
          arriving: curr,
          leaving: null,
          capEnd: null,
          bars: [],
        });
      } else if (curr.toId === next.fromId && next.start >= curr.end) {
        draftStays.push({
          moduleId: curr.toId,
          arriving: curr,
          leaving: next,
          capEnd: null,
          bars: [],
        });
      } else {
        hasRouteBreak = true;
        transferBreakTime = next.start;
        draftStays.push({
          moduleId: curr.toId,
          arriving: curr,
          leaving: null,
          capEnd: next.start,
          bars: [],
        });
        break;
      }
    }

    let stayIdx = 0;
    let chamberBreakTime = Infinity;
    for (const b of chamberBars) {
      if (b.start >= transferBreakTime) break;
      while (stayIdx + 1 < draftStays.length) {
        const curStay = draftStays[stayIdx];
        if (curStay && curStay.leaving !== null && b.start >= curStay.leaving.end) {
          stayIdx += 1;
        } else {
          break;
        }
      }
      const curStay = draftStays[stayIdx];
      if (!curStay) {
        hasRouteBreak = true;
        chamberBreakTime = b.start;
        break;
      }
      const curFits = b.moduleId === curStay.moduleId && (curStay.capEnd === null || b.start < curStay.capEnd);
      if (curFits) {
        curStay.bars.push(b);
        continue;
      }
      const nextStay = draftStays[stayIdx + 1];
      const nextFits =
        nextStay !== undefined &&
        curStay.leaving !== null &&
        b.moduleId === nextStay.moduleId &&
        b.start >= curStay.leaving.start &&
        (nextStay.capEnd === null || b.start < nextStay.capEnd);
      if (nextFits) {
        nextStay.bars.push(b);
        continue;
      }
      hasRouteBreak = true;
      chamberBreakTime = b.start;
      break;
    }

    if (chamberBreakTime < Infinity) {
      // Trim any transfer at/after chamberBreakTime and any stay that starts after it.
      while (validTransferCount > 0) {
        const lastTransfer = transfers[validTransferCount - 1];
        if (lastTransfer && lastTransfer.start >= chamberBreakTime) {
          validTransferCount -= 1;
        } else {
          break;
        }
      }
      const maxStays = validTransferCount + 1;
      if (draftStays.length > maxStays) draftStays.length = maxStays;
      for (const s of draftStays) {
        for (let i = s.bars.length - 1; i >= 0; i--) {
          const barItem = s.bars[i];
          if (barItem && barItem.start >= chamberBreakTime) s.bars.splice(i, 1);
        }
      }
    }
  }

  // Assign visit numbers along the confirmed route and match each bar to its ComparePlace.
  const visitCountByType = new Map<string, number>();
  const placeByBarId = new Map<string, ComparePlace>();
  const stays: CompareStay[] = [];
  const stayByTypeVisit = new Map<string, CompareStay>();
  const routeSignature: string[] = [];
  let hasAnyNotKnown = false;

  const knownEnteredAt = input.enteredState === 'known' ? input.enteredAt : null;
  const knownLeftAt = input.leftState === 'known' ? input.leftAt : null;

  for (let i = 0; i < draftStays.length; i++) {
    const draft = draftStays[i];
    if (!draft) continue;
    const modType = typeOf(draft.moduleId);
    const visit = (visitCountByType.get(modType) ?? 0) + 1;
    visitCountByType.set(modType, visit);

    let minBarStart = Infinity;
    let maxBarEnd = -Infinity;
    for (const b of draft.bars) {
      if (b.start < minBarStart) minBarStart = b.start;
      if (b.end > maxBarEnd) maxBarEnd = b.end;
    }

    const from =
      draft.arriving !== null
        ? Math.min(draft.arriving.end, minBarStart)
        : Math.min(knownEnteredAt ?? Infinity, minBarStart, draft.leaving?.start ?? Infinity);
    const to =
      draft.leaving !== null
        ? Math.max(draft.leaving.start, maxBarEnd)
        : Math.max(knownLeftAt ?? -Infinity, maxBarEnd, draft.arriving?.end ?? -Infinity);
    const stayFrom = Number.isFinite(from) ? from : null;
    const stayTo = Number.isFinite(to) ? to : null;

    // For an empty initial or final stay, also check not-known intervals on the open side.
    const checkFrom =
      draft.arriving === null && draft.bars.length === 0 && knownEnteredAt === null ? -Infinity : (stayFrom ?? -Infinity);
    const checkTo =
      draft.leaving === null && draft.bars.length === 0 && knownLeftAt === null ? Infinity : (stayTo ?? Infinity);
    const modSpans = moduleSpans.get(draft.moduleId);
    const stayHasNotKnown =
      draft.bars.length === 0 && (draft.arriving === null || draft.leaving === null)
        ? spansOverlapOpen(wholeEqSpans, checkFrom, checkTo) || spansOverlapOpen(modSpans, checkFrom, checkTo)
        : spansOverlap(wholeEqSpans, checkFrom, checkTo) || spansOverlap(modSpans, checkFrom, checkTo);
    if (stayHasNotKnown) hasAnyNotKnown = true;

    const stayRecord: CompareStay = {
      moduleId: draft.moduleId,
      moduleType: modType,
      visit,
      isTransfer: false,
      from: stayFrom,
      to: stayTo,
      hasNotKnown: stayHasNotKnown,
    };
    stays.push(stayRecord);
    stayByTypeVisit.set(typeVisitKey(modType, visit), stayRecord);
    routeSignature.push(modType);

    const occByMotion = new Map<string, number>();
    for (const b of draft.bars) {
      const occ = (occByMotion.get(b.motion) ?? 0) + 1;
      occByMotion.set(b.motion, occ);
      placeByBarId.set(b.id, { moduleType: modType, visit, motion: b.motion, occurrence: occ });
    }

    if (i < validTransferCount) {
      const transfer = transfers[i];
      if (!transfer) continue;
      const robotType = typeOf(transfer.moduleId);
      const robotVisit = (visitCountByType.get(robotType) ?? 0) + 1;
      visitCountByType.set(robotType, robotVisit);
      const transferHasNotKnown =
        spansOverlap(wholeEqSpans, transfer.start, transfer.end) ||
        spansOverlap(moduleSpans.get(transfer.moduleId), transfer.start, transfer.end);
      if (transferHasNotKnown) hasAnyNotKnown = true;

      const transferStay: CompareStay = {
        moduleId: transfer.moduleId,
        moduleType: robotType,
        visit: robotVisit,
        isTransfer: true,
        from: transfer.start,
        to: transfer.end,
        hasNotKnown: transferHasNotKnown,
      };
      stays.push(transferStay);
      stayByTypeVisit.set(typeVisitKey(robotType, robotVisit), transferStay);
      routeSignature.push(robotType);
      placeByBarId.set(transfer.id, {
        moduleType: robotType,
        visit: robotVisit,
        motion: transfer.motion,
        occurrence: 1,
      });
    }
  }

  // Whole-equipment not-known anywhere inside the wafer's observed span also marks hasAnyNotKnown.
  const spanFrom = knownEnteredAt !== null ? Math.min(knownEnteredAt, originMs) : originMs;
  const spanTo = knownLeftAt !== null ? Math.max(knownLeftAt, lastEnd) : lastEnd;
  if (!hasAnyNotKnown && spansOverlap(wholeEqSpans, spanFrom, spanTo)) {
    hasAnyNotKnown = true;
  }

  const barByPlace = new Map<string, CompareBar>();
  const bars: CompareBar[] = deduped.map((b, i) => {
    const place = placeByBarId.get(b.id) ?? null;
    const item: CompareBar = {
      id: b.id,
      start: b.start,
      end: b.end,
      elapsedStartMs: b.start - originMs,
      elapsedEndMs: b.end - originMs,
      durationMs: Math.max(0, b.end - b.start),
      subLane: subLaneAssignment.lanes[i] ?? 0,
      moduleId: b.moduleId,
      moduleType: typeOf(b.moduleId),
      motion: b.motion,
      fromId: b.fromId,
      toId: b.toId,
      place,
    };
    if (place !== null) barByPlace.set(placeKey(place), item);
    return item;
  });

  return {
    visitId: input.visitId,
    lotId: input.lotId,
    enteredAt: input.enteredAt,
    enteredState: input.enteredState,
    leftAt: input.leftAt,
    leftState: input.leftState,
    originMs,
    elapsedMs,
    busyMs,
    subLaneCount: subLaneAssignment.count,
    hasRouteBreak,
    hasAnyNotKnown,
    routeSignature,
    stays,
    bars,
    barByPlace,
    stayByTypeVisit,
  };
}

export function buildCompareRows(inputs: readonly CompareWaferInput[]): CompareRow[] {
  return inputs.map(buildCompareRow);
}

/** Rule 10: exact bar id for a place of a row, or `null` if the row does not have it. */
export function barIdAtPlace(row: CompareRow, place: ComparePlace): string | null {
  return row.barByPlace.get(placeKey(place))?.id ?? null;
}
