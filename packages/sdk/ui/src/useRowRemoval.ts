import { useLayoutEffect, useState, type RefCallback, type RefObject } from 'react';
import { isFocusUnclaimed } from './focusHome';

type Row = {
  control: HTMLElement | null;
  confirmation: HTMLElement | null;
  order: readonly Row[];
};

const acted = new WeakSet<Event>();
const modifiers = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'Hyper', 'Super', 'Symbol', 'Fn', 'CapsLock', 'NumLock', 'ScrollLock', 'FnLock', 'SymbolLock']);
const activates = (key: string) => key === 'Enter' || key === ' ';
const gone = (row: Row) => !row.control && !row.confirmation;
const contains = (element: HTMLElement | null, target: EventTarget | null) => {
  const NodeType = element?.ownerDocument.defaultView?.Node;
  return !!element && !!NodeType && target instanceof NodeType && element.contains(target);
};

// Radix lifts aria-hidden in passive cleanup, after a same-commit layout handover can take focus.
const canTakeFocus = (element: HTMLElement | null | undefined): element is HTMLElement =>
  !!element?.isConnected && !element.matches(':disabled') && !element.closest('[inert], [hidden]');

function createRowRemoval() {
  const rows = new Map<unknown, Row>();
  let owner: Row | null = null;
  let ownerDocument: Document | null = null;
  let detached: { row: Row; element: HTMLElement } | null = null;
  let mounted = false;
  let orderPending = false;
  let fallback: RefObject<HTMLElement | null> | undefined;
  let guard: { key: string; held: boolean; dispose: () => void } | null = null;

  const controlsInOrder = () => [...rows.values()]
    .filter((row): row is Row & { control: HTMLElement } => row.control !== null)
    .sort((a, b) => a.control.compareDocumentPosition(b.control) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);

  function recordOrder(): Row[] {
    orderPending = false;
    const order = controlsInOrder();
    for (const row of order) row.order = order;
    return order;
  }

  function stopGuard() {
    if (!guard) return;
    const { dispose } = guard;
    guard = null;
    dispose();
  }

  function guardKey(event: KeyboardEvent) {
    if (!event.repeat) stopGuard();
    else if (event.key === guard?.key) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }

  function releaseKey(event: KeyboardEvent) {
    if (event.key === guard?.key) stopGuard();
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
    if (!event.repeat && !modifiers.has(event.key) && !activates(event.key) && !contains(owner?.confirmation ?? null, event.target)) endAct();
  }

  function actOn(row: Row, element: HTMLElement, event: Event) {
    if (!mounted || acted.has(event)) return;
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
    const view = doc.defaultView;
    if (!guard || guard.held || !view) return;
    const { key } = guard;
    stopGuard();
    guard = { key, held: true, dispose: () => {
      view.removeEventListener('keydown', guardKey, true);
      view.removeEventListener('keyup', releaseKey, true);
      view.removeEventListener('pointerdown', stopGuard, true);
      view.removeEventListener('mousedown', stopGuard, true);
    } };
    view.addEventListener('keydown', guardKey, true);
    view.addEventListener('keyup', releaseKey, true);
    view.addEventListener('pointerdown', stopGuard, true);
    view.addEventListener('mousedown', stopGuard, true);
  }

  function settle() {
    if (!mounted) return;
    const note = detached;
    detached = null;
    const left = owner && gone(owner) ? owner
      : note && gone(note.row) && !note.element.isConnected ? note.row : null;
    if (left && left === owner) endAct();
    const previous = left?.order ?? [];
    const order = recordOrder();
    for (const [id, row] of rows) {
      if (!gone(row)) continue;
      row.order = [];
      rows.delete(id);
    }
    if (!left) return;

    const add = fallback?.current;
    const doc = order[0]?.control?.ownerDocument ?? add?.ownerDocument;
    if (!doc) return;
    const active = doc.activeElement;
    const onControl = order.some(row => row.control === active);
    const onListAncestor = active && (order.length
      ? order.every(row => active.contains(row.control))
      : add && add !== active && active.contains(add));
    if (!isFocusUnclaimed(doc) && !onControl && !onListAncestor) return;

    const above = previous.slice(0, previous.indexOf(left)).reverse().find(row => row.control);
    const at = above ? order.indexOf(above) + 1 : 0;
    const neighbours = [...order.slice(at), ...order.slice(0, at).reverse()];
    (neighbours.map(row => row.control).find(canTakeFocus) ?? (canTakeFocus(add) ? add : null))?.focus();
  }

  const register = (id: unknown, slot: 'control' | 'confirmation'): RefCallback<HTMLElement> => element => {
    if (!element) return;
    let row = rows.get(id);
    if (!row) {
      row = { control: null, confirmation: null, order: [] };
      rows.set(id, row);
    }
    const registered = row;
    registered[slot] = element;
    const onAct = (event: Event) => { actOn(registered, element, event); };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || !activates(event.key)) return;
      stopGuard();
      // A keyboard click can follow a microtask checkpoint during keydown dispatch.
      const expires = setTimeout(stopGuard, 0);
      guard = { key: event.key, held: false, dispose: () => { clearTimeout(expires); } };
    };
    element.addEventListener('click', onAct);
    element.addEventListener('keydown', onKeyDown);
    element.addEventListener('keyup', releaseKey);
    if (slot === 'confirmation') element.addEventListener('submit', onAct);
    if (slot === 'control' && !orderPending) {
      orderPending = true;
      // A portal can attach its controls in a commit of its own.
      queueMicrotask(() => { if (mounted && orderPending) recordOrder(); });
    }
    return () => {
      element.removeEventListener('click', onAct);
      element.removeEventListener('keydown', onKeyDown);
      element.removeEventListener('keyup', releaseKey);
      if (slot === 'confirmation') element.removeEventListener('submit', onAct);
      if (registered[slot] !== element) return;
      if (mounted && orderPending) recordOrder();
      if (mounted && element.contains(element.ownerDocument.activeElement)) detached = { row: registered, element };
      registered[slot] = null;
      // At ref cleanup the confirmation can still be in the document with its focus trap active.
      if (slot === 'confirmation') queueMicrotask(settle);
    };
  };

  return {
    api: {
      control: (id: unknown) => register(id, 'control'),
      confirmation: (id: unknown) => register(id, 'confirmation'),
    },
    mount() {
      mounted = true;
      return () => {
        mounted = false;
        endAct();
        stopGuard();
        detached = null;
        rows.clear();
        orderPending = false;
      };
    },
    layout(nextFallback: RefObject<HTMLElement | null> | undefined) {
      fallback = nextFallback;
      settle();
    },
  };
}

/**
 * Registers a row's removal control and optional confirmation under the same stable ID.
 * When the last acted-on row and its confirmation leave, hands focus to a neighbour or the fallback.
 * A row that leaves with focus can also hand it on without an act.
 */
export function useRowRemoval(fallback?: RefObject<HTMLElement | null>) {
  const [removal] = useState(createRowRemoval);
  useLayoutEffect(() => removal.mount(), [removal]);
  useLayoutEffect(() => { removal.layout(fallback); });
  return removal.api;
}
