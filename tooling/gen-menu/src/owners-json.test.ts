import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { FIXTURE_GROUP, GEN_ARGS, makeFixture, removeFixture, runCli } from './fixture.ts';
import { OWNERS_JSON } from './owners-json.ts';

/** The generator touches one row of the owner list and leaves every other byte alone. */
const ownersText = (rows: string[], eol: string): string => [
  '{',
  '  "devToolRoles": ["tooling"],',
  '  "owners": {',
  rows.map(row => `    ${row}`).join(`,${eol}`),
  '  },',
  '  "serverModules": { "modules": {} }',
  '}',
  '',
].join(eol);

const EXISTING = ['"menus/mars/metric-catalog": "menu"', '"packages/sdk/ui": "sdk-ui"'];

describe('owners.json row', () => {
  const keep: string[] = [];
  const fresh = (text: string): { root: string; path: string } => {
    const root = makeFixture();
    keep.push(root);
    const path = join(root, OWNERS_JSON);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    return { root, path };
  };
  afterAll(() => { for (const root of keep) removeFixture(root); });

  it.each([
    { flag: [], eol: '\n', rows: ['"menus/mars/gen-probe": "menu"', ...EXISTING] },
    { flag: ['--platform'], eol: '\r\n', rows: [...EXISTING, '"platform/gen-probe": "platform-feature"'] },
  ])('adds the sorted row $flag and removes exactly it', async ({ flag, eol, rows }) => {
    const before = ownersText(EXISTING, eol);
    const { root, path } = fresh(before);
    expect((await runCli([FIXTURE_GROUP, ...GEN_ARGS, ...flag], root)).status).toBe(0);
    expect(readFileSync(path, 'utf8')).toBe(ownersText(rows, eol));
    expect((await runCli(['--remove', FIXTURE_GROUP], root)).status).toBe(0);
    expect(readFileSync(path, 'utf8')).toBe(before);
  });
});
