// Shared by the Item input validators and the matching database CHECKs.
export const EVIDENCE_SOURCE_KINDS = ['log_file', 'spec', 'image', 'validation_run', 'other', 'attachment'] as const;
export const LINK_KINDS = ['derived_from', 'related'] as const;
export const MODULE_EVENT_KINDS = ['module', 'event'] as const;
export const SUBJECT_RELATIONS = ['about', 'context'] as const;
export const RELATION_KINDS = ['observed', 'expected'] as const;
/** Stored predicates. An input `after` is stored as `before` with both events swapped. */
export const RELATION_PREDICATES = ['before'] as const;
