import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  GenMenuError, MOCK_ASSEMBLY_TSX, MENUS_TS, MOCK_ACTION_IMPORTS_END, MOCK_ACTION_IMPORTS_START, MOCK_ACTION_SPREADS_END, MOCK_ACTION_SPREADS_START,
  MOCK_IMPORTS_END, MOCK_IMPORTS_START, MOCK_SAMPLE_ENTRIES_END, MOCK_SAMPLE_ENTRIES_START, MOCK_SPREADS_END, MOCK_SPREADS_START,
  STYLE_CSS, APP_PKG, checkAppMarkers, ownedLine, pageName, resolveRoot, splitLines,
} from '../src/generate.ts';
import { PACKAGE_PREFIX } from '../src/prefix.ts';
import { CODEOWNERS } from '../src/codeowners.ts';
import { OWNERS_JSON } from '../src/owners-json.ts';
import { mockActionImportLine, mockActionSpreadLine, mockImportLine, mockSampleEntryLine, mockSpreadLine, type MenuInputs, type PageType } from '../src/templates.ts';
import {
  PROBE_FOLDER, PROBE_PLACEMENTS, PROBE_SPACE, PROBE_TEST_REL, assertCleanTree, gitPorcelain,
  insertGroupsRow, preflightReservedPaths, probePackageRel, runRevert, writeRegistryTest,
  type ProbePlacement, type RevertOutcome, type RevertSteps,
} from '../src/probe-support.ts';

/**
 * §4 create-then-delete verification (coordinator-run, once, not CI): the committed tree must be
 * verifiably clean (F8 fail-closed) and reserved paths are preflighted. The revert is ordered
 * (F8/F3): --remove runs FIRST, while the hand-edited genProbe GROUPS row is
 * still in place; only afterwards are the hand-edited files restored from pre-run snapshots.
 */
const ROOT = resolveRoot();
const MENUS = join(ROOT, MENUS_TS);
const MAIN = join(ROOT, MOCK_ASSEMBLY_TSX);
const STYLE = join(ROOT, STYLE_CSS);
const APP_PKG_PATH = join(ROOT, APP_PKG);
const LOCKFILE = 'pnpm-lock.yaml';

/** One source for the probe CLI call and every derived value the wiring checks restate (review nit-5). */
const PROBE_ARGS = {
  group: 'genProbe',
  labelKo: '생성 확인',
  labelEn: 'Gen probe',
  path: '/gen-probe',
  pageType: (process.env.GEN_MENU_PROBE_PAGE_TYPE ?? 'overview') as PageType,
} as const;
/** folder/menuId/page/binding exactly as planGenerate derives them: kebab(group), folder default
 * menu, pageName(menuId), binding = group. */
const PROBE_INPUTS: MenuInputs = {
  group: PROBE_ARGS.group,
  folder: PROBE_FOLDER,
  space: PROBE_SPACE,
  menuId: PROBE_FOLDER,
  page: pageName(PROBE_FOLDER),
  path: PROBE_ARGS.path,
  pageType: PROBE_ARGS.pageType,
  labelKo: PROBE_ARGS.labelKo,
  labelEn: PROBE_ARGS.labelEn,
  binding: PROBE_ARGS.group,
};

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function run(cmd: string, args: string[], env?: Record<string, string>): void {
  const childEnv = env === undefined ? process.env : { ...process.env, ...env };
  const res = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit', env: childEnv });
  if (res.status !== 0) throw new GenMenuError(`probe: '${cmd} ${args.join(' ')}' exited ${res.status ?? 'by signal'}`);
  console.log(`probe: ok — ${cmd} ${args.join(' ')}`);
}

function restoreFile(path: string, snapshot: string): void {
  if (readFileSync(path, 'utf8') !== snapshot) writeFileSync(path, snapshot);
}

type Snapshots = { menus: string; main: string; style: string; appPkg: string; codeowners: string; owners?: string; lock: string };

