import {
  useCallback,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { isFocusUnclaimed, readMotionTiming, subscribeMotion } from '@ap/ui';
import { computeReorderDragLayout, type ReorderRowGeometry } from './reorderLayout';
import { useHandleDrag } from './useHandleDrag';

const DRAG_THRESHOLD_PX = 4;
const EDGE_SCROLL_ZONE_PX = 32;
const EDGE_SCROLL_MAX_STEP_PX = 12;

export type ListReorderOptions = {
  ids: readonly string[];
  onMove: (id: string, toIndex: number) => void;
  /** Lift the dragged row, slide displaced rows aside, and animate drop and programmatic moves. */
  animate?: boolean;
};

export type ListReorderRow = {
  /** True while this row's handle is held or being dragged. */
  dragging: boolean;
  /** The side of this row on which the dragged row will land, else null. */
  insertion: 'before' | 'after' | null;
  /** Attach to the row element (measurement for drag target, motion, and Alt+ArrowUp/Down). */
  rowProps: {
    ref: (node: HTMLElement | null) => void;
    onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
  };
  /** Attach to the drag handle element (omit if the list has no drag handle). */
  handleProps: {
    ref: (node: HTMLElement | null) => (() => void) | undefined;
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  };
  /** Attach to the move-up button. */
  upProps: {
    ref: (node: HTMLButtonElement | null) => void;
    disabled: boolean;
    onClick: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  };
  /** Attach to the move-down button. */
  downProps: {
    ref: (node: HTMLButtonElement | null) => void;
    disabled: boolean;
    onClick: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  };
};

export type ListReorder = {
  /** Per-row state and props for `id`. */
  row: (id: string) => ListReorderRow;
  /** Commit an explicit move of `id` to `toIndex`, raising that row during motion. */
  move: (id: string, toIndex: number) => void;
  /** End an active drag without committing a move. */
  cancel: () => void;
};

type DragState = {
  id: string;
  started: boolean;
  overIndex: number | null;
};

type ActiveDrag = {
  id: string;
  grabOffset: number;
  lastClientY: number;
  targetIndex: number;
};

/** A move that a person asked for from `node`. The commit that follows spends it, whatever comes of it. */
type FocusPlan = { id: string; node: HTMLElement; held: boolean; dir: 'up' | 'down'; before: readonly string[] };

const TEXT_INPUT = 'textarea, select, input:not([type=checkbox], [type=radio], [type=button], [type=submit], [type=reset])';

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

function isPermutation(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length || a.length < 2) return false;
  const set = new Set(a);
  return set.size === b.length && b.every(id => set.has(id));
}

function parseTranslateY(transform: string | undefined): number {
  if (!transform || transform === 'none') return 0;
  const m = /^matrix(3d)?\(([^)]+)\)$/.exec(transform);
  if (m?.[2]) {
    const parts = m[2].split(',');
    const ty = Number(parts[m[1] ? 13 : 5]);
    return Number.isFinite(ty) ? ty : 0;
  }
  const t = /(?:translate3d\([^,]+,|translateY\()\s*([+-]?\d*\.?\d+)px/.exec(transform);
  const ty = t?.[1] !== undefined ? Number(t[1]) : 0;
  return Number.isFinite(ty) ? ty : 0;
}

function formatTranslateY(offset: number): string {
  return Math.abs(offset) < 0.01 ? '' : `translate3d(0, ${offset}px, 0)`;
}

function parentOriginY(node: HTMLElement): number {
  const origin = (node.offsetParent as HTMLElement | null) ?? node.parentElement;
  if (!origin) return 0;
  const doc = node.ownerDocument;
  const scroll = origin === doc.body || origin === doc.documentElement ? 0 : origin.scrollTop;
  return origin.getBoundingClientRect().top + origin.clientTop - scroll;
}

function findScrollContainer(start: HTMLElement): HTMLElement | null {
  const doc = start.ownerDocument;
  const view = doc.defaultView;
  if (!view) return null;
  let node = start.parentElement;
  while (node && node !== doc.body && node !== doc.documentElement && node !== doc.scrollingElement) {
    const overflowY = view.getComputedStyle(node).overflowY;
    if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') {
      return node.scrollHeight > node.clientHeight ? node : null;
    }
    node = node.parentElement;
  }
  return null;
}

