/** Runs the ability list on one subject and holds each result against its baseline. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { mockEchartsCanvas } from '@ap/components/testing/engines';
import { ABILITIES, type Ability } from './abilities';
import { NotShown, Screen } from './screen';
import type { Subject } from './subject';
import { mount, setUp, tearDown } from './test-support';

/** `missing`: the data has what the ability needs, and the user stops at step `at`. */
export type Baseline = 'works' | 'off' | { missing: string };

/** A step the user cannot do or a result they do not see. */
class Gap extends Error {
  constructor(readonly at: string, cause: Error) { super(`${at}: ${cause.message}`, { cause }); }
}

function run(ability: Ability, subject: Subject, canvas: ReturnType<typeof mockEchartsCanvas>) {
  const check = ability.needs.some(need => !subject.data.includes(need)) ? ability.reason : ability.check;
  if (!check) throw new Error(`${ability.id} has no way to show its reason on ${subject.name}`);
  return check({
    subject, names: subject.names, screen: new Screen(canvas),
    open: (search, options) => mount(subject, search, options),
    step: async (name, body) => {
      try { return await body(); } catch (error) {
        // Only what the screen does not show is a gap. A fault of the test itself keeps its own error.
        if (error instanceof NotShown || (error instanceof Error && error.name === 'AssertionError')) throw new Gap(name, error);
        throw error;
      }
    },
  });
}

export function runAbilities(subject: Subject, baseline: Readonly<Record<string, Baseline>>, canvas: ReturnType<typeof mockEchartsCanvas>) {
  describe(`abilities on ${subject.name}`, () => {
    beforeEach(setUp);
    afterEach(tearDown);
    it('has a baseline for every ability', () => expect(Object.keys(baseline).sort()).toEqual(ABILITIES.map(ability => ability.id).sort()));
    it.each(ABILITIES.map(ability => [ability.id, ability] as const))('%s', async (id, ability) => {
      const expected = baseline[id];
      if (!expected) throw new Error(`no baseline for ${id}`);
      const lacks = ability.needs.filter(need => !subject.data.includes(need));
      if (typeof expected === 'string') {
        expect(expected, `the data ${lacks.length ? `lacks ${lacks.join(', ')}` : 'has everything'}`).toBe(lacks.length ? 'off' : 'works');
        return run(ability, subject, canvas);
      }
      const outcome = await run(ability, subject, canvas).then(() => null, (error: unknown) => error);
      if (outcome === null) throw new Error(`«${id}» now works on ${subject.name}. Change its baseline to '${lacks.length ? 'off' : 'works'}'.`);
      if (!(outcome instanceof Gap)) throw outcome;
      expect(outcome.at, outcome.message).toBe(expected.missing);
    }, 30_000);
  });
}
