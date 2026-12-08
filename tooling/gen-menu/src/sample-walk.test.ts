import { mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { setAppFileWriter } from './app-write.ts';
import { appSnapshot, FIXTURE_FOLDER, FIXTURE_GROUP, GEN_ARGS, makeFixture, menusTree, removeFixture, repoRoot, runCli, spawnNode } from './fixture.ts';
import { applyGenerate, MENUS_TS, planGenerate } from './generate.ts';
import { checkCodeowners, checkGroups, loadShape } from './repo-invariants.ts';
import { CODEOWNERS } from './codeowners.ts';
import { packageFolders } from './package-location.ts';

const PACKAGE = 'menus/mars/' + FIXTURE_FOLDER;
const OWNER_LINE = `/${PACKAGE}/ @system-owner`;
const OWNERS = [
  '# Group ownership',
  '/platform/ @platform-owner',
  '',
  '/menus/mars/ @system-owner',
  '/menus/mars/metric-catalog/ @group-owner',
  '',
  '/docs/ @docs-owner',
  '',
].join('\r\n');
const DUPLICATE_OWNERS = OWNERS.replace(
  '/menus/mars/metric-catalog/',
  `${OWNER_LINE}\r\n${PACKAGE}/ @second-owner\r\n/menus/mars/metric-catalog/`,
);
const GENERATE = [FIXTURE_GROUP, ...GEN_ARGS];
const REMOVE = ['--remove', FIXTURE_GROUP];

const roots: string[] = [];
function workspace(owners = OWNERS): string {
  const root = makeFixture();
  roots.push(root);
  mkdirSync(join(root, '.github'), { recursive: true });
  writeFileSync(join(root, CODEOWNERS), owners);
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) removeFixture(root);
});

