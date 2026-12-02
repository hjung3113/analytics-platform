import type { WriteResult } from './contracts';
import { VF_CONFLICT_CODES, type VfBinding, type VfConflictCode } from './VfReview.types';

export function sameVfBinding(a: VfBinding | null | undefined, b: VfBinding | null | undefined): boolean {
  if (!a || !b) return a === b;
  return a.verdictRevision === b.verdictRevision
    && a.snapshotDigest === b.snapshotDigest
    && a.claimDigest === b.claimDigest
    && a.membershipDigest === b.membershipDigest
    && a.evidenceDigest === b.evidenceDigest
    && a.ruleDigest === b.ruleDigest;
}

const PORT_REUSE_CODE = 'idempotency_key_reuse';

/** Maps the four ADR-0181 conflict codes, including the write port's `error/idempotency_key_reuse` (`decision_id_reused`). */
export function vfConflictCode(result: WriteResult): VfConflictCode | null {
  if (result.outcome === 'error') {
    const reused = result.message === PORT_REUSE_CODE || result.fieldErrors.some(field => field.code === PORT_REUSE_CODE);
    return reused ? 'decision_id_reused' : null;
  }
  if (result.outcome !== 'invalid') return null;
  const code = result.fieldErrors[0]?.code;
  return VF_CONFLICT_CODES.find(value => value === code) ?? null;
}
