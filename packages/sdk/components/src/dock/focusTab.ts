import { isFocusUnclaimed, listenForFocusClaim } from '@ap/ui';
import { alignUnderChrome, revealDockGroup, revealInScrollContainer, USER_SCROLL_INPUT, type RowPlacement } from '../visibleArea';
import { isRecoveryFocus, programmaticFocus } from './programmaticFocus';

/** Focus without the browser's scroll; in row mode the workspace's scroll container then reveals the element below its sticky chrome. */
export function focusRevealing(element: HTMLElement, layout: HTMLElement | null | undefined, rowMode: boolean, placement?: RowPlacement): void {
  element.focus({ preventScroll: true });
  if (rowMode && layout) revealInScrollContainer(element, layout, placement);
}

/** The workspace's own dock, not a standalone dock its toolbar actions may render first. */
export const workspaceDock = (root: HTMLElement | null | undefined): Element | null | undefined =>
  (root?.querySelector('[data-workspace-dock]') ?? root)?.querySelector('[data-dock-layout]');

export const workspaceTab = (root: HTMLElement | null | undefined, panelId: string): HTMLElement | undefined => {
  const layout = workspaceDock(root);
  return Array.from(layout?.querySelectorAll<HTMLElement>('[role="tab"][data-tab-panel-id]') ?? [])
    .find(item => item.dataset.tabPanelId === panelId && item.closest('[data-dock-layout]') === layout);
};

/** The last word on a key step: the browser's own focus shows a control that is out of sight, but leaves one alone of which a little shows. */
function showFocused(element: HTMLElement): void {
  element.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
}

/**
 * Focus for a step the person takes with Tab. The dock lines up its pane and row first, and the browser shows the control last: it knows every box
 * around the element, so nothing the dock moves can hide the focus.
 */
export function focusByKey(element: HTMLElement, layout: HTMLElement, rowMode: boolean): void {
  revealDockGroup(element);
  if (rowMode) revealInScrollContainer(element, layout);
  element.focus();
  showFocused(element);
}

/** The same order for a tab an arrow key chose: it holds the focus before it is drawn, and a second `focus()` would not scroll. */
export function revealChosenTab(tab: HTMLElement): void {
  revealDockGroup(tab);
  if (tab === document.activeElement) showFocused(tab);
}

/**
 * Shows what the browser's own Tab step focuses in the dock. The browser has scrolled when the focus arrives. It listens from the Tab to that arrival
 * only, so a focus that no Tab moved stays as it is.
 */
export function showBrowserSteps(layout: HTMLElement): () => void {
  const page = layout.ownerDocument;
  let stop: (() => void) | undefined;
  const end = () => {
    stop?.();
    stop = undefined;
    page.removeEventListener('pointerdown', end, true);
  };
  const onKey = (event: KeyboardEvent) => {
    end();
    if (event.key !== 'Tab') return;
    page.addEventListener('pointerdown', end, true);
    stop = listenForFocusClaim(page, target => {
      end();
      if (target instanceof HTMLElement && layout.contains(target)) showFocused(target);
    });
  };
  // Capture on the document: the read-only preview stops keys before they reach the dock, and a step can come from outside it.
  page.addEventListener('keydown', onKey, true);
  return () => {
    end();
    page.removeEventListener('keydown', onKey, true);
  };
}

type FocusOutcome = 'focused' | 'gave-up' | 'interrupted' | 'stopped' | 'cancelled';

/**
 * Focuses what `find` returns once the engine or host has drawn it and it is visible: a changed tree is laid out a moment later, and a tab
 * may be rebuilt or moved to another group meanwhile. Retries every 30 ms for about 300 ms while `alive`, then gives up. Any focus move that
 * is not the dock's own recovery (`isRecoveryFocus`) ends the hand-off so a late timer never takes back focus the user moved.
 */