function edgeScrollDelta(scroller: HTMLElement, clientY: number): number {
  const rect = scroller.getBoundingClientRect();
  if (rect.height <= 0) return 0;
  const edge = Math.min(EDGE_SCROLL_ZONE_PX, rect.height / 4);
  if (edge <= 0) return 0;
  const maxScroll = scroller.scrollHeight - scroller.clientHeight;
  if (clientY < rect.top + edge && scroller.scrollTop > 0) {
    const ratio = Math.min(1, Math.max(0, (rect.top + edge - clientY) / edge));
    return -Math.max(1, Math.ceil(ratio * EDGE_SCROLL_MAX_STEP_PX));
  }
  if (clientY > rect.bottom - edge && scroller.scrollTop < maxScroll) {
    const ratio = Math.min(1, Math.max(0, (clientY - (rect.bottom - edge)) / edge));
    return Math.max(1, Math.ceil(ratio * EDGE_SCROLL_MAX_STEP_PX));
  }
  return 0;
}

/** Shared pointer-drag, button, and Alt+ArrowUp/Down reordering mechanics for an ordered list of ids. */
export function useListReorder({ ids, onMove, animate = false }: ListReorderOptions): ListReorder {
  const drag = useHandleDrag();
  const { stop } = drag;
  const [dragState, setDragState] = useState<DragState | null>(null);

  const idsRef = useRef(ids);
  const prevIdsRef = useRef(ids);
  const onMoveRef = useRef(onMove);
  const activeDragIds = useRef<readonly string[] | null>(null);

  const focusPlan = useRef<FocusPlan | null>(null);
  // A caller that declines a move renders nothing, so a plan brings its own commit.
  const [, commitPlan] = useReducer((count: number) => count + 1, 0);

  const rowNodes = useRef(new Map<string, HTMLElement>());
  const upButtons = useRef(new Map<string, HTMLButtonElement>());
  const downButtons = useRef(new Map<string, HTMLButtonElement>());

  const rowRefCache = useRef(new Map<string, (node: HTMLElement | null) => void>());
  const upRefCache = useRef(new Map<string, (node: HTMLButtonElement | null) => void>());
  const downRefCache = useRef(new Map<string, (node: HTMLButtonElement | null) => void>());

  // Motion state (used only when `animate` is true): only last natural tops/targets, active drag, and raised row.
  const activeDragRef = useRef<ActiveDrag | null>(null);
  const raisedIdRef = useRef<string | null>(null);
  const expectedMoveRef = useRef<{ id: string; before: readonly string[] } | null>(null);
  const lastTopsRef = useRef(new Map<string, number>());
  const lastTargetsRef = useRef(new Map<string, number>());
  const timingRef = useRef<{ durationMs: number; easing: string } | null>(null);
  const resizeObserverRef = useRef<ResizeObserver | null>(null);
  const scheduleDragPlaceRef = useRef<(() => void) | null>(null);

  const getTiming = useCallback(() => {
    if (!timingRef.current) timingRef.current = readMotionTiming('base', 'standard');
    return timingRef.current;
  }, []);

  /**
   * Single placement rule: compute every row's target anew from live natural geometry (`offsetTop`, `offsetHeight`),
   * order, and pointer; transition each changed row from its current seen position to its target.
   */
  const place = useCallback(() => {
    const currentIds = idsRef.current;
    const activeDrag = activeDragRef.current;
    const raisedId = activeDrag ? activeDrag.id : raisedIdRef.current;
    const { durationMs, easing } = getTiming();
    const transitionValue = durationMs > 0 ? `transform ${durationMs}ms ${easing}` : 'none';

    // 1. Batch all DOM reads before any writes.
    const rows: ReorderRowGeometry[] = [];
    const nodes = new Map<string, HTMLElement>();
    const currentTransforms = new Map<string, number>();
    let originY = 0;
    let firstNode: HTMLElement | null = null;

    for (const itemId of currentIds) {
      const node = rowNodes.current.get(itemId);
      if (!node) continue;
      if (!firstNode) {
        firstNode = node;
        if (activeDrag) originY = parentOriginY(node);
      }
      nodes.set(itemId, node);
      rows.push({ id: itemId, top: node.offsetTop, height: node.offsetHeight });
      const raw = node.ownerDocument.defaultView?.getComputedStyle(node).transform;
      currentTransforms.set(itemId, parseTranslateY(raw));
    }

    // 2. Target offset for every row.
    let targets: ReadonlyMap<string, number> | null = null;
    if (activeDrag) {
      const draggedRow = rows.find(r => r.id === activeDrag.id);
      if (draggedRow) {
        const pointerLocalY = activeDrag.lastClientY - originY;
        const pointerOffset = (pointerLocalY - activeDrag.grabOffset) - draggedRow.top;
        const layout = computeReorderDragLayout(rows, activeDrag.id, pointerOffset);
        activeDrag.targetIndex = layout.targetIndex;
        targets = layout.offsets;
      }
    }

    // 3. Apply raise, hold unchanged transitions, and stage changed rows at their seen offset.
    const toTransition: { node: HTMLElement; target: number }[] = [];
    const nextTops = new Map<string, number>();
    const nextTargets = new Map<string, number>();

    for (const row of rows) {
      const node = nodes.get(row.id);
      if (!node) continue;
      const target = targets?.get(row.id) ?? 0;
      const isDragged = activeDrag?.id === row.id;
      const isRaised = row.id === raisedId;

      node.style.zIndex = isRaised ? '10' : '';
      node.style.position = isRaised ? 'relative' : '';
      node.style.willChange = isDragged ? 'transform' : '';

      const prevTop = lastTopsRef.current.get(row.id);
      const prevTarget = lastTargetsRef.current.get(row.id) ?? 0;
      const currentTransform = currentTransforms.get(row.id) ?? 0;

      nextTops.set(row.id, row.top);
      nextTargets.set(row.id, target);

      if (isDragged) {
        node.style.transition = 'none';
        node.style.transform = formatTranslateY(target);
        continue;
      }

      if (
        prevTop !== undefined
        && Math.abs(prevTop - row.top) <= 0.5
        && Math.abs(prevTarget - target) <= 0.5
        && durationMs > 0
      ) {
        continue;
      }

      if (prevTop === undefined || durationMs <= 0) {
        node.style.transition = 'none';
        node.style.transform = formatTranslateY(target);
        continue;
      }

      const seen = prevTop + currentTransform - row.top;
      if (Math.abs(seen - target) > 0.5) {
        node.style.transition = 'none';
        node.style.transform = formatTranslateY(seen);
        toTransition.push({ node, target });
      } else {
        node.style.transition = 'none';
        node.style.transform = formatTranslateY(target);
      }
    }

    // 4. Flush once, then start transitions to target.
    if (toTransition.length > 0 && firstNode) {
      void firstNode.offsetHeight;
      for (const { node, target } of toTransition) {
        node.style.transition = transitionValue;
        node.style.transform = formatTranslateY(target);
      }
    }

    lastTopsRef.current = nextTops;
    lastTargetsRef.current = nextTargets;
  }, [getTiming]);

  useLayoutEffect(() => {
    if (!animate) return;
    timingRef.current = readMotionTiming('base', 'standard');
    const unsubscribe = subscribeMotion(() => {
      timingRef.current = readMotionTiming('base', 'standard');
      place();
    });
    const RO = typeof ResizeObserver === 'function' ? ResizeObserver : null;
    const ro = RO
      ? new RO(() => {
          if (activeDragRef.current) {
            scheduleDragPlaceRef.current?.();
          } else {
            for (const [itemId, node] of rowNodes.current) {
              if (lastTopsRef.current.has(itemId)) lastTopsRef.current.set(itemId, node.offsetTop);
            }
          }
        })
      : null;
    resizeObserverRef.current = ro;
    if (ro) {
      for (const node of rowNodes.current.values()) ro.observe(node);
    }
    return () => {
      unsubscribe();
      ro?.disconnect();
      resizeObserverRef.current = null;
    };
  }, [animate, place]);

  useLayoutEffect(() => {
    const prevIds = prevIdsRef.current;
    const idsChanged = !sameIds(prevIds, ids);
    prevIdsRef.current = ids;
    idsRef.current = ids;
    onMoveRef.current = onMove;

    if (activeDragIds.current !== null && !sameIds(activeDragIds.current, ids)) {
      stop();
    }

    if (animate) {
      const expected = expectedMoveRef.current;
      expectedMoveRef.current = null;
      if (idsChanged) {
        if (
          expected
          && isPermutation(expected.before, ids)
          && expected.before.indexOf(expected.id) !== ids.indexOf(expected.id)
        ) {
          raisedIdRef.current = expected.id;
        } else {
          raisedIdRef.current = null;
        }
      }
      place();
    }
  });

  const commitMove = useCallback((id: string, toIndex: number) => {
    const current = idsRef.current;
    const from = current.indexOf(id);
    const to = Math.max(0, Math.min(current.length - 1, toIndex));
    if (from >= 0 && to !== from) {
      if (animate) expectedMoveRef.current = { id, before: current };
      onMoveRef.current(id, to);
    }
  }, [animate]);

  const moveFrom = (node: HTMLElement, id: string, toIndex: number, dir: 'up' | 'down') => {
    focusPlan.current = { id, node, held: node.ownerDocument.activeElement === node, dir, before: idsRef.current };
    commitPlan();
    commitMove(id, toIndex);
  };

  // A commit that hides or removes the list does not run the effect below: the plan ends with the list.
  useLayoutEffect(() => () => { focusPlan.current = null; }, []);

  // Focus comes back only if this very commit moved the row and took focus from the control that asked for it.
  useLayoutEffect(() => {
    const plan = focusPlan.current;
    focusPlan.current = null;
    if (!plan?.held || sameIds(plan.before, ids)) return;
    const { id, node, dir } = plan;
    const doc = node.ownerDocument;
    if (doc.activeElement === node ? !node.matches(':disabled') : !isFocusUnclaimed(doc)) return;
    const up = upButtons.current.get(id);
    const down = downButtons.current.get(id);
    [node, ...(dir === 'up' ? [up, down] : [down, up])]
      .find(each => each?.isConnected && !each.matches(':disabled'))?.focus();
  });

  const startDrag = useCallback(
    (id: string, event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0 || (Boolean(event.pointerType) && event.isPrimary === false)) return;
      const startIndex = idsRef.current.indexOf(id);
      if (startIndex < 0) return;
      const handle = event.currentTarget;
      const ownerDoc = handle.ownerDocument;
      const ownerWindow = ownerDoc.defaultView;
      if (!ownerWindow) return;

      event.preventDefault();
      const pointerId = event.pointerId;
      const startX = event.clientX;
      const startY = event.clientY;
      let started = false;
      let targetIndex = startIndex;
      let lastClientY = startY;
      let scrollFrameId: number | null = null;
      let placeFrameId: number | null = null;
      let scrollListening = false;

      const rowNode = rowNodes.current.get(id) ?? handle;
      const grabOffset = animate
        ? (startY - parentOriginY(rowNode)) - (rowNode.offsetTop + parseTranslateY(ownerWindow.getComputedStyle(rowNode).transform))
        : 0;

      const overIndex = (clientY: number): number => {
        const current = idsRef.current;
        if (current.length === 0) return 0;
        let lastMeasured = -1;
        for (let i = 0; i < current.length; i++) {
          const itemId = current[i];
          const node = itemId === undefined ? undefined : rowNodes.current.get(itemId);
          if (!node) continue;
          lastMeasured = i;
          if (clientY <= node.getBoundingClientRect().bottom) return i;
        }
        return lastMeasured >= 0 ? lastMeasured : current.length - 1;
      };

      const stopFrames = () => {
        if (scrollFrameId !== null) {
          ownerWindow.cancelAnimationFrame(scrollFrameId);
          scrollFrameId = null;
        }
        if (placeFrameId !== null) {
          ownerWindow.cancelAnimationFrame(placeFrameId);
          placeFrameId = null;
        }
      };

      const schedulePlace = () => {
        if (!animate || placeFrameId !== null) return;
        placeFrameId = ownerWindow.requestAnimationFrame(() => {
          placeFrameId = null;
          if (!drag.active.current || !started) return;
          place();
        });
      };

      const onScroll = (ev: Event) => {
        if (!drag.active.current || !started) return;
        const target = ev.target;
        const liveRow = rowNodes.current.get(id) ?? handle;
        if (
          target === ownerDoc
          || target === ownerDoc.documentElement
          || target === ownerDoc.body
          || (target instanceof ownerWindow.Node && target.contains(liveRow))
        ) {
          schedulePlace();
        }
      };

      const startAnimatedObservers = () => {
        scheduleDragPlaceRef.current = schedulePlace;
        if (!scrollListening) {
          scrollListening = true;
          ownerDoc.addEventListener('scroll', onScroll, { capture: true, passive: true });
        }
      };

      const tickScroll = () => {
        scrollFrameId = null;
        if (!drag.active.current || !started) return;
        const scroller = findScrollContainer(rowNodes.current.get(id) ?? handle);
        if (!scroller) return;
        const delta = edgeScrollDelta(scroller, lastClientY);
        if (delta === 0) return;
        const before = scroller.scrollTop;
        scroller.scrollTop = before + delta;
        if (scroller.scrollTop === before) return;
        if (animate) {
          if (placeFrameId !== null) {
            ownerWindow.cancelAnimationFrame(placeFrameId);
            placeFrameId = null;
          }
          place();
        } else {
          const nextIndex = overIndex(lastClientY);
          if (nextIndex !== targetIndex) {
            targetIndex = nextIndex;
            setDragState(prev => (prev && prev.id === id ? { id, started: true, overIndex: targetIndex } : prev));
          }
        }
        scrollFrameId = ownerWindow.requestAnimationFrame(tickScroll);
      };

      const maybeScroll = () => {
        if (!started || scrollFrameId !== null) return;
        const scroller = findScrollContainer(rowNodes.current.get(id) ?? handle);
        if (scroller && edgeScrollDelta(scroller, lastClientY) !== 0) {
          scrollFrameId = ownerWindow.requestAnimationFrame(tickScroll);
        }
      };

      const onPointerMove = (ev: PointerEvent) => {
        if (!drag.ownsPointer(ev)) return;
        if ((ev.buttons & ~1) !== 0) {
          drag.stop();
          return;
        }
        lastClientY = ev.clientY;
        if (!started) {
          if (Math.hypot(ev.clientX - startX, ev.clientY - startY) <= DRAG_THRESHOLD_PX) return;
          started = true;
          if (animate) {
            activeDragRef.current = { id, grabOffset, lastClientY, targetIndex: startIndex };
            raisedIdRef.current = id;
            startAnimatedObservers();
            setDragState({ id, started: true, overIndex: null });
            maybeScroll();
            return;
          }
        }
        if (animate) {
          if (activeDragRef.current) activeDragRef.current.lastClientY = lastClientY;
          schedulePlace();
        } else {
          const nextIndex = overIndex(ev.clientY);
          if (nextIndex !== targetIndex || !drag.active.current) targetIndex = nextIndex;
          setDragState(prev =>
            prev && prev.id === id && prev.started && prev.overIndex === targetIndex
              ? prev
              : { id, started: true, overIndex: targetIndex },
          );
        }
        maybeScroll();
      };

      const onPointerUp = (ev: PointerEvent) => {
        if (!drag.ownsPointer(ev)) return;
        const expectedIds = activeDragIds.current;
        const willCommit = started && expectedIds !== null && sameIds(expectedIds, idsRef.current);
        let finalIndex = targetIndex;
        if (willCommit && animate && activeDragRef.current) {
          activeDragRef.current.lastClientY = ev.clientY;
          if (placeFrameId !== null) {
            ownerWindow.cancelAnimationFrame(placeFrameId);
            placeFrameId = null;
          }
          place();
          finalIndex = activeDragRef.current.targetIndex;
        }
        drag.stop();
        if (willCommit) commitMove(id, finalIndex);
      };

      const onPointerCancel = (ev: PointerEvent) => {
        if (drag.ownsPointer(ev)) drag.stop();
      };

      const onLostCapture = (ev: PointerEvent) => {
        if (drag.ownsCaptureLoss(ev)) drag.stop();
      };

      const onKeyDown = (ev: KeyboardEvent) => {
        if (ev.key !== 'Escape') return;
        ev.preventDefault();
        ev.stopPropagation();
        drag.stop();
      };

      const onWindowPointerDown = (ev: PointerEvent) => {
        if (ev.button !== 0 || ev.pointerId !== pointerId) drag.stop();
      };

      activeDragIds.current = idsRef.current.slice();
      drag.start(
        handle,
        () => {
          activeDragIds.current = null;
          activeDragRef.current = null;
          scheduleDragPlaceRef.current = null;
          stopFrames();
          if (scrollListening) {
            scrollListening = false;
            ownerDoc.removeEventListener('scroll', onScroll, true);
          }
          ownerWindow.removeEventListener('pointermove', onPointerMove);
          ownerWindow.removeEventListener('pointerup', onPointerUp);
          ownerWindow.removeEventListener('pointercancel', onPointerCancel);
          ownerWindow.removeEventListener('keydown', onKeyDown, true);
          ownerWindow.removeEventListener('pointerdown', onWindowPointerDown, true);
          handle.removeEventListener('lostpointercapture', onLostCapture);
          setDragState(null);
        },
        { id: pointerId, target: handle },
      );
      drag.capture(handle);
      ownerWindow.addEventListener('pointermove', onPointerMove);
      ownerWindow.addEventListener('pointerup', onPointerUp);
      ownerWindow.addEventListener('pointercancel', onPointerCancel);
      ownerWindow.addEventListener('keydown', onKeyDown, true);
      ownerWindow.addEventListener('pointerdown', onWindowPointerDown, true);
      handle.addEventListener('lostpointercapture', onLostCapture);
      if (!animate) setDragState({ id, started: false, overIndex: null });
    },
    [animate, commitMove, drag, place],
  );

  const getRowRef = (id: string) => {
    let cb = rowRefCache.current.get(id);
    if (!cb) {
      cb = (node: HTMLElement | null) => {
        const prev = rowNodes.current.get(id);
        if (prev && prev !== node) resizeObserverRef.current?.unobserve(prev);
        if (node) {
          rowNodes.current.set(id, node);
          resizeObserverRef.current?.observe(node);
        } else {
          rowNodes.current.delete(id);
        }
      };
      rowRefCache.current.set(id, cb);
    }
    return cb;
  };

  const getButtonRef = (
    cache: Map<string, (node: HTMLButtonElement | null) => void>,
    nodes: Map<string, HTMLButtonElement>,
    id: string,
  ) => {
    let cb = cache.get(id);
    if (!cb) {
      cb = (node: HTMLButtonElement | null) => {
        if (node) nodes.set(id, node);
        else nodes.delete(id);
      };
      cache.set(id, cb);
    }
    return cb;
  };

  const row = (id: string): ListReorderRow => {
    const at = ids.indexOf(id);
    const inList = at >= 0;
    const dragging = animate ? Boolean(dragState?.started && dragState.id === id) : dragState?.id === id;
    const over = !animate && inList && dragState?.started && dragState.id !== id && dragState.overIndex === at;
    const insertion = over ? (at < ids.indexOf(dragState.id) ? 'before' : 'after') : null;

    return {
      dragging,
      insertion,
      rowProps: {
        ref: getRowRef(id),
        onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => {
          if (event.defaultPrevented) return;
          if (!event.currentTarget.contains(event.target as HTMLElement)) return;
          if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
          if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
          const node = event.target as HTMLElement;
          if (node.isContentEditable || node.matches(TEXT_INPUT)) return;
          if (!inList) return;
          event.preventDefault();
          event.stopPropagation();
          const dir = event.key === 'ArrowUp' ? 'up' : 'down';
          const delta = dir === 'up' ? -1 : 1;
          moveFrom(node, id, at + delta, node === upButtons.current.get(id) ? 'up' : node === downButtons.current.get(id) ? 'down' : dir);
        },
      },
      handleProps: {
        ref: drag.handleRef,
        onPointerDown: event => startDrag(id, event),
      },
      upProps: {
        ref: getButtonRef(upRefCache.current, upButtons.current, id),
        disabled: !inList || at === 0,
        onClick: event => moveFrom(event.currentTarget, id, at - 1, 'up'),
      },
      downProps: {
        ref: getButtonRef(downRefCache.current, downButtons.current, id),
        disabled: !inList || at === ids.length - 1,
        onClick: event => moveFrom(event.currentTarget, id, at + 1, 'down'),
      },
    };
  };

  return { row, move: commitMove, cancel: drag.stop };
}
