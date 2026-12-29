import { useLayoutEffect, useRef } from 'react';
import { isProgrammaticFocus } from '@ap/components';
import type { useMainTabOptional } from '@ap/kernel/host';
import { isFocusUnclaimed } from '@ap/ui';
import { useLatestRef } from '../latestRef';
import { MAIN_PANE, paneElementId } from './sideSplit';

/** Keys that do nothing alone: the modifier keys of UI Events, the locks among them. */
export const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'Hyper', 'Super', 'Symbol', 'Fn', 'CapsLock', 'NumLock', 'ScrollLock', 'FnLock', 'SymbolLock']);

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
  const lastKey = useRef(false);
  useLayoutEffect(() => { drawnRequest.current = mainTab?.focusRequest; });
  useLayoutEffect(() => {
    if (!sideFocus) return;
    const detach = sideFocus.attach({ focusedPane: (tab, orWorking) => (page.current.drawn === tab ? focusedPane(orWorking ? page.current.working : null) : null) });
    const onPress = ({ target }: Event) => {
      onPersonActs();
      const now = sideFocus.get();
      if (now?.focus !== 'keep' || !(target instanceof Node && document.getElementById(paneElementId(now.pane))?.contains(target))) sideFocus.end();
    };
    const onBlur = () => { lastKey.current = false; };
    const onPointerDown = (event: PointerEvent) => {
      lastKey.current = false;
      onPress(event);
    };
    const onKey = (event: KeyboardEvent) => {
      // Shift held for a click repeats its keydown, and that is no key press after the pointer.
      if (MODIFIERS.has(event.key)) return;
      lastKey.current = true;
      if (!event.repeat) onPress(event);
    };
    const onFocus = () => {
      // An area that holds a lost focus (`useFocusHome`): nobody moved it.
      if (isFocusUnclaimed()) return;
      onPersonActs();
      const now = sideFocus.get();
      if (now?.follows && now !== drawnRequest.current && !isProgrammaticFocus()) sideFocus.end(now);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('blur', onBlur);
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('focusin', onFocus, true);
    return () => {
      detach();
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('focusin', onFocus, true);
    };
  }, [sideFocus, page, onPersonActs]);
  return { lastInputIsKey: () => lastKey.current };
}
