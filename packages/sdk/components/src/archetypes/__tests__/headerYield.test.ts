import { describe, expect, it } from 'vitest';
import { type HeaderYieldState, nextHeaderYield, openHeaderYield, YIELD_SLACK } from '../headerYield';

const settle = (width: number, state: HeaderYieldState, overflowAt: (state: HeaderYieldState) => boolean) => {
  let current = state;
  for (let i = 0; i < 6; i++) {
    const next = nextHeaderYield(width, current, overflowAt(current));
    if (JSON.stringify(next) === JSON.stringify(current)) return next;
    current = next;
  }
  throw new Error(`no fixed point at ${width}`);
};
const never = () => false;

describe('nextHeaderYield', () => {
  it.each([
    [1100, false],
    [990, true],
    [830, true],
    [700, true],
  ])('width %i with no overflow follows the fixed description threshold', (width, description) => {
    expect(nextHeaderYield(width, openHeaderYield, false).yielded).toEqual({ description });
  });

  it('closes description on overflow and stops without hiding trust or badges (#4036)', () => {
    const first = nextHeaderYield(1024, openHeaderYield, true);
    expect(first.yielded).toEqual({ description: true });
    expect(nextHeaderYield(1024, first, true)).toEqual(first);
  });

  it('does not reopen a forced description until the width is the slack above where it overflowed', () => {
    const forcedState = nextHeaderYield(1024, openHeaderYield, true);
    expect(forcedState.yielded.description).toBe(true);
    const forcedAt = forcedState.forced.description;
    expect(forcedAt).toBe(1025);
    expect(nextHeaderYield(forcedAt + YIELD_SLACK - 1, forcedState, false).yielded.description).toBe(true);
    expect(nextHeaderYield(forcedAt + YIELD_SLACK, forcedState, false).yielded.description).toBe(false);
  });

  it.each([{}, undefined])('expires only lead thresholds when the lead becomes %s', (replacementKey) => {
    const width = 1150;
    const key = {};
    const clippedLead = { key, overflows: true };
    const leadClosed = nextHeaderYield(width, openHeaderYield, false, clippedLead);
    expect(leadClosed.yielded).toEqual({ description: true });

    const replacement = replacementKey && { key: replacementKey, overflows: false };
    const settled = nextHeaderYield(width, leadClosed, false, replacement);
    expect(settled.yielded).toEqual(openHeaderYield.yielded);
  });

  it('reopens the description for a fitting Scope after its earlier band closure cleared', () => {
    const key = {};
    const bandClosed = nextHeaderYield(1024, openHeaderYield, true, { key, overflows: false });
    expect(bandClosed.yielded.description).toBe(true);

    const wide = nextHeaderYield(1150, bandClosed, false, { key, overflows: false });
    expect(wide.yielded.description).toBe(false);
    const clipped = nextHeaderYield(1150, wide, false, { key, overflows: true });
    const narrow = nextHeaderYield(1050, clipped, false, { key, overflows: false });
    expect(narrow.yielded.description).toBe(true);

    const fitting = nextHeaderYield(1050, narrow, false, { key: {}, overflows: false });
    expect(fitting.yielded).toEqual(openHeaderYield.yielded);
  });

  it('settles without oscillating when overflow depends on the yielded description', () => {
    const overflowAt = (state: HeaderYieldState) => !state.yielded.description;
    for (const width of [1024, 1030, 1040, 1056, 1057, 1058, 1100]) {
      const fixed = settle(width, openHeaderYield, overflowAt);
      expect(nextHeaderYield(width, fixed, overflowAt(fixed))).toEqual(fixed);
      for (const wobble of [1, -1, 1, -1]) {
        expect(settle(width + wobble, fixed, overflowAt).yielded.description).toBe(true);
      }
    }
  });

  it('keeps scrolling as the last resort once description is spent', () => {
    const spent = nextHeaderYield(300, openHeaderYield, true);
    expect(nextHeaderYield(300, spent, true)).toEqual(spent);
  });

  it('leaves a header that fits open', () => {
    expect(settle(1317, openHeaderYield, never)).toEqual(openHeaderYield);
  });
});
