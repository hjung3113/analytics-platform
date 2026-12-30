import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { TimelineRows, TimelineView } from '@ap/components';
import { serializeGlobal, wallClockEpochMs, type ApiResponse, type ColumnarRows } from '@ap/contracts';
import { useEndpointRefreshEpoch, usePlatformSelector, useProtectedChunks, useScopeValidationId, type ProtectedChunkPart } from '@ap/kernel';
import { mcc } from './endpoints';
import type { MccSummary } from './summary';
import type { MccChunkPart } from './timelineLayers';
import { buildWaferRows, firstWaferInSight, readWaferChunk, type WaferChunk } from './waferRows';
import type { useCompareVisits } from './compare/useCompareReads';

type LinkPart = ProtectedChunkPart<ColumnarRows, ColumnarRows>;
const emptyColumns: ColumnarRows = { count: 0, columns: {} };
const emptyRows: TimelineRows = { rows: [], placements: new Map() };
const emptyChunks = new Map<string, WaferChunk>();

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
) {
  const [attempts, setAttempts] = useState<ReadonlyMap<string, number>>(() => new Map());
  // Keep a completed batch in the protected store when switching basis. A partial or outdated batch has no work while off.
  const [retained, setRetained] = useState<string>();
  const keep = retained === identity;
  const active = enabled || keep;
  const descriptors = useMemo(() => active ? summary.chunks.map(({ key, params }) => ({
    key: JSON.stringify([key, attempts.get(key) ?? 0]), params,
  })) : [], [active, summary.chunks, attempts]);
  const linkRead = useProtectedChunks(mcc.waferLinks, {
    chunks: descriptors, first, decode: data => data, empty: emptyColumns,
    alsoInvalidatedBy: [mcc.summary.id],
  });
  const linkParts = linkRead.status === 'open' ? linkRead.parts : undefined;
  const completed = active && descriptors.length > 0 && descriptors.every(({ key }) => linkParts?.get(key)?.status === 'ready');
  if (enabled && completed && !keep) setRetained(identity);
  else if (keep && !completed) setRetained(undefined);
  const denied: ApiResponse<ColumnarRows> | undefined = visits.read.status === 'denied' ? visits.read.response
    : linkRead.status === 'denied' ? linkRead.response : undefined;
  const visitStatus = visits.status;
  const answer = denied || !active ? null : visits.visits;
  const model = useMemo(() => answer && buildWaferRows(answer, lang), [answer, lang]);
  const join = useMemo(() => {
    const cache = new WeakMap<MccChunkPart, { part: LinkPart; result: WaferChunk }>();
    return (bar: Extract<MccChunkPart, { status: 'ready' }>, part: LinkPart | undefined): WaferChunk => {
      const unavailable = denied ? 'denied' : visitStatus === 'visits-failed' ? 'visits-failed' : 'loading';
      if (!part || part.status === 'reading' || part.status === 'waiting') return readWaferChunk(bar.data, model, undefined, unavailable);
      const entry = cache.get(bar);
      if (entry?.part === part) return entry.result;
      const result = readWaferChunk(bar.data, model, part, unavailable);
      cache.set(bar, { part, result });
      return result;
    };
  }, [denied, model, visitStatus]);
  const picture = useMemo(() => {
    if (!active) return { rows: emptyRows, chunks: emptyChunks, failures: [], needsSummary: false, lost: [] };
    const chunks = new Map<string, WaferChunk>();
    const placements = new Map(emptyRows.placements);
    const failures: { from: number; to: number }[] = [];
    const lost: string[] = [];
    let needsSummary = false;
    for (const [index, { key }] of summary.chunks.entries()) {
      const bar = bars?.get(key);
      if (bar?.status !== 'ready') continue;
      const descriptor = descriptors[index];
      const link = descriptor && linkParts?.get(descriptor.key);
      const result = join(bar, link);
      chunks.set(key, result);
      if (result.status === 'ready') placements.set(key, result.placement);
      if (result.status === 'visits-failed' || result.status === 'links-failed' || result.status === 'missing-visit') {
        const { from, to } = bar.data.chunk;
        failures.push({ from, to });
        if (result.status === 'missing-visit' || link?.status === 'failed' && link.response.message === 'chunk_version_changed') {
          needsSummary = true;
        } else if (result.status === 'links-failed') {
          lost.push(key);
        }
      }
    }
    return { rows: { rows: model?.rows ?? emptyRows.rows, placements }, chunks, failures, needsSummary, lost };
  }, [active, summary.chunks, bars, join, linkParts, descriptors, model]);

  const retry = (keys: readonly string[]) => {
    // A bad join can come from an HTTP success. Rebind just those descriptors to request them again too.
    const reread: string[] = [];
    for (const key of keys) {
      const id = JSON.stringify([key, attempts.get(key) ?? 0]);
      const part = linkParts?.get(id);
      if (part?.status === 'failed' && part.response.outcome !== 'too_large') linkRead.retry(id);
      else reread.push(key);
    }
    if (reread.length) setAttempts(current => {
      const next = new Map(current);
      for (const key of reread) next.set(key, (current.get(key) ?? 0) + 1);
      return next;
    });
  };
  return { ...picture, model, denied, retry, visitStatus };
}

export function useWaferStart(
  enabled: boolean,
  model: ReturnType<typeof buildWaferRows> | null,
  placements: TimelineRows['placements'],
  bars: ReadonlyMap<string, MccChunkPart> | undefined,
  view: TimelineView,
  domain: readonly [number, number],
  ready: boolean,
) {
  const pending = useRef(false);
  const previous = useRef<boolean | undefined>(undefined);
  useLayoutEffect(() => {
    const switchedOn = previous.current === false;
    previous.current = enabled;
    if (!enabled) return;
    const remembered = view.get().topRowId;
    pending.current = switchedOn || remembered === null || !remembered.startsWith('["wafer",') &&
      remembered !== 'wafer-none' && remembered !== 'wafer-unknown';
    const stop = view.onMove(move => {
      if (move.phase === 'start' && move.by === 'person') pending.current = false;
    });
    return () => { pending.current = false; stop(); };
  }, [enabled, view]);
  useLayoutEffect(() => {
    if (!enabled || !pending.current || !ready || !model) return;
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
        view.set({ topRowId: firstWaferInSight(model, pictured, time) });
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [enabled, ready, model, placements, bars, view, domain]);
  return useCallback(() => { pending.current = false; }, []);
}

export function waferTimeTouches({ from, to }: { from: string; to: string }, [start, end]: readonly [number, number]) {
  const left = wallClockEpochMs(from), right = wallClockEpochMs(to);
  return left !== null && right !== null && left < end && right > start;
}
