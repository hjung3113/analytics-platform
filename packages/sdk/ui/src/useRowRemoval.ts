import { useLayoutEffect, useState, type RefCallback, type RefObject } from 'react';
import { isFocusUnclaimed } from './focusHome';
import { activates, blockRepeat, blockRepeatsExceptTyping, isKeyPress, textInput } from './keyPress';
import { useSurfacePaused } from './SurfacePauseScope';

type Row = {
  control: HTMLElement | null;
  confirmation: HTMLElement | null;
  target: HTMLElement | null;
  order: readonly Row[];
};

const acted = new WeakSet<Event>();
const gone = (row: Row) => !row.control && !row.confirmation;
const contains = (element: HTMLElement | null, target: EventTarget | null) => {
  const NodeType = element?.ownerDocument.defaultView?.Node;
  return !!element && !!NodeType && target instanceof NodeType && element.contains(target);
};

// Radix lifts aria-hidden in passive cleanup, after a same-commit layout handover can take focus.
const canTakeFocus = (element: HTMLElement | null | undefined): element is HTMLElement =>
  !!element?.isConnected && !element.matches(':disabled') && !element.closest('[inert], [hidden]');

function blockConfirmationRepeat(event: KeyboardEvent) {
  const target = event.target as HTMLElement;
  // Enter can implicitly submit a single-line input. Other typing stays native.
  if (target.closest('button, [role="button"], input:is([type="button"], [type="submit"], [type="reset"], [type="image"])')
    || (event.key === 'Enter' && target.matches(textInput))) blockRepeat(event);
}

