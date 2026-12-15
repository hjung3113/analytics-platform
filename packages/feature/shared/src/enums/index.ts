// Enum constants. Per FO ADR-0003/0004/0005 and GLOSSARY.md Language.
// One canonical string list per enum; both apps import from here.

// Storage form. DB CHECK constraint on core.actors.role_level matches this
// list verbatim (lower-case). All persisted columns, service comparisons,
// and request payloads use these values.
export const ROLE_LEVEL_VALUES = ['admin', 'developer', 'user'] as const;
export type RoleLevel = (typeof ROLE_LEVEL_VALUES)[number];

// Storage form. DB CHECK constraint on core.actors.actor_type matches this
// list verbatim. `system` is the audit-authorship identity (seed), never an
// interactive person or a responsibility target.
export const ACTOR_TYPE_VALUES = ['internal_member', 'system'] as const;
export type ActorType = (typeof ACTOR_TYPE_VALUES)[number];

// Display form. GLOSSARY.md prose uses Title-case for the *concept*; UI
// dropdowns and labels render through this map. Never compare against
// these strings — they are not the storage form.
export const ROLE_LEVEL_LABELS: Readonly<Record<RoleLevel, string>> = {
  admin: 'Admin',
  developer: 'Developer',
  user: 'User',
};

export * from './core.js';
export * from './permissions.js';
export * from './voc.js';
export * from './findings.js';
export * from './tasks.js';
export * from './surveys.js';
export * from './improvement-items.js';
export * from './dashboard.js';
export * from './platform.js';
export * from './log-explorer.js';
export * from './eqv.js';
export * from './log-rules.js';
export * from './log-datasets.js';
export * from './log-knowledge.js';
export * from './log-lifecycle.js';
export { VF_ITEM_DECISION_CHOICES, VF_REVIEW_KINDS, VF_REVIEW_STATES } from '../vf-review.js';
