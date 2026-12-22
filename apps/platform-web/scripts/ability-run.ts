/**
 * Holds a finished run of the ability suite (src/dev/__tests__/abilities) to «every subject, every ability». A case can be skipped by a
 * suite, an option or a hook, or never be registered, and a check inside the suite is lost with it. A reporter compares what ran with the
 * list kept here, however a case was left out.
 */
import { basename, dirname } from 'node:path';
import type { Reporter, TestModule, Vitest } from 'vitest/node';

/** The file and the suite name of each subject. */
export const ABILITY_SUBJECTS: Readonly<Record<string, string>> = {
  'hwTime.abilities.test.ts': 'HW Time', 'intervalSteps.abilities.test.ts': 'interval-steps', 'sharedResource.abilities.test.ts': 'shared-resource',
};

/** Every ability a subject has to run, kept apart from `ABILITIES` so that one removed or renamed there is red. */
export const ABILITY_IDS: readonly string[] = [
  'ask-first', 'apply-conditions', 'include-exclude', 'bad-address-value', 'bad-address-notice', 'pick-narrows', 'pick-by-keyboard', 'range-narrows',
  'range-average', 'split-and-return', 'split-by-other-basis', 'split-by-double-click', 'source-rows', 'compare-peers', 'hold-selection', 'row-detail',
  'sort-table', 'export-csv', 'chart-as-table', 'add-panel', 'make-chart', 'stack-parts', 'panel-options', 'explain-panel', 'arrange-panels',
  'share-link', 'saved-view', 'saved-view-selection', 'data-trust', 'why-no-result', 'no-permission',
];
export const BASELINE_CASE = 'has a baseline of known abilities';

/** A run with this file in it is a run of the whole folder; a run of chosen files need not have every subject. */
const WHOLE = 'wholeSuite.test.ts';

/** What a run left out or inverted, one line each. */
function leftOut(modules: readonly TestModule[]): string[] {
  const suite = new Map(modules.filter(({ moduleId }) => basename(dirname(moduleId)) === 'abilities').map(module => [basename(module.moduleId), module]));
  const ran = (file: string) => [...suite.get(file)?.children.allTests() ?? []].filter(test => test.result().state !== 'skipped' && !test.options.fails).map(test => test.fullName);
  return [
    ...Object.entries(ABILITY_SUBJECTS).filter(([file]) => suite.has(file) || suite.has(WHOLE)).flatMap(([file, subject]) => {
      const done = new Set(ran(file));
      return [BASELINE_CASE, ...ABILITY_IDS].filter(name => !done.has(`abilities on ${subject} > ${name}`)).map(name => `${file}: ${name}`);
    }),
    ...[...suite].filter(([file]) => !(file in ABILITY_SUBJECTS)).flatMap(([file, module]) => {
      const done = new Set(ran(file));
      return [...module.children.allTests()].filter(test => !done.has(test.fullName)).map(test => `${file}: ${test.fullName}`);
    }),
  ];
}

export function wholeAbilityRun(): Reporter {
  let vitest: Vitest | undefined;
  return {
    onInit(started) { vitest = started; },
    onTestRunEnd(modules, _errors, reason) {
      // A run of chosen names (`-t`) leaves the rest out on purpose.
      if (reason === 'interrupted' || vitest?.config.testNamePattern) return;
      const cases = leftOut(modules);
      if (!cases.length) return;
      vitest?.logger.error(`The ability suite has to run whole. Left out or inverted:\n${cases.map(line => `  ${line}`).join('\n')}`);
      process.exitCode = 1;
    },
  };
}
