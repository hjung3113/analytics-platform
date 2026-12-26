import { useCallback, useContext, useLayoutEffect, useMemo, useRef } from 'react';
import { followHeldSets, type MenuViewPanels } from '@ap/contracts';
import type { Text } from '../i18n';
import { AppContext, LentPanelPlatformContext, SideScreenContext } from '../platform/contexts';
import { useHostPlatformOptional, useLeaveGuard } from '../platform/hooks';
import { screenName } from '../platform/tab-memory';
import type { HostPlatform } from '../platform/types';
import { useMainTabIdentity, useTabKey } from '../platform/useMainTab';
import type { PanelAnswer } from './panel-receipt';
import { saveBlockKey, slotScreenKey } from './table-slots';
import { resolveSavedViewSupport } from './useSavedViewSupport';

export const PANELS_SLOT = 'panels';

export type SavedViewPanelsOutcome = MenuViewPanels | null | 'unreadable';
/** What the user made in the panels and no view holds: `costly` is hard to make again, `easy` is not. The screen decides which. */
export type UnsavedPanels = 'costly' | 'easy';

export function useMainScreenPanelSlots(host: HostPlatform | null) {
  const registry = useContext(AppContext)?.internal.savedViewSlots;
  const lent = useContext(LentPanelPlatformContext) !== null;
  const participates = !lent && host?.paneId === null;
  const menuId = host?.route?.menu?.id;
  const scopeId = host?.global.scopeId;
  const tab = useMainTabIdentity(host?.paneId ?? null).key;
  // Table selection and cleanup can replace a pending restore. Give panels a separate slot state owned by the main screen.
  return useMemo(
    () => participates ? registry?.screen(slotScreenKey(menuId, scopeId, tab, PANELS_SLOT)) : undefined,
    [participates, registry, menuId, scopeId, tab],
  );
}

/**
 * Register the current panel configuration once per main screen. In a side screen (`SideScreenProvider`) nothing is registered: no view opens or saves its
 * panels, and only `unsaved: 'costly'` is asked about, as the main screen does.
 * On open, null selects the menu's declared panels. 'unreadable' reports that the saved panels could not be opened.
 * The second argument is the restored view ID. Immediate Scope-change release of held sets supplies no ID.
 */