function focusWhenDrawn(
  find: () => HTMLElement | null | undefined,
  focus: (element: HTMLElement) => void,
  alive: () => boolean = () => true,
  done?: (outcome: FocusOutcome) => void,
  ignoreFocus?: (target: EventTarget | null) => boolean,
): () => void {
  let tries = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let finished = false;
  const finish = (outcome: FocusOutcome) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    stopListening();
    done?.(outcome);
  };
  function onFocus(target: Element) {
    if (!isRecoveryFocus() && !ignoreFocus?.(target)) finish('interrupted');
  }
  const attempt = () => {
    if (finished) return;
    if (!alive()) { finish('stopped'); return; }
    const element = find();
    if (element?.isConnected && !element.closest('[inert], [hidden]')) {
      programmaticFocus(() => { focus(element); }, 'recovery');
      finish('focused');
    } else if (++tries < 10) timer = setTimeout(attempt, 30);
    else finish('gave-up');
  };
  const stopListening = listenForFocusClaim(document, onFocus);
  timer = setTimeout(attempt, 0);
  return () => { finish('cancelled'); };
}

/**
 * Focuses the tab of `panelId` in the layout under `root` once the engine has laid a changed tree out: the tab it had may have been rebuilt or
 * moved to another group, so it retries for about 300 ms. The board shares the underlying `focusSoon` retry through `@ap/components/dock`.
 */
export function focusTabSoon(root: () => HTMLElement | null | undefined, panelId: string, placement?: RowPlacement): () => void {
  return focusTabWhenDrawn(root, () => workspaceTab(root(), panelId), placement);
}

function focusTabWhenDrawn(root: () => HTMLElement | null | undefined, find: () => HTMLElement | undefined, placement?: RowPlacement): () => void {
  return focusWhenDrawn(find, tab => {
    const element = root();
    focusRevealing(tab, element, element?.dataset.workspaceMode === 'stack', placement);
  }, () => root()?.isConnected === true && (!placement || placement.isCurrent()));
}

/**
 * Call before `panelId` is hidden or deleted. The returned function then moves focus to the tab in front of the group it left, or to the
 * tab of `primaryId` when no other panel of that group is left. The tab is read from the drawn dock once the panel is gone from it: which tab
 * comes to the front depends on the command, on what the menu drops along with it, and on the display (a narrow workspace shows one group).
 */
export function focusGroupAfterLeave(root: () => HTMLElement | null | undefined, panelId: string, primaryId: () => string): () => void {
  const groupTabs = (tab: HTMLElement | undefined) => Array.from(tab?.closest('[role="tablist"]')?.querySelectorAll<HTMLElement>('[role="tab"][data-tab-panel-id]') ?? []);
  const others = groupTabs(workspaceTab(root(), panelId)).flatMap(({ dataset: { tabPanelId: id } }) => id === undefined || id === panelId ? [] : [id]);
  return () => {
    focusTabWhenDrawn(root, () => {
      if (workspaceTab(root(), panelId)) return undefined;
      const left = others.map(id => workspaceTab(root(), id)).find(tab => tab !== undefined);
      return left ? groupTabs(left).find(tab => tab.getAttribute('aria-selected') === 'true') : workspaceTab(root(), primaryId());
    });
  };
}

/** Focuses the tab of the first of `panelIds` that shows, without scrolling: what held focus went away and nobody asked to go there. */
export function focusTabInPlace(root: () => HTMLElement | null | undefined, panelIds: () => readonly string[]): () => void {
  return focusSoon(
    () => panelIds().map(id => workspaceTab(root(), id)).find(tab => tab && !tab.closest('[inert], [hidden]')),
    undefined, () => root()?.isConnected === true, undefined, { preventScroll: true },
  );
}

/** Focuses the element `find` returns once it is rendered and visible, like `focusTabSoon` (a chip appears after the layout change). */
export function focusSoon(
  find: () => HTMLElement | null | undefined,
  ignoreFocus?: (target: EventTarget | null) => boolean,
  alive?: () => boolean,
  done?: (outcome: FocusOutcome) => void,
  options?: { preventScroll?: boolean },
): () => void {
  return focusWhenDrawn(
    find,
    element => { element.focus(options?.preventScroll ? { preventScroll: true } : undefined); },
    alive,
    done,
    ignoreFocus,
  );
}