/** `root` and `spawn` are injectable for the temp-root test (#805); the CLI uses the workspace root and spawnSync. */
export function buildRevertSteps(snapshots: Snapshots, root = ROOT, spawn: typeof spawnSync = spawnSync, placement: ProbePlacement = 'menus'): RevertSteps {
  const menusPath = join(root, MENUS_TS);
  const mainPath = join(root, MOCK_ASSEMBLY_TSX);
  const stylePath = join(root, STYLE_CSS);
  const appPkgPath = join(root, APP_PKG);
  const lockPath = join(root, LOCKFILE);
  const packageRel = probePackageRel(placement);
  const packageDir = join(root, packageRel);
  return {
    // (1) the probe test is owned by this run — preflight guaranteed it did not exist before.
    deleteProbeTest: () => rmSync(join(root, PROBE_TEST_REL), { force: true }),
    // (2) --remove FIRST, while the genProbe GROUPS row still exists.
    remove: () => {
      const res = spawn('pnpm', ['gen:menu', '--remove', 'genProbe'], { cwd: root, encoding: 'utf8' });
      process.stderr.write(`${res.stdout ?? ''}${res.stderr ?? ''}`);
      if ((res.status ?? 1) !== 0) throw new GenMenuError(`--remove exited ${res.status}`);
    },
    // (3) after a successful --remove the hand-edited files must equal their pre-run snapshots.
    // Each restore is attempted independently — one failure must not suppress the other.
    restoreHandEdits: () => {
      const failures: string[] = [];
      for (const [path, snapshot] of [[menusPath, snapshots.menus]] as const) {
        try {
          restoreFile(path, snapshot);
          if (readFileSync(path, 'utf8') !== snapshot) throw new GenMenuError(`${path} does not match its pre-run snapshot`);
        } catch (err) {
          failures.push(`${path}: ${message(err)}`);
        }
      }
      if (failures.length > 0) throw new GenMenuError(`hand-edit restore incomplete: ${failures.join('; ')}`);
    },
    // (4) fallback when --remove refused: restore every app file this run touched and delete the
    // package dir (preflight guaranteed it did not exist before this run).
    fallbackRestore: () => {
      const failures: string[] = [];
      const touched: [string, string][] = [
        [menusPath, snapshots.menus],
        [mainPath, snapshots.main],
        [stylePath, snapshots.style],
        [appPkgPath, snapshots.appPkg],
        [join(root, CODEOWNERS), snapshots.codeowners],
        ...(snapshots.owners === undefined ? [] : [[join(root, OWNERS_JSON), snapshots.owners] as [string, string]]),
        [lockPath, snapshots.lock],
      ];
      for (const [path, snapshot] of touched) {
        try {
          if (readFileSync(path, 'utf8') !== snapshot) writeFileSync(path, snapshot);
        } catch (err) {
          failures.push(`${path}: ${message(err)}`);
        }
      }
      try {
        rmSync(packageDir, { recursive: true, force: true });
      } catch (err) {
        failures.push(`${packageRel}: ${message(err)}`);
      }
      if (failures.length > 0) throw new GenMenuError(`fallback restore incomplete: ${failures.join('; ')}`);
    },
    // (5) the lockfile is restored first (both revert paths) and the install is frozen, so it cannot rewrite it (#805).
    install: () => {
      restoreFile(lockPath, snapshots.lock);
      const res = spawn('pnpm', ['install', '--frozen-lockfile'], { cwd: root, stdio: 'inherit' });
      if (res.status !== 0) throw new GenMenuError(`pnpm install exited ${res.status}`);
    },
    // (6)
    cleanTree: () => {
      const dirty = gitPorcelain(root);
      if (dirty !== '') throw new GenMenuError(`tree not clean after revert:\n${dirty}`);
    },
    // (7) the wiring locks must pass on the restored tree with the probe env explicitly off.
    postRevertTest: () => run('pnpm', ['--filter', `${PACKAGE_PREFIX}gen-menu`, 'test'], { GEN_MENU_PROBE: '' }),
  };
}

