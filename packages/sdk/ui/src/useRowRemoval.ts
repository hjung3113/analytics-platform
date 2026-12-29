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
  const rows = new Map<unknown, Row[]>();
  let owner: Row | null = null;
  let ownerDocument: Document | null = null;
  let detached: { row: Row; element: HTMLElement } | null = null;
  let mounted = false;
  let queued = false;
  let fallback: RefObject<HTMLElement | null> | undefined;
  let guard: Window | null = null;

  const controlsInOrder = () => [...rows.values()].flat()
    .filter((row): row is Row & { control: HTMLElement } => row.control !== null)
    .sort((a, b) => a.control.compareDocumentPosition(b.control) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);

  function recordOrder(): Row[] {
    const order = controlsInOrder();
    for (const row of order) row.order = order;
    return order;
  }

  const guardListeners = { keydown: guardKey, keyup: releaseKey, pointerdown: stopGuard, mousedown: stopGuard } as const;

  function stopGuard() {
    for (const [type, listener] of Object.entries(guardListeners)) guard?.removeEventListener(type, listener as EventListener, true);
    guard = null;
  }

  function guardKey(event: KeyboardEvent) {
    if (!event.repeat) stopGuard();
    else if (activates(event.key)) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }

  function releaseKey(event: KeyboardEvent) {
    if (activates(event.key)) stopGuard();
  }

  function arm(doc: Document) {
    if (guard === doc.defaultView) return;
    stopGuard();
    guard = doc.defaultView;
    for (const [type, listener] of Object.entries(guardListeners)) guard?.addEventListener(type, listener as EventListener, true);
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
    arm(doc);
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
    for (const [id, group] of rows) {
      const remaining = group.filter(row => {
        if (!gone(row)) return true;
        row.order = [];
        return false;
      });
      if (remaining.length === 0) rows.delete(id);
      else if (remaining.length !== group.length) rows.set(id, remaining);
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
    const canHandOver = isFocusUnclaimed(doc) || onControl || onListAncestor;

    const above = previous.slice(0, previous.indexOf(left)).reverse().find(row => row.control);
    const at = above ? order.indexOf(above) + 1 : 0;
    const neighbours = [...order.slice(at), ...order.slice(0, at).reverse()];
    const target = canHandOver && (neighbours.map(row => row.control).find(canTakeFocus) ?? (canTakeFocus(add) ? add : null));
    if (target) {
      arm(doc);
      target.focus();
    }
  }

  const register = (id: unknown, slot: 'control' | 'confirmation'): RefCallback<HTMLElement> => element => {
    if (!element) return;
    const group = rows.get(id) ?? [];
    let registered = group.find(row => !row[slot]);
    if (!registered) {
      registered = { control: null, confirmation: null, order: [] };
      group.push(registered);
      rows.set(id, group);
    }
    const row = registered;
    row[slot] = element;
    const onAct = (event: Event) => { actOn(row, element, event); };
    element.addEventListener('click', onAct);
    if (slot === 'confirmation') element.addEventListener('submit', onAct);
    scheduleSettle();
    return () => {
      element.removeEventListener('click', onAct);
      if (slot === 'confirmation') element.removeEventListener('submit', onAct);
      // A newly attached portal can lose a control before its first settle.
      if (mounted && !row.order.length) recordOrder();
      if (mounted && element.contains(element.ownerDocument.activeElement)) detached = { row, element };
      row[slot] = null;
      scheduleSettle();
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
        queued = false;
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
