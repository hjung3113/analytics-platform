import { readdirSync } from 'node:fs';
import { expect, it } from 'vitest';
import { ABILITY_SUBJECTS } from '../../../../scripts/ability-run';

/** `scripts/ability-run.ts` holds each file that ran; a file that is gone does not reach it. */
it('has a file for every subject', () => {
  expect(readdirSync(import.meta.dirname).filter(name => name.endsWith('.abilities.test.ts')).sort()).toEqual(Object.keys(ABILITY_SUBJECTS).sort());
});
