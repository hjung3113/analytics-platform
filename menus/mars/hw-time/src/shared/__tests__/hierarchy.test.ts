import { describe, expect, it } from 'vitest';
import { isHwTimeHierarchy } from '../hierarchy';

const type = { id: 'PM', modules: ['M1', 'M2'], motions: ['Pump', 'Door-open'], modulesByMotion: { Pump: ['M1'], 'Door-open': ['M2'] } };

describe('HW Time hierarchy response', () => {
  it('accepts an empty response and sparse branches', () => {
    expect(isHwTimeHierarchy([])).toBe(true);
    expect(isHwTimeHierarchy([type])).toBe(true);
  });

  it('accepts in-house names with spaces and Korean text', () => {
    const named = { id: '로드락', modules: ['LL 1'], motions: ['Pump Down', '도어 열기'], modulesByMotion: { 'Pump Down': ['LL 1'], '도어 열기': ['LL 1'] } };
    expect(isHwTimeHierarchy([named])).toBe(true);
  });

  it.each([
    ['a repeated type', [type, type]],
    ['a repeated Module', [{ ...type, modules: ['M1', 'M1'] }]],
    ['a repeated Motion', [{ ...type, motions: ['Pump', 'Pump'] }]],
    ['a repeated branch member', [{ ...type, modulesByMotion: { ...type.modulesByMotion, Pump: ['M1', 'M1'] } }]],
    ['a missing Motion branch', [{ ...type, modulesByMotion: { Pump: ['M1'] } }]],
    ['an unknown Module in a branch', [{ ...type, modulesByMotion: { ...type.modulesByMotion, Pump: ['M3'] } }]],
    ['a branch for an undeclared Motion', [{ ...type, modulesByMotion: { ...type.modulesByMotion, Unknown: ['M1'] } }]],
    // #3347 review round 2: the declared ID grammar and the reserved table column IDs.
    ['a Motion ID with a path separator', [{ ...type, motions: ['Pump/Vent'], modulesByMotion: { 'Pump/Vent': ['M1'] } }]],
    ['a Motion named like the table total column', [{ ...type, motions: ['total'], modulesByMotion: { total: ['M1'] } }]],
    ['a Module named like a fixed table column', [{ ...type, modules: ['judgement'], modulesByMotion: { Pump: ['judgement'], 'Door-open': ['judgement'] } }]],
  ])('rejects %s', (_label, response) => {
    expect(isHwTimeHierarchy(response)).toBe(false);
  });

});
