import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { TimelinePlacement, TimelineRows, TimelineView } from '@ap/components';
import { serializeGlobal, wallClockEpochMs, type ApiResponse, type ColumnarRows } from '@ap/contracts';
import { useEndpointRefreshEpoch, usePlatformSelector, useProtectedChunks, useScopeValidationId, type ProtectedChunkPart } from '@ap/kernel';
import { mcc } from './endpoints';
import type { MccSummary } from './summary';
import type { MccChunkPart } from './timelineLayers';
import type { WaferAccessEvent, WaferAccessState } from './waferAccess';
import { buildWaferRows, firstWaferInSight, readWaferChunk, readWaferLinks, type WaferChunk, type WaferLinkState } from './waferRows';
import type { useCompareVisits } from './compare/useCompareReads';

type LinkPart = ProtectedChunkPart<ColumnarRows, ColumnarRows>;
const emptyColumns: ColumnarRows = { count: 0, columns: {} };
const emptyRows: TimelineRows['rows'] = [];
const noKeys: readonly string[] = [];

const waferEndpoints = [mcc.waferVisits.id, mcc.waferLinks.id, mcc.summary.id];

export function useWaferReadIdentity(revision: string) {
  const scope = useScopeValidationId();
  const refresh = useEndpointRefreshEpoch(waferEndpoints);
  const global = usePlatformSelector(platform => platform.global);
  return JSON.stringify([revision, scope, refresh, serializeGlobal(global)]);
}

