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
import { showsInScroll } from '../visibleArea';
import { clampReorderOffset, computeReorderOffsets, pickReorderSlot, type ReorderRowGeometry } from './reorderLayout';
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

type DragState = { id: string; started: boolean; overIndex: number | null };

type DragGesture = {
  id: string; slot: number; poseY: number; grabOffset: number;
  startX: number; startY: number; latestX: number; latestY: number; started: boolean;
};

type MeasuredRows = { rows: ReorderRowGeometry[]; originY: number; firstNode: HTMLElement | null };

/** A move that a person asked for from `node`. The commit that follows spends it, whatever comes of it. */
type FocusPlan = { id: string; node: HTMLElement; held: boolean; dir: 'up' | 'down'; before: readonly string[] };

const TEXT_INPUT = 'textarea, select, input:not([type=checkbox], [type=radio], [type=button], [type=submit], [type=reset])';

const sameIds = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, i) => id === b[i]);

function isPermutation(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length || a.length < 2) return false;
  const set = new Set(a);
  return set.size === b.length && b.every(id => set.has(id));
}

function parseTranslateY(transform: string | undefined): number {
  if (!transform || transform === 'none') return 0;
  const m = /^matrix(3d)?\(([^)]+)\)$/.exec(transform);
  if (m?.[2]) {
    const ty = Number(m[2].split(',')[m[1] ? 13 : 5]);
    return Number.isFinite(ty) ? ty : 0;
  }
  const t = /(?:translate3d\([^,]+,|translateY\()\s*([+-]?\d*\.?\d+)px/.exec(transform);
  const ty = t?.[1] !== undefined ? Number(t[1]) : 0;
  return Number.isFinite(ty) ? ty : 0;
}

const seenTransformY = (node: HTMLElement) =>
  parseTranslateY(node.ownerDocument.defaultView?.getComputedStyle(node).transform);

const formatTranslateY = (offset: number) =>
  Math.abs(offset) < 0.01 ? '' : `translate3d(0, ${offset}px, 0)`;

function setStyle(
  style: CSSStyleDeclaration,
  prop: 'zIndex' | 'position' | 'willChange' | 'transition' | 'transform',
  value: string,
) {
  if (style[prop] !== value) style[prop] = value;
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
  const edge = Math.min(EDGE_SCROLL_ZONE_PX, rect.height / 4);
  if (edge <= 0) return 0;
  const maxScroll = scroller.scrollHeight - scroller.clientHeight;
  if (clientY < rect.top + edge && scroller.scrollTop > 0) {
    return -Math.max(1, Math.ceil(Math.min(1, Math.max(0, (rect.top + edge - clientY) / edge)) * EDGE_SCROLL_MAX_STEP_PX));
  }
  if (clientY > rect.bottom - edge && scroller.scrollTop < maxScroll) {
    return Math.max(1, Math.ceil(Math.min(1, Math.max(0, (clientY - (rect.bottom - edge)) / edge)) * EDGE_SCROLL_MAX_STEP_PX));
  }
  return 0;
}

function focusedInRows(rows: Iterable<HTMLElement>): Element | null {
  for (const row of rows) {
    const focused = row.ownerDocument.activeElement;
    if (focused && row.contains(focused)) return focused;
  }
  return null;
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

  // Motion state (used only when `animate` is true).
  const activeDragRef = useRef<DragGesture | null>(null);
  const raisedIdRef = useRef<string | null>(null);
  const expectedMoveRef = useRef<{ id: string; before: readonly string[] } | null>(null);
  const lastTopsRef = useRef(new Map<string, number>());
  const lastTargetsRef = useRef(new Map<string, number>());
  const timingRef = useRef<{ durationMs: number; easing: string } | null>(null);
  const resizeObserverRef = useRef<ResizeObserver | null>(null);
  const inCommitRef = useRef(false);

  const getTiming = useCallback(() => {
    if (!timingRef.current) timingRef.current = readMotionTiming('base', 'standard');
    return timingRef.current;
  }, []);

  const measureRows = useCallback((needOrigin: boolean): MeasuredRows => {
    const rows: ReorderRowGeometry[] = [];
    let originY = 0;
    let firstNode: HTMLElement | null = null;
    for (const itemId of idsRef.current) {
      const node = rowNodes.current.get(itemId);
      if (!node?.isConnected) continue;
      if (!firstNode) {
        firstNode = node;
        if (needOrigin) originY = parentOriginY(node);
      }
      rows.push({ id: itemId, top: node.offsetTop, height: node.offsetHeight });
    }
    return { rows, originY, firstNode };
  }, []);

  /** Single placement rule: takes the gesture `{ id, slot, pose }` or none, and writes rows for it. */
  const place = useCallback((
    gesture: DragGesture | null = activeDragRef.current, measured?: MeasuredRows, seenTops?: ReadonlyMap<string, number> | null,
  ) => {
    const raisedId = gesture?.started ? gesture.id : raisedIdRef.current;
    const { durationMs, easing } = getTiming();
    const transitionValue = durationMs > 0 ? `transform ${durationMs}ms ${easing}` : 'none';

    // 1. One pass of geometry reads before any style writes.
    const { rows, originY, firstNode } = measured ?? measureRows(Boolean(gesture));

    // 2. Target offset for every row (slot is an input, never decided here).
    let targets: ReadonlyMap<string, number> | null = null;
    if (gesture) {
      const heldRow = rows.find(r => r.id === gesture.id);
      if (heldRow) {
        // Until the lift the row stays exactly where the press found it; the list bounds hold only a lifted row.
        const offset = (gesture.poseY - originY - gesture.grabOffset) - heldRow.top;
        targets = computeReorderOffsets(rows, gesture.id, gesture.slot, gesture.started ? clampReorderOffset(rows, gesture.id, offset) : offset);
      }
    }

    // 3. Read computed transform only for non-held rows whose natural top or target changed (still before writes).
    const seenOffsets = new Map<string, number>();
    for (const row of rows) {
      if (gesture?.id === row.id || durationMs <= 0) continue;
      const target = targets?.get(row.id) ?? 0;
      const prevTop = lastTopsRef.current.get(row.id);
      const prevTarget = lastTargetsRef.current.get(row.id) ?? 0;
      const node = rowNodes.current.get(row.id);
      if (prevTop === undefined || !node) continue;
      const unchanged = Math.abs(prevTop - row.top) <= 0.5 && Math.abs(prevTarget - target) <= 0.5;
      const seenTop = seenTops?.get(row.id);
      if (unchanged && (seenTop === undefined || Math.abs(seenTop - row.top - seenTransformY(node)) <= 0.5)) continue;
      seenOffsets.set(row.id, (seenTop ?? prevTop + seenTransformY(node)) - row.top);
    }

    // 4. Write only what changed; stage transitioning rows at their seen offset.
    const toTransition: { node: HTMLElement; target: number }[] = [];
    const nextTops = new Map<string, number>();
    const nextTargets = new Map<string, number>();

    for (const row of rows) {
      const node = rowNodes.current.get(row.id);
      if (!node) continue;
      const isHeld = gesture?.id === row.id;
      const target = targets?.get(row.id) ?? 0;
      const isRaised = row.id === raisedId;

      setStyle(node.style, 'zIndex', isRaised ? '10' : '');
      setStyle(node.style, 'position', isRaised ? 'relative' : '');
      setStyle(node.style, 'willChange', gesture?.started && isHeld ? 'transform' : '');

      const prevTop = lastTopsRef.current.get(row.id);
      const prevTarget = lastTargetsRef.current.get(row.id) ?? 0;
      nextTops.set(row.id, row.top);
      nextTargets.set(row.id, target);

      const nextTransform = formatTranslateY(target);
      if (isHeld) {
        if ((node.style.transition !== '' && node.style.transition !== 'none') || node.style.transform !== nextTransform) {
          setStyle(node.style, 'transition', 'none');
          setStyle(node.style, 'transform', nextTransform);
        }
        continue;
      }
      const seen = seenOffsets.get(row.id);
      if (seen === undefined && prevTop !== undefined && durationMs > 0) continue;

      if (seen !== undefined && Math.abs(seen - target) > 0.5) {
        node.style.transition = 'none';
        node.style.transform = formatTranslateY(seen);
        toTransition.push({ node, target });
      } else {
        if (node.style.transition !== 'none' && (node.style.transition !== '' || nextTransform !== '')) {
          node.style.transition = 'none';
        }
        setStyle(node.style, 'transform', nextTransform);
      }
    }

    // 5. Flush once, then start transitions to target.
    if (toTransition.length > 0 && firstNode) {
      void firstNode.offsetHeight;
      for (const { node, target } of toTransition) {
        node.style.transition = transitionValue;
        node.style.transform = formatTranslateY(target);
      }
    }

    lastTopsRef.current = nextTops;
    lastTargetsRef.current = nextTargets;
  }, [getTiming, measureRows]);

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
          if (activeDragRef.current) { place(); return; }
          for (const [itemId, node] of rowNodes.current) {
            if (lastTopsRef.current.has(itemId)) lastTopsRef.current.set(itemId, node.offsetTop);
          }
        })
      : null;
    resizeObserverRef.current = ro;
    if (ro) for (const node of rowNodes.current.values()) ro.observe(node);
    return () => {
      unsubscribe();
      ro?.disconnect();
      resizeObserverRef.current = null;
    };
  }, [animate, place]);

  // A new order puts rows back into the DOM, which ends their running transitions, so this render notes where they are seen now.
  // It only reads, and the note belongs to this render: a commit never starts from the note of another one.
  const seenTops = animate && !sameIds(prevIdsRef.current, ids)
    ? new Map([...rowNodes.current].map(([id, node]) => [id, node.offsetTop + seenTransformY(node)]))
    : null;

  // The focused element in a row that the person sees now, before the new order is in the DOM. It only reads, as above.
  const seenFocus = sameIds(prevIdsRef.current, ids) ? null : focusedInRows(rowNodes.current.values());
  const keepInSight = seenFocus && showsInScroll(seenFocus) ? seenFocus : null;

  useLayoutEffect(() => {
    const idsChanged = !sameIds(prevIdsRef.current, ids);
    prevIdsRef.current = ids;
    idsRef.current = ids;
    onMoveRef.current = onMove;

    // The browser does not scroll after a row that moves under its own focus. What the person saw before the new order stays in sight after it,
    // whoever changed the order, and so does what they move by key. Anything else they had scrolled away from, and it stays away.
    if (idsChanged) {
      const focused = focusedInRows(rowNodes.current.values());
      if (focused && (focused === keepInSight || focusPlan.current?.held)) {
        // Where the rows settle counts, not where a running slide shows them: `place` below starts each slide again from `seenTops`.
        if (animate) for (const node of rowNodes.current.values()) { setStyle(node.style, 'transition', 'none'); setStyle(node.style, 'transform', ''); }
        focused.scrollIntoView?.({ block: 'nearest' });
      }
    }

    if (activeDragIds.current !== null && !sameIds(activeDragIds.current, ids)) {
      inCommitRef.current = true;
      stop();
      inCommitRef.current = false;
    }

    if (animate) {
      const expected = expectedMoveRef.current;
      expectedMoveRef.current = null;
      if (idsChanged) {
        raisedIdRef.current =
          expected && isPermutation(expected.before, ids) && expected.before.indexOf(expected.id) !== ids.indexOf(expected.id)
            ? expected.id
            : null;
      } else if (expected) {
        raisedIdRef.current = null;
      }
      place(undefined, undefined, seenTops);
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
      const ownerWindow = handle.ownerDocument.defaultView;
      if (!ownerWindow) return;

      event.preventDefault();
      const pointerId = event.pointerId;
      const startX = event.clientX;
      const startY = event.clientY;
      let started = false;
      let targetIndex = startIndex;
      let lastClientY = startY;
      let scrollFrameId: number | null = null;
      let frameId: number | null = null;
      let committing = false;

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
        const nextIndex = overIndex(lastClientY);
        if (nextIndex !== targetIndex) {
          targetIndex = nextIndex;
          setDragState(prev => (prev && prev.id === id ? { id, started: true, overIndex: targetIndex } : prev));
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

      const stepFrame = () => {
        frameId = null;
        const active = activeDragRef.current;
        if (!drag.active.current || !active) return;

        if (!active.started && Math.hypot(active.latestX - active.startX, active.latestY - active.startY) > DRAG_THRESHOLD_PX) {
          active.started = true;
          raisedIdRef.current = id;
          setDragState({ id, started: true, overIndex: null });
        }

        if (active.started) {
          const scroller = findScrollContainer(rowNodes.current.get(id) ?? handle);
          if (scroller) {
            const delta = edgeScrollDelta(scroller, active.latestY);
            if (delta !== 0) scroller.scrollTop += delta;
          }
        }

        const measured = measureRows(true);
        if (active.started) {
          active.poseY = active.latestY;
          const heldRow = measured.rows.find(r => r.id === active.id);
          if (heldRow) {
            active.slot = pickReorderSlot(measured.rows, active.id, (active.poseY - measured.originY - active.grabOffset) - heldRow.top);
          }
        }
        place(active, measured);

        if (drag.active.current) frameId = ownerWindow.requestAnimationFrame(stepFrame);
      };

      const onPointerMove = (ev: PointerEvent) => {
        if (!drag.ownsPointer(ev)) return;
        if ((ev.buttons & ~1) !== 0) { drag.stop(); return; }
        if (animate) {
          const active = activeDragRef.current;
          if (active) { active.latestX = ev.clientX; active.latestY = ev.clientY; }
          return;
        }
        lastClientY = ev.clientY;
        if (!started) {
          if (Math.hypot(ev.clientX - startX, ev.clientY - startY) <= DRAG_THRESHOLD_PX) return;
          started = true;
        }
        const nextIndex = overIndex(ev.clientY);
        if (nextIndex !== targetIndex || !drag.active.current) targetIndex = nextIndex;
        setDragState(prev =>
          prev && prev.id === id && prev.started && prev.overIndex === targetIndex
            ? prev
            : { id, started: true, overIndex: targetIndex },
        );
        maybeScroll();
      };

      const onPointerUp = (ev: PointerEvent) => {
        if (!drag.ownsPointer(ev)) return;
        const expectedIds = activeDragIds.current;
        if (animate) {
          const active = activeDragRef.current;
          const willCommit = Boolean(active?.started && expectedIds !== null && sameIds(expectedIds, idsRef.current));
          const finalIndex = active?.slot ?? startIndex;
          committing = willCommit && finalIndex !== startIndex;
          drag.stop();
          if (committing) { commitMove(id, finalIndex); commitPlan(); }
          return;
        }
        const willCommit = started && expectedIds !== null && sameIds(expectedIds, idsRef.current);
        drag.stop();
        if (willCommit) commitMove(id, targetIndex);
      };

      const onPointerCancel = (ev: PointerEvent) => { if (drag.ownsPointer(ev)) drag.stop(); };
      const onLostCapture = (ev: PointerEvent) => { if (drag.ownsCaptureLoss(ev)) drag.stop(); };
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
      if (animate) {
        const rowNode = rowNodes.current.get(id) ?? handle;
        const startTransform = seenTransformY(rowNode);
        const grabOffset = (startY - parentOriginY(rowNode)) - (rowNode.offsetTop + startTransform);
        activeDragRef.current = {
          id, slot: startIndex, poseY: startY, grabOffset, startX, startY, latestX: startX, latestY: startY, started: false,
        };
      }

      drag.start(
        handle,
        () => {
          const wasActive = activeDragRef.current;
          activeDragIds.current = null;
          activeDragRef.current = null;
          if (animate && !committing && wasActive?.started) raisedIdRef.current = null;
          if (frameId !== null) { ownerWindow.cancelAnimationFrame(frameId); frameId = null; }
          if (scrollFrameId !== null) { ownerWindow.cancelAnimationFrame(scrollFrameId); scrollFrameId = null; }
          ownerWindow.removeEventListener('pointermove', onPointerMove);
          ownerWindow.removeEventListener('pointerup', onPointerUp);
          ownerWindow.removeEventListener('pointercancel', onPointerCancel);
          ownerWindow.removeEventListener('keydown', onKeyDown, true);
          ownerWindow.removeEventListener('pointerdown', onWindowPointerDown, true);
          handle.removeEventListener('lostpointercapture', onLostCapture);
          if (!animate || wasActive?.started) setDragState(null);
          if (animate && !committing && !inCommitRef.current) place(null);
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
      if (animate) frameId = ownerWindow.requestAnimationFrame(stepFrame);
      else setDragState({ id, started: false, overIndex: null });
    },
    [animate, commitMove, drag, measureRows, place],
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
