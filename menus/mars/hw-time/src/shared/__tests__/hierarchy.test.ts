import { describe, expect, it } from 'vitest';
import { isHwTimeHierarchy } from '../hierarchy';

const type = { id: 'PM', modules: ['M1', 'M2'], motions: ['Pump', 'Door-open'], modulesByMotion: { Pump: ['M1'], 'Door-open': ['M2'] } };

describe('HW Time hierarchy response', () => {
  it('accepts an empty response and sparse branches', () => {
    expect(isHwTimeHierarchy([])).toBe(true);
    expect(isHwTimeHierarchy([type])).toBe(true);
  });

  it.each([
    ['a repeated type', [type, type]],
    ['a repeated Module', [{ ...type, modules: ['M1', 'M1'] }]],
    ['a repeated Motion', [{ ...type, motions: ['Pump', 'Pump'] }]],
    ['a repeated branch member', [{ ...type, modulesByMotion: { ...type.modulesByMotion, Pump: ['M1', 'M1'] } }]],
    ['a missing Motion branch', [{ ...type, modulesByMotion: { Pump: ['M1'] } }]],
    ['an unknown Module in a branch', [{ ...type, modulesByMotion: { ...type.modulesByMotion, Pump: ['M3'] } }]],
    ['a branch for an undeclared Motion', [{ ...type, modulesByMotion: { ...type.modulesByMotion, Unknown: ['M1'] } }]],
  ])('rejects %s', (_label, response) => {
    expect(isHwTimeHierarchy(response)).toBe(false);
  });
});
