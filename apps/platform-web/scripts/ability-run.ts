/**
 * Holds a finished run of the ability suite (src/dev/__tests__/abilities) to «every subject, every ability». A skip can come from a suite,
 * an option or a hook, and a check inside the suite is skipped with it. A reporter sees what ran, however it was left out.
 */
import { basename, dirname } from 'node:path';
import type { Reporter, TestModule, Vitest } from 'vitest/node';

/** The file and the suite name of each subject. */
export const ABILITY_SUBJECTS: Readonly<Record<string, string>> = {
  'hwTime.abilities.test.ts': 'HW Time', 'intervalSteps.abilities.test.ts': 'interval-steps', 'sharedResource.abilities.test.ts': 'shared-resource',
};

const inSuite = ({ moduleId }: TestModule) => basename(dirname(moduleId)) === 'abilities';

/** What a run left out, one line each. */
function leftOut(modules: readonly TestModule[]): string[] {
  return modules.filter(inSuite).flatMap(module => {
    const [file, tests] = [basename(module.moduleId), [...module.children.allTests()]];
    const subject = ABILITY_SUBJECTS[file];
    const missing = subject !== undefined && !tests.some(test => test.fullName.startsWith(`abilities on ${subject} > `)) ? [`${file}: no ability ran on ${subject}`] : [];
    return [...missing, ...tests.filter(test => test.result().state === 'skipped' || test.options.fails).map(test => `${file}: ${test.fullName}`)];
  });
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
