// Enum constants. Per FO ADR-0003/0004/0005 and GLOSSARY.md Language.
// One canonical string list per enum; both apps import from here.

export {
  ACTOR_TYPE_VALUES,
  ROLE_LEVEL_LABELS,
  ROLE_LEVEL_VALUES,
  type ActorType,
  type RoleLevel,
} from '../core/enums/actors.js';
export * from '../core/enums/core.js';
export * from '../core/enums/permissions.js';
export * from './voc.js';
export * from './findings.js';
export * from './tasks.js';
export * from './surveys.js';
export * from './improvement-items.js';
export * from './dashboard.js';
export * from '../core/enums/platform.js';
export * from './log-explorer.js';
export * from './eqv.js';
export * from './log-rules.js';
export * from './log-datasets.js';
export * from './log-knowledge.js';
export * from './log-lifecycle.js';
export { VF_ITEM_DECISION_CHOICES, VF_REVIEW_KINDS, VF_REVIEW_STATES } from '../vf-review.js';
