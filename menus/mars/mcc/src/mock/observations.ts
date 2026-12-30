import { MockRequestError } from '@ap/mock-server';
import {
  mccChunkEnd,
  orderWaferRoute,
  MCC_VISIT_MOTIONS_MAX_ROWS,
  type MccBarRow,
  type MccVisitMotionRow,
  type MccWaferLinkRow,
  type MccWaferVisitRow,
} from '../endpoints';

export type VisitObservation = {
  row: MccWaferVisitRow;
  lock: string;
  bars: readonly MccBarRow[];
};

type RecordedVisit = Pick<MccWaferVisitRow, 'visitId' | 'waferName' | 'lotId' | 'leftAt'> & {
  enteredAt: number;
  enteredUnknown: boolean;
  leftUnknown: boolean;
};

/** A null membership list means the full membership is unknown. An empty list confirms no wafer. */
export type MotionObservation = { bar: MccBarRow; visitIds: readonly string[] | null };

export const compareId = (a: string | null, b: string | null): number =>
  a === b ? 0 : a === null ? -1 : b === null ? 1 : a < b ? -1 : 1;

type BarOrder = Pick<MccBarRow, 'start' | 'id'>;
export const compareBars = (a: BarOrder, b: BarOrder): number => a.start - b.start || compareId(a.id, b.id);

export function publishVisit(visit: RecordedVisit, observedThrough?: number): MccWaferVisitRow {
  const entryKnown = !visit.enteredUnknown;
  const outside = observedThrough !== undefined && (visit.leftAt === null || visit.leftAt > observedThrough);
  const exitKnown = !outside && !visit.leftUnknown && visit.leftAt !== null;
  return {
    visitId: visit.visitId,
    waferName: visit.waferName,
    lotId: visit.lotId,
    enteredAt: entryKnown ? visit.enteredAt : null,
    enteredState: entryKnown ? 'known' : 'unknown',
    leftAt: exitKnown ? visit.leftAt : null,
    leftState: outside ? 'outside' : exitKnown ? 'known' : 'unknown',
  };
}

export function publishLot(visits: readonly MccWaferVisitRow[], seedId: string): MccWaferVisitRow[] {
  const seed = visits.find(visit => visit.visitId === seedId);
  if (!seed) return [];
  if (seed.lotId === null) return [seed];
  return visits.filter(visit => visit.lotId === seed.lotId).sort(compareVisits);
}

export function compareVisits(a: MccWaferVisitRow, b: MccWaferVisitRow): number {
  return (a.enteredAt ?? 0) - (b.enteredAt ?? 0) || compareId(a.visitId, b.visitId);
}

export function publishLinks(facts: Iterable<MotionObservation>): MccWaferLinkRow[] {
  const rows: MccWaferLinkRow[] = [];
  for (const { bar, visitIds } of facts) {
    if (bar.type !== 'bar') continue;
    const barId = bar.id!;
    if (visitIds?.length) {
      for (const visitId of visitIds) rows.push({ barId, state: 'wafer', visitId });
    } else {
      rows.push({ barId, state: visitIds === null ? 'unknown' : 'none', visitId: null });
    }
  }
  return rows.sort((a, b) => compareId(a.barId, b.barId) || compareId(a.visitId, b.visitId));
}

/** Equipment-wide rows and rows naming an eligible Module, including either end of a transfer. */
export function namesModule(row: Pick<MccBarRow, 'moduleId' | 'fromId' | 'toId'>, modules: ReadonlySet<string>): boolean {
  return row.moduleId === null || modules.has(row.moduleId) ||
    (row.fromId !== null && modules.has(row.fromId)) || (row.toId !== null && modules.has(row.toId));
}

export function indexVisitBars(facts: Iterable<MotionObservation>, requested?: ReadonlySet<string>): Map<string, MccBarRow[]> {
  const byVisit = new Map<string, MccBarRow[]>();
  for (const fact of facts) {
    for (const visitId of fact.visitIds ?? []) {
      if (requested && !requested.has(visitId)) continue;
      const bars = byVisit.get(visitId);
      if (bars) bars.push(fact.bar);
      else byVisit.set(visitId, [fact.bar]);
    }
  }
  for (const bars of byVisit.values()) bars.sort(compareBars);
  return byVisit;
}

