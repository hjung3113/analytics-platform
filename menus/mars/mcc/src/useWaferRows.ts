import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { TimelinePlacement, TimelineRows, TimelineView } from '@ap/components';
import { isLostRead, serializeGlobal, wallClockEpochMs, type ApiResponse, type ColumnarRows } from '@ap/contracts';
import { useEndpointRefreshEpoch, usePlatformSelector, useProtectedChunks, useScopeValidationId, type ProtectedChunkPart } from '@ap/kernel';
import { mcc } from './endpoints';
import type { MccSummary } from './summary';
import type { MccChunkPart } from './timelineLayers';
import { buildWaferRows, firstWaferInSight, readWaferChunk, readWaferLinks, type WaferChunk, type WaferLinkState } from './waferRows';
import type { useCompareVisits } from './compare/useCompareReads';

type LinkPart = ProtectedChunkPart<ColumnarRows, ColumnarRows>;
const emptyColumns: ColumnarRows = { count: 0, columns: {} };
const emptyRows: TimelineRows['rows'] = [];
const emptyPlacements: TimelineRows['placements'] = new Map();
const emptyFailed: NonNullable<TimelineRows['failed']> = [];
const emptyChunks: ReadonlyMap<string, WaferLinkState> = new Map();
const noKeys: readonly string[] = [];

const STATE_BY_STATUS: Record<Exclude<WaferLinkState['status'], 'ready'>, WaferLinkState> = {
  loading: { status: 'loading' },
  'visits-failed': { status: 'visits-failed' },
  'links-failed': { status: 'links-failed' },
  'missing-visit': { status: 'missing-visit' },
  denied: { status: 'denied' },
};

export type WaferSurfaceRead = {
  readonly chunks: ReadonlyMap<string, WaferLinkState>;
  readonly lost: readonly string[];
  readonly retryable: readonly string[];
  readonly tooLarge: readonly string[];
  readonly changed: boolean;
};

export const EMPTY_WAFER_SURFACE_READ: WaferSurfaceRead = {
  chunks: emptyChunks,
  lost: noKeys,
  retryable: noKeys,
  tooLarge: noKeys,
  changed: false,
};

/** A failed read may be asked again unless `isLostRead` says the answer will stay the same. */
export const canRetryRead = (response: Pick<ApiResponse<unknown>, 'outcome' | 'recovery'> | null | undefined): boolean =>
  !isLostRead(response ?? null);

function sameChunkMap(a: ReadonlyMap<string, WaferLinkState>, b: ReadonlyMap<string, WaferLinkState>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const [key, value] of a) {
    if (b.get(key) !== value) return false;
  }
  return true;
}

