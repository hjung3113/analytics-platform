import { useContext, useLayoutEffect, useMemo, useRef } from 'react';
import type { TableViewState } from '@ap/contracts';
import { AppContext } from '../platform/contexts';
import { useHostPlatformOptional } from '../platform/platform';
import { useMainTabIdentity } from '../platform/useMainTab';
import { slotScreenKey } from './table-slots';
import { resolveSavedViewSupport } from './useSavedViewSupport';

/** Host-only table contribution. Board panes and screens without saved-view support never contribute. */
export function useSavedViewTableState(preferenceKey: string, options: { value: TableViewState; apply(entry: TableViewState): void; project?(entry: TableViewState): TableViewState; /** False until the preferences baseline has hydrated. */ ready?: boolean; /** The user's last change of the value here, a new object each time. A save stores the value of a table that is not ready only while this edit is newer than the open view (#4592). */ edit?: object | undefined; /** Declaration fingerprint, including when the current value is {}. */ basis?: string }): void {
  const app = useContext(AppContext);
  const host = useHostPlatformOptional();
  const menu = host?.route?.menu;
  const menuId = menu?.id;
  const scopeId = host?.global.scopeId;
  const registry = app?.internal.savedViewSlots;
  const tab = useMainTabIdentity(host?.paneId ?? null).key;
  const slots = useMemo(() => registry?.screen(slotScreenKey(menuId, scopeId, tab)), [registry, menuId, scopeId, tab]);
  const committed = useRef(options);
  useLayoutEffect(() => { committed.current = options; });
  const valueKey = useMemo(() => JSON.stringify(options.value), [options.value]);
  useLayoutEffect(() => { slots?.changed(); }, [slots, valueKey]);
  const supports = app?.internal.savedViewSupports;
  const participates = host?.paneId === null && host.route?.menu.features.savedView === true;
  useLayoutEffect(() => {
    if (!participates || !menu || !slots || !supports) return;
    // Support may be declared in an ancestor layout effect, after the table's effect.
    let release: (() => void) | undefined;
    const sync = () => {
      const supported = resolveSavedViewSupport(menu, supports) !== undefined;
      if (supported && !release) release = slots.register('tables', preferenceKey, {
        get value() { return committed.current.value; },
        get ready() { return committed.current.ready; },
        get edit() { return committed.current.edit; },
        apply: entry => committed.current.apply(entry),
        accepts: entry => committed.current.ready !== false && (!entry.groups || committed.current.basis === undefined || entry.groups.basis === committed.current.basis),
        project: entry => committed.current.project?.(entry) ?? entry,
      });
      else if (!supported && release) { release(); release = undefined; }
    };
    sync(); const unsubscribe = supports.subscribe(sync);
    return () => { unsubscribe(); release?.(); };
    // An edit registers again, so of two tables with one key the one the user edited last is the last registration.
  }, [participates, menu, slots, supports, preferenceKey, options.edit]);
  useLayoutEffect(() => {
    if (participates) slots?.retry('tables', preferenceKey);
  }, [participates, slots, preferenceKey, options.basis, options.ready]);
}
