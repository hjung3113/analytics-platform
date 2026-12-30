import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import type { TableViewState } from '@ap/contracts';
import { AppContext } from '../platform/contexts';
import { useHostPlatformSelectorOptional } from '../platform/subscriptions';
import { useMainTabIdentity } from '../platform/useMainTab';
import { deriveTableGroups, openingKey, useOpening, type Opening } from './opening';
import { mainSelectionKey } from './selection-storage';
import { slotScreenKey } from './table-slots';
import { resolveSavedViewSupport } from './useSavedViewSupport';

const NOOP_SUBSCRIBE = () => () => {};

export type SavedViewTableStateResult = {
  /** Derived table groups to display (`{}` = declared groups). */
  readonly shown: TableViewState;
  /** The active opening this render stands on, or `null` in state P. */
  readonly opening: Opening | null;
  /** Stable identity of the active opening (`0` in state P); changes when replaced, ended or dropped. */
  readonly openingKey: number;
  /** Whether an open view owns this table's column groups. */
  readonly inView: boolean;
  /**
   * Records a group edit on the opening it began under (`expected` defaults to this render's opening).
   * When given an updater, it receives the value that opening shows NOW; returning `null` writes nothing.
   * Returns `true` when handled by an opening (including an ended/replaced one, which ignores the write),
   * or `false` when `expected` is `null` (state P: caller writes personal preferences).
   */
  readonly edit: (
    value: TableViewState | ((current: TableViewState) => TableViewState | null),
    expected?: Opening | null,
  ) => boolean;
};

/**
 * Host-only table contribution (#4826). Derives shown column groups from the tab's active opening (or personal preferences in P),
 * seeds missing entries in an effect, and registers the saveable value and modified state for saves and «수정됨».
 * Board panes, previews of the dock, non-editable tables and screens without saved-view support stay in P.
 */
export function useSavedViewTableState(preferenceKey: string, options: {
  /** Personal preferences groups value (`{}` when none). */
  personal: TableViewState;
  /** False until the personal preferences baseline has hydrated. */
  personalReady?: boolean;
  /** The user's last personal change of the value in state P, a new object each time (#4592). */
  personalEdit?: object | undefined;
  /** Declaration fingerprint, including when the current value is `{}`. */
  basis?: string;
  /** Projects a stored entry to known columns for the current declaration. */
  project?: (entry: TableViewState) => TableViewState;
  /** False to opt out (e.g. dock panel preview or non-editable table); always P when false. */
  active?: boolean;
}): SavedViewTableStateResult {
  const active = options.active !== false;
  const app = useContext(AppContext);
  const host = useHostPlatformSelectorOptional(
    ({ paneId, route, user, global, revision }) => ({ paneId, menu: route?.menu ?? null, userId: user.id, scopeId: global.scopeId, revision }),
    (a, b) => a.paneId === b.paneId && a.menu === b.menu && a.userId === b.userId && a.scopeId === b.scopeId && a.revision === b.revision,
  );
  const menu = host?.menu ?? null;
  const menuId = menu?.id ?? '';
  const userId = host?.userId ?? '';
  const scopeId = host?.scopeId;
  const sessionGen = app?.internal.screenSessionGeneration ?? String(host?.revision ?? 0);
  const tab = useMainTabIdentity(host?.paneId ?? null);
  const supports = app?.internal.savedViewSupports;
  const participates = active && host?.paneId === null && menu?.features.savedView === true;
  const subscribeSupports = useCallback(
    (listener: () => void) => (supports ? supports.subscribe(listener) : NOOP_SUBSCRIBE()),
    [supports],
  );
  const supported = useSyncExternalStore(
    subscribeSupports,
    () => (participates && menu && supports ? resolveSavedViewSupport(menu, supports) !== undefined : false),
    () => false,
  );

  const place = mainSelectionKey(userId, menuId, tab.id, tab.place);
  const openings = supported ? app?.internal.openRecords.openings ?? null : null;
  const opening = useOpening(openings, place, { scopeId: scopeId ?? null, revision: sessionGen });
  const personalReady = options.personalReady !== false;
  const derived = deriveTableGroups(opening, preferenceKey, {
    basis: options.basis,
    project: options.project,
    personal: options.personal,
    personalReady,
  });

  useEffect(() => {
    if (openings && opening && derived.needsSeed) {
      openings.seed(place, opening, preferenceKey, options.personal);
    }
  }, [openings, opening, derived.needsSeed, place, preferenceKey, options.personal]);

  const registry = app?.internal.savedViewSlots;
  const slots = useMemo(
    () => (supported ? registry?.screen(slotScreenKey(menuId, scopeId, tab.key)) : undefined),
    [supported, registry, menuId, scopeId, tab.key],
  );
  const editMarker = opening ? opening.edits[preferenceKey] : options.personalEdit;
  const committed = useRef({
    shown: derived.shown,
    saveable: derived.saveable,
    modified: derived.modified,
    editMarker,
    basis: options.basis,
    project: options.project,
    personal: options.personal,
    personalReady,
  });
  useLayoutEffect(() => {
    committed.current = {
      shown: derived.shown,
      saveable: derived.saveable,
      modified: derived.modified,
      editMarker,
      basis: options.basis,
      project: options.project,
      personal: options.personal,
      personalReady,
    };
  });

  const edit = useCallback((
    value: TableViewState | ((current: TableViewState) => TableViewState | null),
    expected: Opening | null = opening,
  ): boolean => {
    if (expected === null) return false;
    if (typeof value !== 'function') {
      openings?.edit(place, expected, preferenceKey, value);
      return true;
    }
    openings?.edit(place, expected, preferenceKey, current => {
      const { shown } = deriveTableGroups(current, preferenceKey, {
        basis: committed.current.basis,
        project: committed.current.project,
        personal: committed.current.personal,
        personalReady: committed.current.personalReady,
      });
      return value(shown);
    });
    return true;
  }, [openings, place, preferenceKey, opening]);
  const valueKey = useMemo(() => JSON.stringify(derived.shown), [derived.shown]);
  useLayoutEffect(() => { slots?.changed(); }, [slots, valueKey, derived.saveable, derived.modified]);

  useLayoutEffect(() => {
    if (!supported || !slots) return;
    return slots.register('tables', preferenceKey, {
      get value() { return committed.current.shown; },
      get ready() { return committed.current.saveable; },
      get edit() { return committed.current.editMarker; },
      get modified() { return committed.current.modified; },
      accepts: entry => committed.current.saveable && (!entry.groups || committed.current.basis === undefined || entry.groups.basis === committed.current.basis),
      project: entry => committed.current.project?.(entry) ?? entry,
    });
    // An edit registers again, so of two tables with one key the one the user edited last is the last registration.
  }, [supported, slots, preferenceKey, editMarker]);

  return {
    shown: derived.shown,
    opening,
    openingKey: openingKey(opening),
    inView: opening !== null,
    edit,
  };
}
