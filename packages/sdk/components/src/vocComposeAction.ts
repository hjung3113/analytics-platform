import { createContext, useContext, useMemo } from 'react';
import { useReadHostPlatform, type HostPlatform } from '@ap/kernel/host';

/** Host bridge for the shell's in-place VOC action. */
export const VocComposeActionContext = createContext<{
  panelId: string;
  visible: boolean;
  openFrom: (opener: HTMLButtonElement, readScreen: () => HostPlatform) => void;
} | null>(null);

/** Opens composition with the screen that owns the button, including when it is a side pane. */
export function useVocCompose() {
  const action = useContext(VocComposeActionContext);
  const readScreen = useReadHostPlatform();
  return useMemo(() => action && {
    ...action,
    openFrom: (opener: HTMLButtonElement) => action.openFrom(opener, readScreen),
  }, [action, readScreen]);
}
