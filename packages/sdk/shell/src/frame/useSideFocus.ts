import { useLayoutEffect, useRef } from 'react';
import { isProgrammaticFocus } from '@ap/components';
import type { useMainTabOptional } from '@ap/kernel/host';
import { isFocusUnclaimed } from '@ap/ui';
import { useLatestRef } from '../latestRef';
import { MAIN_PANE, paneElementId } from './sideSplit';

/** Keys that do nothing alone: the modifier keys of UI Events, the locks among them. */
const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'Hyper', 'Super', 'Symbol', 'Fn', 'CapsLock', 'NumLock', 'ScrollLock', 'FnLock', 'SymbolLock']);

/**
 * The pane that has the focus now, on its dock tab, on its card or inside; `working` when nothing on the page has it. Null on any other control, where a person
 * put it. `working` alone does not say it: a press on a control that takes no focus moves that and leaves the focus where it is.
 */
function focusedPane(working: string | null): string | null {
  const at = document.activeElement;
  if (at === null || isFocusUnclaimed()) return working;
  const dockTab = at.closest<HTMLElement>('[data-pane-dock] [data-tab-panel-id]');
  // The tab list calls the first screen by an id of its own, which no card has.
  if (dockTab) { const { tabPanelId: id = '' } = dockTab.dataset; return document.getElementById(paneElementId(id)) ? id : MAIN_PANE; }
  const card = at.closest<HTMLElement>(`#${paneElementId(MAIN_PANE)}, [data-side-screen]`);
  return card && (card.dataset.sideScreen ?? MAIN_PANE);
}

/**
 * The shell's part in the kernel's one request for the focus: it tells which pane has the focus, and ends the request where the person goes on, with a press or
 * a key. Inside the screen that is only to be kept in front they go on with that, so they do not end it. A request that follows the focus in its cell ends also with any other move of it until its screens are drawn. Else a focus event does not count: a menu,
 * a dialog or a review that closes gives the focus back late, and no person did that. `usePanes` gives the focus. `drawn` is the tab whose screens are on the
 * page, null at an address without a menu: every tab has cells of its own.
 */
export function useSideFocus({ mainTab, drawn, working, onPersonActs }: {
  mainTab: ReturnType<typeof useMainTabOptional>; drawn: string | null; working: string; /** With a press, a key or a move of the focus. */ onPersonActs: () => void;
}) {
  const sideFocus = mainTab?.sideFocus;
  const page = useLatestRef({ drawn, working });
  const drawnRequest = useRef(mainTab?.focusRequest);
  const press = useRef<{ target: Element; pointerId: number | null } | null>(null);
  useLayoutEffect(() => { drawnRequest.current = mainTab?.focusRequest; });
  useLayoutEffect(() => { press.current = null; }, [drawn]);
  useLayoutEffect(() => {
    if (!sideFocus) return;
    const detach = sideFocus.attach({ focusedPane: (tab, orWorking) => (page.current.drawn === tab ? focusedPane(orWorking ? page.current.working : null) : null) });
    const onPress = ({ target }: Event) => {
      onPersonActs();
      const now = sideFocus.get();
      if (now?.focus !== 'keep' || !(target instanceof Node && document.getElementById(paneElementId(now.pane))?.contains(target))) sideFocus.end();
    };
    const endPress = () => { press.current = null; };
    const onPointerDown = (event: PointerEvent) => {
      press.current = event.button === 0 && event.isPrimary && event.target instanceof Element
        ? { target: event.target, pointerId: event.pointerId } : null;
      onPress(event);
    };
    const onMouseDown = (event: MouseEvent) => {
      if (event.button !== 0) endPress();
      // Touch compatibility mouse events can come after pointerup, before native focus.
      else if (!press.current && event.target instanceof Element) press.current = { target: event.target, pointerId: null };
    };
    const onPointerEnd = (event: PointerEvent) => { if (press.current?.pointerId === event.pointerId) endPress(); };
    const onKey = (event: KeyboardEvent) => {
      if (MODIFIERS.has(event.key)) return;
      endPress();
      if (!event.repeat) onPress(event);
    };
    const onFocus = () => {
      // An area that holds a lost focus (`useFocusHome`): nobody moved it.
      if (isFocusUnclaimed()) return;
      onPersonActs();
      const now = sideFocus.get();
      if (now?.follows && now !== drawnRequest.current && !isProgrammaticFocus()) sideFocus.end(now);
    };
    const endEvents = ['pointerup', 'pointercancel', 'lostpointercapture'] as const;
    const mouseEndEvents = ['mouseup', 'dragstart', 'click'] as const;
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('mousedown', onMouseDown, true);
    for (const event of endEvents) document.addEventListener(event, onPointerEnd, true);
    for (const event of mouseEndEvents) document.addEventListener(event, endPress, true);
    window.addEventListener('blur', endPress);
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('focusin', onFocus, true);
    return () => {
      detach();
      endPress();
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('mousedown', onMouseDown, true);
      for (const event of endEvents) document.removeEventListener(event, onPointerEnd, true);
      for (const event of mouseEndEvents) document.removeEventListener(event, endPress, true);
      window.removeEventListener('blur', endPress);
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('focusin', onFocus, true);
    };
  }, [sideFocus, page, onPersonActs]);
  return (focused: Element) => {
    const target = press.current?.target;
    return target !== undefined && !isProgrammaticFocus()
      && (focused.contains(target) || target.closest('label')?.control === focused);
  };
}