/** Returns the revert outcome; throws the original gate error after the revert has run. */
function main(placement: ProbePlacement): { fallback: boolean; failures: { step: string; message: string }[] } {
  assertCleanTree(ROOT);
  preflightReservedPaths(ROOT);
  const snapshots = {
    menus: readFileSync(MENUS, 'utf8'),
    main: readFileSync(MAIN, 'utf8'),
    style: readFileSync(STYLE, 'utf8'),
    appPkg: readFileSync(APP_PKG_PATH, 'utf8'),
    codeowners: readFileSync(join(ROOT, CODEOWNERS), 'utf8'),
    owners: readFileSync(join(ROOT, OWNERS_JSON), 'utf8'),
    lock: readFileSync(join(ROOT, LOCKFILE), 'utf8'),
  };
  let gateError: unknown;
  let outcome: RevertOutcome | undefined;
  try {
    insertGroupsRow(ROOT);
    run('pnpm', ['gen:menu', PROBE_ARGS.group, '--label-ko', PROBE_ARGS.labelKo, '--label-en', PROBE_ARGS.labelEn, '--path', PROBE_ARGS.path, '--page-type', PROBE_ARGS.pageType, ...(placement === 'platform' ? ['--platform'] : [])]);
    verifyGeneratedScaffold(placement);
    writeRegistryTest(ROOT);
    run('pnpm', ['install']);
    run('pnpm', ['lint']);
    run('pnpm', ['typecheck']);
    // Full gate: the wiring locks hold while the probe menu exists. GEN_MENU_PROBE (turbo
    // task env) skips only the probe-name check and the two workspace-assembly tests
    // that pin the decided IA (apps/platform-web/src/__tests__/assembly/workspace-assembly.test.tsx), so this run is no
    // evidence for those two; the normal gate runs them. The locks are re-verified without the env
    // after the revert.
    run('pnpm', ['test'], { GEN_MENU_PROBE: '1' });
    run('pnpm', ['build']);
    console.log(`probe: verified (${placement}) — reverting`);
  } catch (err) {
    gateError = err;
  } finally {
    outcome = runRevert(buildRevertSteps(snapshots, ROOT, spawnSync, placement));
  }
  for (const f of outcome.failures) console.error(`probe: revert failure (${f.step}) — ${f.message}`);
  if (gateError !== undefined) throw gateError;
  if (outcome.failures.length > 0) throw new GenMenuError('revert reported failures — see above');
  return { fallback: outcome.fallback, failures: outcome.failures };
}

/**
 * #126: the generated package must carry the menu-query scaffold (endpoints + mock, no api.ts)
 * and mock-assembly.tsx must have BOTH mocks registered in its marker regions — the probe group's and
 * analytics — so the four root commands below prove multi-package mock registration.
 */
function verifyGeneratedScaffold(placement: ProbePlacement): void {
  const packageRel = probePackageRel(placement);
  const packageDir = join(ROOT, packageRel);
  for (const rel of ['src/endpoints.ts', 'src/mock/index.ts', 'src/mock/__tests__/index.test.ts']) {
    if (!existsSync(join(packageDir, rel))) throw new GenMenuError(`probe: ${packageRel}/${rel} was not generated`);
  }
  if (existsSync(join(packageDir, 'src/api.ts'))) throw new GenMenuError(`probe: ${packageRel}/src/api.ts must not be generated anymore`);

  const mainText = readFileSync(MAIN, 'utf8');
  checkAppMarkers(readFileSync(MENUS, 'utf8'), readFileSync(STYLE, 'utf8'), mainText);
  const lines = splitLines(mainText).lines;
  const expected: [string, string, string][] = [
    [MOCK_IMPORTS_START, MOCK_IMPORTS_END, mockImportLine(PROBE_INPUTS)],
    [MOCK_IMPORTS_START, MOCK_IMPORTS_END, `import { analyticsMock } from '${PACKAGE_PREFIX}menu-analytics/mock';`],
    [MOCK_SPREADS_START, MOCK_SPREADS_END, mockSpreadLine(PROBE_INPUTS)],
    [MOCK_SPREADS_START, MOCK_SPREADS_END, mockSpreadLine({ ...PROBE_INPUTS, group: 'analytics' })],
    [MOCK_ACTION_IMPORTS_START, MOCK_ACTION_IMPORTS_END, mockActionImportLine(PROBE_INPUTS)],
    [MOCK_ACTION_SPREADS_START, MOCK_ACTION_SPREADS_END, mockActionSpreadLine(PROBE_INPUTS)],
    [MOCK_SAMPLE_ENTRIES_START, MOCK_SAMPLE_ENTRIES_END, mockSampleEntryLine(PROBE_INPUTS)],
  ];
  for (const [start, end, line] of expected) {
    if (ownedLine(lines, start, end, line).kind !== 'found') {
      throw new GenMenuError(`probe: mock-assembly.tsx mock marker region does not contain '${line.trim()}'`);
    }
  }
  console.log('probe: generated endpoints/mock + mock-assembly.tsx mock registration (genProbe + analytics) and action/sample wiring (genProbe) verified');
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    // One run proves both placement roots; each placement is generated, gated and reverted on its own.
    for (const placement of PROBE_PLACEMENTS) main(placement);
    console.log('probe: OK — tree is clean');
  } catch (err) {
    console.error(message(err));
    process.exit(1);
  }
}
