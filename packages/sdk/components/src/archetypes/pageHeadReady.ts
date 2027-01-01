import { createContext } from 'react';

/**
 * Internal signal from `PlatformPage` telling workspaces inside it whether the page head has reached its lasting form
 * (no pending toolbar registration, no held press deferring activation, and no pending toolbar host mount).
 * Outside a `PlatformPage` the default is ready.
 */
export type PageHeadReadiness = {
  readonly ready: boolean;
  readonly isReady: () => boolean;
};

const ALWAYS_READY: PageHeadReadiness = { ready: true, isReady: () => true };

export const PlatformPageHeadReady = createContext<PageHeadReadiness>(ALWAYS_READY);
