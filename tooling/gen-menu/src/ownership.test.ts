import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { PACKAGE_PREFIX } from './prefix.ts';
import { MOCK_ASSEMBLY_TSX, STYLE_CSS } from './generate.ts';
import { FIXTURE_FOLDER, FIXTURE_GROUP, GEN_ARGS, appSnapshot, makeFixture, removeFixture, runCli } from './fixture.ts';

const CSS_LINE = `@import "${PACKAGE_PREFIX}menu-${FIXTURE_FOLDER}/styles.css";`;
const MOCK_IMPORT_LINE = `import { ${FIXTURE_GROUP}Mock } from '${PACKAGE_PREFIX}menu-${FIXTURE_FOLDER}/mock';`;
const MOCK_SPREAD_LINE = `  ...${FIXTURE_GROUP}Mock,`;

function cssOf(root: string): string {
  return readFileSync(join(root, STYLE_CSS), 'utf8');
}

function mainOf(root: string): string {
  return readFileSync(join(root, MOCK_ASSEMBLY_TSX), 'utf8');
}

describe('remove ownership is bounded to the marker region (F4)', () => {
  const keep: string[] = [];
  const fresh = (): string => { const root = makeFixture(); keep.push(root); return root; };
  afterAll(() => { for (const root of keep) removeFixture(root); });

  // The marker, rather than text equality, establishes ownership of the generated line.
  it('removes the in-region line and leaves an identical copy outside the region untouched', async () => {
    const root = fresh();
    const pristine = appSnapshot(root);
    const pristineCss = cssOf(root);
    expect((await runCli([FIXTURE_GROUP, ...GEN_ARGS], root)).status).toBe(0);
    // Human copy of the exact import sits above the markers; the owned insert stays in-region.
    writeFileSync(join(root, STYLE_CSS), `${CSS_LINE}\n${cssOf(root)}`);
    const res = await runCli(['--remove', FIXTURE_GROUP], root);
    expect(res.status, res.stderr).toBe(0);
    // The human copy above the markers survives verbatim; only the owned line went away.
    expect(cssOf(root)).toBe(`${CSS_LINE}\n${pristineCss}`);
    const after = appSnapshot(root);
    expect(after['apps/platform-web/src/menus.ts']).toBe(pristine['apps/platform-web/src/menus.ts']);
    expect(after['apps/platform-web/package.json']).toBe(pristine['apps/platform-web/package.json']);
    expect(existsSync(join(root, 'menus', 'mars', FIXTURE_FOLDER))).toBe(false);
  });

  it('refuses an indented in-region line even when an exact copy exists outside', async () => {
    const root = fresh();
    expect((await runCli([FIXTURE_GROUP, ...GEN_ARGS], root)).status).toBe(0);
    const region = cssOf(root);
    const indented = region.replace(CSS_LINE, `  ${CSS_LINE}`);
    writeFileSync(join(root, STYLE_CSS), `${CSS_LINE}\n${indented}`);
    const tampered = appSnapshot(root);
    const res = await runCli(['--remove', FIXTURE_GROUP], root);
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/not present inside its owned region/);
    expect(appSnapshot(root)).toEqual(tampered);
    expect(existsSync(join(root, 'menus', 'mars', FIXTURE_FOLDER))).toBe(true);
  });

  it('refuses when the generated line appears twice inside the region', async () => {
    const root = fresh();
    expect((await runCli([FIXTURE_GROUP, ...GEN_ARGS], root)).status).toBe(0);
    writeFileSync(join(root, STYLE_CSS), cssOf(root).replace(`/* </gen:menu-styles> */`, `${CSS_LINE}\n/* </gen:menu-styles> */`));
    const tampered = appSnapshot(root);
    const res = await runCli(['--remove', FIXTURE_GROUP], root);
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/appears 2 times inside its owned region/);
    expect(appSnapshot(root)).toEqual(tampered);
    expect(existsSync(join(root, 'menus', 'mars', FIXTURE_FOLDER))).toBe(true);
  });

  it('refuses when the generated mock-assembly.tsx mock spread line appears twice inside its region', async () => {
    const root = fresh();
    expect((await runCli([FIXTURE_GROUP, ...GEN_ARGS], root)).status).toBe(0);
    writeFileSync(join(root, MOCK_ASSEMBLY_TSX), mainOf(root).replace(
      '  // </gen:menu-mock-spreads>',
      `${MOCK_SPREAD_LINE}\n  // </gen:menu-mock-spreads>`,
    ));
    const tampered = appSnapshot(root);
    const res = await runCli(['--remove', FIXTURE_GROUP], root);
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/appears 2 times inside its owned region/);
    expect(appSnapshot(root)).toEqual(tampered);
    expect(existsSync(join(root, 'menus', 'mars', FIXTURE_FOLDER))).toBe(true);
  });

  it.each([
    { name: 'action spread', line: `  ...${FIXTURE_GROUP}ActionsMock,`, end: '  // </gen:menu-mock-action-spreads>' },
    { name: 'write sample entry', line: `  ${FIXTURE_GROUP}WriteSamples,`, end: '  // </gen:menu-mock-sample-entries>' },
  ])('refuses when the generated $name line appears twice inside its region (#1904)', async ({ line, end }) => {
    const root = fresh();
    expect((await runCli([FIXTURE_GROUP, ...GEN_ARGS], root)).status).toBe(0);
    writeFileSync(join(root, MOCK_ASSEMBLY_TSX), mainOf(root).replace(end, `${line}\n${end}`));
    const tampered = appSnapshot(root);
    const res = await runCli(['--remove', FIXTURE_GROUP], root);
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/appears 2 times inside its owned region/);
    expect(appSnapshot(root)).toEqual(tampered);
  });

  it('removes the in-region mock import and leaves an identical copy outside the region untouched', async () => {
    const root = fresh();
    const pristine = appSnapshot(root);
    const pristineMain = mainOf(root);
    expect((await runCli([FIXTURE_GROUP, ...GEN_ARGS], root)).status).toBe(0);
    // Human copy of the exact mock import sits above the markers; the owned insert stays in-region.
    writeFileSync(join(root, MOCK_ASSEMBLY_TSX), `${MOCK_IMPORT_LINE}\n${mainOf(root)}`);
    const res = await runCli(['--remove', FIXTURE_GROUP], root);
    expect(res.status, res.stderr).toBe(0);
    expect(mainOf(root)).toBe(`${MOCK_IMPORT_LINE}\n${pristineMain}`);
    const after = appSnapshot(root);
    expect(after['apps/platform-web/src/menus.ts']).toBe(pristine['apps/platform-web/src/menus.ts']);
    expect(after['apps/platform-web/src/style.css']).toBe(pristine['apps/platform-web/src/style.css']);
    expect(after['apps/platform-web/package.json']).toBe(pristine['apps/platform-web/package.json']);
    expect(existsSync(join(root, 'menus', 'mars', FIXTURE_FOLDER))).toBe(false);
  });
});