export function useSavedViewPanels(options: {
  value: MenuViewPanels | null;
  /** Keep the same token for edits and replace it when the mounted configuration is reset or restored. */
  lifetime?: object;
  /** Set while panels the user made would be lost: opening another view asks first, and for `costly` so does leaving the screen. Needs `lifetime`. */
  unsaved?: UnsavedPanels | null;
  /**
   * What holds the panels at the call, also before the change that caused it has rendered (#4638): the menu view they were opened from or saved to, which stays
   * when only the selection goes, and what `unsaved` says then. With it, a view that is gone or saved again while another one is selected is still told to them.
   */
  current?(): { viewId?: string | null; heldBy: string | null; unsaved: UnsavedPanels | null };
  /** The panels come back with their live tab (`useTabWork`): going to another tab does not ask about `unsaved`. */
  staysInTab?: boolean;
  /** At the call, whether the panels came back with their tab and no view has reached them since. */
  resumed?(): boolean;
  onOpen(outcome: SavedViewPanelsOutcome, viewId?: string): void;
  /** While set, saving the current conditions as a new view or over the selected view is blocked. */
  saveBlocked?: string | Text | undefined;
  /** A committed save binds the mounted panels to the saved menu view. Clearing the selection or opening a condition set only detaches the selection: what holds the panels still does. The first argument is the selected menu view. */
  onViewIdChange?(
    viewId: string | null,
    /**
     * The panels a save wrote to the view that holds them, as they were when it started: whatever differs now is in no view (#4638). `null`: nothing holds
     * the panels, because the save wrote none or their view can no longer be read. Left out: what held the panels still does. It is the very object `value` was
     * at the start, so a panel closed since is told apart from another one that took its id (#4733).
     */
    stored?: MenuViewPanels | null,
    /** `true` when this save made the view, `false` when it wrote over one (#4680) or when `stored` is left out as the second half of a save answer restoring the previous view ID. Left out: no save. */
    created?: boolean,
  ): boolean | void;
}): void {
  const app = useContext(AppContext);
  const host = useHostPlatformOptional();
  const menu = host?.route?.menu;
  const scopeId = host?.global.scopeId;
  const mainScreenSlots = useMainScreenPanelSlots(host);
  const slots = menu?.features.savedView === true ? mainScreenSlots : undefined;
  const supports = app?.internal.savedViewSupports;
  // The main screen's controller asks for what the slot reports. A side screen has no slot, so its panels ask here (#4638).
  const beside = useContext(SideScreenContext) && menu?.features.savedView === true;
  useLeaveGuard(beside && options.lifetime !== undefined && options.unsaved === 'costly', { staysInTab: options.staysInTab });
  const tabWork = app?.internal.tabWork ?? null;
  const tabKey = useTabKey();
  const route = host?.route;
  const screen = route ? screenName(route.menu.id, route.params) : null;
  const committed = useRef(options);
  useLayoutEffect(() => { committed.current = options; });
  const lastViewId = useRef<string | null>(null);
  const takeSave = useCallback((answer: PanelAnswer): boolean => {
    const current = committed.current;
    if (answer.lifetime !== undefined && current.lifetime !== answer.lifetime) return false;
    const snapshot = current.current?.();
    const previous = answer.selected !== undefined ? answer.selected : snapshot?.viewId !== undefined ? snapshot.viewId : lastViewId.current;
    const holder = snapshot?.heldBy ?? null;
    const call = current.onViewIdChange;
    if (!call) return true;
    if (answer.opens) {
      const ok = call(answer.viewId, answer.stored, true) !== false;
      if (ok) lastViewId.current = answer.viewId;
      return ok;
    }
    if (previous === answer.viewId) {
      const ok = call(answer.viewId, answer.stored, false) !== false;
      if (ok) lastViewId.current = answer.viewId;
      return ok;
    }
    if (previous === null && holder === answer.viewId) {
      const ok = call(null, answer.stored, false) !== false;
      if (ok) lastViewId.current = null;
      return ok;
    }
    const ok = call(answer.viewId, answer.stored, false) !== false;
    if (!ok) return false;
    call(previous, undefined, false);
    lastViewId.current = previous;
    return true;
  }, []);
  // Attach the save receiver to the tab's kept work so a late save while hidden, closed, or returned updates the same PanelState (#4523).
  useLayoutEffect(() => {
    if (!tabWork || !slots || !screen) return;
    tabWork.attach({ tab: tabKey, place: 'main', screen, scopeId: scopeId ?? null }, raw => takeSave(raw as PanelAnswer));
  });
  // Held sets belong to the Scope they were held in (#2862): on a Scope switch the screen's panels follow at once, before any view list or
  // selection answers, so nothing saved in the new Scope carries the previous Scope's members (R2862C-2 C1).
  const heldScope = useRef(scopeId);
  useLayoutEffect(() => {
    if (heldScope.current === scopeId) return;
    heldScope.current = scopeId;
    const value = committed.current.value;
    if (!slots || !value) return;
    const next = followHeldSets(value);
    if (next.keys.length) committed.current.onOpen(next.panels);
  }, [scopeId, slots]);
  const valueKey = useMemo(() => JSON.stringify(options.value), [options.value]);
  const blockKey = options.saveBlocked === undefined ? undefined : saveBlockKey(options.saveBlocked);
  useLayoutEffect(() => { slots?.changed(); }, [slots, valueKey, blockKey, options.unsaved, options.lifetime]);

  useLayoutEffect(() => {
    if (!menu || !slots || !supports) return;
    // A screen can declare support after this layout effect runs.
    let release: (() => void) | undefined;
    const unsavedNow = () => { const { current, unsaved } = committed.current; return current ? current().unsaved : unsaved; };
    const sync = () => {
      const supported = resolveSavedViewSupport(menu, supports) !== undefined;
      if (supported && !release) release = slots.register<SavedViewPanelsOutcome>(PANELS_SLOT, PANELS_SLOT, {
        get value() { return committed.current.value; },
        get lifetime() { return committed.current.lifetime; },
        get heldBy() { return committed.current.current?.().heldBy ?? null; },
        get staysInTab() { return committed.current.staysInTab; },
        get resumed() { return committed.current.resumed?.() === true; },
        get unsaved() { return unsavedNow(); },
        get edit() { return unsavedNow() ? committed.current.lifetime : undefined; },
        get blocked() { return committed.current.saveBlocked; },
        apply: (outcome, viewId) => { lastViewId.current = viewId; committed.current.onOpen(outcome, viewId); },
        onViewIdChange: (viewId, stored, created) => {
          lastViewId.current = viewId;
          return committed.current.onViewIdChange?.(viewId, stored as MenuViewPanels | null | undefined, created);
        },
        takeSave,
        // Panels that cannot be read, and a list of none, open as the declared ones, so those are what an untouched screen is compared with (#4493).
        project: outcome => outcome === 'unreadable' || outcome?.instances?.length === 0 ? null : outcome,
        single: true,
      });
      else if (!supported && release) { release(); release = undefined; }
    };
    sync();
    const unsubscribe = supports.subscribe(sync);
    return () => { unsubscribe(); release?.(); };
  }, [menu, slots, supports, takeSave]);
}

/**
 * Whether the main screen's panels hold a selection now (#2862). Held values live only in the screen and its saved view (ADR-0176), never in
 * the address, so a copied link does not carry them. Read at call time, not render time.
 */
export function useHoldsPanels(): () => boolean {
  const host = useHostPlatformOptional();
  const slots = useMainScreenPanelSlots(host);
  return useCallback(() => {
    const value = slots?.capture<SavedViewPanelsOutcome>(PANELS_SLOT)[PANELS_SLOT];
    return typeof value === 'object' && value !== null && value.instances.some(instance => instance.inputs.some(input => input.mode === 'hold'));
  }, [slots]);
}
