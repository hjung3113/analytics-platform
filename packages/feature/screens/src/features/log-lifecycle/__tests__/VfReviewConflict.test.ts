import { describe, expect, it } from 'vitest';

import { vfText } from '../VfReview.messages';
import { vfReasonTooLong, vfReasonValidationError } from '../VfReviewConflict';

// The decision `reason` is counted in UTF-16 code units (`vfDecisionReason`, the limit VF's apply-claim parser applies);
// the follow-up cancel reason stays in code points (`vfHumanReason`). The form precheck must agree with its server rule.
const required = vfText.cancelReasonRequired;
const tooLong = vfText.reasonTooLong(1_000).ko;
const emoji = (count: number) => '\u{1F600}'.repeat(count);

describe('VF reason precheck unit', () => {
  it('counts a decision reason in UTF-16 units: 500 astral characters pass, 501 to 1000 are too long', () => {
    expect(vfReasonValidationError(emoji(500), 'ko', required, 'utf16')).toBeUndefined();
    for (const count of [501, 750, 1_000]) expect(vfReasonValidationError(emoji(count), 'ko', required, 'utf16')).toBe(tooLong);
    expect(vfReasonValidationError('a'.repeat(1_000), 'ko', required, 'utf16')).toBeUndefined();
    expect(vfReasonValidationError('a'.repeat(1_001), 'ko', required, 'utf16')).toBe(tooLong);
  });

  it('counts a cancel reason in code points: 501 to 1000 astral characters still pass', () => {
    for (const count of [500, 501, 750, 1_000]) expect(vfReasonValidationError(emoji(count), 'ko', required, 'codePoint')).toBeUndefined();
    expect(vfReasonValidationError(emoji(1_001), 'ko', required, 'codePoint')).toBe(tooLong);
  });

  it('measures the trimmed value, as the UI trims before it sends', () => {
    expect(vfReasonTooLong(` ${'a'.repeat(1_000)} `, 'utf16')).toBe(false);
    expect(vfReasonTooLong(`${emoji(500)} `, 'utf16')).toBe(false);
  });
});
