import { describe, expect, it } from 'vitest';
import { type HeaderYieldState, nextHeaderYield, openHeaderYield, YIELD_SLACK } from '../headerYield';

const settle = (width: number, state: HeaderYieldState, overflowAt: (state: HeaderYieldState) => boolean) => {
  let current = state;
  for (let i = 0; i < 6; i++) {
    const next = nextHeaderYield(width, current, Number(overflowAt(current)));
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
    expect(nextHeaderYield(width, openHeaderYield, 0).yielded).toEqual({ description });
  });

  const trust = { name: 'Problem · Mixed · Provisional', parts: ['problem', 'mixed', 'provisional'] } as const;
  const stages = (state: HeaderYieldState) => [
    ...(state.yielded.description ? ['description'] : []),
    ...(state.yielded.stages ?? []).map(fold => fold.stage),
  ];

  it('folds description, title, problem, mixed and provisional in order, stopping when the band fits', () => {
    const order = ['description', 'title', 'problem', 'mixed', 'provisional'];
    let state = openHeaderYield;
    for (const [index, overflow] of [250, 220, 160, 90, 30].entries()) {
      state = nextHeaderYield(650, state, overflow, undefined, trust);
      expect(stages(state)).toEqual(order.slice(0, index + 1));
      expect(nextHeaderYield(650, state, 0, undefined, trust)).toEqual(state);
    }
  });

  it('skips absent trust parts and keeps the last resort after every present stage is spent', () => {
    const badges = { name: 'Provisional', parts: ['provisional'] } as const;
    let state = openHeaderYield;
    for (let i = 0; i < 3; i++) state = nextHeaderYield(300, state, 200, undefined, badges);
    expect(stages(state)).toEqual(['description', 'title', 'provisional']);
    expect(nextHeaderYield(300, state, 1, undefined, badges)).toEqual(state);
  });

  it('restores one step at a time in reverse order, even when the band widens in one jump', () => {
    let state = openHeaderYield;
    for (const overflow of [250, 220, 160, 90, 30]) {
      state = nextHeaderYield(650, state, overflow, undefined, trust);
    }
    for (const remaining of [
      ['description', 'title', 'problem', 'mixed'],
      ['description', 'title', 'problem'],
      ['description', 'title'],
      ['description'],
      [],
    ]) {
      state = nextHeaderYield(1400, state, 0, undefined, trust);
      expect(stages(state)).toEqual(remaining);
    }
  });

  it('keeps the mixed badge folded until its measured reopening width, including slack', () => {
    let state = openHeaderYield;
    for (const overflow of [250, 220, 160, 90]) {
      state = nextHeaderYield(650, state, overflow, undefined, trust);
    }
    const release = 650 + 90 + YIELD_SLACK;
    for (const width of [release - 1, release - 2, release - 1]) {
      state = nextHeaderYield(width, state, 0, undefined, trust);
      expect(stages(state)).toEqual(['description', 'title', 'problem', 'mixed']);
    }
    const restored = nextHeaderYield(release, state, 0, undefined, trust);
    expect(stages(restored)).toEqual(['description', 'title', 'problem']);
    expect(nextHeaderYield(release - 1, restored, 0, undefined, trust)).toEqual(restored);
  });

  it('does not reopen a forced description until the width is the slack above where it overflowed', () => {
    const forcedState = nextHeaderYield(1024, openHeaderYield, 1);
    expect(forcedState.yielded.description).toBe(true);
    const forcedAt = forcedState.forced.description;
    expect(forcedAt).toBe(1025);
    expect(nextHeaderYield(forcedAt + YIELD_SLACK - 1, forcedState, 0).yielded.description).toBe(true);
    expect(nextHeaderYield(forcedAt + YIELD_SLACK, forcedState, 0).yielded.description).toBe(false);
  });

  it.each([{}, undefined])('expires only lead thresholds when the lead becomes %s', (replacementKey) => {
    const width = 1150;
    const key = {};
    const clippedLead = { key, overflows: true };
    const leadClosed = nextHeaderYield(width, openHeaderYield, 0, clippedLead);
    expect(leadClosed.yielded).toEqual({ description: true });

    const replacement = replacementKey && { key: replacementKey, overflows: false };
    const settled = nextHeaderYield(width, leadClosed, 0, replacement);
    expect(settled.yielded).toEqual(openHeaderYield.yielded);
  });

  it('reopens the description for a fitting Scope after its earlier band closure cleared', () => {
    const key = {};
    const bandClosed = nextHeaderYield(1024, openHeaderYield, 1, { key, overflows: false });
    expect(bandClosed.yielded.description).toBe(true);

    const wide = nextHeaderYield(1150, bandClosed, 0, { key, overflows: false });
    expect(wide.yielded.description).toBe(false);
    const clipped = nextHeaderYield(1150, wide, 0, { key, overflows: true });
    const narrow = nextHeaderYield(1050, clipped, 0, { key, overflows: false });
    expect(narrow.yielded.description).toBe(true);

    const fitting = nextHeaderYield(1050, narrow, 0, { key: {}, overflows: false });
    expect(fitting.yielded).toEqual(openHeaderYield.yielded);
  });

  it('settles without oscillating when overflow depends on the yielded description', () => {
    const overflowAt = (state: HeaderYieldState) => !state.yielded.description;
    for (const width of [1024, 1030, 1040, 1056, 1057, 1058, 1100]) {
      const fixed = settle(width, openHeaderYield, overflowAt);
      expect(nextHeaderYield(width, fixed, Number(overflowAt(fixed)))).toEqual(fixed);
      for (const wobble of [1, -1, 1, -1]) {
        expect(settle(width + wobble, fixed, overflowAt).yielded.description).toBe(true);
      }
    }
  });

  it('leaves a header that fits open', () => {
    expect(settle(1317, openHeaderYield, never)).toEqual(openHeaderYield);
  });
});

it('tightens a head beside another screen only after every other stage, and holds the release width against the room it frees', () => {
  const beside = { name: 'Provisional', parts: ['provisional', 'tight'] } as const;
  let state = openHeaderYield;
  for (let step = 0; step < 4; step++) state = nextHeaderYield(300, state, 30, undefined, beside, 60);
  expect(state.yielded.stages?.map(fold => fold.stage)).toEqual(['title', 'provisional', 'tight']);
  // The shorter title and the folded action leave 140 px more beside the chrome at the same width.
  expect(nextHeaderYield(300, state, 0, undefined, beside, 200)).toEqual(state);
  expect(nextHeaderYield(300 + 30 + YIELD_SLACK, state, 0, undefined, beside, 262).yielded.stages?.map(fold => fold.stage)).toEqual(['title', 'provisional']);
});
