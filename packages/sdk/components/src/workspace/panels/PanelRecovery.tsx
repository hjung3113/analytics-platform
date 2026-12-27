import { createContext, use, useCallback, useRef, type ReactNode } from 'react';
import { Button } from '@ap/ui';
import { useDetachFocusFallback } from '../../state/useDetachFocusFallback';

const WatchRecovery = createContext<((button: HTMLButtonElement | null) => void) | undefined>(undefined);

/** Stays mounted while a panel turns from a reason into its check or its body, so focus on a `PanelRecoveryButton` that goes away moves to the pane. */
export function PanelRecoveryFocus({ children }: { children: ReactNode }) {
  const pane = useRef<HTMLElement | null>(null);
  const watch = useDetachFocusFallback(() => pane.current?.focus({ preventScroll: true }));
  const watchButton = useCallback((button: HTMLButtonElement | null) => {
    if (button) pane.current = button.closest<HTMLElement>('[data-dock-panel]');
    watch(button);
  }, [watch]);
  return <WatchRecovery value={watchButton}>{children}</WatchRecovery>;
}

/** The one way out a panel's reason offers. */
export function PanelRecoveryButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return <Button ref={use(WatchRecovery)} type="button" variant="secondary" size="sm" onClick={onClick}>{children}</Button>;
}
