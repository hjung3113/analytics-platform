export const ACCESS_MODES = ['internal', 'restricted'] as const;
export type AccessMode = (typeof ACCESS_MODES)[number];

export const ACCESS_TARGET_KINDS = ['model', 'software', 'item'] as const;
export type AccessTargetKind = (typeof ACCESS_TARGET_KINDS)[number];

export const ACCESS_EFFECTS = ['allow', 'deny'] as const;
export type AccessEffect = (typeof ACCESS_EFFECTS)[number];

export const CATALOG_TARGET_KINDS = ['vendor', 'process', 'model', 'software'] as const;
export type CatalogTargetKind = (typeof CATALOG_TARGET_KINDS)[number];

export const EXTERNAL_IDENTITY_MAPPING_STATES = ['proposed', 'accepted', 'rejected'] as const;
