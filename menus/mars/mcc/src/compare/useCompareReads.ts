import { useMemo, useState } from 'react';
import type { TimelineChunk } from '@ap/components';
import type { ColumnarRows } from '@ap/contracts';
import { useProtectedRead } from '@ap/kernel';
import { mcc, MCC_VISIT_MOTIONS_MAX_VISITS, type MccWaferVisitRow } from '../endpoints';
import { canRetryRead, type useWaferRows } from '../useWaferRows';
import type { MccSummary } from '../summary';
import {
  decodeMccVisitMotions, MCC_LINK_STATE, MCC_VISIT_MOTION_TYPE, readMccWaferVisits, type MccVisitMotions,
} from '../waferLinks';
import { buildCompareRow, type CompareNotKnownInterval } from './rows';
import type { CompareLayerRow } from './layers';

export type CompareSource = { id: string; chunk: TimelineChunk; index: number };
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

export function useCompareVisits(enabled: boolean, revision: string, identity: string) {
  const [answeredFor, setAnsweredFor] = useState<string>();
  const keep = answeredFor === identity;
  const read = useProtectedRead(mcc.waferVisits, {}, { enabled: enabled || keep, readKey: revision, alsoInvalidatedBy: [mcc.summary.id] });
  const data = read.status === 'answered' ? read.data ?? (read.response.outcome === 'empty' ? emptyColumns : null) : null;
  const visits = useMemo(() => data ? decode(() => readMccWaferVisits(data)) : null, [data]);
  if (!keep && (visits || read.status === 'denied' || (read.status === 'error' && !canRetryRead(read.response)))) {
    setAnsweredFor(identity);
  }
  const status = read.status === 'denied' ? 'denied' : visits ? 'ready'
    : read.status === 'loading' ? 'loading' : 'visits-failed';
  const retry = status === 'visits-failed' && canRetryRead(read.status === 'loading' ? null : read.response)
    ? read.retry
    : undefined;
  return { read, visits, status, retry } as const;
}

export function useCompareSource(
  source: CompareSource | undefined, { read: visitRead, visits, status: visitStatus, retry: retryVisits }: ReturnType<typeof useCompareVisits>,
  wafer: Pick<ReturnType<typeof useWaferRows>, 'denied' | 'readOf' | 'retryWindow'>,
) {
  if (wafer.denied) return { status: 'denied', response: wafer.denied } as const;
  if (!source) return { status: 'choose' } as const;
  const key = source.chunk.key;
  const read = wafer.readOf([key]);
  if (read.changed) return { status: 'version-changed' } as const;
  const linksTooLarge = read.tooLarge.length > 0;
  const visitsTooLarge = visitRead.status === 'error' && visitRead.response.outcome === 'too_large';
  if (linksTooLarge || visitsTooLarge) {
    return { status: 'limited', kind: linksTooLarge ? 'links' : 'visits' } as const;
  }
  const retry = () => wafer.retryWindow(key);
  const linksLost = read.lost.length > 0;
  const visitsFailed = visitStatus === 'visits-failed';
  if (linksLost || visitsFailed) {
    return read.retryable.length > 0 || Boolean(retryVisits)
      ? { status: 'failed', retry } as const
      : { status: 'failed', retry: undefined } as const;
  }
  const result = read.chunks.get(key);
  if (result?.status !== 'ready' || !visits) return { status: 'loading' } as const;
  const { links } = result;
  const { index } = source;
  if (links.state[index] === MCC_LINK_STATE.none) return { status: 'none' } as const;
  if (links.state[index] === MCC_LINK_STATE.unknown) return { status: 'unknown' } as const;
  // The decoder preserves visit-ID order within a bar and guarantees at least one visit for every wafer bar.
  const start = at(links.visitOffset, index);
  return { status: 'linked', visit: at(visits.visits, at(links.visitOf, start)), barId: source.id } as const;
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
  const lotFailed = !limited && !empty && (lot.status === 'error' || (lot.status === 'answered' && !decoded?.indexOf.has(seed ?? '')));
  const motionsFailed = !limited && !empty && !lotFailed && (motions.status === 'error' || (motions.status === 'answered' && !rows));
  const failed = lotFailed || motionsFailed;
  const retry = lotFailed
    ? (canRetryRead(lot.response) ? lot.retry : undefined)
    : motionsFailed
      ? (canRetryRead(motions.response) ? motions.retry : undefined)
      : undefined;
  const loading = !!seed && enabled && !failed && !limited && !empty && (lot.status === 'loading' || motions.status === 'loading');
  return useMemo(() => ({ all, visits, rows, denied, failed, retry, needsSummary, loading, limited, empty }),
    [all, visits, rows, denied, failed, retry, needsSummary, loading, limited, empty]);
}
