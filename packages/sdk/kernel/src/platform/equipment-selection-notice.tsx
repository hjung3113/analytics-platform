import { ADDRESS_STATE_KEY, emptyGlobal, parseQuery, sameGlobal, type GlobalContext } from '@ap/contracts';
import { storedAppAddress } from '../context/location';
import { useI18n } from '../i18n';
import type { HostPlatform } from './types';

type Change = 'clear' | 'replace';

export function equipmentSelectionChange(href: string, selection: GlobalContext['selection'], registry: HostPlatform['registry'], canOpen: HostPlatform['canOpen']): Change | null {
  if (selection === null && !href.includes('?')) return null;
  const address = storedAppAddress(href);
  if (!address) return null;
  let destination: GlobalContext['selection'];
  try {
    const parsed = parseQuery(address.search);
    // A state reference needs the existing address store to supply its logical URL.
    if (parsed.extras.some(([key]) => key === ADDRESS_STATE_KEY)) return null;
    destination = parsed.global.selection;
  } catch {
    // A malformed or unsupported address has no effective selection to describe.
    return null;
  }
  if (selection === destination || sameGlobal({ ...emptyGlobal, selection }, { ...emptyGlobal, selection: destination })) return null;
  const route = registry.matchRoute(address.pathname);
  if (!route || !canOpen(route.menu.id)) return null;
  return selection?.length && !destination?.length ? 'clear' : 'replace';
}

export function EquipmentSelectionNotice({ id, change }: { id: string; change: Change }) {
  const { t } = useI18n();
  // Keep the visible destination label as the link name. Referencing this span
  // explicitly supplies the same notice to assistive technology as a description.
  return <span id={id} data-equipment-selection-notice="" aria-hidden="true" className="text-xs whitespace-normal">
    {t(change === 'clear' ? 'linkEquipmentSelectionCleared' : 'linkEquipmentSelectionChanged')}
  </span>;
}
