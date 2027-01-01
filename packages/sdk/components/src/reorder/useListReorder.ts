import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { isFocusUnclaimed, prefersReducedMotion, readMotionTiming, subscribeMotion } from '@ap/ui';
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
  /** Attach to the row element (measurement for drag target, motion style, and Alt+ArrowUp/Down). */
  rowProps: {
    ref: (node: HTMLElement | null) => void;
    onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
    style?: CSSProperties;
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
  /** End an active drag without committing a move. */
  cancel: () => void;
};

type DragState = {
  id: string;
  started: boolean;
  overIndex: number | null;
  rows?: readonly ReorderRowGeometry[];
  pointerOffset?: number;
};

type ActiveMotion = {
  offset: number;
  animation: Animation;
};

type PendingSettle = {
  beforeTops: Map<string, number>;
  movedId: string | null;
};

/** A move that a person asked for from `node`. The commit that follows spends it, whatever comes of it. */
type FocusPlan = { id: string; node: HTMLElement; held: boolean; dir: 'up' | 'down'; before: readonly string[] };

const TEXT_INPUT = 'textarea, select, input:not([type=checkbox], [type=radio], [type=button], [type=submit], [type=reset])';

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function isPermutation(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length || a.length < 2) return false;
  const set = new Set(a);
  if (set.size !== b.length) return false;
  for (const id of b) if (!set.has(id)) return false;
  return true;
}

function parseTranslateY(transform: string | undefined): number | null {
  if (!transform || transform === 'none') return null;
  const m2d = /^matrix\(([^)]+)\)$/.exec(transform);
  if (m2d) {
    const parts = m2d[1]?.split(',');
    const ty = parts && parts.length === 6 ? Number(parts[5]) : Number.NaN;
    return Number.isFinite(ty) ? ty : null;
  }
  const m3d = /^matrix3d\(([^)]+)\)$/.exec(transform);
  if (m3d) {
    const parts = m3d[1]?.split(',');
    const ty = parts && parts.length === 16 ? Number(parts[13]) : Number.NaN;
    return Number.isFinite(ty) ? ty : null;
  }
  return null;
}

