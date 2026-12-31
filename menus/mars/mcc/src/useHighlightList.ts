import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { TimelineView } from '@ap/components';
import type { HighlightTarget } from './barHighlight';
import {
  EMPTY_HIGHLIGHT_LIST,
  addHighlight,
  moveHighlight,
  recolorHighlight,
  removeHighlight,
  setHighlightGrey,
  setHighlightOff,
  type AddHighlightResult,
  type HighlightColor,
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

  return { list, add, move, recolor, setOff, remove, setGrey };
}
