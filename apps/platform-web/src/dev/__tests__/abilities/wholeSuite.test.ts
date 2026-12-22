/**
 * No subject and no ability drops out unseen. This reads the source, because a check that runs beside the abilities is left out together
 * with them. `runAbilities` holds the cases that ran against the full list.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const FOLDER = import.meta.dirname;
const SELF = 'wholeSuite.test.ts';
const SUBJECTS = { 'hwTime.abilities.test.ts': 'hwTime', 'intervalSteps.abilities.test.ts': 'intervalSteps', 'sharedResource.abilities.test.ts': 'sharedResource' };
/** Every way Vitest leaves a case out, as a call or as an option. */
const LEFT_OUT = /\.(skip|skipIf|runIf|todo|fails|only)\b|(^|[{,])\s*(skip|todo|fails|only):|\bx(it|test|describe)\(/;

it('runs the ability list on every subject', () => {
  for (const [file, subject] of Object.entries(SUBJECTS)) expect(readFileSync(join(FOLDER, file), 'utf8')).toMatch(new RegExp(`^runAbilities\\(${subject}, `, 'm'));
});

it('leaves no case out', () => {
  const lines = readdirSync(FOLDER).filter(name => /\.tsx?$/.test(name) && name !== SELF)
    .flatMap(name => readFileSync(join(FOLDER, name), 'utf8').split('\n').filter(line => LEFT_OUT.test(line)).map(line => `${name}: ${line.trim()}`));
  expect(lines).toEqual([]);
});
