import { createHash } from 'node:crypto';

import { z } from 'zod';

import { canonicalJson } from '../../platform-port/index.js';
import { parseVfHumanInput, vfHumanReason, vfRowId } from './vf-human-input.js';
import { vfBindingFields, type VfReviewItem, type VfReviewSnapshotBody, type VfReviewSnapshotReceipt } from './vf-review-snapshot.js';

export const VF_FOLLOWUP_TRANSITIONS = [
  ['queued', 'claimed'], ['queued', 'cancelled'], ['queued', 'succeeded'], ['queued', 'failed'],
  ['claimed', 'succeeded'], ['claimed', 'failed'], ['claimed', 'queued'], ['claimed', 'expired'], ['claimed', 'cancelled'],
  ['expired', 'succeeded'], ['expired', 'failed'],
] as const;
export type VfFollowupState = (typeof VF_FOLLOWUP_TRANSITIONS)[number][number];

export function canTransitionVfFollowup(from: VfFollowupState, to: VfFollowupState): boolean {
  return VF_FOLLOWUP_TRANSITIONS.some(([source, destination]) => source === from && destination === to);
}

const baseFields = { requestId: vfRowId, verdictRevision: vfBindingFields.verdictRevision };
const apply = z.object({ ...baseFields, kind: z.literal('apply'), decisionSetDigest: vfBindingFields.snapshotDigest }).strict();
const create = z.discriminatedUnion('kind', [apply, z.object({ ...baseFields, kind: z.literal('remerge') }).strict()]);
const cancel = z.object({ followupId: vfRowId, reason: vfHumanReason }).strict();

export const VF_FOLLOWUP_CREATE_INPUT_KEYS = Object.keys(apply.shape);
export const VF_FOLLOWUP_CANCEL_INPUT_KEYS = Object.keys(cancel.shape);
export type VfFollowupCreateInput = z.infer<typeof create>;
export type VfFollowupKind = VfFollowupCreateInput['kind'];

export interface VfFrozenDecision {
  itemId: string;
  decisionId: string;
  decisionVersion: number;
  decisionDigest: string;
}

export interface VfFollowupResultReceipt {
  followupId: string;
  attemptNo: number;
  state: 'succeeded' | 'failed';
  resultDigest: string;
}

/** The first worker response, kept in the same slot for /result and snapshot admission. */
export type VfFollowupReceipt = VfFollowupResultReceipt | (VfReviewSnapshotReceipt & { followupId: string });

export const parseVfFollowupCreate = (input: Record<string, unknown>) => parseVfHumanInput(create, input);
export const parseVfFollowupCancel = (input: Record<string, unknown>) => parseVfHumanInput(cancel, input);

type ItemBinding = Pick<VfReviewItem, 'itemId' | 'reviewState' | 'claimDigest' | 'membershipDigest' | 'evidenceDigest' | 'ruleDigest'>;
type SnapshotBinding = Pick<VfReviewSnapshotBody, 'verdictRevision' | 'snapshotDigest'>;
type DecisionBinding = VfFrozenDecision & SnapshotBinding & Omit<ItemBinding, 'reviewState'>;

type ItemDigests = Omit<ItemBinding, 'itemId' | 'reviewState'>;

export function sameVfReviewBinding(
  snapshot: Pick<SnapshotBinding, 'snapshotDigest'>, item: ItemDigests, decision: ItemDigests & Pick<SnapshotBinding, 'snapshotDigest'>,
): boolean {
  return snapshot.snapshotDigest === decision.snapshotDigest && item.claimDigest === decision.claimDigest &&
    item.membershipDigest === decision.membershipDigest && item.evidenceDigest === decision.evidenceDigest &&
    item.ruleDigest === decision.ruleDigest;
}

/** Apply freezes only decisions submitted against the current revision and all five matching digests. */
export function applicableVfDecision(
  snapshot: SnapshotBinding, item: ItemBinding, decision: DecisionBinding | null | undefined,
): VfFrozenDecision | null {
  if (item.reviewState !== 'decidable' || !decision || decision.verdictRevision !== snapshot.verdictRevision ||
    !sameVfReviewBinding(snapshot, item, decision)) return null;
  const { itemId, decisionId, decisionVersion, decisionDigest } = decision;
  return { itemId, decisionId, decisionVersion, decisionDigest };
}

export function applicableVfDecisions(
  snapshot: SnapshotBinding, items: readonly ItemBinding[], decisions: readonly DecisionBinding[],
): VfFrozenDecision[] {
  const byItem = new Map(decisions.map((decision) => [decision.itemId, decision]));
  return items.flatMap((item) => {
    const frozen = applicableVfDecision(snapshot, item, byItem.get(item.itemId));
    return frozen ? [frozen] : [];
  });
}

export function vfDecisionSetDigest(decisions: readonly VfFrozenDecision[]): string {
  const entries = decisions.toSorted((a, b) => {
    if (a.itemId === b.itemId) return 0;
    return a.itemId < b.itemId ? -1 : 1;
  })
    .map(({ itemId, decisionId, decisionDigest }) => ({ item_id: itemId, decision_id: decisionId, decision_digest: decisionDigest }));
  return createHash('sha256').update(canonicalJson(entries), 'utf8').digest('hex');
}