export function useWaferRows(
  enabled: boolean,
  summary: MccSummary,
  first: readonly [string, string],
  bars: ReadonlyMap<string, MccChunkPart> | undefined,
  visits: ReturnType<typeof useCompareVisits>,
  lang: 'ko' | 'en',
  identity: string,
  domain: readonly [number, number],
  access: WaferAccessState,
  dispatchAccess: (event: WaferAccessEvent) => void,
  choice?: string,
  anchor?: string,
  menu?: string,
  linkedHighlight = false,
) {
  const [attempts, setAttempts] = useState<ReadonlyMap<string, number>>(() => new Map());
  const [completed, setCompleted] = useState<{ identity: string; epoch: number; keys: readonly string[] }>();
  const linkEpoch = access.epoch;

  const keep = completed?.identity === identity && completed?.epoch === linkEpoch ? completed.keys : noKeys;
  const liveVisitDenial = visits.read.status === 'denied' ? visits.read.response : undefined;
  const descriptors = useMemo(() => {
    if (liveVisitDenial) return [];
    let needed: MccSummary['chunks'];
    if (access.status === 'refused') {
      // Between refusal and retry/refresh nothing is asked; visits go first when owed.
      if (!access.awaiting || access.visits) return [];
      const demanded = summary.chunks.filter(
        ({ key }) => enabled || key === choice || key === anchor || key === menu || linkedHighlight,
      );
      needed = demanded.length > 0 ? demanded : summary.chunks.slice(0, 1);
    } else {
      needed = summary.chunks.filter(
        ({ key }) => enabled || key === choice || key === anchor || key === menu || linkedHighlight || keep.includes(key),
      );
    }
    return needed.map(({ key, params }) => ({
      key,
      params,
      readId: JSON.stringify([identity, key, linkEpoch, attempts.get(key) ?? 0]),
    }));
  }, [liveVisitDenial, access, summary.chunks, enabled, choice, anchor, menu, linkedHighlight, keep, attempts, identity, linkEpoch]);
  const linkRead = useProtectedChunks(mcc.waferLinks, {
    chunks: descriptors.map(({ readId: key, params }) => ({ key, params })), first, decode: data => data, empty: emptyColumns,
    alsoInvalidatedBy: [mcc.summary.id],
  });
  const rawParts = linkRead.status === 'open' ? linkRead.parts : undefined;
  const linkParts = useMemo(() => {
    const parts = new Map<string, LinkPart>();
    if (rawParts) for (const { key, readId } of descriptors) {
      const part = rawParts.get(readId);
      if (part) parts.set(key, part);
    }
    return parts;
  }, [descriptors, rawParts]);
  const versionChanged = useMemo(() => new Set(Array.from(linkParts)
    .filter(([, part]) => part.status === 'failed' && part.response.message === 'chunk_version_changed')
    .map(([key]) => key)), [linkParts]);
  const liveLinkDenial = linkRead.status === 'denied' ? linkRead.response : undefined;

  const lastVisitDenialRef = useRef<ApiResponse<ColumnarRows> | undefined>(undefined);
  const lastLinkDenialRef = useRef<ApiResponse<ColumnarRows> | undefined>(undefined);
  const retriedVisitsEpochRef = useRef<number>(-1);
  const retriedLinksEpochRef = useRef<number>(-1);

  // An answer that is too large to send was let through: only the access is in question here.
  const visitsLetThrough = (visits.read.status === 'answered' && visits.visits !== null)
    || (visits.read.status === 'error' && visits.read.response.outcome === 'too_large');
  useLayoutEffect(() => {
    if (liveVisitDenial) {
      if (lastVisitDenialRef.current !== liveVisitDenial) {
        lastVisitDenialRef.current = liveVisitDenial;
        dispatchAccess({ type: 'refuse', read: 'visits', response: liveVisitDenial });
      } else if (access.status === 'refused' && access.awaiting && access.visits && retriedVisitsEpochRef.current !== access.epoch) {
        retriedVisitsEpochRef.current = access.epoch;
        lastVisitDenialRef.current = undefined;
        visits.read.retry();
      }
      return;
    }
    lastVisitDenialRef.current = undefined;

    if (liveLinkDenial) {
      if (lastLinkDenialRef.current !== liveLinkDenial) {
        lastLinkDenialRef.current = liveLinkDenial;
        dispatchAccess({ type: 'refuse', read: 'links', response: liveLinkDenial });
      } else if (access.status === 'refused' && access.awaiting && !access.visits && access.links && retriedLinksEpochRef.current !== access.epoch) {
        retriedLinksEpochRef.current = access.epoch;
        lastLinkDenialRef.current = undefined;
        visits.read.retry();
        linkRead.retry();
      }
      return;
    }
    lastLinkDenialRef.current = undefined;

    if (access.status !== 'refused' || !access.awaiting) return;

    if (access.visits) {
      if (visits.read.status === 'error' && !visitsLetThrough && retriedVisitsEpochRef.current !== access.epoch) {
        retriedVisitsEpochRef.current = access.epoch;
        visits.read.retry();
        return;
      }
      if (visitsLetThrough) {
        dispatchAccess({ type: 'answer', read: 'visits' });
      } else if (visits.read.status === 'error' || (visits.read.status === 'answered' && visits.visits === null)) {
        dispatchAccess({ type: 'fail', read: 'visits', versionChanged: false });
      }
      return;
    }

    if (access.links && linkRead.status === 'open' && descriptors.length > 0) {
      let anyAnswered = false;
      let anyFailed = false;
      let anyPending = false;
      let anyVersionChanged = false;
      for (const { key } of descriptors) {
        const part = linkParts.get(key);
        if (part?.status === 'ready' || (part?.status === 'failed' && part.response.outcome === 'too_large')) {
          anyAnswered = true;
        } else if (part?.status === 'failed') {
          anyFailed = true;
          if (part.response.message === 'chunk_version_changed') anyVersionChanged = true;
        } else {
          anyPending = true;
        }
      }
      if (anyAnswered) {
        dispatchAccess({ type: 'answer', read: 'links' });
      } else if (anyFailed) {
        dispatchAccess({
          type: 'fail',
          read: 'links',
          versionChanged: anyVersionChanged,
          pending: anyPending,
        });
      }
    }
  }, [
    liveVisitDenial, liveLinkDenial, access, dispatchAccess, descriptors,
    visits.read, visits.visits, visitsLetThrough, linkRead, linkParts,
  ]);

  const effectiveAccess: WaferAccessState = access.status === 'refused'
    ? access
    : liveVisitDenial
      ? { status: 'refused', response: liveVisitDenial, visits: true, links: false, awaiting: false, needsSummaryRefresh: false, epoch: access.epoch }
      : liveLinkDenial
        ? { status: 'refused', response: liveLinkDenial, visits: false, links: true, awaiting: false, needsSummaryRefresh: false, epoch: access.epoch }
        : access;
  const denied: ApiResponse<ColumnarRows> | undefined = effectiveAccess.status === 'refused' ? effectiveAccess.response : undefined;
  const retryingAccess = effectiveAccess.status === 'refused' && effectiveAccess.awaiting;
  const accessNeedsSummary = effectiveAccess.status === 'refused' && effectiveAccess.needsSummaryRefresh;
  // Keep completed descriptors for the current identity and epoch only.
  const readKeys = denied ? noKeys : descriptors.filter(({ key }) => {
    const status = linkParts.get(key)?.status;
    return status === 'ready' || status === 'failed';
  }).map(({ key }) => key);
  if (readKeys.length !== keep.length || readKeys.some((key, index) => key !== keep[index])) {
    setCompleted({ identity, epoch: linkEpoch, keys: readKeys });
  }
  const answer = denied ? null : visits.visits;
  const model = useMemo(() => enabled && answer ? buildWaferRows(answer, lang) : null, [enabled, answer, lang]);
  const unavailable = denied ? 'denied' : visits.status === 'visits-failed' ? 'visits-failed' : 'loading';
  const join = useMemo(() => {
    const cache = new WeakMap<MccChunkPart, { part: LinkPart; result: WaferChunk | WaferLinkState }>();
    return (bar: Extract<MccChunkPart, { status: 'ready' }>, part: LinkPart | undefined, changed: boolean): WaferChunk | WaferLinkState => {
      if (changed) return { status: 'links-failed' };
      if (!answer || !part || part.status === 'reading' || part.status === 'waiting') return { status: unavailable };
      const entry = cache.get(bar);
      if (entry?.part === part) return entry.result;
      const result = model ? readWaferChunk(bar.data, model, part) : readWaferLinks(bar.data.chunk, answer, part);
      cache.set(bar, { part, result });
      return result;
    };
  }, [answer, model, unavailable]);
  const picture = useMemo(() => {
    const chunks = new Map<string, WaferLinkState>();
    const placements = new Map<string, TimelinePlacement>();
    const failures = denied ? [{ from: domain[0], to: domain[1] }] : [];
    const lost: string[] = [];
    let needsSummary = false;
    for (const { key } of descriptors) {
      const link = linkParts.get(key);
      const changed = versionChanged.has(key);
      if (changed) needsSummary = true;
      else if (link?.status === 'failed') lost.push(key);
      const bar = bars?.get(key);
      if (bar?.status !== 'ready') continue;
      const result = join(bar, link, changed);
      chunks.set(key, result);
      if ('placement' in result) placements.set(key, result.placement);
      if (result.status === 'visits-failed' || result.status === 'links-failed' || result.status === 'missing-visit') {
        const { from, to } = bar.data.chunk;
        failures.push({ from, to });
        if (result.status === 'missing-visit') {
          needsSummary = true;
        } else if (result.status === 'links-failed' && !changed && link?.status !== 'failed') {
          lost.push(key);
        }
      }
    }
    return { rows: { rows: model?.rows ?? emptyRows, placements, failed: failures }, chunks, needsSummary, lost };
  }, [bars, join, linkParts, descriptors, model, denied, domain, versionChanged]);

  const retry = (keys: readonly string[]) => {
    if (denied) return;
    // A bad join can come from an HTTP success. Rebind just those descriptors to request them again too.
    const reread: string[] = [];
    for (const key of keys) {
      if (versionChanged.has(key)) continue;
      const id = JSON.stringify([identity, key, linkEpoch, attempts.get(key) ?? 0]);
      const part = linkParts.get(key);
      if (part?.status === 'failed' && part.response.outcome !== 'too_large') linkRead.retry(id);
      else reread.push(key);
    }
    if (reread.length) setAttempts(current => {
      const next = new Map(current);
      for (const key of reread) next.set(key, (current.get(key) ?? 0) + 1);
      return next;
    });
  };
  /** Asks again for one window that its owner needs, and only when its last answer cannot be used and another may differ. */
  const retryWindow = (key: string) => {
    if (denied) return;
    const bar = bars?.get(key), part = linkParts.get(key);
    const joined = bar?.status === 'ready' && part?.status === 'ready' ? join(bar, part, false).status : undefined;
    const { read } = visits;
    if (joined === 'missing-visit' || (visits.status === 'visits-failed' && !(read.status === 'error' && read.response.outcome === 'too_large'))) read.retry();
    // Only this hook knows that a good answer does not join. Whether a failure may be asked again is the read's own, current state.
    if (joined === 'missing-visit' || joined === 'links-failed') retry([key]);
    else linkRead.retry(JSON.stringify([identity, key, linkEpoch, attempts.get(key) ?? 0]));
  };
  const retryAccess = () => {
    dispatchAccess({ type: 'ask', kind: 'retry' });
  };
  return { ...picture, model, access: effectiveAccess, denied, retryingAccess, accessNeedsSummary, linkParts, versionChanged, retry, retryWindow, retryAccess };
}