const shown = (element: Element | null | undefined): element is HTMLElement =>
  element instanceof HTMLElement && element.isConnected && !element.closest('[inert], [hidden]')
  && (typeof element.checkVisibility !== 'function' || element.checkVisibility({ visibilityProperty: true }));

/** The watch of the latest panel addition; there is one keyboard focus, so one watch at a time. */
let activeWatch: (() => void) | null = null;

/** A focused reveal takes over the chart addition's fallback watch, and only focuses the settled active tab. */
export function focusRevealedTab(root: HTMLElement, panelId: string) {
  activeWatch?.();
  let cancelRetry: (() => void) | undefined;
  let disposeMotion: (() => void) | undefined;
  const stop = () => {
    if (activeWatch !== stop) return;
    activeWatch = null;
    cancelRetry?.();
    USER_SCROLL_INPUT.forEach(type => document.removeEventListener(type, stop, true));
  };
  activeWatch = stop;
  USER_SCROLL_INPUT.forEach(type => document.addEventListener(type, stop, { capture: true, passive: true }));
  cancelRetry = focusWhenDrawn(() => {
    const tab = workspaceTab(root, panelId);
    return tab?.getAttribute('aria-selected') === 'true' && shown(tab) ? tab : null;
  }, tab => {
    tab.focus({ preventScroll: true });
    const row = tab.closest<HTMLElement>('.dv-groupview');
    if (row && root.isConnected && root.dataset.workspaceMode === 'stack') {
      disposeMotion = alignUnderChrome(row, root, () => root.isConnected && root.dataset.workspaceMode === 'stack');
    }
  }, () => root.isConnected, stop);
  return {
    stopWatching: stop,
    dispose: () => { stop(); disposeMotion?.(); },
  };
}

/**
 * Keeps focus on a menu trigger inside a workspace panel after its menu added panel `panelId`. The engine lays the addition out a moment
 * later: it may rebuild the trigger, found again in the same dock panel by its `data-focus-key`, or put the new panel in front of the
 * trigger's panel, which drops focus to the document; focus then moves to the added panel's tab (also when the trigger never returns). Watches for about 600 ms and stops at
 * the first focus or pointer input elsewhere, so it never takes back focus the user moved.
 */
export function keepFocusAfterPanelAdd(trigger: HTMLElement, panelId: string, onUnavailable?: () => void): void {
  const root = trigger.closest<HTMLElement>('[data-panel-workspace]');
  const layout = trigger.closest('[data-dock-layout]');
  const source = trigger.closest<HTMLElement>('[data-dock-panel]')?.dataset.dockPanel;
  const key = trigger.dataset.focusKey;
  const hosts = () => Array.from(layout?.querySelectorAll<HTMLElement>('[data-dock-panel]') ?? [])
    .filter(host => host.dataset.dockPanel === source && host.closest('[data-dock-layout]') === layout);
  const inSource = (element: Element) => element.closest('[data-dock-layout]') === layout
    && element.closest<HTMLElement>('[data-dock-panel]')?.dataset.dockPanel === source;
  const isTrigger = (element: Element) => element === trigger
    || (key !== undefined && element instanceof HTMLElement && element.dataset.focusKey === key && inSource(element));
  const current = () => {
    if (trigger.isConnected || key === undefined || source === undefined) return trigger;
    return hosts().flatMap(host => Array.from(host.querySelectorAll<HTMLElement>('[data-focus-key]')))
      .find(element => element.dataset.focusKey === key && inSource(element) && shown(element));
  };
  // The new panel's tab is the fallback only once the trigger's panel is out of sight, or the watch ends without finding the trigger.
  const covered = () => source === undefined || !hosts().some(host => shown(host));
  const lost = () => isFocusUnclaimed() || !shown(document.activeElement);
  let tries = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    if (activeWatch === stop) activeWatch = null;
    clearTimeout(timer);
    stopListening();
    document.removeEventListener('pointerdown', stop, true);
  };
  // Focus inside the closing menu or on the trigger (Radix returning it) is the hand-off itself; anywhere else is the user's move.
  function onFocus(target: Element) {
    if (isTrigger(target) || target.closest('[role="menu"]')) return;
    stop();
  }
  const unavailable = () => {
    stop();
    if (lost()) onUnavailable?.();
  };
  const attempt = () => {
    if (!root?.isConnected) { unavailable(); return; }
    if (lost()) {
      const again = current();
      if (shown(again)) programmaticFocus(() => { again.focus({ preventScroll: true }); }, 'recovery');
      else if (covered() || tries === 19) {
        const tab = workspaceTab(root, panelId);
        if (shown(tab)) { stop(); programmaticFocus(() => { focusRevealing(tab, root, root.dataset.workspaceMode === 'stack'); }, 'recovery'); return; }
      }
    }
    if (++tries < 20) timer = setTimeout(attempt, 30);
    else unavailable();
  };
  // A newer addition owns the focus hand-off: an earlier watch on the same trigger would otherwise reach its own tab first.
  activeWatch?.();
  activeWatch = stop;
  const stopListening = listenForFocusClaim(document, onFocus);
  document.addEventListener('pointerdown', stop, true);
  timer = setTimeout(attempt, 0);
}

