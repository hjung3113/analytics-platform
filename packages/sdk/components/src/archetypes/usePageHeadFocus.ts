import { useCallback, useInsertionEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { isFocusUnclaimed } from '@ap/ui';
import { isPageHeadShown, type PageHeadPlace, type PageHeadValue } from './pageHeadState';

type ControlRef = RefObject<HTMLButtonElement | null>;
/** The controls of the head at its three places, each empty while it is not drawn. `lineMenu`: the page's `⋯` on a one-line head. */
export type PageHeadControls = Record<'expand' | 'collapse' | 'headPin' | 'rowTrigger' | 'lineTrigger' | 'linePin' | 'lineClose' | 'lineNotes' | 'lineMenu', ControlRef>;
type Left = { active: HTMLElement; from: PageHeadPlace; kind: 'pin' | 'menu' | 'control' };

function makeControls(): PageHeadControls {
  const empty = (): ControlRef => ({ current: null });
  return {
    expand: empty(), collapse: empty(), headPin: empty(), rowTrigger: empty(),
    lineTrigger: empty(), linePin: empty(), lineClose: empty(), lineNotes: empty(), lineMenu: empty(),
  };
}

/** The control the value has at a place. A temporary editor waits for its own «닫기»: the trigger beside it can still fold into `⋯`. */
function controlOf(controls: PageHeadControls, value: PageHeadValue, place: PageHeadPlace, editor: boolean): ControlRef {
  const line = place === 'line';
  if (value === 'pinned') return line ? controls.linePin : controls.headPin;
  if (value === 'kept') return line ? controls.lineClose : controls.collapse;
  if (place === 'head') return isPageHeadShown(value) ? controls.collapse : controls.expand;
  if (place === 'row') return controls.rowTrigger;
  const trigger = editor ? controls.lineTrigger : controls.lineNotes;
  return trigger.current ? trigger : controls.lineMenu;
}

/**
 * One rule for keyboard focus when the page moves the head (#4622): focus that leaves with a place goes to the counterpart in the new
 * one, pin to pin and any other control to the control of the value. A move can take several commits, and a place's container can leave
 * one before its controls, so what had focus is read as each surface is detached and kept until the new control is in the document.
 * Focus the person or the page puts elsewhere meanwhile wins.
 */
export function usePageHeadFocus({ place, value, editor, contentHost, titleMenu }: {
  place: PageHeadPlace | null; value: PageHeadValue; editor: boolean; contentHost: HTMLElement | null; titleMenu: ControlRef;
}) {
  const [controls] = useState(makeControls);
  const left = useRef<Left | null>(null);
  const placeNow = useRef(place);
  useInsertionEffect(() => { placeNow.current = place; });

  /** Call while the surface is still in the document (a ref's cleanup). `owns`: the focused element is one of the head's own there. */
  const leave = useCallback((from: PageHeadPlace, owns: (active: Element) => boolean) => {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || isFocusUnclaimed() || !owns(active)) return;
    const pin = active === controls.headPin.current || active === controls.linePin.current;
    const note: Left = { active, from, kind: pin ? 'pin' : active === controls.lineMenu.current ? 'menu' : 'control' };
    left.current = note;
    // What moves the head registers in a layout effect or a DOM ref, so the place changes in the same task as this note. If it has not
    // changed by the microtask, no move is under way: a layer closed or a button folded, and the page may draw nothing more that would
    // `settle` the note. A surface that registered in a passive effect would come too late for it.
    queueMicrotask(() => { if (left.current === note && placeNow.current === from) left.current = null; });
  }, [controls]);

  const settle = () => {
    const note = left.current;
    if (!note) return;
    const { active, from, kind } = note;
    const shown = active.isConnected && !active.closest('[hidden]');
    if (!place || place === 'flow' || shown || !isFocusUnclaimed()) { left.current = null; return; }
    // The content moves with its host, which puts its focus back itself.
    if (!active.isConnected && contentHost?.contains(active)) return;
    const pin = place === 'line' ? controls.linePin : controls.headPin;
    const target = kind === 'menu' && place !== 'line' && titleMenu.current ? titleMenu
      : kind === 'pin' && pin.current ? pin : controlOf(controls, value, place, editor);
    if (!target.current?.isConnected) return;
    left.current = null;
    // Within one place each control has its own rule for closing.
    if (from !== place) target.current.focus({ preventScroll: true });
  };
  useLayoutEffect(settle);

  const [watch] = useState(() => {
    const surface = (from: PageHeadPlace) => (node: HTMLElement | null) => node ? () => leave(from, active => node.contains(active)) : undefined;
    const isOne = (...refs: ControlRef[]) => (active: Element) => refs.some(ref => ref.current === active);
    return {
      /** The head's own box, also of the temporary editor under a folded bar. */
      head: surface('head'),
      rowPopover: surface('row'),
      /** The line's popovers and its temporary or pinned editor. */
      lineEditor: surface('line'),
      /** A button of the head on the line or in its `⋯`: it can leave a line that stays, as on a live page. */
      lineButton: surface('line'),
      /** The rest of the row and the line belongs to others: only the head's controls count. */
      row: () => leave('row', isOne(controls.rowTrigger)),
      line: () => leave('line', isOne(controls.lineMenu)),
    };
  });
  /** Focus is on its way to another place, so the place it left does not catch it with a fallback of its own. Read in a layout effect. */
  const isMoving = useCallback(() => {
    const to = placeNow.current;
    return Boolean(left.current && to && to !== 'flow' && to !== left.current.from);
  }, []);
  return { controls, watch, isMoving, settle };
}

export type PageHeadFocus = ReturnType<typeof usePageHeadFocus>;
