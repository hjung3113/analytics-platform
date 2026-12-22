import type { SessionCheck } from '@ap/feature-screens/global-screens/core';

/**
 * Menu-owned slot for the feature API the bridge screens call (platform ADR-0071).
 * The app composition root injects it from the assembly; Kernel and PlatformAdapter never learn it. Imports only a
 * type from Feature so main.tsx can import it without pulling feature code out of the lazy page chunk. Unset (mock) → null.
 * An `onSessionLost` callback marked with `retiresFeatureSession: true` owns the return-address save and feature retirement.
 * `sessionCheck` tells whose session the cookie holds. The host's session store owns that state and the bridge keeps no copy; without it
 * requests are sent at once and nothing waits for a check.
 */
export type FeatureApi = { basePath: string; onSessionLost: () => void; sessionCheck?: () => SessionCheck };

let current: FeatureApi | null = null;

export function setFeatureApi(value: FeatureApi | null): void { current = value; }

export function featureApi(): FeatureApi | null { return current; }
