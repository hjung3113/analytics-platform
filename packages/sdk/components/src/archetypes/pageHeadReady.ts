import { createContext } from 'react';

/**
 * Internal signal from `PlatformPage` telling workspaces inside it whether the page head has reached its lasting form
 * (no pending toolbar registration, no held press deferring activation, and no pending toolbar host mount).
 * Its identity changes with the committed decision so layout effects retry; outside a `PlatformPage` the default is always true.
 */
export type CanMeasurePageHead = () => boolean;

const ALWAYS_READY: CanMeasurePageHead = () => true;

export const PlatformPageHeadReady = createContext<CanMeasurePageHead>(ALWAYS_READY);
