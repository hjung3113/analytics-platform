import { useMemo, useState } from 'react';
import type { TimelineChunk } from '@ap/components';
import type { ColumnarRows } from '@ap/contracts';
import { useProtectedRead } from '@ap/kernel';
import { mcc, MCC_VISIT_MOTIONS_MAX_VISITS, type MccWaferVisitRow, type MccBarsParams } from '../endpoints';
import { readWaferLinks, type WaferLinkState } from '../waferRows';
import type { MccSummary } from '../summary';
import {
  decodeMccVisitMotions, MCC_LINK_STATE, MCC_VISIT_MOTION_TYPE, readMccWaferVisits, type MccVisitMotions,
} from '../waferLinks';
import { buildCompareRow, compareCodeUnits, type CompareNotKnownInterval } from './rows';
import type { CompareLayerRow } from './layers';

export type CompareSource = { id: string; params: MccBarsParams; chunk: TimelineChunk; index: number };
const noChunk = { from: '', to: '', version: '' };
const noVisits: readonly MccWaferVisitRow[] = [];
const emptyColumns: ColumnarRows = { count: 0, columns: {} };

function at<T>(column: ArrayLike<T>, index: number): T {
  const value = column[index];
  if (value === undefined) throw new RangeError('Comparison column index is out of range');
  return value;
}

function decode<T>(make: () => T) {
  try { return make(); } catch { return null; }
}

export function useCompareVisits(enabled: boolean, revision: string, warm: boolean, identity: string) {
  const [retained, setRetained] = useState<string>();
  const keep = retained === identity;
  const read = useProtectedRead(mcc.waferVisits, {}, { enabled: enabled || keep, readKey: revision, alsoInvalidatedBy: [mcc.summary.id] });
  const data = read.status === 'answered' ? read.data ?? (read.response.outcome === 'empty' ? emptyColumns : null) : null;
  const visits = useMemo(() => data ? decode(() => readMccWaferVisits(data)) : null, [data]);
  if (warm && visits && !keep) setRetained(identity);
  else if (keep && !visits) setRetained(undefined);
  const status = read.status === 'denied' ? 'denied' : visits ? 'ready'
    : read.status === 'loading' ? 'loading' : 'visits-failed';
  return { read, visits, status } as const;
}

type BulkSource = {
  result: WaferLinkState | undefined;
  denied: Extract<ReturnType<typeof useCompareVisits>['read'], { status: 'denied' }>['response'] | undefined;
  retry: () => void;
};

export function useCompareSource(source: CompareSource | undefined, revision: string,
  { read: visitRead, visits, status: visitStatus }: ReturnType<typeof useCompareVisits>, bulk?: BulkSource) {
  const read = useProtectedRead(mcc.waferLinks, source?.params ?? noChunk, { enabled: !!source && !bulk, readKey: revision });
  const data = read.status === 'answered' ? read.data ?? (read.response.outcome === 'empty' ? emptyColumns : null) : null;
  const chunk = source?.chunk;
  const decoded = useMemo(() => data && chunk && visits ? readWaferLinks(chunk, visits, { status: 'ready', data }) : null,
    [data, chunk, visits]);
  const denied = bulk?.denied ?? (read.status === 'denied' ? read.response : visitRead.status === 'denied' ? visitRead.response : undefined);
  const linkState: WaferLinkState = denied ? { status: 'denied' } : visitStatus === 'visits-failed' ? { status: 'visits-failed' }
    : bulk ? bulk.result ?? { status: 'loading' }
    : decoded ?? { status: read.status === 'error' || read.status === 'answered' && !data ? 'links-failed' : 'loading' };
  const retry = () => {
    if (!visits || linkState.status === 'missing-visit') visitRead.retry();
    if (bulk) bulk.retry();
    else read.retry();
  };
  const comparison = compareSource(source, visitRead, read, visits, denied, linkState, retry);
  return { ...comparison, linkState };
}

function compareSource(
  source: CompareSource | undefined, visitRead: ReturnType<typeof useCompareVisits>['read'],
  read: ReturnType<typeof useProtectedRead<MccBarsParams, ColumnarRows>>,
  visits: ReturnType<typeof useCompareVisits>['visits'], denied: BulkSource['denied'], result: WaferLinkState, retry: () => void,
) {
  if (denied) return { status: 'denied', response: denied } as const;
  if (!source) return { status: 'choose' } as const;
  if ((read.status === 'error' && read.response.outcome === 'too_large') ||
      (visitRead.status === 'error' && visitRead.response.outcome === 'too_large')) return { status: 'limited' } as const;
  if (read.status === 'answered' && read.response.outcome === 'empty') return { status: 'empty' } as const;
  if (result.status === 'loading') return { status: 'loading' } as const;
  if (result.status !== 'ready' || !visits) {
    return visitRead.status === 'answered' && visitRead.response.outcome === 'empty'
      ? { status: 'empty' } as const : { status: 'failed', retry } as const;
  }
  const { links } = result;
  const { index } = source;
  if (links.state[index] === MCC_LINK_STATE.none) return { status: 'none' } as const;
  if (links.state[index] === MCC_LINK_STATE.unknown) return { status: 'unknown' } as const;
  let picked: MccWaferVisitRow | undefined;
  for (let i = at(links.visitOffset, index), end = at(links.visitOffset, index + 1); i < end; i++) {
    const visit = at(visits.visits, at(links.visitOf, i));
    if (visit && (!picked || compareCodeUnits(visit.visitId, picked.visitId) < 0)) picked = visit;
  }
  return picked ? { status: 'linked', visit: picked, barId: source.id } as const : { status: 'failed', retry } as const;
}