function createRowRemoval() {
  const rows = new Map<unknown, Row>();
  let owner: Row | null = null;
  let ownerDocument: Document | null = null;
  let detached: { row: Row; element: HTMLElement } | null = null;
  let mounted = false;
  let queued = false;
  let fallback: RefObject<HTMLElement | null> | undefined;
  let add: HTMLElement | null = null;
  let paused = false;
  let generation: unknown;

  const controlsInOrder = () => [...rows.values()]
    .filter((row): row is Row & { control: HTMLElement } => row.control !== null)
    .sort((a, b) => a.control.compareDocumentPosition(b.control) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);

  function recordOrder(): Row[] {
    const order = controlsInOrder();
    for (const row of order) row.order = order;
    return order;
  }

  function endAct() {
    owner = null;
    ownerDocument?.removeEventListener('pointerdown', outside, true);
    ownerDocument?.removeEventListener('mousedown', outside, true);
    ownerDocument?.removeEventListener('click', outside, true);
    ownerDocument?.removeEventListener('keydown', outsideKey, true);
    ownerDocument = null;
  }

  function outside(event: MouseEvent) {
    if (!owner || contains(owner.control, event.target) || contains(owner.confirmation, event.target)) return;
    const control = owner.control;
    // A disabled control can pass both the press and its resulting click to its container.
    const pointerInContainer = event.detail > 0 && event.target instanceof Element && event.target.contains(control);
    if (control && (event.type !== 'click' || pointerInContainer)) {
      const { left, right, top, bottom, width, height } = control.getBoundingClientRect();
      if (width && height && event.clientX >= left && event.clientX <= right && event.clientY >= top && event.clientY <= bottom) return;
    }
    endAct();
  }

  function outsideKey(event: KeyboardEvent) {
    if (isKeyPress(event) && !activates(event.key) && !contains(owner?.confirmation ?? null, event.target)) endAct();
  }

  function actOn(row: Row, element: HTMLElement, event: Event) {
    if (!mounted || paused || acted.has(event)) return;
    acted.add(event);
    const doc = element.ownerDocument;
    if (ownerDocument !== doc) {
      endAct();
      ownerDocument = doc;
      doc.addEventListener('pointerdown', outside, true);
      doc.addEventListener('mousedown', outside, true);
      doc.addEventListener('click', outside, true);
      doc.addEventListener('keydown', outsideKey, true);
    }
    owner = row;
  }

  function scheduleSettle() {
    if (queued) return;
    queued = true;
    queueMicrotask(() => { if (queued) settle(); });
  }

  function settle() {
    queued = false;
    if (!mounted) return;
    const note = detached;
    detached = null;
    const left = owner && gone(owner) ? owner
      : note && gone(note.row) && !note.element.isConnected ? note.row : null;
    if (left && left === owner) endAct();
    const previous = left?.order ?? [];
    const order = recordOrder();
    for (const [id, row] of rows) if (gone(row) && !row.target) rows.delete(id);

    const nextAdd = fallback?.current ?? null;
    if (add !== nextAdd) {
      add?.removeEventListener('keydown', blockRepeatsExceptTyping, true);
      add = nextAdd;
      add?.addEventListener('keydown', blockRepeatsExceptTyping, true);
    }
    if (!left || paused) return;

    const doc = order[0]?.control?.ownerDocument ?? add?.ownerDocument;
    if (!doc) return;
    const active = doc.activeElement;
    const focusOf = (row: Row) => row.target ?? row.control;
    const onControl = active !== null && (left.target === active || order.some(row => row.control === active));
    const onListAncestor = active && (order.length
      ? order.every(row => active.contains(row.control))
      : add && add !== active && active.contains(add));
    const canHandOver = isFocusUnclaimed(doc) || onControl || onListAncestor;

    const above = previous.slice(0, previous.indexOf(left)).reverse().find(row => row.control);
    const at = above ? order.indexOf(above) + 1 : 0;
    const neighbours = [...order.slice(at), ...order.slice(0, at).reverse()];
    const target = canHandOver && (neighbours.map(focusOf).find(canTakeFocus) ?? (canTakeFocus(add) ? add : null));
    if (target) target.focus();
  }

  const register = (id: unknown, slot: 'control' | 'confirmation'): RefCallback<HTMLElement> => element => {
    if (!element) return;
    const row = rows.get(id) ?? { control: null, confirmation: null, target: null, order: [] };
    rows.set(id, row);
    row[slot] = element;
    const onAct = (event: Event) => { actOn(row, element, event); };
    element.addEventListener('click', onAct);
    const onKey = slot === 'confirmation' ? blockConfirmationRepeat : blockRepeat;
    element.addEventListener('keydown', onKey, true);
    if (slot === 'confirmation') element.addEventListener('submit', onAct);
    scheduleSettle();
    return () => {
      element.removeEventListener('click', onAct);
      element.removeEventListener('keydown', onKey, true);
      if (slot === 'confirmation') element.removeEventListener('submit', onAct);
      const focused = mounted && element.contains(element.ownerDocument.activeElement);
      // A newly attached portal can lose a control before its first settle.
      if (mounted && (row === owner || focused) && !row.order.length) recordOrder();
      if (focused) detached = { row, element };
      row[slot] = null;
      scheduleSettle();
    };
  };

  const registerTarget = (id: unknown): RefCallback<HTMLElement> => element => {
    if (!element) return;
    const row = rows.get(id) ?? { control: null, confirmation: null, target: null, order: [] };
    rows.set(id, row);
    row.target = element;
    // Only a key held on the target itself: the other controls inside it keep their own repeat.
    const onKey = (event: KeyboardEvent) => { if (event.target === element) blockRepeatsExceptTyping(event); };
    element.addEventListener('keydown', onKey, true);
    scheduleSettle();
    return () => {
      element.removeEventListener('keydown', onKey, true);
      const focused = mounted && element.contains(element.ownerDocument.activeElement);
      if (mounted && (row === owner || focused) && !row.order.length) recordOrder();
      if (focused) detached = { row, element };
      row.target = null;
      scheduleSettle();
    };
  };

  return {
    api: {
      control: (id: unknown) => register(id, 'control'),
      confirmation: (id: unknown) => register(id, 'confirmation'),
      target: (id: unknown) => registerTarget(id),
    },
    mount() {
      mounted = true;
      return () => {
        mounted = false;
        endAct();
        add?.removeEventListener('keydown', blockRepeatsExceptTyping, true);
        add = null;
        detached = null;
        rows.clear();
        queued = false;
      };
    },
    layout(nextFallback: RefObject<HTMLElement | null> | undefined, nextPaused: boolean, nextGeneration: unknown) {
      fallback = nextFallback;
      paused = nextPaused;
      if (paused || generation !== nextGeneration) endAct();
      generation = nextGeneration;
      settle();
    },
  };
}

/**
 * Registers a row's removal control, optional confirmation, and optional focus target under the same unique, stable ID.
 * When the last acted-on row and its confirmation leave, hands focus to a neighbour (its `target` if registered, else its `control`) or the fallback.
 * A row that leaves with focus can also hand it on without an act.
 * A new `generation` (the same rows under another owner) or a paused surface ends the wait.
 */
export function useRowRemoval(fallback?: RefObject<HTMLElement | null>, generation?: unknown) {
  const [removal] = useState(createRowRemoval);
  const paused = useSurfacePaused();
  useLayoutEffect(() => removal.mount(), [removal]);
  useLayoutEffect(() => { removal.layout(fallback, paused, generation); });
  return removal.api;
}
