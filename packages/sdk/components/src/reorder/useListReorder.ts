import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { isFocusUnclaimed } from '@ap/ui';
import { useHandleDrag } from './useHandleDrag';

const DRAG_THRESHOLD_PX = 4;
const EDGE_SCROLL_ZONE_PX = 32;
const EDGE_SCROLL_MAX_STEP_PX = 12;

export type ListReorderOptions = {
  ids: readonly string[];
  onMove: (id: string, toIndex: number) => void;
};

export type ListReorderRow = {
  /** True while this row's handle is held or being dragged. */
  dragging: boolean;
  /** True when the dragged row would be inserted at this row's place. */
  insertion: boolean;
  /** Attach to the row element (measurement for drag target and Alt+ArrowUp/Down). */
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
  /** End an active drag without committing a move. */
  cancel: () => void;
};

type DragState = {
  id: string;
  started: boolean;
  overIndex: number | null;
};

/** Focus as it was when a person asked for a move, and the order they asked for. */
type FocusPlan = { id: string; node: HTMLElement; dir: 'up' | 'down'; ids: readonly string[] };

function isTextInput(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  if (target instanceof HTMLInputElement) {
    return !['checkbox', 'radio', 'button', 'submit', 'reset'].includes(target.type);
  }
  return false;
}

function isDisabledControl(node: HTMLElement): boolean {
  return (
    (node instanceof HTMLButtonElement ||
      node instanceof HTMLInputElement ||
      node instanceof HTMLSelectElement ||
      node instanceof HTMLTextAreaElement) &&
    node.disabled
  );
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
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
export function useListReorder({ ids, onMove }: ListReorderOptions): ListReorder {
  const drag = useHandleDrag();
  const { stop } = drag;
  const [dragState, setDragState] = useState<DragState | null>(null);

  const idsRef = useRef(ids);
  const onMoveRef = useRef(onMove);
  const activeDragIds = useRef<readonly string[] | null>(null);
  const pendingFocus = useRef<FocusPlan | null>(null);

  const rowNodes = useRef(new Map<string, HTMLElement>());
  const upButtons = useRef(new Map<string, HTMLButtonElement>());
  const downButtons = useRef(new Map<string, HTMLButtonElement>());

  const rowRefCache = useRef(new Map<string, (node: HTMLElement | null) => void>());
  const upRefCache = useRef(new Map<string, (node: HTMLButtonElement | null) => void>());
  const downRefCache = useRef(new Map<string, (node: HTMLButtonElement | null) => void>());

  useLayoutEffect(() => {
    idsRef.current = ids;
    onMoveRef.current = onMove;
  }, [ids, onMove]);

  useLayoutEffect(() => {
    if (activeDragIds.current !== null && !sameIds(activeDragIds.current, ids)) {
      stop();
    }
  }, [ids, stop]);

  // Focus comes back only with the order that was asked for, and only when the move itself took it away.
  useLayoutEffect(() => {
    const plan = pendingFocus.current;
    if (!plan || !sameIds(plan.ids, ids)) return;
    pendingFocus.current = null;
    const doc = plan.node.ownerDocument;
    const stranded = doc.activeElement === plan.node && isDisabledControl(plan.node);
    if (!stranded && !isFocusUnclaimed(doc)) return;
    const up = upButtons.current.get(plan.id);
    const down = downButtons.current.get(plan.id);
    [plan.node, ...(plan.dir === 'up' ? [up, down] : [down, up])]
      .find(node => node?.isConnected && !isDisabledControl(node))?.focus();
  }, [ids]);

  const commitMove = useCallback((id: string, toIndex: number, focus?: Pick<FocusPlan, 'node' | 'dir'>) => {
    const current = idsRef.current;
    const from = current.indexOf(id);
    if (from < 0) return;
    const to = Math.max(0, Math.min(current.length - 1, toIndex));
    if (to === from) return;
    const next = current.filter(each => each !== id);
    next.splice(to, 0, id);
    pendingFocus.current = focus ? { ...focus, id, ids: next } : null;
    onMoveRef.current(id, to);
  }, []);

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
        const nextIndex = overIndex(lastClientY);
        if (nextIndex !== targetIndex) {
          targetIndex = nextIndex;
          setDragState(prev => (prev && prev.id === id ? { id, started: true, overIndex: targetIndex } : prev));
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
        }
        const nextIndex = overIndex(ev.clientY);
        if (nextIndex !== targetIndex || !drag.active.current) {
          targetIndex = nextIndex;
        }
        setDragState(prev =>
          prev && prev.id === id && prev.started && prev.overIndex === targetIndex
            ? prev
            : { id, started: true, overIndex: targetIndex },
        );
        maybeScroll();
      };

      const onPointerUp = (ev: PointerEvent) => {
        if (!drag.ownsPointer(ev)) return;
        const shouldCommit = started;
        const finalIndex = targetIndex;
        const expectedIds = activeDragIds.current;
        drag.stop();
        if (shouldCommit && expectedIds !== null && sameIds(expectedIds, idsRef.current)) {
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
          activeDragIds.current = null;
          stopScroll();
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
      setDragState({ id, started: false, overIndex: null });
    },
    [commitMove, drag],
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

  const row = (id: string): ListReorderRow => {
    const at = ids.indexOf(id);
    const inList = at >= 0;
    const dragging = dragState?.id === id;
    const insertion =
      inList &&
      dragState !== null &&
      dragState.started &&
      dragState.id !== id &&
      dragState.overIndex === at;

    return {
      dragging,
      insertion,
      rowProps: {
        ref: getRowRef(id),
        onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => {
          if (event.defaultPrevented) return;
          if (!event.currentTarget.contains(event.target as Node)) return;
          if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
          if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
          if (isTextInput(event.target)) return;
          if (!inList) return;
          event.preventDefault();
          event.stopPropagation();
          const dir = event.key === 'ArrowUp' ? 'up' : 'down';
          const delta = dir === 'up' ? -1 : 1;
          const node = event.target as HTMLElement;
          commitMove(id, at + delta, {
            node,
            dir: node === upButtons.current.get(id) ? 'up' : node === downButtons.current.get(id) ? 'down' : dir,
          });
        },
      },
      handleProps: {
        ref: drag.handleRef,
        onPointerDown: event => startDrag(id, event),
      },
      upProps: {
        ref: getButtonRef(upRefCache.current, upButtons.current, id),
        disabled: !inList || at === 0,
        onClick: event => commitMove(id, at - 1, { node: event.currentTarget, dir: 'up' }),
      },
      downProps: {
        ref: getButtonRef(downRefCache.current, downButtons.current, id),
        disabled: !inList || at === ids.length - 1,
        onClick: event => commitMove(id, at + 1, { node: event.currentTarget, dir: 'down' }),
      },
    };
  };

  return { row, cancel: drag.stop };
}
