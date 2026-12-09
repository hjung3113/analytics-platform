import { VF_REASON_MAX_LENGTH } from '@ap/feature-shared';
import { requiredDecisionReasonError } from '@ap/ui';
import type { WriteResult } from './contracts';
import { vfText } from './VfReview.messages';
import { VF_CONFLICT_CODES, type VfBinding, type VfConflictCode } from './VfReview.types';
import type { HostText } from '../../lib/host/host-text';

const CONTROL_OR_LINE_BREAK = /[\p{Cc}\p{Zl}\p{Zp}]/u;

/**
 * The unit the server counts the trimmed reason in, which HTML `maxLength` cannot express. A decision reason (`itemDecide`,
 * `vfDecisionReason`) is bound for a VF apply claim, so it counts UTF-16 code units like VF's parser. The follow-up cancel
 * reason (`vfHumanReason`) never enters a claim and counts Unicode code points.
 */
export type VfReasonUnit = 'utf16' | 'codePoint';

export function vfReasonTooLong(value: string, unit: VfReasonUnit): boolean {
  const trimmed = value.trim();
  return (unit === 'utf16' ? trimmed.length : [...trimmed].length) > VF_REASON_MAX_LENGTH;
}

/** Shared client-side validation for one-line VF reasons (`itemDecide` counts `utf16`, `vfFollowupCancel` `codePoint`). */
export function vfReasonValidationError(value: string, lang: keyof HostText, requiredMessage: HostText, unit: VfReasonUnit): string | undefined {
  if (requiredDecisionReasonError(value)) return requiredMessage[lang];
  if (CONTROL_OR_LINE_BREAK.test(value)) return vfText.reasonMalformed[lang];
  if (vfReasonTooLong(value, unit)) return vfText.reasonTooLong(VF_REASON_MAX_LENGTH)[lang];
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