/** Project one equipment's observations. The shared scan retains one chunk and the capped answer. */
export function publishVisitMotions(
  visits: readonly VisitObservation[],
  readFacts: (from: number, to: number, modules: ReadonlySet<string>) => Iterable<MotionObservation>,
): MccVisitMotionRow[] {
  const rows: MccVisitMotionRow[] = [];
  const modules = new Set<string>();
  let from = Infinity;
  let to = -Infinity;
  const append = (row: MccVisitMotionRow) => {
    if (rows.length === MCC_VISIT_MOTIONS_MAX_ROWS) {
      throw new MockRequestError('Result exceeds the declared maxRows', 'too_large');
    }
    rows.push(row);
  };
  for (const { row, lock, bars } of visits) {
    const { visitId, enteredAt, leftAt } = row;
    const first = bars[0];
    for (const bar of bars) {
      for (const module of [bar.moduleId, bar.fromId, bar.toId]) if (module !== null) modules.add(module);
      append({ ...bar, type: 'bar', visitId });
    }
    let agreedHoles: { start: number; end: number }[] | undefined;
    let endOfVisit = -Infinity;
    const { orders, unknownFrom } = orderWaferRoute(bars);
    // A known entry can constrain the first move when reporting holes. Use the same search
    // and cutoff as the comparison, whose visit reply does not carry the entry module.
    const fromEntry = unknownFrom === null && enteredAt !== null && orders.length > 1
      ? orders.filter(order => order.find(bar => bar.start === order[0]?.start &&
        bar.fromId !== null && bar.toId !== null)?.fromId === lock)
      : [];
    for (const order of fromEntry.length ? fromEntry : orders) {
      let lastModule = enteredAt === null ? null : lock;
      let lastEnd = enteredAt ?? -Infinity;
      const holes: { start: number; end: number }[] = [];
      const observe = (atStart: string | null, start: number, atEnd: string | null, end: number) => {
        if (lastModule !== null && lastModule !== atStart && lastEnd < start) holes.push({ start: lastEnd, end: start });
        if (end >= lastEnd) {
          lastModule = atEnd;
          lastEnd = end;
        }
      };
      for (const bar of order) {
        if (unknownFrom !== null && bar.start >= unknownFrom) break;
        observe(bar.fromId ?? bar.moduleId, bar.start, bar.toId ?? bar.moduleId, bar.end);
      }
      if (unknownFrom !== null) {
        const end = bars.reduce((last, bar) => Math.max(last, bar.end), leftAt ?? unknownFrom);
        holes.push({ start: unknownFrom, end });
        lastEnd = end;
      } else if (leftAt !== null) observe(lock, leftAt, lock, leftAt);
      endOfVisit = Math.max(endOfVisit, lastEnd);
      agreedHoles = agreedHoles === undefined ? holes : agreedHoles.flatMap(a => holes.flatMap(b => {
        const start = Math.max(a.start, b.start), end = Math.min(a.end, b.end);
        return start < end ? [{ start, end }] : [];
      }));
    }
    for (const { start, end } of agreedHoles ?? []) {
      append({ visitId, type: 'unknown', id: null, start, end, moduleId: null, motion: null, fromId: null, toId: null });
    }
    from = Math.min(from, enteredAt ?? first?.start ?? Infinity);
    to = Math.max(to, leftAt ?? (first ? endOfVisit : -Infinity));
  }

  if (from < to) {
    for (let start = from; start < to;) {
      const end = mccChunkEnd(start, to);
      for (const { bar, visitIds } of readFacts(start, end, modules)) {
        // Carried rows belong to the first window they touch.
        if (bar.start >= end || bar.end <= start || (start !== from && bar.start < start)) continue;
        if (!namesModule(bar, modules)) continue;
        if (bar.type !== 'bar') append({ ...bar, visitId: null });
        else if (visitIds === null) append({ ...bar, type: 'unlinked', visitId: null });
      }
      start = end;
    }
  }
  return rows.sort((a, b) => compareBars(a, b) || compareId(a.visitId, b.visitId));
}
