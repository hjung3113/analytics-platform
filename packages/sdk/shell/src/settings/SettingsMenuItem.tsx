import { SlidersHorizontal } from 'lucide-react';
import { useI18n } from '@ap/kernel';
import { useHostPlatformSelector } from '@ap/kernel/host';
import { DropdownMenuItem } from '@ap/ui';
import { WINDOW_TITLE } from './windowText';

/** «개인 설정» in the profile menu. The menu's button carries `data-settings-opener`, so the focus returns to it. */
export function SettingsMenuItem() {
  const { tx } = useI18n();
  const setSettingsOpen = useHostPlatformSelector(platform => platform.setSettingsOpen);
  return <DropdownMenuItem onSelect={() => setSettingsOpen(true)}>
    <SlidersHorizontal className="mr-2 size-3.5" aria-hidden />{tx(WINDOW_TITLE)}
  </DropdownMenuItem>;
}
