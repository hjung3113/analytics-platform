/**
 * Menu-owned slot for the feature API the bridge screens call (platform ADR-0071).
 * The app composition root injects it from the assembly; Kernel and PlatformAdapter never learn it. Imports nothing from
 * Feature so main.tsx can import it without pulling feature code out of the lazy page chunk. Unset (mock) → null.
 * `isSessionOver` is the host's own answer to whether this document's session ended. Both feature transports ask it before each request; a host
 * without it leaves the end to the bridge's retired generation.
 * An `onSessionLost` callback marked with `retiresFeatureSession: true` owns the return-address save and feature retirement.
 */
export type FeatureApi = { basePath: string; onSessionLost: () => void; isSessionOver?: () => boolean };

let current: FeatureApi | null = null;

export function setFeatureApi(value: FeatureApi | null): void { current = value; }

export function featureApi(): FeatureApi | null { return current; }