/** The ⋯ (or merged chart «더보기») in the header of the group whose active panel is `panelId`, in `layout` only. */
const groupMenu = (layout: Element, panelId: string): HTMLElement | undefined =>
  Array.from(layout.querySelectorAll<HTMLElement>('[data-dock-group-actions]'))
    .find(slot => slot.dataset.dockActive === panelId && slot.closest('[data-dock-layout]') === layout)
    ?.querySelector<HTMLElement>('[data-dock-group-menu]') ?? undefined;

/** Per layout, the group whose menu a caller handed focus back to (`returnToGroupMenu`), until the user's next focus or pointer move elsewhere. */
const menuClaims = new WeakMap<Element, { panelId: string; release: () => void }>();

/**
 * Returns focus to the group menu that opened a surface outside the layout (panel settings, #3140): the trigger itself, or, when the group's
 * header was drawn again while the surface was open, the current menu of the group whose active panel is `panelId`. False when neither is
 * shown. It also claims that menu until the user's next focus or pointer move elsewhere: closing the surface can still widen the workspace
 * past its compact width, and the engine's rebuild then hands focus on to the new menu (`menuAfterRebuild`). Opening or closing the surface
 * rebuilds nothing else (#3166).
 */
export function returnToGroupMenu(trigger: HTMLElement, layout: Element, panelId: string): boolean {
  const menu = shown(trigger) ? trigger : groupMenu(layout, panelId);
  if (!shown(menu)) return false;
  programmaticFocus(() => { menu.focus({ preventScroll: true }); }, 'recovery');
  if (document.activeElement !== menu) return false;
  menuClaims.get(layout)?.release();
  // The engine's own recovery focus moves and focus on this group's (new) menu keep the claim.
  const onFocus = (target: Element) => {
    if (isRecoveryFocus()) return;
    if (target instanceof HTMLElement && target.matches('[data-dock-group-menu]') && target.closest('[data-dock-group-actions]')?.getAttribute('data-dock-active') === panelId) return;
    release();
  };
  const release = () => {
    stopListening();
    document.removeEventListener('pointerdown', release, true);
    if (menuClaims.get(layout)?.release === release) menuClaims.delete(layout);
  };
  menuClaims.set(layout, { panelId, release });
  const stopListening = listenForFocusClaim(document, onFocus);
  document.addEventListener('pointerdown', release, true);
  return true;
}

/**
 * After the engine rebuilt its groups and moved focus from a removed group menu to `tab` (that group's tab, so focus is never lost), moves it
 * on to the group's new menu once the host has drawn it — only while a caller claims that menu (`returnToGroupMenu`). Unclaimed, focus stays
 * on the tab: a host may treat focus inside a group's header as choosing that group (the board selects the pane whose head is there), so the
 * engine never moves focus into a header on its own.
 */
export function menuAfterRebuild(layout: Element, panelId: string, tab: HTMLElement): void {
  if (menuClaims.get(layout)?.panelId !== panelId) return;
  focusWhenDrawn(() => groupMenu(layout, panelId), menu => { menu.focus({ preventScroll: true }); }, () => layout.isConnected && document.activeElement === tab);
}
