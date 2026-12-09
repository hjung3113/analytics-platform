import { createHash } from 'node:crypto';

import { VF_ITEM_DECISION_CHOICES, type VfDecisionConflictCode } from '@ap/feature-shared';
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
  choice: z.enum(VF_ITEM_DECISION_CHOICES),
  reason: vfDecisionReason,
}).strict();

export const VF_DECISION_INPUT_KEYS = Object.keys(schema.shape);
export type VfDecisionInput = z.infer<typeof schema>;

export interface VfDecisionReceipt {
  decisionId: string;
  requestId: string;
  itemId: string;
  verdictRevision: string;
  decisionDigest: string;
  decisionVersion: number;
  recordedAt: string;
}

export const parseVfDecisionInput = (input: Record<string, unknown>) => parseVfHumanInput(schema, input);

type BindingField = keyof typeof vfBindingFields;
const BINDING_FIELDS = Object.keys(vfBindingFields) as BindingField[];

export function judgeVfDecision(
  input: VfDecisionInput, current: (Pick<VfDecisionInput, BindingField> & { reviewState: string }) | null,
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
