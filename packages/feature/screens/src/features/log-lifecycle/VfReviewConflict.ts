import { VF_REASON_MAX_LENGTH } from '@ap/feature-shared';
import { requiredDecisionReasonError } from '@ap/ui';
import type { WriteResult } from './contracts';
import { vfText } from './VfReview.messages';
import { VF_CONFLICT_CODES, type VfBinding, type VfConflictCode } from './VfReview.types';
import type { HostText } from '../../lib/host/host-text';

const CONTROL_OR_LINE_BREAK = /[\p{Cc}\p{Zl}\p{Zp}]/u;

/** The server counts the trimmed reason in Unicode code points (`vfHumanReason`), not UTF-16 units as HTML `maxLength` would. */
export function vfReasonTooLong(value: string): boolean {
  return [...value.trim()].length > VF_REASON_MAX_LENGTH;
}

/** Shared client-side validation for one-line VF reasons (`itemDecide` and `vfFollowupCancel`). */
export function vfReasonValidationError(value: string, lang: keyof HostText, requiredMessage: HostText): string | undefined {
  if (requiredDecisionReasonError(value)) return requiredMessage[lang];
  if (CONTROL_OR_LINE_BREAK.test(value)) return vfText.reasonMalformed[lang];
  if (vfReasonTooLong(value)) return vfText.reasonTooLong(VF_REASON_MAX_LENGTH)[lang];
  return undefined;
}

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