export function useWaferStart(
  enabled: boolean,
  model: ReturnType<typeof buildWaferRows> | null,
  placements: TimelineRows['placements'],
  bars: ReadonlyMap<string, MccChunkPart> | undefined,
  view: TimelineView,
  domain: readonly [number, number],
  ready: boolean,
  onPendingChange?: (pending: boolean) => void,
  preferredRow?: string,
) {
  const pending = useRef(false);
  const previous = useRef<boolean | undefined>(undefined);
  const cancel = useCallback(() => {
    if (!pending.current) return;
    pending.current = false;
    onPendingChange?.(false);
  }, [onPendingChange]);
  useLayoutEffect(() => {
    const switchedOn = previous.current === false;
    previous.current = enabled;
    if (!enabled) { onPendingChange?.(false); return; }
    const remembered = view.get().topRowId;
    pending.current = switchedOn || remembered === null || !remembered.startsWith('["wafer",') &&
      remembered !== 'wafer-none' && remembered !== 'wafer-unknown';
    onPendingChange?.(pending.current);
    const stop = view.onMove(move => {
      if (move.phase === 'start' && move.by === 'person') cancel();
    });
    return () => { pending.current = false; stop(); };
  }, [enabled, view, cancel, onPendingChange]);
  useLayoutEffect(() => {
    if (!enabled || !pending.current || (!ready && !preferredRow) || !model) return;
    // A basis switch replaces the scroll extent on the renderer's next frame.
    // Moving before that frame lets the previous extent clamp the requested row.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        if (!pending.current) return;
        const time = view.get().time ?? domain;
        const pictured = Array.from(placements).flatMap(([key, placement]) => {
          const bar = bars?.get(key);
          return bar?.status === 'ready' ? [{ chunk: bar.data.chunk, placement }] : [];
        });
        pending.current = false;
        view.set({ topRowId: preferredRow ?? firstWaferInSight(model, pictured, time) });
        onPendingChange?.(false);
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [enabled, ready, model, placements, bars, view, domain, preferredRow, onPendingChange]);
  return cancel;
}

export function waferTimeTouches({ from, to }: { from: string; to: string }, [start, end]: readonly [number, number]) {
  const left = wallClockEpochMs(from), right = wallClockEpochMs(to);
  return left !== null && right !== null && left < end && right > start;
}