function compareRows(visits: readonly MccWaferVisitRow[], motions: MccVisitMotions, summary: MccSummary) {
  const moduleTypes = Object.fromEntries(summary.modules.map(module => [module.id, module.type]));
  const missing = new Set(motions.missing);
  const route = (i: number) => ({
    fromId: motions.moduleDict[at(motions.fromId, i)] ?? null,
    toId: motions.moduleDict[at(motions.toId, i)] ?? null,
  });
  const span = (i: number) => ({ from: at(motions.start, i), to: at(motions.end, i) });
  const notKnown = Array.from(motions.notKnownRows, (i): CompareNotKnownInterval => {
    const moduleId = motions.moduleDict[at(motions.moduleId, i)] ?? null;
    switch (motions.type[i]) {
      case MCC_VISIT_MOTION_TYPE.unlinked:
        return { ...span(i), kind: 'unlinked', moduleId, motion: at(motions.motionDict, at(motions.motion, i)), ...route(i) };
      case MCC_VISIT_MOTION_TYPE.gap:
        return { ...span(i), kind: 'gap', moduleId };
      default:
        return { ...span(i), kind: 'unknown', moduleId };
    }
  });
  return visits.map((visit, index) => {
    if (missing.has(visit.visitId)) return { missing: true } satisfies Partial<CompareLayerRow>;
    const bars = Array.from(motions.barRows.subarray(motions.barOffset[index], motions.barOffset[index + 1]), i => {
      const id = at(motions.id, i);
      if (id === null) throw new Error('Decoded Motion has no bar ID');
      return {
        ...route(i), id, start: at(motions.start, i), end: at(motions.end, i),
        moduleId: at(motions.moduleDict, at(motions.moduleId, i)), motion: at(motions.motionDict, at(motions.motion, i)),
      };
    });
    const holes = Array.from(motions.holeRows.subarray(motions.holeOffset[index], motions.holeOffset[index + 1]), span);
    const row = buildCompareRow({ ...visit, bars, holes }, notKnown, moduleTypes);
    return { row } satisfies Partial<CompareLayerRow>;
  });
}

export function useCompareLot(seed: string | undefined, summary: MccSummary, enabled = true) {
  const key = JSON.stringify([summary.revision, seed]);
  const lot = useProtectedRead(mcc.lotVisits, { visitId: seed ?? '' }, { enabled: !!seed && enabled, readKey: key });
  const data = lot.status === 'answered' ? lot.data : null;
  const decoded = useMemo(() => data ? decode(() => readMccWaferVisits(data)) : null, [data]);
  const all = decoded?.visits ?? noVisits;
  const visits = useMemo(() => {
    // Always keep the clicked wafer even when its pass exceeds the request limit.
    const index = seed === undefined ? undefined : decoded?.indexOf.get(seed);
    if (index === undefined) return noVisits;
    const capped = all.slice(0, MCC_VISIT_MOTIONS_MAX_VISITS);
    if (index >= capped.length) capped[capped.length - 1] = at(all, index);
    return capped;
  }, [all, decoded, seed]);
  const ids = useMemo(() => visits.map(visit => visit.visitId), [visits]);
  const motions = useProtectedRead(mcc.visitMotions, { visitIds: ids }, { enabled: !!ids.length && enabled, readKey: key });
  const body = motions.status === 'answered' ? motions.data ?? (motions.response.outcome === 'empty' ? emptyColumns : null) : null;
  const joined = useMemo(() => {
    if (!body) return null;
    return decode(() => {
      const decoded = decodeMccVisitMotions(body, ids, summary);
      return decoded.kind === 'motions' ? { rows: compareRows(visits, decoded.motions, summary), needsSummary: false }
        : { rows: null, needsSummary: true };
    });
  }, [body, visits, ids, summary]);
  const rows = joined?.rows ?? null;
  const needsSummary = joined?.needsSummary ?? false;
  const denied = lot.status === 'denied' ? lot.response : motions.status === 'denied' ? motions.response : undefined;
  const limited = (lot.status === 'error' && lot.response.outcome === 'too_large') ||
    (motions.status === 'error' && motions.response.outcome === 'too_large');
  const empty = lot.status === 'answered' && lot.response.outcome === 'empty' && !all.length;
  const failed = limited || empty ? undefined :
    lot.status === 'error' || (lot.status === 'answered' && !decoded?.indexOf.has(seed ?? '')) ? lot.retry :
    motions.status === 'error' || (motions.status === 'answered' && !rows) ? motions.retry : undefined;
  const loading = !!seed && enabled && !failed && !limited && !empty && (lot.status === 'loading' || motions.status === 'loading');
  return useMemo(() => ({ all, visits, rows, denied, failed, needsSummary, loading, limited, empty }),
    [all, visits, rows, denied, failed, needsSummary, loading, limited, empty]);
}
