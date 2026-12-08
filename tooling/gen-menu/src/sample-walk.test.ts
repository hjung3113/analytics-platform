import { mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { setAppFileWriter } from './app-write.ts';
import { appSnapshot, FIXTURE_FOLDER, FIXTURE_GROUP, GEN_ARGS, makeFixture, menusTree, removeFixture, repoRoot, runCli, spawnNode } from './fixture.ts';
import { applyGenerate, planGenerate } from './generate.ts';
import { checkCodeowners } from './repo-invariants.ts';
import { CODEOWNERS } from './codeowners.ts';
import { renderFiles, type MenuInputs } from './templates.ts';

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
    const inputs: MenuInputs = JSON.parse(readFileSync(join(pkg, '.gen-menu.json'), 'utf8'));
    for (const file of renderFiles(inputs).filter(file => file.relPath.endsWith('.test.ts'))) unlinkSync(join(pkg, file.relPath));
    for (const file of renderFiles(inputs, undefined, { legacyTestLayout: true }).filter(file => file.relPath.endsWith('.test.ts'))) {
      writeFileSync(join(pkg, file.relPath), file.content);
    }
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