/** Keeps the previous chunk map identity while every key maps to the exact same state object. */
export function useStableWaferChunks(next: ReadonlyMap<string, WaferLinkState>): ReadonlyMap<string, WaferLinkState> {
  const [held, setHeld] = useState(next);
  if (sameChunkMap(held, next)) return held;
  setHeld(next);
  return next;
}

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
  choice?: string,
  anchor?: string,
  menu?: string,
  linkedHighlight = false,
  extraChunks?: readonly string[],
) {
  const [attempts, setAttempts] = useState<ReadonlyMap<string, number>>(() => new Map());
  const [completed, setCompleted] = useState<{ identity: string; keys: readonly string[] }>();
  const keep = completed?.identity === identity ? completed.keys : noKeys;
  const visitDenial = visits.read.status === 'denied' ? visits.read.response : undefined;
  const extraSet = useMemo(() => new Set(extraChunks), [extraChunks]);
  const wantedId = summary.chunks
    .filter(({ key }) => enabled || linkedHighlight || key === choice || key === anchor || key === menu || extraSet.has(key))
    .map(({ key }) => key)
    .join('\0');
  const wanted = useMemo(() => new Set(wantedId ? wantedId.split('\0') : []), [wantedId]);
  const descriptors = useMemo(() => visitDenial ? [] : summary.chunks
    .filter(({ key }) => wanted.has(key) || keep.includes(key))
    .map(({ key, params }) => ({ key, params, readId: JSON.stringify([identity, key, attempts.get(key) ?? 0]) })),
  [visitDenial, summary.chunks, wanted, keep, attempts, identity]);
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
  const denied: ApiResponse<ColumnarRows> | undefined = visitDenial ??
    (linkRead.status === 'denied' ? linkRead.response : undefined);
  // Keep the descriptors of completed reads under the same identity. The kernel owns their results.
  const readKeys = denied ? noKeys : descriptors.filter(({ key }) => {
    const status = linkParts.get(key)?.status;
    return status === 'ready' || status === 'failed';
  }).map(({ key }) => key);
  if (readKeys.length !== keep.length || readKeys.some((key, index) => key !== keep[index])) {
    setCompleted({ identity, keys: readKeys });
  }
  const answer = denied ? null : visits.visits;
  const model = useMemo(() => enabled && answer ? buildWaferRows(answer, lang) : null, [enabled, answer, lang]);
  const visitUnavailable = visits.status === 'visits-failed' ? 'visits-failed' : 'loading';
  // Reads each pair of bodies once. Without a visit list only an unusable link answer can be told, so its state is kept apart from the list's.
  const readBodies = useMemo(() => {
    const cache = new WeakMap<MccChunkPart, { part: LinkPart; result: WaferChunk | WaferLinkState }>();
    return (bar: Extract<MccChunkPart, { status: 'ready' }>, part: Extract<LinkPart, { status: 'ready' }>): WaferChunk | WaferLinkState => {
      const entry = cache.get(bar);
      if (entry?.part === part) return entry.result;
      const result = model ? readWaferChunk(bar.data, model, part) : readWaferLinks(bar.data.chunk, answer, part);
      cache.set(bar, { part, result });
      return result;
    };
  }, [answer, model]);
  const join = useCallback((bar: Extract<MccChunkPart, { status: 'ready' }>, part: LinkPart | undefined, changed: boolean): WaferChunk | WaferLinkState => {
    if (changed) return STATE_BY_STATUS['links-failed'];
    if (denied) return STATE_BY_STATUS.denied;
    if (part?.status === 'failed') return STATE_BY_STATUS['links-failed'];
    const read = part?.status === 'ready' ? readBodies(bar, part) : STATE_BY_STATUS.loading;
    // One failure is enough to know that the names cannot be shown: a read still on its way never hides it.
    return !answer && read.status !== 'links-failed' ? STATE_BY_STATUS[visitUnavailable] : read;
  }, [readBodies, answer, denied, visitUnavailable]);
  const picture = useMemo(() => {
    const chunks = new Map<string, WaferLinkState>();
    const placements = new Map<string, TimelinePlacement>();
    const failures: { from: number; to: number }[] = enabled && denied ? [{ from: domain[0], to: domain[1] }] : [];
    for (const { key } of descriptors) {
      const bar = bars?.get(key);
      if (bar?.status !== 'ready') continue;
      const result = join(bar, linkParts.get(key), versionChanged.has(key));
      chunks.set(key, result);
      if (!enabled || !wanted.has(key)) continue;
      if ('placement' in result) placements.set(key, result.placement);
      if (result.status === 'visits-failed' || result.status === 'links-failed' || result.status === 'missing-visit') {
        const { from, to } = bar.data.chunk;
        failures.push({ from, to });
      }
    }
    return {
      rows: { rows: model?.rows ?? emptyRows, placements: enabled ? placements : emptyPlacements, failed: enabled ? failures : emptyFailed },
      chunks,
    };
  }, [enabled, bars, join, linkParts, descriptors, model, denied, domain, wanted, versionChanged]);

  const readOf = useCallback((keys: readonly string[]): WaferSurfaceRead => {
    if (keys.length === 0) return EMPTY_WAFER_SURFACE_READ;
    const chunks = new Map<string, WaferLinkState>();
    const lost: string[] = [];
    const retryable: string[] = [];
    const tooLarge: string[] = [];
    let changed = false;
    const seen = new Set<string>();
    for (const key of keys) {
      if (seen.has(key)) continue;
      seen.add(key);
      const link = linkParts.get(key);
      const changedKey = versionChanged.has(key);
      let isLost = false;
      if (changedKey) {
        changed = true;
      } else if (link?.status === 'failed') {
        isLost = true;
      }
      const bar = bars?.get(key);
      if (bar?.status === 'ready') {
        const result = join(bar, link, changedKey);
        chunks.set(key, result);
        if (result.status === 'missing-visit') {
          changed = true;
        } else if (result.status === 'links-failed' && !changedKey) {
          isLost = true;
        }
      }
      if (isLost) {
        lost.push(key);
        if (link?.status === 'failed' && link.response.outcome === 'too_large') {
          tooLarge.push(key);
        } else if (canRetryRead(link?.status === 'failed' || link?.status === 'ready' ? link.response : null)) {
          retryable.push(key);
        }
      }
    }
    return { chunks, lost, retryable, tooLarge, changed };
  }, [bars, join, linkParts, versionChanged]);

  const retry = (keys: readonly string[]) => {
    // A bad join can come from an HTTP success. Rebind just those descriptors to request them again too.
    const reread: string[] = [];
    for (const key of keys) {
      const part = linkParts.get(key);
      if (part?.status === 'failed') {
        linkRead.retry(JSON.stringify([identity, key, attempts.get(key) ?? 0]));
      } else if (part?.status === 'ready') {
        reread.push(key);
      }
    }
    if (reread.length) setAttempts(current => {
      const next = new Map(current);
      for (const key of reread) next.set(key, (current.get(key) ?? 0) + 1);
      return next;
    });
  };
  /** Asks again for one window that its owner needs, and only when its last answer cannot be used and another may differ. */
  const retryWindow = (key: string) => {
    const bar = bars?.get(key), part = linkParts.get(key);
    const joined = bar?.status === 'ready' && part?.status === 'ready' ? join(bar, part, false).status : undefined;
    if (joined === 'missing-visit') visits.read.retry();
    else visits.retry?.();
    // Only this hook knows that a good answer does not join. Whether a failure may be asked again is the read's own, current state.
    if (joined === 'missing-visit' || joined === 'links-failed') retry([key]);
    else linkRead.retry(JSON.stringify([identity, key, attempts.get(key) ?? 0]));
  };
  const retryAccess = () => {
    linkRead.retry();
    visits.read.retry();
  };
  return { ...picture, model, denied, linkParts, versionChanged, readOf, retry, retryWindow, retryAccess };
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