describe('sample menu walk', () => {
  it('generates two test files accepted by check-test-location', async () => {
    const root = workspace();
    const result = await runCli(GENERATE, root);
    expect(result.status, result.stderr).toBe(0);
    const tests = menusTree(root).filter(path => path.startsWith(PACKAGE + '/') && path.endsWith('.test.ts'));
    const checked = await spawnNode([
      '--input-type=module', '--eval', `
        const [checker, ...paths] = process.argv.slice(1);
        process.argv[2] = '--self-test';
        const { misplaced } = await import(checker);
        const invalid = misplaced(paths);
        if (invalid.length) {
          console.error(JSON.stringify(invalid));
          process.exitCode = 1;
        }
      `, join(repoRoot(), '.github/scripts/check-test-location.mjs'), ...tests,
    ]);
    expect(checked.status, checked.stderr).toBe(0);
    expect(tests).toEqual([`${PACKAGE}/src/__tests__/manifest.test.ts`, `${PACKAGE}/src/mock/__tests__/index.test.ts`]);
  });

  it('inserts the missing owner in the system block and leaves it unchanged on a second run', async () => {
    const root = workspace();
    const result = await runCli(GENERATE, root);
    expect(result.status, result.stderr).toBe(0);
    const expected = OWNERS.replace('/menus/mars/metric-catalog/', `${OWNER_LINE}\r\n/menus/mars/metric-catalog/`);
    const path = join(root, CODEOWNERS);
    expect(readFileSync(path, 'utf8')).toBe(expected);
    expect(() => checkCodeowners([PACKAGE, 'menus/mars/metric-catalog'], expected)).not.toThrow();

    const repeated = await runCli(GENERATE, root);
    expect(repeated.status).toBe(1);
    expect(readFileSync(path, 'utf8')).toBe(expected);
  });

  it('keeps an existing explicit group owner', async () => {
    const owners = OWNERS.replace('/menus/mars/metric-catalog/', `${PACKAGE}/ @assigned-owner\r\n/menus/mars/metric-catalog/`);
    const root = workspace(owners);
    const result = await runCli(GENERATE, root);
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(root, CODEOWNERS), 'utf8')).toBe(owners);
  });

  it('inserts a single row without rewriting mixed CODEOWNERS line endings', async () => {
    const before = '# 소유자\r\n/platform/ @platform-owner\n\n/menus/mars/ @system-owner\r\n';
    const after = '/menus/mars/metric-catalog/ @group-owner\r\n\n/docs/ @docs-owner';
    const root = workspace(before + after);
    const generated = await runCli(GENERATE, root);
    expect(generated.status, generated.stderr).toBe(0);
    expect(readFileSync(join(root, CODEOWNERS))).toEqual(Buffer.from(before + OWNER_LINE + '\r\n' + after));
  });

  it.each([
    { following: 'a comment', suffix: '# 다음 행\r\n' },
    { following: 'a blank row', suffix: '\r\n' },
  ])('keeps and removes exactly one LF owner row before $following in mixed CODEOWNERS', async ({ suffix }) => {
    const row = '  ' + OWNER_LINE + '  \n';
    const before = '# 소유자\r\n/platform/ @platform-owner\n\n/menus/mars/ @system-owner\r\n';
    const after = suffix + '/menus/mars/metric-catalog/ @group-owner\r\n\n/docs/ @docs-owner';
    const owners = before + row + after;
    const root = workspace(owners);
    const path = join(root, CODEOWNERS);
    const generated = await runCli(GENERATE, root);
    expect(generated.status, generated.stderr).toBe(0);
    expect(readFileSync(path)).toEqual(Buffer.from(owners));
    expect(() => checkCodeowners([PACKAGE, 'menus/mars/metric-catalog'], owners)).not.toThrow();

    const removed = await runCli(REMOVE, root);
    expect(removed.status, removed.stderr).toBe(0);
    expect(readFileSync(path)).toEqual(Buffer.from(before + after));
  });

  it.each([
    { operation: 'generate', args: GENERATE },
    { operation: 'remove', args: REMOVE },
  ])('refuses to $operation with duplicate exact CODEOWNERS rows before writing', async ({ operation, args }) => {
    const root = workspace();
    const path = join(root, CODEOWNERS);
    if (operation === 'remove') {
      const generated = await runCli(GENERATE, root);
      expect(generated.status, generated.stderr).toBe(0);
    }
    writeFileSync(path, DUPLICATE_OWNERS);
    const before = appSnapshot(root);
    const tree = menusTree(root);

    const result = await runCli(args, root);
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain(`${CODEOWNERS} has multiple entries for /${PACKAGE}/ (rows 5, 6)`);
    expect(readFileSync(path)).toEqual(Buffer.from(DUPLICATE_OWNERS));
    expect(appSnapshot(root)).toEqual(before);
    expect(menusTree(root)).toEqual(tree);
  });

  it('reports the path and row numbers for duplicate owners in the repo check', () => {
    expect(() => checkCodeowners([PACKAGE, 'menus/mars/metric-catalog'], DUPLICATE_OWNERS)).toThrow(
      `${CODEOWNERS} has multiple entries for /${PACKAGE}/ (rows 5, 6)`,
    );
  });

  it('inserts platform owners in the primary block before later overrides', async () => {
    const owners = OWNERS.replace('/platform/ @platform-owner', '/platform/ @platform-owner\r\n/platform/access/ @access-owner') +
      '/platform/feature-admin/ @feature-owner\r\n';
    const root = workspace(owners);
    const result = await runCli([...GENERATE, '--platform'], root);
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(root, CODEOWNERS), 'utf8')).toBe(
      owners.replace('/platform/access/ @access-owner', `/platform/access/ @access-owner\r\n/platform/${FIXTURE_FOLDER}/ @platform-owner`),
    );
  });

  it('sorts zeta after equipment across a comment inside the system owner block', async () => {
    const owners = OWNERS.replace(
      '/menus/mars/metric-catalog/ @group-owner',
      '/menus/mars/analytics/ @analytics-owner\r\n# Equipment groups\r\n  /menus/mars/equipment/ @equipment-owner',
    );
    const root = workspace(owners);
    const menus = join(root, MENUS_TS);
    writeFileSync(menus, readFileSync(menus, 'utf8').replace(`groupId('${FIXTURE_GROUP}')`, "groupId('zeta')"));
    const result = await runCli(['zeta', ...GEN_ARGS], root);
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(root, CODEOWNERS), 'utf8')).toBe(
      owners.replace('@equipment-owner\r\n', '@equipment-owner\r\n/menus/mars/zeta/ @system-owner\r\n'),
    );
  });

  it('lists its CODEOWNERS edit on dry run and leaves all files pristine', async () => {
    const root = workspace();
    const app = appSnapshot(root);
    const tree = menusTree(root);
    const result = await runCli([...GENERATE, '--dry-run'], root);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(`edit ${CODEOWNERS}: ${OWNER_LINE}`);
    expect(readFileSync(join(root, CODEOWNERS), 'utf8')).toBe(OWNERS);
    expect(appSnapshot(root)).toEqual(app);
    expect(menusTree(root)).toEqual(tree);
  });

  it('removes the generated owner line along with the app wiring', async () => {
    const root = workspace();
    const app = appSnapshot(root);
    const generated = await runCli(GENERATE, root);
    expect(generated.status, generated.stderr).toBe(0);
    const removed = await runCli(REMOVE, root);
    expect(removed.status, removed.stderr).toBe(0);
    expect(removed.stdout).toContain(`unedit ${CODEOWNERS}: ${OWNER_LINE}`);
    expect(readFileSync(join(root, CODEOWNERS), 'utf8')).toBe(OWNERS);
    expect(appSnapshot(root)).toEqual(app);
  });

  it('can remove an older scaffold with the original test paths and no owner row', async () => {
    const root = workspace();
    const pkg = join(root, PACKAGE);
    const generated = await runCli(GENERATE, root);
    expect(generated.status, generated.stderr).toBe(0);
    unlinkSync(join(pkg, 'src/__tests__/manifest.test.ts'));
    unlinkSync(join(pkg, 'src/mock/__tests__/index.test.ts'));
    // Saved from the pre-walk origin/main templates (7cc344256), using GENERATE's inputs.
    const legacy = new URL('./fixtures/legacy-scaffold/', import.meta.url);
    writeFileSync(join(pkg, 'src/manifest.test.ts'), readFileSync(new URL('manifest.test.ts.txt', legacy)));
    writeFileSync(join(pkg, 'src/mock/index.test.ts'), readFileSync(new URL('mock-index.test.ts.txt', legacy)));
    writeFileSync(join(root, CODEOWNERS), OWNERS);
    const result = await runCli(REMOVE, root);
    expect(result.status, result.stderr).toBe(0);
    expect(menusTree(root)).toEqual(['menus/mars/metric-catalog/src/index.ts']);
    expect(readFileSync(join(root, CODEOWNERS), 'utf8')).toBe(OWNERS);
  });

  it('generates beside a spec and leaves the docs intact through removal', async () => {
    const root = workspace();
    const spec = join(root, PACKAGE, 'docs/nested/spec.md');
    mkdirSync(join(root, PACKAGE, 'docs/nested'), { recursive: true });
    const content = Buffer.from('# Spec\r\n\r\n내용\r\n');
    writeFileSync(spec, content);
    const generated = await runCli(GENERATE, root);
    expect(generated.status, generated.stderr).toBe(0);
    expect(readFileSync(spec)).toEqual(content);
    const removed = await runCli(REMOVE, root);
    expect(removed.status, removed.stderr).toBe(0);
    expect(readdirSync(join(root, PACKAGE))).toEqual(['docs']);
    expect(readFileSync(spec)).toEqual(content);
  });

  it.each([
    { folder: PACKAGE, args: GENERATE },
    { folder: `platform/${FIXTURE_FOLDER}`, args: [...GENERATE, '--platform'] },
  ])('passes package and owner checks after removing a scaffold from $folder with docs', async ({ folder, args }) => {
    const root = workspace();
    const specDir = join(root, folder, 'docs/src');
    const spec = join(specDir, 'index.ts');
    const content = Buffer.from('export const example = 1;\r\n');
    mkdirSync(specDir, { recursive: true });
    writeFileSync(spec, content);

    const generated = await runCli(args, root);
    expect(generated.status, generated.stderr).toBe(0);
    const removed = await runCli(REMOVE, root);
    expect(removed.status, removed.stderr).toBe(0);
    expect(readFileSync(spec)).toEqual(content);

    // The manually declared GROUPS row is removed by hand, as in a real sample walk.
    const menus = join(root, MENUS_TS);
    writeFileSync(menus, readFileSync(menus, 'utf8').split('\n').filter(
      line => !line.includes(`id: groupId('${FIXTURE_GROUP}')`),
    ).join('\n'));
    const shape = loadShape(root);
    expect(() => checkGroups(shape)).not.toThrow();
    expect(() => checkCodeowners(shape.folders, readFileSync(join(root, CODEOWNERS), 'utf8'))).not.toThrow();
    expect(shape.folders).toEqual(['menus/mars/metric-catalog']);
  });

  it.each([
    { folder: PACKAGE, args: GENERATE, found: PACKAGE },
    { folder: `platform/${FIXTURE_FOLDER}`, args: [...GENERATE, '--platform'], found: `platform/${FIXTURE_FOLDER}/docs` },
  ])('treats a docs/ that is itself a package under $folder as a misplaced package, not a spec', async ({ folder, args, found }) => {
    const root = workspace();
    const docs = join(root, folder, 'docs');
    mkdirSync(join(docs, 'src'), { recursive: true });
    writeFileSync(join(docs, 'package.json'), '{ "name": "misplaced-package" }\n');
    writeFileSync(join(docs, 'src/index.ts'), 'export const manifests = [];\n');

    expect(packageFolders(root)).toContain(found);
    const generated = await runCli(args, root);
    expect(generated.status).toBe(1);
    expect(generated.stderr).toContain('already exists');
  });

  it.each(['notes.md', '.DS_Store'])('refuses docs alongside %s', async extra => {
    const root = workspace();
    mkdirSync(join(root, PACKAGE, 'docs'), { recursive: true });
    writeFileSync(join(root, PACKAGE, extra), 'keep');
    const result = await runCli(GENERATE, root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`${PACKAGE} already exists`);
    expect(readFileSync(join(root, PACKAGE, extra), 'utf8')).toBe('keep');
  });

  it('keeps the spec and restores app files and CODEOWNERS on a partial owner write', () => {
    const root = workspace();
    const docs = join(root, PACKAGE, 'docs');
    mkdirSync(docs, { recursive: true });
    writeFileSync(join(docs, 'spec.md'), '# keep');
    const before = appSnapshot(root);
    setAppFileWriter((path, data) => {
      if (path === join(root, CODEOWNERS)) {
        writeFileSync(path, data.slice(0, -1));
        throw new Error('partial owner write');
      }
      writeFileSync(path, data);
    });
    try {
      expect(() => applyGenerate(planGenerate({ root, group: FIXTURE_GROUP, labelKo: '생성', labelEn: 'Generate' }))).toThrow('partial owner write');
    } finally {
      setAppFileWriter(writeFileSync);
    }
    expect(readdirSync(join(root, PACKAGE))).toEqual(['docs']);
    expect(readFileSync(join(docs, 'spec.md'), 'utf8')).toBe('# keep');
    expect(readFileSync(join(root, CODEOWNERS), 'utf8')).toBe(OWNERS);
    expect(appSnapshot(root)).toEqual(before);
  });
});
