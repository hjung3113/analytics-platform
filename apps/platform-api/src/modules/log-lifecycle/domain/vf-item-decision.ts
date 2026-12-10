import { createHash } from 'node:crypto';

import {
  VF_CHOICE_BY_CLASS, VF_DECISION_CLASSES, VF_ITEM_DECISION_CHOICES, VF_RECOMMENDATION_AGREEMENT_REASON, VF_LEGACY_CLASS_BY_CHOICE,
  type VfDecisionClass, type VfDecisionConflictCode, type VfReadDecisionClass, type VfRecommendationClass, type VfReviewKind,
} from '@ap/feature-shared';
import { z } from 'zod';

import type { FieldError } from '../../menu-dispatch/types.js';
import { canonicalJson } from '../../platform-port/index.js';
import { parseVfHumanInput, vfDecisionReason, vfRowId } from './vf-human-input.js';
import { vfBindingFields, vfItemIdField } from './vf-review-snapshot.js';
const schema = z.object({
  requestId: vfRowId,
  itemId: vfItemIdField,
  ...vfBindingFields,
  expectedVersion: z.number().int('malformed').nonnegative('malformed').safe('malformed'),
  choice: z.enum(VF_ITEM_DECISION_CHOICES).optional(),
  reason: vfDecisionReason.optional(),
  classification: z.enum(VF_DECISION_CLASSES).optional(),
}).strict();

export const VF_DECISION_INPUT_KEYS = Object.keys(schema.shape);
type DecisionSubmission = Omit<z.infer<typeof schema>, 'choice'> & { choice: typeof VF_ITEM_DECISION_CHOICES[number] };
export type VfDecisionInput = Omit<DecisionSubmission, 'classification' | 'reason'> & { reason: string };

export interface VfDecisionReceipt {
  decisionId: string;
  requestId: string;
  itemId: string;
  verdictRevision: string;
  decisionDigest: string;
  decisionVersion: number;
  recordedAt: string;
}

export function parseVfDecisionInput(input: Record<string, unknown>) {
  const parsed = parseVfHumanInput(schema, input);
  if (!parsed.success) return parsed;
  const { choice, classification, reason } = parsed.data;
  if (classification) {
    if (choice !== undefined) return invalidInput('choice', 'unexpected_field');
    return { success: true as const, data: { ...parsed.data, choice: VF_CHOICE_BY_CLASS[classification] } };
  }
  if (choice === undefined) return invalidInput('choice', 'required');
  if (reason === undefined) return invalidInput('reason', 'required');
  return { success: true as const, data: { ...parsed.data, choice } };
}

function invalidInput(field: string, code: string) {
  return { success: false as const, fields: [{ path: [field], code }] };
}

export function vfDecisionReasonFor(
  submission: Pick<DecisionSubmission, 'classification' | 'reason'>,
  recommendation: VfRecommendationClass | undefined,
  { closesVendorCheck = false } = {},
): string | null {
  if (submission.reason !== undefined) return submission.reason;
  if (closesVendorCheck || recommendation === undefined || submission.classification !== recommendation) return null;
  return vfDecisionReason.parse(VF_RECOMMENDATION_AGREEMENT_REASON);
}

export function readVfDecisionClass(decision: { choice: VfDecisionInput['choice']; classification?: VfDecisionClass | null | undefined }): VfReadDecisionClass {
  return decision.classification ?? VF_LEGACY_CLASS_BY_CHOICE[decision.choice];
}

/**
 * The one answer to "is this decision a defect" for the defect queue, the confirmed-defect set and the reconfirm summary. A decision
 * with a class is a defect when the class is `defect`. A legacy decision (no class) is a defect when its choice reads as a defect
 * (`VF_LEGACY_CLASS_BY_CHOICE`, the map of the history) AND the item row of the revision the decision was made against was a
 * `defect_candidate`: `kindAtDecision` is the RAW stored `review_kind` of that row, never the item's current or recommendation-derived
 * kind, so a later remerge cannot change an already counted decision. `null` is no such row: not a defect.
 * The SQL form (`vfConfirmCandidateSql`) builds its legacy branch from `VF_LEGACY_DEFECT_CHOICES` and the same row.
 */
export function isVfDefectDecision(
  decision: { choice: VfDecisionInput['choice']; classification?: VfDecisionClass | null | undefined },
  kindAtDecision: VfReviewKind | null,
): boolean {
  if (decision.classification != null) return decision.classification === 'defect';
  return readVfDecisionClass(decision) === 'defect' && kindAtDecision === 'defect_candidate';
}

/** The choices that read as a defect when a decision has no class. */
export const VF_LEGACY_DEFECT_CHOICES = VF_ITEM_DECISION_CHOICES.filter(choice => VF_LEGACY_CLASS_BY_CHOICE[choice] === 'defect');

type BindingField = keyof typeof vfBindingFields;
const BINDING_FIELDS = Object.keys(vfBindingFields) as BindingField[];

export function judgeVfDecision(
  input: Pick<VfDecisionInput, BindingField | 'expectedVersion'>, current: (Pick<VfDecisionInput, BindingField> & { reviewState: string }) | null,
  currentVersion: number,
): (FieldError & { code: VfDecisionConflictCode }) | null {
  if (!current || current.reviewState !== 'decidable') return { path: ['itemId'], code: 'item_not_decidable' };
  if (BINDING_FIELDS.some((field) => current[field] !== input[field])) {
    return { path: ['verdictRevision'], code: 'binding_stale' };
  }
  if (currentVersion !== input.expectedVersion) return { path: ['expectedVersion'], code: 'supersedes_mismatch' };
  return null;
}

type VfDecisionIdentity = { decisionId: string; actorId: string; previousDecisionId: string | null };

export function vfReviewDecision(
  input: Pick<VfDecisionInput, BindingField | 'requestId' | 'itemId' | 'choice' | 'reason'>, identity: VfDecisionIdentity,
) {
  return {
    contract_version: '0.1.0',
    run_id: input.requestId,
    item_id: input.itemId,
    verdict_revision: input.verdictRevision,
    snapshot_digest: input.snapshotDigest,
    claim_digest: input.claimDigest,
    membership_digest: input.membershipDigest,
    evidence_digest: input.evidenceDigest,
    rule_digest: input.ruleDigest,
    decision_id: identity.decisionId,
    actor_id: identity.actorId,
    choice: input.choice,
    reason: input.reason,
    ...(identity.previousDecisionId === null ? {} : { supersedes_decision_id: identity.previousDecisionId }),
  };
}

export function vfDecisionDigest(input: VfDecisionInput, identity: VfDecisionIdentity): string {
  return createHash('sha256').update(canonicalJson(vfReviewDecision(input, identity)), 'utf8').digest('hex');
}
