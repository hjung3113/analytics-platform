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
    1100, 990, 830, 700,
  ])('width %i with no overflow keeps all stages open', width => {
    expect(nextHeaderYield(width, openHeaderYield, 0).yielded).toEqual(openHeaderYield.yielded);
  });

  const trust = { name: 'Problem · Mixed · Provisional', parts: ['problem', 'mixed', 'provisional'] } as const;
  const stages = (state: HeaderYieldState) => (state.yielded.stages ?? []).map(fold => fold.stage);

  it('folds title, problem, mixed and provisional in order, stopping when the band fits', () => {
    const order = ['title', 'problem', 'mixed', 'provisional'];
    let state = openHeaderYield;
    for (const [index, overflow] of [220, 160, 90, 30].entries()) {
      state = nextHeaderYield(650, state, overflow, trust);
      expect(stages(state)).toEqual(order.slice(0, index + 1));
      expect(nextHeaderYield(650, state, 0, trust)).toEqual(state);
    }
  });

  it('skips absent trust parts and keeps the last resort after every present stage is spent', () => {
    const badges = { name: 'Provisional', parts: ['provisional'] } as const;
    let state = openHeaderYield;
    for (let i = 0; i < 2; i++) state = nextHeaderYield(300, state, 200, badges);
    expect(stages(state)).toEqual(['title', 'provisional']);
    expect(nextHeaderYield(300, state, 1, badges)).toEqual(state);
  });

  it('restores one step at a time in reverse order, even when the band widens in one jump', () => {
    let state = openHeaderYield;
    for (const overflow of [220, 160, 90, 30]) {
      state = nextHeaderYield(650, state, overflow, trust);
    }
    for (const remaining of [
      ['title', 'problem', 'mixed'],
      ['title', 'problem'],
      ['title'],
      [],
    ]) {
      state = nextHeaderYield(1400, state, 0, trust);
      expect(stages(state)).toEqual(remaining);
    }
  });

  it('keeps the mixed badge folded until its measured reopening width, including slack', () => {
    let state = openHeaderYield;
    for (const overflow of [220, 160, 90]) {
      state = nextHeaderYield(650, state, overflow, trust);
    }
    const release = 650 + 90 + YIELD_SLACK;
    for (const width of [release - 1, release - 2, release - 1]) {
      state = nextHeaderYield(width, state, 0, trust);
      expect(stages(state)).toEqual(['title', 'problem', 'mixed']);
    }
    const restored = nextHeaderYield(release, state, 0, trust);
    expect(stages(restored)).toEqual(['title', 'problem']);
    expect(nextHeaderYield(release - 1, restored, 0, trust)).toEqual(restored);
  });

  it('holds a folded title until the overflow and slack are recovered', () => {
    const folded = nextHeaderYield(1024, openHeaderYield, 1);
    expect(stages(folded)).toEqual(['title']);
    expect(nextHeaderYield(1024 + YIELD_SLACK, folded, 0)).toEqual(folded);
    expect(nextHeaderYield(1025 + YIELD_SLACK, folded, 0)).toEqual(openHeaderYield);
  });

  it('measures a new Trust summary before using old release thresholds', () => {
    const folded = nextHeaderYield(1024, openHeaderYield, 100, trust);
    const changed = { name: 'Provisional', parts: ['provisional'] } as const;
    expect(nextHeaderYield(1024, folded, 0, changed).yielded).toEqual(openHeaderYield.yielded);
  });

  it('settles around the title release boundary without oscillating', () => {
    const overflowAt = (state: HeaderYieldState) => stages(state).length === 0;
    const folded = settle(1024, openHeaderYield, overflowAt);
    for (const width of [1024, 1055, 1056, 1055, 1056]) {
      expect(settle(width, folded, overflowAt)).toEqual(folded);
    }
    expect(settle(1057, folded, never)).toEqual(openHeaderYield);
  });

  it('leaves a header that fits open', () => {
    expect(settle(1317, openHeaderYield, never)).toEqual(openHeaderYield);
  });
});

it('tightens a head beside another screen only after every other stage, and holds the release width against the room it frees', () => {
  const beside = { name: 'Provisional', parts: ['provisional', 'tight'] } as const;
  let state = openHeaderYield;
  for (let step = 0; step < 3; step++) state = nextHeaderYield(300, state, 30, beside, 60);
  expect(state.yielded.stages?.map(fold => fold.stage)).toEqual(['title', 'provisional', 'tight']);
  // The shorter title and the folded action leave 140 px more beside the chrome at the same width.
  expect(nextHeaderYield(300, state, 0, beside, 200)).toEqual(state);
  expect(nextHeaderYield(300 + 30 + YIELD_SLACK, state, 0, beside, 262).yielded.stages?.map(fold => fold.stage)).toEqual(['title', 'provisional']);
});
