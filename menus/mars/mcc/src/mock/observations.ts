import { MockRequestError } from '@ap/mock-server';
import {
  mccChunkEnd,
  MCC_VISIT_MOTIONS_MAX_ROWS,
  type MccBarRow,
  type MccVisitMotionRow,
  type MccWaferLinkRow,
  type MccWaferVisitRow,
} from '../endpoints';

/** The source applies grants separately to identity, boundary evidence, and each physical row. */
export type MccObservationAccess = {
  visit: (visitId: string) => boolean;
  boundary: (visitId: string, side: 'entry' | 'exit') => boolean;
  bar: (bar: MccBarRow) => boolean;
};

export const allMccObservations: MccObservationAccess = {
  visit: () => true,
  boundary: () => true,
  bar: () => true,
};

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

export function publishVisit(visit: RecordedVisit, access: MccObservationAccess, observedThrough?: number): MccWaferVisitRow {
  const entryKnown = !visit.enteredUnknown && access.boundary(visit.visitId, 'entry');
  const exitVisible = access.boundary(visit.visitId, 'exit');
  const outside = exitVisible && observedThrough !== undefined && (visit.leftAt === null || visit.leftAt > observedThrough);
  const exitKnown = exitVisible && !outside && !visit.leftUnknown && visit.leftAt !== null;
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

export function visibleMotion(fact: MotionObservation, access: MccObservationAccess): MotionObservation {
  if (access === allMccObservations || !fact.visitIds?.length) return fact;
  const eligible = fact.visitIds.filter(access.visit);
  return { bar: fact.bar, visitIds: eligible.length ? eligible : null };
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

/** Project only authorized observations. The shared scan retains at most one chunk and the capped answer. */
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
    let last: MccBarRow | undefined;
    let previousMove: MccBarRow | undefined;
    const hole = (start: number, end: number) => {
      if (start < end) append({ visitId, type: 'unknown', id: null, start, end, moduleId: null, motion: null, fromId: null, toId: null });
    };
    if (enteredAt !== null && first && first.moduleId !== lock) hole(enteredAt, first.start);
    for (const bar of bars) {
      for (const module of [bar.moduleId, bar.fromId, bar.toId]) if (module !== null) modules.add(module);
      append({ ...bar, type: 'bar', visitId });
      if (bar.fromId !== null) {
        if (previousMove && previousMove.toId !== bar.fromId) hole(previousMove.end, bar.start);
        previousMove = bar;
      }
      if (!last || last.end <= bar.end) last = bar;
    }
    if (leftAt !== null && last && last.moduleId !== lock) hole(last.end, leftAt);
    if (!first && enteredAt !== null && leftAt !== null) hole(enteredAt, leftAt);
    from = Math.min(from, enteredAt ?? first?.start ?? Infinity);
    to = Math.max(to, leftAt ?? last?.end ?? -Infinity);
  }

  if (from < to) {
    for (let start = from; start < to;) {
      const end = mccChunkEnd(start, to);
      for (const { bar, visitIds } of readFacts(start, end, modules)) {
        // Carried rows belong to the first window they touch.
        if (bar.start >= end || bar.end <= start || (start !== from && bar.start < start)) continue;
        if (bar.moduleId !== null && ![bar.moduleId, bar.fromId, bar.toId].some(id => id !== null && modules.has(id))) continue;
        if (bar.type !== 'bar') append({ ...bar, visitId: null });
        else if (visitIds === null) append({ ...bar, type: 'unlinked', visitId: null });
      }
      start = end;
    }
  }
  return rows.sort((a, b) => compareBars(a, b) || compareId(a.visitId, b.visitId));
}