function inferMovedId(
  prev: readonly string[],
  next: readonly string[],
  preferred: string | null,
  rowNodes: ReadonlyMap<string, HTMLElement>,
): string | null {
  if (preferred && prev.indexOf(preferred) !== next.indexOf(preferred)) return preferred;
  let bestId: string | null = null;
  let bestDelta = 0;
  let tied: string[] = [];
  for (let i = 0; i < next.length; i++) {
    const id = next[i];
    if (id === undefined) continue;
    const from = prev.indexOf(id);
    const delta = Math.abs(i - from);
    if (delta === 0) continue;
    if (delta > bestDelta) {
      bestDelta = delta;
      bestId = id;
      tied = [id];
    } else if (delta === bestDelta) {
      tied.push(id);
    }
  }
  if (tied.length <= 1) return bestId;
  for (const id of tied) {
    const node = rowNodes.get(id);
    const active = node?.ownerDocument.activeElement;
    if (node && active && node.contains(active)) return id;
  }
  return bestId;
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
  const onMoveRef = useRef(onMove);
  const activeDragIds = useRef<readonly string[] | null>(null);
  const externalStopRef = useRef(false);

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
  const prevIdsRef = useRef<readonly string[]>(ids);
  const lastMovedIdRef = useRef<string | null>(null);
  const pendingSettleRef = useRef<PendingSettle | null>(null);
  const activeMotions = useRef(new Map<string, ActiveMotion>());

  const cancelMotions = useCallback(() => {
    for (const { animation } of activeMotions.current.values()) animation.cancel();
    activeMotions.current.clear();
  }, []);

  const readVisualOffset = useCallback((id: string, node: HTMLElement): number => {
    const computedY = parseTranslateY(node.ownerDocument.defaultView?.getComputedStyle(node).transform);
    if (computedY !== null) return computedY;
    const active = activeMotions.current.get(id);
    if (active && active.animation.playState === 'running') {
      const rawProgress = active.animation.effect?.getComputedTiming().progress;
      const progress = typeof rawProgress === 'number' ? rawProgress : 1;
      return active.offset * (1 - progress);
    }
    return 0;
  }, []);

  const captureVisualTops = useCallback(
    (list: readonly string[], fallbackOffsets?: ReadonlyMap<string, number>): Map<string, number> => {
      const tops = new Map<string, number>();
      let scroller: HTMLElement | null = null;
      for (const itemId of list) {
        const node = rowNodes.current.get(itemId);
        if (node) {
          scroller = findScrollContainer(node);
          break;
        }
      }
      const scrollTop = scroller?.scrollTop ?? 0;
      for (const itemId of list) {
        const node = rowNodes.current.get(itemId);
        if (!node) continue;
        const rectTop = node.getBoundingClientRect().top + scrollTop;
        const computedY = parseTranslateY(node.ownerDocument.defaultView?.getComputedStyle(node).transform);
        if (computedY !== null) {
          // Real browsers already include active WAAPI or CSS transforms in getBoundingClientRect().
          tops.set(itemId, rectTop);
        } else if (fallbackOffsets?.has(itemId)) {
          tops.set(itemId, rectTop + (fallbackOffsets.get(itemId) ?? 0));
        } else {
          tops.set(itemId, rectTop + readVisualOffset(itemId, node));
        }
      }
      return tops;
    },
    [readVisualOffset],
  );

  // Capture pre-commit visual positions for programmatic reorders (menu, Alt+Arrow, Undo).
  if (
    animate
    && !sameIds(prevIdsRef.current, ids)
    && isPermutation(prevIdsRef.current, ids)
    && pendingSettleRef.current === null
    && activeDragIds.current === null
  ) {
    pendingSettleRef.current = {
      beforeTops: captureVisualTops(prevIdsRef.current),
      movedId: inferMovedId(prevIdsRef.current, ids, lastMovedIdRef.current, rowNodes.current),
    };
  }

  useLayoutEffect(() => {
    if (!animate) return;
    const unsubscribe = subscribeMotion(() => {
      if (prefersReducedMotion()) cancelMotions();
    });
    return () => {
      unsubscribe();
      cancelMotions();
    };
  }, [animate, cancelMotions]);

  useLayoutEffect(() => {
    prevIdsRef.current = ids;
    idsRef.current = ids;
    onMoveRef.current = onMove;
    lastMovedIdRef.current = null;

    if (!animate) return;
    const settle = pendingSettleRef.current;
    if (!settle || dragState !== null) return;
    pendingSettleRef.current = null;

    cancelMotions();
    const { durationMs, easing } = readMotionTiming('base', 'standard');
    if (durationMs <= 0) return;

    let scroller: HTMLElement | null = null;
    for (const itemId of ids) {
      const node = rowNodes.current.get(itemId);
      if (node) {
        scroller = findScrollContainer(node);
        break;
      }
    }
    const scrollTop = scroller?.scrollTop ?? 0;

    // Batch all layout reads before creating animations.
    const toAnimate: { id: string; node: HTMLElement; dy: number }[] = [];
    for (const itemId of ids) {
      const beforeTop = settle.beforeTops.get(itemId);
      const node = rowNodes.current.get(itemId);
      if (beforeTop === undefined || !node) continue;
      const afterTop = node.getBoundingClientRect().top + scrollTop;
      const dy = beforeTop - afterTop;
      if (Math.abs(dy) > 0.5) toAnimate.push({ id: itemId, node, dy });
    }

    for (const { id: itemId, node, dy } of toAnimate) {
      if (typeof node.animate !== 'function') continue;
      const isMoved = itemId === settle.movedId;
      const keyframes: Keyframe[] = isMoved
        ? [
            { transform: `translate3d(0, ${dy}px, 0)`, zIndex: 10 },
            { transform: 'translate3d(0, 0, 0)', zIndex: 10 },
          ]
        : [
            { transform: `translate3d(0, ${dy}px, 0)` },
            { transform: 'translate3d(0, 0, 0)' },
          ];
      const animation = node.animate(keyframes, { duration: durationMs, easing });
      activeMotions.current.set(itemId, { offset: dy, animation });
    }
  }, [ids, onMove, animate, dragState, cancelMotions]);

  useLayoutEffect(() => {
    if (activeDragIds.current !== null && !sameIds(activeDragIds.current, ids)) {
      externalStopRef.current = true;
      stop();
      externalStopRef.current = false;
    }
  }, [ids, stop]);

  const commitMove = useCallback((id: string, toIndex: number) => {
    const current = idsRef.current;
    const from = current.indexOf(id);
    const to = Math.max(0, Math.min(current.length - 1, toIndex));
    if (from >= 0 && to !== from) {
      lastMovedIdRef.current = id;
      onMoveRef.current(id, to);
    }
  }, []);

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
      let frameId: number | null = null;
      const rowNode = rowNodes.current.get(id) ?? handle;
      const scroller = findScrollContainer(rowNode);
      const startScrollTop = scroller?.scrollTop ?? 0;
      const grabbedOffset = animate ? readVisualOffset(id, rowNode) : 0;
      let startRows: ReorderRowGeometry[] = [];
      let lastPointerOffset = grabbedOffset;

      const measureStartRows = (): ReorderRowGeometry[] => {
        const scrollTop = scroller?.scrollTop ?? 0;
        const measured: ReorderRowGeometry[] = [];
        for (const itemId of idsRef.current) {
          const node = rowNodes.current.get(itemId);
          const rect = node?.getBoundingClientRect();
          measured.push({
            id: itemId,
            top: (rect?.top ?? 0) + scrollTop,
            height: rect?.height ?? 0,
          });
        }
        return measured;
      };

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

      const stopScroll = () => {
        if (frameId !== null) {
          ownerWindow.cancelAnimationFrame(frameId);
          frameId = null;
        }
      };

      const tickScroll = () => {
        frameId = null;
        if (!drag.active.current || !started || !scroller) return;
        const delta = edgeScrollDelta(scroller, lastClientY);
        if (delta === 0) return;
        const before = scroller.scrollTop;
        scroller.scrollTop = before + delta;
        if (scroller.scrollTop === before) return;
        if (animate) {
          lastPointerOffset = grabbedOffset + (lastClientY - startY) + (scroller.scrollTop - startScrollTop);
          const layout = computeReorderDragLayout(startRows, id, lastPointerOffset);
          targetIndex = layout.targetIndex;
          setDragState(prev =>
            prev && prev.id === id
              ? { id, started: true, overIndex: targetIndex, rows: startRows, pointerOffset: lastPointerOffset }
              : prev,
          );
        } else {
          const nextIndex = overIndex(lastClientY);
          if (nextIndex !== targetIndex) {
            targetIndex = nextIndex;
            setDragState(prev => (prev && prev.id === id ? { id, started: true, overIndex: targetIndex } : prev));
          }
        }
        frameId = ownerWindow.requestAnimationFrame(tickScroll);
      };

      const maybeScroll = () => {
        if (!started || !scroller || frameId !== null) return;
        if (edgeScrollDelta(scroller, lastClientY) !== 0) {
          frameId = ownerWindow.requestAnimationFrame(tickScroll);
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
            cancelMotions();
            startRows = measureStartRows();
          }
        }
        if (animate) {
          lastPointerOffset = grabbedOffset + (ev.clientY - startY) + ((scroller?.scrollTop ?? 0) - startScrollTop);
          const layout = computeReorderDragLayout(startRows, id, lastPointerOffset);
          targetIndex = layout.targetIndex;
          setDragState({ id, started: true, overIndex: targetIndex, rows: startRows, pointerOffset: lastPointerOffset });
        } else {
          const nextIndex = overIndex(ev.clientY);
          if (nextIndex !== targetIndex || !drag.active.current) {
            targetIndex = nextIndex;
          }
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
        const shouldCommit = started;
        const finalIndex = targetIndex;
        const expectedIds = activeDragIds.current;
        const willCommit = shouldCommit && expectedIds !== null && sameIds(expectedIds, idsRef.current);
        drag.stop();
        if (willCommit) {
          commitMove(id, finalIndex);
        }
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
          const expectedIds = activeDragIds.current;
          activeDragIds.current = null;
          stopScroll();
          ownerWindow.removeEventListener('pointermove', onPointerMove);
          ownerWindow.removeEventListener('pointerup', onPointerUp);
          ownerWindow.removeEventListener('pointercancel', onPointerCancel);
          ownerWindow.removeEventListener('keydown', onKeyDown, true);
          ownerWindow.removeEventListener('pointerdown', onWindowPointerDown, true);
          handle.removeEventListener('lostpointercapture', onLostCapture);
          if (animate && started && !externalStopRef.current && expectedIds !== null && sameIds(expectedIds, idsRef.current)) {
            const layout = computeReorderDragLayout(startRows, id, lastPointerOffset);
            pendingSettleRef.current = {
              beforeTops: captureVisualTops(idsRef.current, layout.offsets),
              movedId: id,
            };
          }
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
      setDragState({ id, started: false, overIndex: null });
    },
    [animate, cancelMotions, captureVisualTops, commitMove, drag, readVisualOffset],
  );

  const getRowRef = (id: string) => {
    let cb = rowRefCache.current.get(id);
    if (!cb) {
      cb = (node: HTMLElement | null) => {
        if (node) rowNodes.current.set(id, node);
        else rowNodes.current.delete(id);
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

  const dragLayout = useMemo(() => {
    if (!animate || !dragState?.started || !dragState.rows) return null;
    return computeReorderDragLayout(dragState.rows, dragState.id, dragState.pointerOffset ?? 0);
  }, [animate, dragState]);

  const dragTiming = dragLayout ? readMotionTiming('base', 'standard') : null;

  const row = (id: string): ListReorderRow => {
    const at = ids.indexOf(id);
    const inList = at >= 0;
    const dragging = animate ? Boolean(dragState?.started && dragState.id === id) : dragState?.id === id;
    const over = !animate && inList && dragState?.started && dragState.id !== id && dragState.overIndex === at;
    const insertion = over ? (at < ids.indexOf(dragState.id) ? 'before' : 'after') : null;

    let style: CSSProperties | undefined;
    if (dragLayout && dragState?.started && inList) {
      const offset = dragLayout.offsets.get(id) ?? 0;
      if (id === dragState.id) {
        style = {
          transform: `translate3d(0, ${offset}px, 0)`,
          transition: 'none',
          position: 'relative',
          zIndex: 10,
          willChange: 'transform',
        };
      } else {
        style = {
          transform: `translate3d(0, ${offset}px, 0)`,
          transition: dragTiming && dragTiming.durationMs > 0
            ? `transform ${dragTiming.durationMs}ms ${dragTiming.easing}`
            : 'none',
          willChange: 'transform',
        };
      }
    }

    return {
      dragging,
      insertion,
      rowProps: {
        ref: getRowRef(id),
        ...(style ? { style } : {}),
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

  return { row, cancel: drag.stop };
}
