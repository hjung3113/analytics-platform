import { validationCatalogReportSchema } from '@ap/contract-schemas';

const catalogRuleSet = validationCatalogReportSchema.shape.ruleSets.element;
const revisionStatusOptions = catalogRuleSet.shape.status.options;
const ruleSupportOptions = catalogRuleSet.shape.rules.element.shape.support.options;

export type RuleSetRevisionStatus = (typeof revisionStatusOptions)[number];
export type RuleSupport = (typeof ruleSupportOptions)[number];
// Zod 4 exposes these closed enum options as arrays. Drizzle needs nonempty tuples.
export const RULE_SET_REVISION_STATUSES = revisionStatusOptions as [RuleSetRevisionStatus, ...RuleSetRevisionStatus[]];
export const RULE_SUPPORTS = ruleSupportOptions as [RuleSupport, ...RuleSupport[]];
