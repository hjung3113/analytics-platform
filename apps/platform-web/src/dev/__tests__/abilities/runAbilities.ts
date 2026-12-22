/** Runs the ability list on one subject and holds each answer against its baseline. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ABILITIES, type Offer } from './abilities';
import { Screen, type Canvas } from './screen';
import type { Subject } from './subject';
import { mount, setUp, tearDown } from './test-support';

/**
 * `works`: offered, and the result is right. `off`: the data lacks something, and the control says so. `missing`: the place works and
 * does not offer it; `{ missing }` names the ability that is the only way there. Everything else is red on every baseline.
 */
export type Baseline = 'works' | 'off' | 'missing' | { missing: string };
const answer = (offer: Offer): Baseline | 'offered' => offer === true ? 'offered' : offer === false ? 'missing' : { missing: offer.blockedBy };

export function runAbilities(subject: Subject, baseline: Readonly<Record<string, Baseline>>, canvas: Canvas) {
  describe(`abilities on ${subject.name}`, () => {
    beforeEach(setUp);
    afterEach(tearDown);
    it('has a baseline for every ability', () => {
      expect(Object.keys(baseline).sort()).toEqual(ABILITIES.map(ability => ability.id).sort());
      for (const held of Object.values(baseline)) if (typeof held === 'object') expect(baseline[held.missing]).toBe('missing');
    });
    it.each(ABILITIES.map(ability => [ability.id, ability] as const))('%s', async (id, ability) => {
      const expected = baseline[id];
      if (!expected) throw new Error(`no baseline for ${id}`);
      const lacks = ability.needs.filter(need => !subject.data.includes(need));
      const wanted = lacks.length ? 'off' : 'works';
      const screen = new Screen(canvas);
      const phases = await ability.prepare({
        subject, names: subject.names, truth: subject.truth, screen,
        open: async (search, options) => { screen.reopen(); await mount(subject, search, options); },
      });
      const offer = answer(await phases.offered());
      if (expected !== 'works' && expected !== 'off') return expect(offer, `«${id}» on ${subject.name}. If it is offered now, its baseline becomes '${wanted}'`).toEqual(expected);
      expect(expected, `the data ${lacks.length ? `lacks ${lacks.join(', ')}` : 'has everything'}`).toBe(wanted);
      expect(offer).toBe('offered');
      const finish = lacks.length ? phases.off : phases.result;
      if (!finish) throw new Error(`${id} has no way to show its reason on ${subject.name}`);
      await finish();
    }, 30_000);
  });
}
