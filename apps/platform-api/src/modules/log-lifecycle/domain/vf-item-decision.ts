import { createHash } from 'node:crypto';

import { VF_ITEM_DECISION_CHOICES } from '@ap/feature-shared';
import { z } from 'zod';

import { uuid } from '../../../lib/input/fields.js';
import { unsafeText } from '../../../lib/text-safety.js';
import type { FieldError } from '../../menu-dispatch/types.js';
import { canonicalJson } from '../../platform-port/index.js';
import { looksSecret } from './result-payload.js';
import { vfBindingFields, vfInputFieldErrors, vfItemIdField } from './vf-review-snapshot.js';

const REASON_MAX = 1_000;
const LINE_BREAK_OR_CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]/u;
const reason = z.string()
  .refine((value) => !unsafeText(value) && !LINE_BREAK_OR_CONTROL.test(value), 'malformed')
  .transform((value) => value.trim())
  .refine((value) => value !== '', 'required')
  .refine((value) => [...value].length <= REASON_MAX, 'too_long')
  .refine((value) => !looksSecret(value), 'secret_detected');

export const vfDecisionRequestId = uuid.refine((value) => value.length === 36, 'malformed').transform((value) => value.toLowerCase());
const schema = z.object({
  requestId: vfDecisionRequestId,
  itemId: vfItemIdField,
  ...vfBindingFields,
  expectedVersion: z.number().int('malformed').nonnegative('malformed').safe('malformed'),
  choice: z.enum(VF_ITEM_DECISION_CHOICES),
  reason,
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

export function parseVfDecisionInput(input: Record<string, unknown>) {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed;
  const fields = parsed.error.issues.flatMap(vfInputFieldErrors).map(({ path, code }) => ({ path: path.map(String), code }));
  return { success: false as const, fields };
}

type BindingField = keyof typeof vfBindingFields;
const BINDING_FIELDS = Object.keys(vfBindingFields) as BindingField[];

export function judgeVfDecision(
  input: VfDecisionInput, current: (Pick<VfDecisionInput, BindingField> & { reviewState: string }) | null,
  currentVersion: number,
): FieldError | null {
  if (!current || current.reviewState !== 'decidable') return { path: ['itemId'], code: 'item_not_decidable' };
  if (BINDING_FIELDS.some((field) => current[field] !== input[field])) {
    return { path: ['verdictRevision'], code: 'binding_stale' };
  }
  if (currentVersion !== input.expectedVersion) return { path: ['expectedVersion'], code: 'supersedes_mismatch' };
  return null;
}

export function vfDecisionDigest(
  input: VfDecisionInput, identity: { decisionId: string; actorId: string; previousDecisionId: string | null },
): string {
  const decision = {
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
  return createHash('sha256').update(canonicalJson(decision), 'utf8').digest('hex');
}
