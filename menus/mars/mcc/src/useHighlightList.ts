import { useCallback, useLayoutEffect, useMemo, useSyncExternalStore } from 'react';
import type { TimelineChunk, TimelineView } from '@ap/components';
import {
  highlightUsesWaferData, matchHighlightChunks, visitsOfTarget,
  type HighlightChunkRawMatch, type HighlightMatch, type HighlightTarget,
} from './barHighlight';
import type { MccSummary } from './summary';
import type { MccChunkPart } from './timelineLayers';
import type { MccWaferVisits } from './waferLinks';
import type { WaferLinkState } from './waferRows';
import {
  EMPTY_HIGHLIGHT_LIST,
  addHighlights,
  moveHighlight,
  recolorHighlight,
  removeHighlight,
  removeHighlights,
  setHighlightGrey,
  setHighlightOff,
  type AddHighlightsResult,
  type HighlightColor,
  type HighlightLine,
  type HighlightList,
} from './highlightList';

export function createHighlightState(view: TimelineView) {
  let state: { list: HighlightList; askedLineId?: string } = { list: EMPTY_HIGHLIGHT_LIST };
  let controller = new AbortController();
  const listeners = new Set<() => void>();
  const publish = (next: typeof state) => {
    state = next;
    for (const listener of listeners) listener();
  };
  const commit = (list: HighlightList, added: readonly HighlightLine[] = []) => {
    const before = state;
    const { signal } = controller;
    if (signal.aborted || list === before.list) return before.list;
    publish({ ...state, list });
    view.recordUndo?.(() => {
      if (signal.aborted) return;
      // Restore earlier intent only when this undo takes away the requested line.
      // That earlier line may itself be absent until the next undo.
      const askedLineId = added.some(line => line.id === state.askedLineId) ? before.askedLineId : state.askedLineId;
      publish({ list: before.list, askedLineId });
    }, signal);
    return list;
  };
  return {
    read: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    attachLocal: () => {
      if (controller.signal.aborted) controller = new AbortController();
      return () => { controller.abort(); };
    },
    actions: {
      select: (askedLineId: string) => {
        if (!controller.signal.aborted && state.askedLineId !== askedLineId) publish({ ...state, askedLineId });
      },
      addMany: (targets: readonly HighlightTarget[], legend?: Parameters<typeof addHighlights>[2]): AddHighlightsResult => {
        const result = addHighlights(state.list, targets, legend);
        commit(result.list, result.added);
        return result;
      },
      move: (id: string, beforeId: string | null) => commit(moveHighlight(state.list, id, beforeId)),
      recolor: (id: string, color: HighlightColor) => commit(recolorHighlight(state.list, id, color)),
      setOff: (id: string, off: boolean) => commit(setHighlightOff(state.list, id, off)),
      remove: (id: string) => commit(removeHighlight(state.list, id)),
      removeMany: (ids: readonly string[]) => commit(removeHighlights(state.list, ids)),
      setGrey: (grey: boolean) => commit(setHighlightGrey(state.list, grey)),
    },
  };
}

export function useHighlightList(view: TimelineView, retained?: ReturnType<typeof createHighlightState>) {
  const store = useMemo(() => retained ?? createHighlightState(view), [retained, view]);
  useLayoutEffect(() => retained ? undefined : store.attachLocal(), [retained, store]);
  const state = useSyncExternalStore(store.subscribe, store.read, store.read);
  return { ...state, ...store.actions };
}

export function useHighlightMatcher(
  chunks: readonly TimelineChunk[],
  parts: ReadonlyMap<string, MccChunkPart> | undefined,
  kinds: MccSummary['kinds'],
  visits: MccWaferVisits | null,
  waferChunks: ReadonlyMap<string, WaferLinkState>,
  waferDenied: boolean,
) {
  const barMatchCache = useMemo(
    () => new Map<string, HighlightMatch>(),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- cache resets when bar data changes
    [chunks, parts, kinds],
  );
  const waferMatchCache = useMemo(
    () => new Map<string, HighlightMatch>(),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- cache resets when wafer link data changes
    [chunks, visits, waferChunks, waferDenied],
  );
  const perChunkBarCache = useMemo(
    () => new WeakMap<TimelineChunk, Map<string, { part: MccChunkPart | undefined; raw: HighlightChunkRawMatch }>>(),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- per-chunk cache survives new chunks arriving for the same kinds table
    [kinds],
  );
  const perChunkWaferCache = useMemo(
    () => new WeakMap<TimelineChunk, Map<string, { part: WaferLinkState | undefined; raw: HighlightChunkRawMatch }>>(),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- per-chunk wafer cache survives new chunks arriving for the same visit list
    [visits, waferDenied],
  );
  return useCallback((line: HighlightLine): HighlightMatch => {
    const { field, value } = line.target;
    const key = `${field}\0${value}`;
    const usesWafer = highlightUsesWaferData(field);
    const cache = usesWafer ? waferMatchCache : barMatchCache;
    const cached = cache.get(key);
    if (cached) return cached;
    const matchingVisits = usesWafer ? new Set(visits ? visitsOfTarget(visits, line.target) : []) : null;
    const getCachedChunk = (chunk: TimelineChunk): HighlightChunkRawMatch | undefined => {
      if (usesWafer) {
        const entry = perChunkWaferCache.get(chunk)?.get(key);
        const currentPart = waferChunks.get(chunk.key);
        return entry && entry.part === currentPart ? entry.raw : undefined;
      }
      const entry = perChunkBarCache.get(chunk)?.get(key);
      const currentPart = parts?.get(chunk.key);
      return entry && entry.part === currentPart ? entry.raw : undefined;
    };
    const setCachedChunk = (chunk: TimelineChunk, raw: HighlightChunkRawMatch) => {
      if (usesWafer) {
        let map = perChunkWaferCache.get(chunk);
        if (!map) { map = new Map(); perChunkWaferCache.set(chunk, map); }
        map.set(key, { part: waferChunks.get(chunk.key), raw });
      } else {
        let map = perChunkBarCache.get(chunk);
        if (!map) { map = new Map(); perChunkBarCache.set(chunk, map); }
        map.set(key, { part: parts?.get(chunk.key), raw });
      }
    };
    const match = matchHighlightChunks(chunks, (chunk, index) => {
      if (matchingVisits) {
        const part = waferChunks.get(chunk.key);
        if (part?.status !== 'ready') return false;
        const { links } = part;
        for (let i = links.visitOffset[index] ?? 0; i < (links.visitOffset[index + 1] ?? 0); i++) {
          if (matchingVisits.has(links.visitOf[i] ?? -1)) return true;
        }
        return false;
      }
      const part = parts?.get(chunk.key);
      const kind = part?.status === 'ready' && kinds[part.data.columns.kind[index] ?? -1];
      return !!kind && (field === 'Module' ? kind.moduleId : kind.motion) === value;
    }, getCachedChunk, setCachedChunk);
    cache.set(key, match);
    return match;
  }, [barMatchCache, waferMatchCache, perChunkBarCache, perChunkWaferCache, chunks, parts, kinds, visits, waferChunks]);
}
