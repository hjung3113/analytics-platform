export const SPEC_STATES = ['draft', 'published', 'rejected'] as const;
export const SPEC_CHANGE_KINDS = ['added', 'removed', 'changed', 'behavior'] as const;
export const SPEC_TARGET_KINDS = ['module', 'event', 'field', 'relation'] as const;

export type SpecChangeKind = (typeof SPEC_CHANGE_KINDS)[number];
export type SpecTargetKind = (typeof SPEC_TARGET_KINDS)[number];

/** The database CHECK permits exactly these keys and string values. */
export type SourceDocRef = { docLabel: string; docVersion: string; link?: string };

/** The v1 action validator checks the sides. The database only checks that this is a bounded object. */
export type SpecChangeDocument = { before?: Record<string, unknown>; after?: Record<string, unknown> };
