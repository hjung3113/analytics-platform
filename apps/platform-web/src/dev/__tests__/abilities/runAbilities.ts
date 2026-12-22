/** Runs the ability list on one subject and holds each answer against its baseline. */
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ABILITIES, type Offer } from './abilities';
import { Screen, type Canvas } from './screen';
import type { Subject } from './subject';
import { mount, setUp, tearDown } from './test-support';

/** Every ability a subject has to run, kept apart from `ABILITIES` so that one removed, renamed or skipped there is red. */
const ABILITY_IDS = [
  'ask-first', 'apply-conditions', 'include-exclude', 'bad-address-value', 'bad-address-notice', 'pick-narrows', 'pick-by-keyboard', 'range-narrows',
  'range-average', 'split-and-return', 'split-by-other-basis', 'split-by-double-click', 'source-rows', 'compare-peers', 'hold-selection', 'row-detail',
  'sort-table', 'export-csv', 'chart-as-table', 'add-panel', 'make-chart', 'stack-parts', 'panel-options', 'explain-panel', 'arrange-panels',
  'share-link', 'saved-view', 'saved-view-selection', 'data-trust', 'why-no-result', 'no-permission',
];
const BASELINE_CASE = 'has a baseline of known abilities';

/**
 * A baseline lists the abilities that do not work on a subject; every other one is offered and its result is right. `off`: the data lacks
 * something, and the control says so. `missing`: the place works and does not offer it; `{ missing }` names the ability that is the only
 * way there. Everything else is red.
 */
export type Baseline = 'off' | 'missing' | { missing: string };
const answer = (offer: Offer): Baseline | 'offered' => offer === true ? 'offered' : offer === false ? 'missing' : { missing: offer.blockedBy };

export function runAbilities(subject: Subject, baseline: Readonly<Partial<Record<string, Baseline>>>, canvas: Canvas) {
  describe(`abilities on ${subject.name}`, () => {
    beforeEach(setUp);
    afterEach(tearDown);
    const cases: { name: string; mode: string }[] = [];
    afterEach(({ task }) => { cases.push(task); });
    afterAll(() => {
      const ran = cases.filter(({ mode }) => mode === 'run').map(({ name }) => name);
      // A run of one ability (`-t`) leaves the baseline case out too, and need not be whole.
      if (ran.includes(BASELINE_CASE)) expect(ran.sort()).toEqual([BASELINE_CASE, ...ABILITY_IDS].sort());
    });
    it(BASELINE_CASE, () => {
      expect(ABILITIES.map(ability => ability.id)).toEqual(expect.arrayContaining(Object.keys(baseline)));
      for (const held of Object.values(baseline)) if (typeof held === 'object') expect(baseline[held.missing]).toBe('missing');
    });
    it.each(ABILITIES.map(ability => [ability.id, ability] as const))('%s', async (id, ability) => {
      const expected = baseline[id] ?? 'works';
      const lacks = ability.needs.filter(need => !subject.data.includes(need));
      const wanted = lacks.length ? 'off' : 'works';
      const screen = new Screen(canvas);
      const phases = await ability.prepare({
        subject, names: subject.names, truth: subject.truth, screen,
        open: async (search, options) => { screen.reopen(); await mount(subject, search, options); },
      });
      const offer = answer(await phases.offered());
      if (expected !== 'works' && expected !== 'off') return expect(offer, `«${id}» on ${subject.name}. If it is offered now, it is '${wanted}'`).toEqual(expected);
      expect(expected, `the data ${lacks.length ? `lacks ${lacks.join(', ')}` : 'has everything'}`).toBe(wanted);
      expect(offer).toBe('offered');
      const finish = lacks.length ? phases.off : phases.result;
      if (!finish) throw new Error(`${id} has no way to show its reason on ${subject.name}`);
      await finish();
    }, 30_000);
  });
}
