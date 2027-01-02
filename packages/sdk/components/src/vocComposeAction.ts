import { createContext, useContext, useMemo } from 'react';
import { useReadHostPlatform, type HostPlatform } from '@ap/kernel/host';

/** Screen fields that can be attached to a VOC. */
export type VocComposeScreen = Pick<HostPlatform, 'route' | 'platformScreen' | 'global' | 'page' | 'absoluteUrl' | 'registry'>;

/** Host bridge for the shell's in-place VOC action. */
export const VocComposeActionContext = createContext<{
  panelId: string;
  visible: boolean;
  openFrom: (opener: HTMLButtonElement, screen: VocComposeScreen) => void;
} | null>(null);

/** Opens composition with the screen that owns the button, including when it is a side pane. */
export function useVocCompose() {
  const action = useContext(VocComposeActionContext);
  const readScreen = useReadHostPlatform();
  return useMemo(() => action && {
    ...action,
    openFrom: (opener: HTMLButtonElement) => {
      const { route, platformScreen, global, page, absoluteUrl, registry } = readScreen();
      action.openFrom(opener, { route, platformScreen, global, page, absoluteUrl, registry });
    },
  }, [action, readScreen]);
}
