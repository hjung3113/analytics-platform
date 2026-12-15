import { createContext, useContext } from 'react';
import { ADDRESS_STATE_KEY, emptyGlobal, parseQuery, sameGlobal, type GlobalContext } from '@ap/contracts';
import { storedAppAddress } from '../context/location';
import { useI18n } from '../i18n';
import type { AppValue } from './contexts';
import type { HostPlatform, ScopeState } from './types';

type Change = 'clear' | 'replace';
type Selection = GlobalContext['selection'];

export function compareEquipmentSelection(selection: Selection, destination: Selection): Change | null {
  if (selection === destination || sameGlobal({ ...emptyGlobal, selection }, { ...emptyGlobal, selection: destination })) return null;
  return selection?.length && !destination?.length ? 'clear' : 'replace';
}

export function knownShortAddressGlobal(href: string, app: AppValue | null, scope: ScopeState): GlobalContext | null {
  if (!app) return null;
  const { addressState, addressPolicy } = app.internal;
  // A cold reference still follows the regular open flow on activation. Server open renews its lifetime.
  const logical = addressState?.readReference(href, addressPolicy);
  if (!logical) return null;
  let global: GlobalContext;
  try {
    ({ global } = parseQuery(logical.slice(logical.indexOf('?'))));
  } catch {
    // An unreadable snapshot supplies no comparison.
    return null;
  }
  // The normal arrival still validates Scope. For copy, use the current session's grants and any live verdict for this Scope.
  if (global.scopeId !== null && (!app.pub.session.scopes.some(option => option.id === global.scopeId)
    || (scope.scopeId === global.scopeId && scope.status !== 'valid'))) return null;
  return global;
}

export function equipmentSelectionChange(href: string, selection: Selection, { registry, canOpen, app, scope }: Pick<HostPlatform, 'registry' | 'canOpen' | 'scope'> & { app: AppValue | null }): Change | null {
  if (selection === null && !href.includes('?')) return null;
  const address = storedAppAddress(href);
  if (!address) return null;
  let destination: Selection;
  try {
    const parsed = parseQuery(address.search);
    if (parsed.extras.some(([key]) => key === ADDRESS_STATE_KEY)) {
      const known = knownShortAddressGlobal(href, app, scope);
      return known ? compareEquipmentSelection(selection, known.selection) : null;
    }
    destination = parsed.global.selection;
  } catch {
    // A malformed or unsupported address has no effective selection to describe.
    return null;
  }
  const change = compareEquipmentSelection(selection, destination);
  if (change === null) return null;
  const route = registry.matchRoute(address.pathname);
  if (!route || !canOpen(route.menu.id)) return null;
  return change;
}

export const equipmentSelectionNoticeKey = (change: Change) => change === 'clear' ? 'linkEquipmentSelectionCleared' : 'linkEquipmentSelectionChanged';

/** The action surface owns the available space for the inline helper. */
export const RowActionLinkNoticeLayout = createContext<'inline' | 'stacked' | 'compact'>('inline');

export function EquipmentSelectionNotice({ id, change }: { id: string; change: Change }) {
  const { t } = useI18n();
  const layout = useContext(RowActionLinkNoticeLayout);
  const description = t(equipmentSelectionNoticeKey(change));
  // Keep the visible destination label as the link name. Referencing this span
  // explicitly supplies the same notice to assistive technology as a description.
  if (layout === 'compact') return <>
    <span id={id} className="sr-only" aria-hidden="true">{description}</span>
    <span data-equipment-selection-notice="" aria-hidden="true" className="text-tiny font-normal whitespace-nowrap text-text-secondary">
      {t(change === 'clear' ? 'linkEquipmentSelectionClearedShort' : 'linkEquipmentSelectionChangedShort')}
    </span>
  </>;
  return <span id={id} data-equipment-selection-notice="" aria-hidden="true"
    className={layout === 'stacked' ? 't-caption font-normal text-text-secondary whitespace-normal' : 'text-xs whitespace-normal'}>{description}</span>;
}
