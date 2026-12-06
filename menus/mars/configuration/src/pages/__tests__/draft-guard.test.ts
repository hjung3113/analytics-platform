import { describe, expect, it } from 'vitest';
import { CONTEXT_FIELDS, type Pair } from '@ap/contracts';
import { CONFIGURATION_TARGET_KEYS } from '../../endpoints';
import { CONFIGURATION_TARGET_FIELDS, referenceOutsideSet } from '../draft-guard';

const LOADED = ['PHOTO0103', 'PHOTO0105'];
const DRAFT: Pair[] = [['mode', 'reference'], ['ref', 'ETCH0125']];

describe('Configuration reference draft guard', () => {
  it('maps the target capabilities to the Context fields the kernel names in dirty', () => {
    expect([...CONFIGURATION_TARGET_FIELDS]).toEqual(['roomNames', 'lineNames', 'prcGroups', 'condition', 'selection']);
    expect(CONFIGURATION_TARGET_FIELDS.length).toBe(CONFIGURATION_TARGET_KEYS.length);
    expect(CONFIGURATION_TARGET_KEYS.every(key => CONTEXT_FIELDS[key].length === 1)).toBe(true);
  });

  it('blocks a reference outside the loaded set when only comparison keys are edited', () => {
    expect(referenceOutsideSet({ page: DRAFT, dirty: ['mode', 'ref'], resolved: LOADED })).toBe(true);
    expect(referenceOutsideSet({ page: DRAFT, dirty: [], resolved: LOADED })).toBe(true);
  });

  it('does not judge the reference against the loaded set once any target field is edited', () => {
    for (const field of CONFIGURATION_TARGET_FIELDS) {
      expect(referenceOutsideSet({ page: DRAFT, dirty: [field], resolved: LOADED }), field).toBe(false);
    }
  });

  it('has nothing to say without a reference, in all-equipment mode, or before a set is loaded', () => {
    expect(referenceOutsideSet({ page: [['mode', 'reference']] as Pair[], dirty: [], resolved: LOADED })).toBe(false);
    expect(referenceOutsideSet({ page: [['mode', 'all'], ['ref', 'ETCH0125']] as Pair[], dirty: [], resolved: LOADED })).toBe(false);
    expect(referenceOutsideSet({ page: DRAFT, dirty: [], resolved: null })).toBe(false);
    expect(referenceOutsideSet({ page: DRAFT, dirty: [], resolved: ['PHOTO0103'] })).toBe(false);
  });
});
