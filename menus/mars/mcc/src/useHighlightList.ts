import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { TimelineChunk, TimelinePaint, TimelineView } from '@ap/components';
import {
  highlightUsesWaferData, matchHighlightChunks, paintHighlights, waferTargetId,
  type HighlightChunkRawMatch, type HighlightMatch, type HighlightTarget, type PaintHighlightLine,
} from './barHighlight';
import { resolveHighlightTargetName } from './highlightLineView';
import type { MccSummary } from './summary';
import type { MccChunkPart } from './timelineLayers';
import type { MccWaferVisits } from './waferLinks';
import type { WaferLinkState } from './waferRows';
import {
  EMPTY_HIGHLIGHT_LIST,
  addHighlight,
  addHighlights,
  moveHighlight,
  recolorHighlight,
  removeHighlight,
  setHighlightGrey,
  setHighlightOff,
  type AddHighlightResult,
  type AddHighlightsResult,
  type HighlightColor,
  type HighlightLine,
  type HighlightList,
} from './highlightList';

export function useHighlightList(view: TimelineView) {
  const [list, setList] = useState<HighlightList>(EMPTY_HIGHLIGHT_LIST);
  const currentRef = useRef<HighlightList>(list);
  const controllerRef = useRef<AbortController | null>(null);
  if (controllerRef.current === null) controllerRef.current = new AbortController();

  useLayoutEffect(() => {
    const controller = controllerRef.current && !controllerRef.current.signal.aborted
      ? controllerRef.current
      : new AbortController();
    controllerRef.current = controller;
    return () => { controller.abort(); };
  }, [view]);

  const commit = useCallback((before: HighlightList, next: HighlightList) => {
    if (next === before) return before;
    currentRef.current = next;
    setList(next);
    const signal = controllerRef.current?.signal;
    if (signal && !signal.aborted) {
      view.recordUndo?.(() => {
        if (signal.aborted) return;
        currentRef.current = before;
        setList(before);
      }, signal);
    }
    return next;
  }, [view]);

  const add = useCallback((target: HighlightTarget): AddHighlightResult => {
    const before = currentRef.current;
    const result = addHighlight(before, target);
    commit(before, result.list);
    return result;
  }, [commit]);

  const addMany = useCallback((targets: readonly HighlightTarget[]): AddHighlightsResult => {
    const before = currentRef.current;
    const result = addHighlights(before, targets);
    commit(before, result.list);
    return result;
  }, [commit]);

  const move = useCallback((id: string, beforeId: string | null) => {
    const before = currentRef.current;
    return commit(before, moveHighlight(before, id, beforeId));
  }, [commit]);

  const recolor = useCallback((id: string, color: HighlightColor) => {
    const before = currentRef.current;
    return commit(before, recolorHighlight(before, id, color));
  }, [commit]);

  const setOff = useCallback((id: string, off: boolean) => {
    const before = currentRef.current;
    return commit(before, setHighlightOff(before, id, off));
  }, [commit]);

  const remove = useCallback((id: string) => {
    const before = currentRef.current;
    return commit(before, removeHighlight(before, id));
  }, [commit]);

  const setGrey = useCallback((grey: boolean) => {
    const before = currentRef.current;
    return commit(before, setHighlightGrey(before, grey));
  }, [commit]);

  return { list, add, addMany, move, recolor, setOff, remove, setGrey };
}

export function useHighlightPaint(
  list: HighlightList,
  base: TimelinePaint,
  chunks: readonly TimelineChunk[],
  parts: ReadonlyMap<string, MccChunkPart> | undefined,
  kinds: MccSummary['kinds'],
  modules: ReadonlyMap<string, MccSummary['modules'][number]>,
  visits: MccWaferVisits | null,
  waferChunks: ReadonlyMap<string, WaferLinkState>,
  waferDenied: boolean,
  greyLabel = '',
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
  const getLineMatch = useCallback((line: HighlightLine): HighlightMatch => {
    const { field, value } = line.target;
    const key = `${field}\0${value}`;
    const usesWafer = highlightUsesWaferData(field);
    const cache = usesWafer ? waferMatchCache : barMatchCache;
    const cached = cache.get(key);
    if (cached) return cached;
    const matchingVisits = usesWafer ? new Set<number>() : null;
    if (matchingVisits) {
      visits?.visits.forEach((visit, i) => {
        if ((field === 'wafer' ? waferTargetId(visit) : visit.lotId) === value) matchingVisits.add(i);
      });
    }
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

  const painted = useMemo(() => {
    if (!list.lines.length && !list.grey) return undefined;
    const paintLines: PaintHighlightLine[] = [];
    for (const line of list.lines) {
      if (highlightUsesWaferData(line.target.field) && waferDenied) continue;
      const name = resolveHighlightTargetName(line.target, modules, visits, waferDenied);
      if (name === null) continue;
      paintLines.push({
        id: line.id,
        label: `${line.target.field} ${name}`,
        color: line.color,
        off: line.off,
        match: getLineMatch(line),
      });
    }
    if (!paintLines.some(line => !line.off) && !list.grey) return undefined;
    return paintHighlights(base, paintLines, list.grey, greyLabel);
  }, [list, waferDenied, modules, visits, getLineMatch, base, greyLabel]);

  return { painted, getLineMatch };
}
