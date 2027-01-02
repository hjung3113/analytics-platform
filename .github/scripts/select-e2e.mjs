// CI `changes` job (#1019, #3355): picks the E2E specs for PR feedback; main pushes and manual runs always run the full suite. Node builtins only (no setup-node, no install).
//
//   e2e            'all'            every spec (non-PR events and PR fail-safes below)
//                  'none'           no main-config or base-path specs (Storybook can still select one shard)
//                  'base-path-only' only the base-path run (its spec or a source it guards changed); the main-config run is skipped
//                  '<a.spec.ts> …'  space-separated spec file names under apps/platform-e2e/tests/ (all exist; never base-path.spec.ts)
//   e2e_base_path  'true' | 'false'  whether the base-path run (`pnpm e2e:base-path`) runs
//   e2e_storybook  'true' | 'false'  whether shard 1 runs the Storybook browser suite
//   e2e_perf       'true' | 'false'  whether shard 1 runs the benchmark launch check (`launch.live.mjs`; it needs the Playwright image's browser)
//   e2e_shards     JSON matrix: 8 for 'all'; for a PR spec selection one shard per SHARD_BUDGET_SECONDS of estimated test time (1..8, #3471)
//   e2e_total      number of shards in the matrix
//   e2e_kit        'true' on push and dispatch; kit browser checks are release-only
//   e2e_parallel / integration_parallel  PR runner-budget limits (.github/ci-budget.json); full matrix sizes outside PRs (#3100, #3471, #4032)
//
// PR rules (#3355, #4032): PR CI runs the E2E specs it changed, plus the watched ones below.
//   apps/platform-e2e/tests/<x>.spec.ts that still exists → that spec (base-path.spec.ts → base-path run)
//   a deleted or renamed spec                            → needs nothing
//   a test file the main config collects but cannot be named (nested, `.test.*`), or a spec file name outside [A-Za-z0-9_.-]
//     (it would become a regex filter)                    → all
//   packages/sdk/components/src/{chart,dock,drawer}/ source → also contract-chart, log-lifecycle and menu-depths (#4044)
//   packages/sdk/components/src/{dock,workspace}/ and packages/sdk/shell/src/{tabs,frame,routing}/ source → also every spec that opens several screens in a tab (#4523)
//   packages/sdk/components/src/{workspace,dock}/ and menus/mars/hw-time/src/ source → also hw-time-motion-range, hw-time-scroll-line and 4493-baseline-hwtime-geometry (#4493, #4753)
//   packages/sdk/components/src/workspace/ source → also 4493-baseline-hosts (#3660)
//   platform/improvement-items/src/ source → also contract-improvement-items and contract-improvement-analysis-entry (#4903)
//   held-surface fixtures and their SDK source/export owners → also the corresponding geometry specs
//   packages/sdk/components/src/drawer/ source and the held-surfaces fixture → also drawer-focus (#4819)
//   the page, query bar and focus hook files that hand focus on when the conditions line leaves → also conditions-line-focus (#4819)
//   the area that keeps focus, the VOC focus handover hook, the three screens the spec opens and what makes their controls leave (select, cursor paging, issue table, triage controller) → also screen-focus (#4819)
//   the VOC triage panel and queue, ListTable and useListMotion → also features-voc-triage (#5170)
//   the page header (PlatformPage, HeaderOverflowItem, headerYield) → also permission-grants-toolbar (#5083)
//   FocusTooltip and the shared name-tag focus rule → also contract-live-tabs (#5078)
//   shared popup focus and DetailDrawer.tsx → also dialog-focus (#4968, #5065)
//   axe-audited sources (#4694) → their guard specs (hw-time, mcc-highlight-tabs, eqv-studio, features-log-explorer)
//   packages/sdk/shell/src/, packages/host/app-host/src/ and apps/platform-web/ → also the base-path run: it alone checks what a cold open
//     downloads from a built app, and this code decides that (#4443)
//     (none of these source rules counts __tests__/, __fixtures__/, *.test.* or *.md; the fixture folders named for geometry count whole)
//     (the base-path rule also skips src/test-setup.* and src/test-support.* of these three, and src/dev/fixtures/)
//   every other path (product code, helpers, config, docs) → needs nothing; main push runs every spec after the merge
// A PR selection's shard count comes from its estimated test time (#3471): test calls counted statically in each spec × that file's seconds a test
// (apps/platform-e2e/shard-weights.json). The count is an estimate calibrated on the observed suite (see TEST_CALL below); the budget's margin
// is its only allowance. An invalid weights file (a weight outside (0, 600] s) fails the estimate, so the PR runs the full suite.
// Uncomputable/empty diffs, full=true and non-PR events use the full matrix.
// Fail-safe: an exception (the time estimate included) prints e2e=all e2e_base_path=true e2e_shards=[1,2,3,4,5,6,7,8] e2e_total=8 and exits 0 (stderr says why).
// If the job itself fails the outputs are empty and ci.yml treats empty as "run everything".
//
//   node .github/scripts/select-e2e.mjs      reads EVENT, BASE, HEAD (pull_request), SERVER (classifier output), FULL_INPUT; writes $GITHUB_OUTPUT once
//   node .github/scripts/select-e2e.mjs --self-test
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { changedFiles } from './classify-changes.mjs';
import { fixtureImportClosure } from './lib/fixture-imports.mjs';
import { formatThrown, formatValue, readWeights } from './lib/shard-weights.mjs';

const SPEC_DIR = 'apps/platform-e2e/tests';
const SPEC = /^apps\/platform-e2e\/tests\/([^/]+\.spec\.ts)$/;
const BASE_PATH_SPEC = 'base-path.spec.ts';
const HELD_TABLE_SPEC = 'sdk-held-table-geometry.spec.ts';
const HELD_SURFACES_SPEC = 'sdk-held-surfaces-geometry.spec.ts';
const HELD_SURFACES_FIXTURE = 'apps/platform-web/src/dev/fixtures/held-surfaces';
const HELD_TABLE_FIXTURE = 'apps/platform-web/src/dev/fixtures/held-table';
// Any file the main config could collect (testDir `./tests`, recursive, Playwright's default testMatch). Only a top-level `.spec.ts` can be named
// as a filter, so any other test file there runs the full suite.
const E2E_TEST_FILE = /^apps\/platform-e2e\/tests\/.*\.(?:spec|test)\.[cm]?[jt]sx?$/;
// Playwright reads positional arguments as regexes. Allow plain names starting with a letter or digit.
// `.` can over-match; other regex metacharacters or line breaks could miss a file or inject output lines.
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*\.spec\.ts$/;
// #4044: main went red after chart, dock and drawer merges, because a PR that changes only product code ran no spec.
// A PR that changes this SDK code also runs these specs. Tests, fixtures and documents beside the code cannot change what a browser shows.
const source = (folders) => new RegExp(`^(?:${folders})/(?!(?:.*/)?__(?:tests|fixtures)__/)(?!.*(?:\\.test\\.[cm]?[jt]sx?|\\.md)$)`);
const sdkSource = (folders) => source(`packages/sdk/(?:${folders})`);
// Unit-test support at a source root and the standalone fixture pages: no cold open downloads them (#4443).
const COLD_OPEN_TEST_ONLY = /\/src\/(?:test-(?:setup|support)\.[cm]?[jt]sx?$|dev\/fixtures\/)/;
const heldGeometryOwners = '(?:components|ui|kernel|contracts)';
// #4523: the specs that open several screens in one tab: layouts, apply to all, nested docking, narrow panes and the old `/board` addresses.
const SEVERAL_SCREENS = ['contract-board-redirect.spec.ts', 'contract-live-tabs.spec.ts', 'contract-side-pane-surfaces.spec.ts', 'contract-wide-tabs.spec.ts', 'contract-workspace.spec.ts'];
const WATCHED = [
  { path: sdkSource('components/src/(?:chart|dock|drawer)'), specs: ['contract-chart.spec.ts', 'log-lifecycle.spec.ts', 'menu-depths.spec.ts'] },
  // #4523: screens side by side in a tab. Whole folders, because the files that place, size and focus them change names and split.
  { path: sdkSource('components/src/(?:dock|workspace)|shell/src/(?:tabs|frame|routing)'), specs: SEVERAL_SCREENS },
  { path: /^packages\/sdk\/components\/src\/visibleArea\.ts$/, specs: ['hw-time-scroll-line.spec.ts'] },
  // #4493, #4753: workspace, dock and HW Time menu code can each break the HW Time workspace screen alone, so each runs the specs that open it.
  { path: source('packages/sdk/components/src/(?:workspace|dock)|menus/mars/hw-time/src'), specs: ['hw-time-motion-range.spec.ts', 'hw-time-scroll-line.spec.ts', '4493-baseline-hwtime-geometry.spec.ts'] },
  // #3660: a workspace PR that ran only those left four tests failing on main, here and in contract-workspace. They check saved layouts and row heights on other menus.
  { path: sdkSource('components/src/workspace'), specs: ['4493-baseline-hosts.spec.ts'] },
  // #4903: the only platform/ screen here, because all of its screen code is in its own package. If a screen package change fails E2E on main, decide again whether to add that screen.
  { path: source('platform/improvement-items/src'), specs: ['contract-improvement-items.spec.ts', 'contract-improvement-analysis-entry.spec.ts'] },
  { path: new RegExp(`^${HELD_TABLE_FIXTURE}/`), specs: [HELD_TABLE_SPEC] },
  { path: new RegExp(`^${HELD_SURFACES_FIXTURE}/`), specs: [HELD_SURFACES_SPEC, 'drawer-focus.spec.ts'] },
  // #4819: jsdom keeps focus on controls a browser takes it from, so where focus goes is checked only in these two specs.
  { path: sdkSource('components/src/drawer'), specs: ['drawer-focus.spec.ts'] },
  // #5083: a page header change passed its PR and broke this spec on main. It measures the header beside the toolbar and the detail.
  { path: /^packages\/sdk\/components\/src\/archetypes\/(?:PlatformPage|HeaderOverflowItem|headerYield)\.tsx?$/, specs: ['permission-grants-toolbar.spec.ts'] },
  { path: /^packages\/sdk\/(?:components\/src\/archetypes\/(?:PlatformPage|WorkspaceQueryBar)|components\/src\/state\/useDetachFocusFallback|shell\/src\/context\/(?:QueryBar|GlobalContextBar))\.tsx?$/, specs: ['conditions-line-focus.spec.ts'] },
  { path: /^(?:packages\/sdk\/(?:ui\/src\/(?:useFocusHome|components\/shadcn\/select)|kernel\/src\/query\/cursor-paging|shell\/src\/tabs\/TabStrip|components\/src\/drawer\/DetailDrawer)|packages\/feature\/screens\/src\/(?:components\/useFocusHandOver|features\/(?:log-lifecycle\/(?:RoundScreen|Discussion|VfReviewPanel)|voc\/components\/triage\/(?:PanelContent|TriagePanel|VocTriageScreen)|voc\/components\/triage\/useVocTriageScreenController))|menus\/log-dev\/(?:log-cross\/src\/pages\/DefectsPage|log-models\/src\/pages\/(?:WorkspaceMaterials|WorkspaceUpload|RegistrationAttachments)))\.tsx?$/, specs: ['screen-focus.spec.ts'] },
  // #5170: the confirm button in view and the reading position follow from real boxes, which only this spec measures.
  { path: /^packages\/(?:feature\/screens\/src\/features\/voc\/components\/triage\/(?:TriagePanel|TriageQueue|TriageQueueTable)|sdk\/ui\/src\/(?:data\/ListTable|utils\/useListMotion))\.tsx?$/, specs: ['features-voc-triage.spec.ts'] },
  // #4971: the document-wide focus-home arbiter affects screen, drawer and dialog focus recovery alike.
  { path: /^packages\/sdk\/ui\/src\/focusHome\.ts$/, specs: ['dialog-focus.spec.ts', 'drawer-focus.spec.ts', 'screen-focus.spec.ts'] },
  { path: /^packages\/sdk\/ui\/src\/components\/(?:shadcn\/tooltip\.tsx|nameTagFocus\.ts)$/, specs: ['contract-live-tabs.spec.ts'] },
  // #4694: source-only changes to axe-audited surfaces select their guard specs.
  { path: /^packages\/(?:sdk\/ui\/src\/(?:panel\/InfoTip|components\/shadcn\/tooltip)|sdk\/components\/src\/chart\/(?:Timeline|timeline\/TimelineTools))\.tsx$/, specs: ['mcc-highlight-tabs.spec.ts'] },
  { path: /^packages\/sdk\/components\/src\/chart\/(?:analysisChartFrameParts|ChartInteractionToolbar|FrameLegend|ChartStatusLegend)\.tsx$/, specs: ['hw-time.spec.ts'] },
  { path: /^packages\/eqv\/renderer\/src\/(?:scene\.ts|TopViewer\.tsx)$/, specs: ['eqv-studio.spec.ts'] },
  { path: /^(?:menus\/log-dev\/log-analysis\/src\/pages\/LogExplorer|packages\/sdk\/ui\/src\/components\/shadcn\/tabs)\.tsx$/, specs: ['features-log-explorer.spec.ts'] },
  { path: /^packages\/sdk\/ui\/src\/(?:useFocusHome|components\/shadcn\/popover)\.tsx?$/, specs: ['drawer-focus.spec.ts'] },
  // #4968 and #5065: shared popup focus, and the drawer that must not claim focus from a modal dialog.
  { path: /^packages\/sdk\/(?:components\/src\/drawer\/DetailDrawer|ui\/src\/(?:useFocusHome|components\/(?:useDialogKeepsFocus|shadcn\/(?:dialog|alert-dialog|sheet|dropdown-menu|popover|select))))\.tsx?$/, specs: ['dialog-focus.spec.ts'] },
  { path: /^apps\/platform-web\/src\/dev\/(?:fixtures\/field-rows\/|__tests__\/field-rows\.fixture\.tsx$)/, specs: ['contract-field-rows.spec.ts'] },
  { path: sdkSource(`${heldGeometryOwners}/src`), specs: [HELD_SURFACES_SPEC, HELD_TABLE_SPEC] },
  { path: new RegExp(`^packages/sdk/${heldGeometryOwners}/package\\.json$`), specs: [HELD_SURFACES_SPEC, HELD_TABLE_SPEC] },
  // #4443: the cold-open check. `base-path.spec.ts` sets `e2e_base_path`, it is never a main-config filter.
  { path: source('packages/sdk/shell/src|packages/host/app-host/src|apps/platform-web'), except: COLD_OPEN_TEST_ONLY, specs: [BASE_PATH_SPEC] },
];
// The Storybook suite checks table, detail and form rendering with the shared theme and typography CSS.
const STORYBOOK_INPUTS = [
  sdkSource('components/src/table'),
  /^packages\/sdk\/components\/src\/drawer\/Detail(?:Drawer|Regions)\.tsx$/,
  /^packages\/sdk\/components\/src\/drawer\/__fixtures__\/detail\.design\.ts$/,
  // These files directly produce appearance or geometry the suite measures. Main always runs the suite for other changes.
  /^packages\/sdk\/ui\/src\/data\/RowSelectionBar\.tsx$/,
  /^packages\/sdk\/ui\/src\/components\/shadcn\/checkbox\.tsx$/,
  /^packages\/sdk\/ui\/src\/components\/shadcn\/(?:input|select|textarea|radio-group|toggle-group|combobox|multi-combobox|button|tooltip|dropdown-menu)\.tsx$/,
  /^packages\/sdk\/ui\/src\/components\/(?:shadcn\/searchPopup\.design\.ts|KeyboardShortcut\.tsx)$/,
  /^packages\/sdk\/ui\/src\/decision-rules\/DecisionRules\.tsx$/,
  /^packages\/sdk\/ui\/src\/forms\/(?:DatePicker|FieldLabel|FormField|FormLayout|FormSurface|GroupedSelectionList|SearchInput)\.tsx$/,
  /^packages\/sdk\/ui\/src\/forms\/__fixtures__\/formStates\.design\.ts$/,
  /^packages\/sdk\/ui\/src\/rich-content\/(?:RichEditor(?:Impl)?|toolbar\/AttachButton)\.tsx$/,
  /^packages\/sdk\/components\/src\/(?:RadioGroup|forms\/FormSurface|people\/(?:EntityPicker|PersonPicker)|activity\/RichCommentComposer|status-change\/StatusChangeControl)\.tsx$/,
  /^packages\/sdk\/components\/src\/visibleArea\.ts$/,
  /^packages\/sdk\/components\/src\/(?:state\/StatCard|archetypes\/Panel|chart\/FrameSummary)\.tsx$/,
  /^packages\/sdk\/(?:components\/src\/styles\.css|ui\/src\/styles\/[^/]+\.css)$/,
  /^tooling\/storybook\//,
  /^apps\/platform-e2e\/(?:tests-storybook\/|(?:package\.json|playwright\.storybook\.config\.ts|tests\/(?:origin-guard|support)\.ts|tests-real\/port\.ts)$)/,
  /^\.github\/(?:workflows\/ci\.yml|scripts\/(?:classify-changes\.mjs|select-e2e\.mjs|e2e-verdict\.sh))$/,
];
// #4443: the benchmark launch check (`launch.live.mjs`) needs the pinned browser, so it runs in the Playwright image job, never in Platform static.
const PERF_INPUTS = [
  /^apps\/platform-e2e\/scripts\/perf\/(?!.*\.md$)/,
  /^\.github\/(?:workflows\/ci\.yml|scripts\/(?:select-e2e\.mjs|e2e-verdict\.sh))$/,
];
const perfInput = (file) => !file.endsWith('.md') && PERF_INPUTS.some(pattern => pattern.test(file));
const storybookInput = (file) => !file.endsWith('.md') && STORYBOOK_INPUTS.some(pattern => pattern.test(file));
// A static count of matching call sites in a spec's source: `test(` and its modifiers, never `test.describe(` or `test.step(`; two on one line
// count two, and a literal `test.each(...)` counts none. Calibrated on the observed suite, not exact: a loop that registers many tests at one
// call site counts once, and nothing bounds that
// (contract-chart.spec.ts:309–310, features-admin.spec.ts:45–53,83–91). There is no parser for it by design.
const TEST_CALL = /\btest(?:\.(?:only|skip|fixme|fail|slow))?\s*\(/g;

const FULL_SHARDS = 8;
const INTEGRATION_SHARDS = 2;
// #3471: estimated test time one shard of a PR selection may get, 600 s, chosen from #3469's numbers. The shard job's timeout is 30 minutes, and
// CI is slower per test than the weights (measured on one worker then; on two since #5083): #3469's 13 specs (329 tests) estimate at about 30 minutes, and its single
// shard passed 276 tests before it was cancelled at 30 minutes, setup included. The margin covers setup, that slower pace and the undercount
// seen in the current suite (320 counted call sites against 329 tests for #3469). It does not cover a new loop that registers many tests at one
// call site: such a spec still counts as its call sites.
export const SHARD_BUDGET_SECONDS = 600;
// Six workspace jobs leave four PR slots in .github/ci-budget.json (budget 10; two PRs fit the account's 20 runners):
// E2E alone uses up to three shards; integration has two (#4451); a server PR with a one-shard E2E runs 2 + 1 = 3; when E2E needs more, each gets two (2 + 2 = 4; #3100, #4032).
export const PR_ALL_PARALLEL = 3;
export const SHARED_PARALLEL = 2;
// The largest matrix a PR may get (the fail-safe 'all'); the workflow budget test sizes dynamic matrices with it.
export const maxPrE2eShards = FULL_SHARDS;
const matrix = (total) => ({
  e2e_shards: JSON.stringify(Array.from({ length: total }, (_, i) => i + 1)),
  e2e_total: String(total),
});
const ALL = Object.freeze({ e2e: 'all', e2e_base_path: 'true', ...matrix(FULL_SHARDS) });
const NONE = Object.freeze({ e2e: 'none', e2e_base_path: 'false', ...matrix(1) });

/** Shards at once for both matrices: full size outside PRs; on a PR stay inside .github/ci-budget.json (six workspace jobs + at most four suite shards). */
export function matrixParallel({ isPr, server = 'true', e2e, total = 1 }) {
  if (!isPr) return { e2e_parallel: FULL_SHARDS, integration_parallel: INTEGRATION_SHARDS };
  const e2eActive = e2e !== 'none';
  const serverActive = server !== 'false';
  const e2eUnshared = e2e === 'all' || !e2e ? PR_ALL_PARALLEL : Math.min(Math.max(1, total), PR_ALL_PARALLEL);
  if (e2eActive && serverActive && e2eUnshared > 1) {
    return { e2e_parallel: SHARED_PARALLEL, integration_parallel: SHARED_PARALLEL };
  }
  return { e2e_parallel: e2eUnshared, integration_parallel: INTEGRATION_SHARDS };
}

/**
 * Pure decision. `files` is the changed-file list, or null when it could not be computed. `exists(name)` tells whether a spec file is still in the checkout.
 * `estimate(names) → seconds` is the estimated test time of the selected specs; when it throws or returns no non-negative number, the result is 'all'.
 * event: 'pull_request' | 'push' | anything else (→ all).
 */
export function select({ event, files, fullInput, exists, estimate }) {
  if (fullInput === true || fullInput === 'true') return { ...ALL };
  if (event !== 'pull_request' || files === null) return { ...ALL };
  const list = files.filter(Boolean);
  if (list.length === 0) return { ...ALL };
  const specs = new Set();
  for (const path of list) {
    const spec = SPEC.exec(path);
    if (spec) {
      const [, name] = spec;
      if (!SAFE_NAME.test(name)) return { ...ALL };
      if (!exists(name)) continue;
      specs.add(name);
      continue;
    }
    if (E2E_TEST_FILE.test(path)) return { ...ALL };
    for (const rule of WATCHED) if (rule.path.test(path) && !rule.except?.test(path)) for (const name of rule.specs) if (exists(name)) specs.add(name);
  }
  // The base-path spec has its own run and config; the rest are main-config filters.
  const basePath = specs.delete(BASE_PATH_SPEC);
  const names = [...specs].sort();
  const base = String(basePath);
  if (names.length > 0) {
    const seconds = estimateOrNaN(names, estimate);
    if (!usableSeconds(seconds)) return { ...ALL };
    const total = Math.min(FULL_SHARDS, Math.max(1, Math.ceil(seconds / SHARD_BUDGET_SECONDS)));
    return { e2e: names.join(' '), e2e_base_path: base, ...matrix(total) };
  }
  if (basePath) return { e2e: 'base-path-only', e2e_base_path: 'true', ...matrix(1) };
  return { ...NONE };
}

const usableSeconds = (seconds) => Number.isFinite(seconds) && seconds >= 0;

function estimateOrNaN(names, estimate) {
  try { return estimate(names); } catch { return Number.NaN; }
}

/** Estimated test time of `names` in seconds: the spec's test calls × its seconds a test (`files[name] ?? default` in the weights file). Throws when a file is unreadable or the weights are invalid. */
export function estimateSeconds(names, cwd) {
  const { default: defaultWeight, files } = readWeights(cwd);
  return names.reduce((seconds, name) => {
    const calls = readFileSync(join(cwd, SPEC_DIR, name), 'utf8').match(TEST_CALL)?.length ?? 0;
    return seconds + calls * (files[name] ?? defaultWeight);
  }, 0);
}
export function run(env, cwd, { stderr = process.stderr, exists = (name) => existsSync(join(cwd, SPEC_DIR, name)), estimateWith = estimateSeconds } = {}) {
  const event = env.EVENT;
  let files = null;
  if (event === 'pull_request') files = changedFiles({ event, base: env.BASE, head: env.HEAD }, cwd);
  // `select` turns an estimate that throws or returns no usable number into 'all'; the value or message is kept for the line below.
  // `select` asks for the estimate only after every changed spec name is known safe, so a set `estimateWhy` with an 'all' result is its cause.
  let estimateWhy = null;
  const estimate = (names) => {
    try {
      const seconds = estimateWith(names, cwd);
      if (!usableSeconds(seconds)) estimateWhy = formatValue(seconds);
      return seconds;
    } catch (error) { estimateWhy = formatThrown(error); throw error; }
  };
  const result = select({ event, files, fullInput: env.FULL_INPUT, exists, estimate });
  if (result.e2e === 'all' && env.FULL_INPUT !== 'true') {
    let why = 'unsafe spec filename or an E2E test file that cannot be named';
    if (event !== 'pull_request') why = `event "${event}"`;
    else if (files === null) why = 'changed files unknown (base missing, git failed or a file name that Git quotes)';
    else if (files.length === 0) why = 'empty diff';
    else if (estimateWhy !== null) why = `the time estimate failed (${estimateWhy})`;
    stderr.write(`select-e2e: all because of ${why}\n`);
  }
  return { result, files };
}

export function main({ env = process.env, cwd = process.cwd(), stdout = process.stdout, stderr = process.stderr, exists } = {}) {
  let result = { ...ALL };
  let files = null;
  try {
    ({ result, files } = run(env, cwd, { stderr, exists }));
  } catch (error) {
    stderr.write(`select-e2e: ${error instanceof Error ? error.stack ?? error.message : formatValue(error)}\n`);
    result = { ...ALL };
  }
  if (files) stdout.write(`changed files:\n${files.join('\n')}\n`);
  const isPr = env.EVENT === 'pull_request';
  const limits = matrixParallel({ isPr, server: env.SERVER, e2e: result.e2e, total: Number(result.e2e_total) });
  const storybook = !isPr || env.FULL_INPUT === 'true' || !files?.length || files.some(storybookInput);
  const perf = !isPr || env.FULL_INPUT === 'true' || !files?.length || files.some(perfInput);
  const text = Object.entries({ ...result, ...limits, e2e_kit: String(!isPr), e2e_storybook: String(storybook), e2e_perf: String(perf) }).map(([k, v]) => `${k}=${v}`).join('\n') + '\n';
  stdout.write(text);
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, text);
}


function selfTest() {
  let bad = 0;
  const check = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) { bad += 1; console.error(`FAIL ${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); } else console.log(`ok   ${name}`);
  };
  const present = new Set(['base-path.spec.ts', 'contract-workspace.spec.ts', 'contract-shell.spec.ts', 'hw-time.spec.ts', 'eqv.spec.ts',
    '4493-baseline-hwtime-geometry.spec.ts', 'hw-time-motion-range.spec.ts', 'hw-time-scroll-line.spec.ts']);
  const exists = (n) => present.has(n);
  const T = 'apps/platform-e2e/tests/';
  const out = (e2e, base, shards, total) => ({ e2e, e2e_base_path: base, e2e_shards: shards, e2e_total: total });
  const ALLV = out('all', 'true', '[1,2,3,4,5,6,7,8]', '8');
  const NONEV = out('none', 'false', '[1]', '1');
  const sub = (list, base = 'false') => out(list, base, '[1]', '1');
  const pr = (files, extra = {}) => select({ event: 'pull_request', files, exists, estimate: () => 0, ...extra });
  const push = (files) => select({ event: 'push', files, exists });

  // Product code outside the watched folders, helpers and config alone run no E2E on a PR; main push runs every spec after the merge (#3355).
  for (const f of [
    'packages/sdk/ui/src/a.tsx', 'packages/sdk/kernel/src/a.ts', 'packages/host/mock-server/src/a.ts', 'packages/feature/screens/src/a.ts',
    'menus/mars/wpt/src/a.ts', 'platform/access/src/a.tsx',
    'apps/platform-api/src/a.ts', 'ops/platform-api/tsconfig.base.json', 'tooling/storybook/stories/Button.stories.tsx', 'tooling/x.mjs',
    'package.json', 'pnpm-lock.yaml', 'turbo.json', '.github/workflows/ci.yml', '.github/scripts/select-e2e.mjs', 'unknown/file.bin',
    `${T}support.ts`, `${T}contract-helpers.ts`, `${T}fixture.json`, 'apps/platform-e2e/playwright.config.ts', 'apps/platform-e2e/package.json',
    'apps/platform-e2e/tests-real/console.admin.real.spec.ts', 'apps/platform-e2e/tests-kit/kit.spec.ts', 'README.md', '.agents/conductor/PROFILE.md',
  ]) check(`none: PR ${f}`, pr([f]), NONEV);
  check('none: PR code + helper + docs', pr(['packages/sdk/ui/src/a.tsx', `${T}support.ts`, 'a.md']), NONEV);
  // SDK chart, dock, drawer and tab layout code (#4044): the specs that broke main after such merges also run on the PR.
  const BASE_SPECS = 'contract-chart.spec.ts log-lifecycle.spec.ts menu-depths.spec.ts';
  const TAB_SPECS = 'contract-board-redirect.spec.ts contract-live-tabs.spec.ts contract-side-pane-surfaces.spec.ts contract-wide-tabs.spec.ts contract-workspace.spec.ts';
  const DOCK_SPECS = '4493-baseline-hwtime-geometry.spec.ts contract-board-redirect.spec.ts contract-chart.spec.ts contract-live-tabs.spec.ts contract-side-pane-surfaces.spec.ts contract-wide-tabs.spec.ts contract-workspace.spec.ts hw-time-motion-range.spec.ts hw-time-scroll-line.spec.ts log-lifecycle.spec.ts menu-depths.spec.ts';
  const C = 'packages/sdk/components/src/';
  const L = 'packages/sdk/shell/src/tabs/layout/';
  const all = { exists: () => true };
  const repo = fileURLToPath(new URL('../..', import.meta.url));
  const closure = fixtureImportClosure(repo, `${HELD_TABLE_FIXTURE}/index.html`);
  check('watch: held table closure reaches HTML, CSS and the shared geometry helper', [
    `${HELD_TABLE_FIXTURE}/index.html`, `${HELD_TABLE_FIXTURE}/main.tsx`, `${HELD_TABLE_FIXTURE}/style.css`, `${C}visibleArea.ts`,
  ].filter(path => !closure.has(path)), []);
  const missing = [...closure].filter(path => !pr([path], all).e2e.split(' ').includes(HELD_TABLE_SPEC));
  check('watch: every held table import selects its spec (count and first paths)', [missing.length, ...missing.slice(0, 10)], [0]);
  const surfaces = fixtureImportClosure(repo, `${HELD_SURFACES_FIXTURE}/index.html`);
  check('watch: held-surfaces closure reaches direct and transitive owners', [
    `${HELD_SURFACES_FIXTURE}/index.html`, `${HELD_SURFACES_FIXTURE}/main.tsx`, `${HELD_SURFACES_FIXTURE}/style.css`,
    `${C}drawer/DetailDrawer.tsx`, `${C}heldScroll.ts`, `${C}visibleArea.ts`,
    'packages/sdk/ui/src/styles/compat.css', 'packages/sdk/kernel/package.json',
    'packages/sdk/contracts/src/index.ts',
  ].filter(file => !surfaces.has(file)), []);
  const missingSurfaces = [...surfaces].filter(file => !pr([file], all).e2e.split(' ').includes(HELD_SURFACES_SPEC));
  check('watch: every held-surfaces import selects its spec', [missingSurfaces.length, ...missingSurfaces.slice(0, 10)], [0]);
  const fieldRows = fixtureImportClosure(repo, 'apps/platform-web/src/dev/fixtures/field-rows/index.html');
  const fieldRowsOwn = [...fieldRows].filter(path => path.startsWith('apps/platform-web/src/dev/'));
  check('watch: the field-rows page and the fixture it imports each select its spec', fieldRowsOwn.map(path => [path, pr([path], all).e2e]), [
    ['apps/platform-web/src/dev/fixtures/field-rows/index.html', 'contract-field-rows.spec.ts'],
    ['apps/platform-web/src/dev/__tests__/field-rows.fixture.tsx', 'contract-field-rows.spec.ts'],
  ]);
  for (const f of [`${C}chart/EChartImpl.tsx`, `${C}chart/nested/a.ts`]) check(`watch: PR ${f}`, pr([f], all), sub(`${BASE_SPECS} ${HELD_SURFACES_SPEC} ${HELD_TABLE_SPEC}`));
  check('watch: the drawer also runs its focus spec', pr([`${C}drawer/DetailDrawer.tsx`], all),
    sub(`contract-chart.spec.ts dialog-focus.spec.ts drawer-focus.spec.ts log-lifecycle.spec.ts menu-depths.spec.ts screen-focus.spec.ts ${HELD_SURFACES_SPEC} ${HELD_TABLE_SPEC}`));
  check('watch: the page header → conditions line focus and the grants header', pr([`${C}archetypes/PlatformPage.tsx`], all),
    sub(`conditions-line-focus.spec.ts permission-grants-toolbar.spec.ts ${HELD_SURFACES_SPEC} ${HELD_TABLE_SPEC}`));
  for (const f of [`${C}archetypes/HeaderOverflowItem.tsx`, `${C}archetypes/headerYield.ts`]) check(`watch: PR ${f} → the grants header`, [existsSync(join(repo, f)), pr([f], all)],
    [true, sub(`permission-grants-toolbar.spec.ts ${HELD_SURFACES_SPEC} ${HELD_TABLE_SPEC}`)]);
  for (const f of [`${C}archetypes/WorkspaceQueryBar.tsx`, `${C}state/useDetachFocusFallback.ts`]) check(`watch: PR ${f} → conditions line focus`, pr([f], all),
    sub(`conditions-line-focus.spec.ts ${HELD_SURFACES_SPEC} ${HELD_TABLE_SPEC}`));
  check('watch: the shared home handlers → popup and screen focus', pr(['packages/sdk/ui/src/useFocusHome.ts'], all),
    sub(`dialog-focus.spec.ts drawer-focus.spec.ts screen-focus.spec.ts ${HELD_SURFACES_SPEC} ${HELD_TABLE_SPEC}`));
  check('watch: the focus-home arbiter → dialog, drawer and screen focus', pr(['packages/sdk/ui/src/focusHome.ts'], all),
    sub(`dialog-focus.spec.ts drawer-focus.spec.ts screen-focus.spec.ts ${HELD_SURFACES_SPEC} ${HELD_TABLE_SPEC}`));
  for (const f of ['packages/sdk/ui/src/components/shadcn/select.tsx', 'packages/sdk/kernel/src/query/cursor-paging.ts']) check(`watch: PR ${f} → screen focus`,
    [existsSync(join(repo, f)), pr([f], all).e2e.split(' ').includes('screen-focus.spec.ts')], [true, true]);
  for (const f of ['packages/feature/screens/src/components/useFocusHandOver.ts', 'packages/feature/screens/src/features/log-lifecycle/RoundScreen.tsx',
    'packages/feature/screens/src/features/log-lifecycle/Discussion.tsx', 'packages/feature/screens/src/features/log-lifecycle/VfReviewPanel.tsx',
    'packages/feature/screens/src/features/voc/components/triage/useVocTriageScreenController.ts',
    ...['PanelContent', 'VocTriageScreen'].map(name => `packages/feature/screens/src/features/voc/components/triage/${name}.tsx`),
    'menus/log-dev/log-cross/src/pages/DefectsPage.tsx',
    ...['WorkspaceMaterials', 'WorkspaceUpload', 'RegistrationAttachments'].map(name => `menus/log-dev/log-models/src/pages/${name}.tsx`)]) {
    check(`watch: PR ${f} → screen focus`, [existsSync(join(repo, f)), pr([f], all)], [true, sub('screen-focus.spec.ts')]);
  }
  for (const [f, others] of [
    ['packages/feature/screens/src/features/voc/components/triage/TriagePanel.tsx', ' screen-focus.spec.ts'],
    ...['TriageQueue', 'TriageQueueTable'].map(name => [`packages/feature/screens/src/features/voc/components/triage/${name}.tsx`, '']),
    ...['data/ListTable.tsx', 'utils/useListMotion.ts'].map(name => [`packages/sdk/ui/src/${name}`, ` ${HELD_SURFACES_SPEC} ${HELD_TABLE_SPEC}`]),
  ]) check(`watch: PR ${f} → VOC triage`, [existsSync(join(repo, f)), pr([f], all)], [true, sub(`features-voc-triage.spec.ts${others}`)]);
  for (const f of ['useDialogKeepsFocus.ts', 'shadcn/dialog.tsx', 'shadcn/alert-dialog.tsx', 'shadcn/sheet.tsx',
    'shadcn/dropdown-menu.tsx']) check(`watch: PR ${f} → dialog focus`, pr([`packages/sdk/ui/src/components/${f}`], all),
    sub(`dialog-focus.spec.ts ${HELD_SURFACES_SPEC} ${HELD_TABLE_SPEC}`));
  for (const f of ['shadcn/tooltip.tsx', 'nameTagFocus.ts']) check(`watch: PR ${f} → live tab focus`,
    [existsSync(join(repo, `packages/sdk/ui/src/components/${f}`)), pr([`packages/sdk/ui/src/components/${f}`], all)],
    [true, sub(`contract-live-tabs.spec.ts ${f === 'shadcn/tooltip.tsx' ? 'mcc-highlight-tabs.spec.ts ' : ''}${HELD_SURFACES_SPEC} ${HELD_TABLE_SPEC}`)]);
  check('watch: the popover also runs dialog and drawer focus', pr(['packages/sdk/ui/src/components/shadcn/popover.tsx'], all),
    sub(`dialog-focus.spec.ts drawer-focus.spec.ts ${HELD_SURFACES_SPEC} ${HELD_TABLE_SPEC}`));
  check('watch: the select also runs popup focus', pr(['packages/sdk/ui/src/components/shadcn/select.tsx'], all),
    sub(`dialog-focus.spec.ts screen-focus.spec.ts ${HELD_SURFACES_SPEC} ${HELD_TABLE_SPEC}`));
  for (const f of ['QueryBar.tsx', 'GlobalContextBar.tsx']) check(`watch: PR shell ${f} → conditions line focus`, pr([`packages/sdk/shell/src/context/${f}`], all),
    sub('conditions-line-focus.spec.ts', 'true'));
  check('watch: PR shell TabStrip.tsx → tab specs and screen focus',
    [existsSync(join(repo, 'packages/sdk/shell/src/tabs/TabStrip.tsx')), pr(['packages/sdk/shell/src/tabs/TabStrip.tsx'], all)],
    [true, sub(`${TAB_SPECS} screen-focus.spec.ts`, 'true')]);
  for (const f of [`${C}dock/DockEngine.tsx`, `${C}dock/dock.css`]) check(`watch: PR ${f}`, pr([f], all), sub(`${DOCK_SPECS} ${HELD_SURFACES_SPEC} ${HELD_TABLE_SPEC}`));
  for (const f of [`${L}dockTree.ts`, ...['tabs/savedLayouts.ts', 'tabs/tabConditions.ts', 'tabs/WindowTabs.tsx', 'frame/TabDock.tsx', 'frame/tabDrawing.ts', 'frame/sideSplit.ts', 'routing/RouteOutlet.tsx'].map(f => `packages/sdk/shell/src/${f}`)]) check(`watch: PR ${f} → tab specs and base-path`, pr([f], all), sub(TAB_SPECS, 'true'));
  for (const f of [`${C}chart/__tests__/EChartImpl.redraw.test.tsx`, `${C}chart/__tests__/helpers.ts`, `${C}chart/__fixtures__/baselineInput.ts`,
    `${C}chart/__fixtures__/valueAxisTall.json`, `${C}dock/a.test.tsx`, `${C}chart/AGENTS.md`, `${L}__tests__/model.test.ts`, `${L}__fixtures__/a.ts`,
    `${C}table/__tests__/TableBody.test.tsx`, 'packages/sdk/ui/src/chart/__tests__/a.ts']) {
    check(`watch: none for PR ${f}`, pr([f], all), NONEV);
  }
  // #4493: workspace, dock (cases above) and HW Time code, also in nested folders, runs the HW Time workspace specs; every components source adds the two held-geometry specs.
  const W = `${C}workspace/`;
  const HW_TIME_SPECS = '4493-baseline-hwtime-geometry.spec.ts hw-time-motion-range.spec.ts hw-time-scroll-line.spec.ts';
  check('watch: the horizontal reveal owner selects the scroll-line spec', pr([`${C}visibleArea.ts`], all),
    sub(`hw-time-scroll-line.spec.ts ${HELD_SURFACES_SPEC} ${HELD_TABLE_SPEC}`));
  // #4694: source-only changes to axe-audited surfaces select their guard specs.
  for (const [f, want] of [
    ['packages/sdk/ui/src/panel/InfoTip.tsx', ['mcc-highlight-tabs.spec.ts']],
    [`${C}chart/timeline/TimelineTools.tsx`, ['mcc-highlight-tabs.spec.ts']],
    [`${C}chart/analysisChartFrameParts.tsx`, ['hw-time.spec.ts']],
    [`${C}chart/FrameLegend.tsx`, ['hw-time.spec.ts']],
    [`${C}chart/ChartInteractionToolbar.tsx`, ['hw-time.spec.ts']],
    [`${C}chart/Timeline.tsx`, ['mcc-highlight-tabs.spec.ts']],
    [`${C}chart/ChartStatusLegend.tsx`, ['hw-time.spec.ts']],
    ['packages/eqv/renderer/src/scene.ts', ['eqv-studio.spec.ts']],
    ['packages/eqv/renderer/src/TopViewer.tsx', ['eqv-studio.spec.ts']],
    ['menus/log-dev/log-analysis/src/pages/LogExplorer.tsx', ['features-log-explorer.spec.ts']],
    ['packages/sdk/ui/src/components/shadcn/tabs.tsx', ['features-log-explorer.spec.ts']],
  ]) check(`watch: #4694 PR ${f} selects ${want.join(', ')}`, [existsSync(join(repo, f)), want.every(spec => pr([f], all).e2e.split(' ').includes(spec))], [true, true]);
  // #3660: workspace code also runs the workspace and baseline-host specs.
  for (const f of [`${W}PanelWorkspace.tsx`, `${W}state/placement.ts`]) check(`watch: PR ${f}`, pr([f], all),
    sub(`4493-baseline-hosts.spec.ts 4493-baseline-hwtime-geometry.spec.ts ${TAB_SPECS} hw-time-motion-range.spec.ts hw-time-scroll-line.spec.ts ${HELD_SURFACES_SPEC} ${HELD_TABLE_SPEC}`));
  for (const f of [`${W}__tests__/workspacePreferenceSeed.ts`, `${W}state/__tests__/main-drop.fixtures.json`, `${W}PanelWorkspace.test.tsx`, `${W}AGENTS.md`]) {
    check(`watch: none for PR ${f}`, pr([f], all), NONEV);
  }
  const H = 'menus/mars/hw-time/';
  for (const f of [`${H}src/HwTimePage.tsx`, `${H}src/pages/analysis/MotionRangePanels.tsx`, `${H}src/mock/motionDays.ts`]) check(`watch: PR ${f}`, pr([f], all), sub(HW_TIME_SPECS));
  for (const f of [`${H}src/__tests__/helpers.ts`, `${H}src/mock/__tests__/helpers.ts`, `${H}src/HwTimePage.test.tsx`, `${H}src/pages/analysis/RunPanel.test.tsx`,
    `${H}docs/hw-time.md`, `${H}CHANGELOG.md`, `${H}package.json`, 'menus/mars/equipment/src/pages/a.tsx']) {
    check(`watch: none for PR ${f}`, pr([f], all), NONEV);
  }
  // #4903: the improvement-items screen runs the two specs that open it. No other platform/ source selects these two.
  const I = 'platform/improvement-items/';
  const IMPROVEMENT_SPECS = 'contract-improvement-analysis-entry.spec.ts contract-improvement-items.spec.ts';
  const ownFiles = execFileSync('git', ['-C', repo, 'ls-files', '-z', 'platform/*/src/*'], { encoding: 'utf8' }).split('\0').filter(Boolean);
  const screens = ownFiles.filter(f => !/\/__(?:tests|fixtures)__\/|\.test\.[cm]?[jt]sx?$|\.md$/.test(f));
  const improvementSources = screens.filter(f => f.startsWith(I));
  check('watch: this repository has improvement-items sources and other platform/ sources', [improvementSources.length > 0, screens.length > improvementSources.length], [true, true]);
  check('watch: every improvement-items source selects its two specs', improvementSources.filter(f => pr([f], all).e2e !== IMPROVEMENT_SPECS), []);
  check('watch: no other platform/ source selects either of them', screens.filter(f => !f.startsWith(I) && pr([f], all).e2e.split(' ').some(n => IMPROVEMENT_SPECS.split(' ').includes(n))), []);
  for (const f of [`${I}src/__tests__/helpers.tsx`, `${I}src/manifest.test.ts`, `${I}src/AGENTS.md`, `${I}README.md`, `${I}package.json`]) {
    check(`watch: none for PR ${f}`, pr([f], all), NONEV);
  }
  check('watch: HW Time + chart → union', pr([`${H}src/HwTimePage.tsx`, `${C}chart/EChartImpl.tsx`], all),
    sub(`4493-baseline-hwtime-geometry.spec.ts contract-chart.spec.ts hw-time-motion-range.spec.ts hw-time-scroll-line.spec.ts log-lifecycle.spec.ts menu-depths.spec.ts ${HELD_SURFACES_SPEC} ${HELD_TABLE_SPEC}`));
  check('watch: workspace + dock → union', pr([`${W}state/placement.ts`, `${C}dock/DockEngine.tsx`], all),
    sub(`4493-baseline-hosts.spec.ts ${DOCK_SPECS} ${HELD_SURFACES_SPEC} ${HELD_TABLE_SPEC}`));
  check('watch: with a changed spec → union, sorted, deduplicated', pr([`${C}dock/DockEngine.tsx`, `${C}chart/EChartImpl.tsx`, `${T}hw-time.spec.ts`, `${T}menu-depths.spec.ts`], all),
    sub(`${DOCK_SPECS.replace('hw-time-scroll-line.spec.ts', 'hw-time-scroll-line.spec.ts hw-time.spec.ts')} ${HELD_SURFACES_SPEC} ${HELD_TABLE_SPEC}`));
  check('watch: a watched spec missing from the checkout is not named', pr([`${C}dock/DockEngine.tsx`]), sub('4493-baseline-hwtime-geometry.spec.ts contract-workspace.spec.ts hw-time-motion-range.spec.ts hw-time-scroll-line.spec.ts'));
  check('watch: every watched spec exists in this repository',
    WATCHED.flatMap((rule) => rule.specs).filter((n) => !existsSync(fileURLToPath(new URL(`../../${SPEC_DIR}/${n}`, import.meta.url)))), []);
  // #4443: code that decides what a cold open downloads runs the base-path run, and no main-config spec for that reason.
  const BASE_ONLY = out('base-path-only', 'true', '[1]', '1');
  for (const f of [
    'packages/sdk/shell/src/voc/VocDrawer.tsx', 'packages/sdk/shell/src/settings/SettingsDialog.tsx', 'packages/host/app-host/src/start.tsx',
    'apps/platform-web/src/a.tsx', 'apps/platform-web/vite.config.ts', 'apps/platform-web/index.html', 'apps/platform-web/src/a b.tsx',
  ]) check(`cold open: PR ${f} → base-path-only`, pr([f]), BASE_ONLY);
  for (const f of [
    'packages/sdk/shell/src/routing/__tests__/RouteOutlet.test.tsx', 'packages/sdk/shell/src/routing/__tests__/helpers.ts',
    'packages/host/app-host/src/__fixtures__/a.ts', 'packages/host/app-host/src/start.test.tsx', 'packages/sdk/shell/src/AGENTS.md',
    'apps/platform-web/README.md', 'packages/sdk/shell/package.json', 'packages/host/mock-server/src/start.ts',
  ]) check(`cold open: none for PR ${f}`, pr([f]), NONEV);
  // Test-only paths under the watched prefixes start no base-path run; the fixture folders keep their geometry spec.
  for (const [f, want] of [
    [`${HELD_SURFACES_FIXTURE}/main.tsx`, sub(`drawer-focus.spec.ts ${HELD_SURFACES_SPEC}`)],
    [`${HELD_TABLE_FIXTURE}/main.tsx`, sub(HELD_TABLE_SPEC)],
    ['packages/host/app-host/src/test-setup.ts', NONEV],
    ['packages/sdk/shell/src/test-setup.ts', NONEV],
    ['apps/platform-web/src/test-setup.ts', NONEV],
    ['packages/host/app-host/src/test-support.tsx', NONEV],
  ]) check(`cold open: no base-path for test-only PR ${f}`, pr([f], all), want);
  for (const f of [
    'apps/platform-web/src/test-setup-panel.tsx', 'packages/sdk/shell/src/test-supportive.ts', 'packages/host/app-host/src/routing/test-setup.ts',
    'apps/platform-web/src/dev/button-loading-fixture.tsx', 'apps/platform-web/src/dev/fixtures.ts',
  ]) check(`cold open: production PR ${f} → base-path-only`, pr([f]), BASE_ONLY);
  check('cold open: shell source + spec change → both', pr(['packages/sdk/shell/src/voc/VocDrawer.tsx', `${T}hw-time.spec.ts`]), sub('hw-time.spec.ts', 'true'));

  // Spec changes: only the changed specs, on as many shards as their estimated test time needs (one for a small selection).
  check('spec: one existing spec', pr([`${T}hw-time.spec.ts`]), sub('hw-time.spec.ts'));
  check('spec: with product code', pr(['menus/mars/hw-time/src/a.ts', `${T}hw-time.spec.ts`]), sub('4493-baseline-hwtime-geometry.spec.ts hw-time-motion-range.spec.ts hw-time-scroll-line.spec.ts hw-time.spec.ts'));
  check('spec: several, sorted, deduplicated', pr([`${T}hw-time.spec.ts`, `${T}contract-workspace.spec.ts`, `${T}hw-time.spec.ts`]), sub('contract-workspace.spec.ts hw-time.spec.ts'));
  check('spec: spec + helper', pr([`${T}support.ts`, `${T}eqv.spec.ts`]), sub('eqv.spec.ts'));
  check('spec: deleted spec only → none', pr([`${T}gone.spec.ts`]), NONEV);
  check('spec: deleted spec + existing spec → the existing one', pr([`${T}gone.spec.ts`, `${T}eqv.spec.ts`]), sub('eqv.spec.ts'));
  check('spec: base-path spec only → base-path-only', pr([`${T}base-path.spec.ts`]), out('base-path-only', 'true', '[1]', '1'));
  check('spec: base-path spec + another spec', pr([`${T}base-path.spec.ts`, `${T}hw-time.spec.ts`]), sub('hw-time.spec.ts', 'true'));
  check('spec: nested spec → all (only top-level specs can be named)', pr([`${T}sub/x.spec.ts`]), ALLV);
  check('spec: top-level .test.ts the config collects → all', pr([`${T}case.test.ts`]), ALLV);
  // Names become regular-expression filters in Playwright: anything outside [A-Za-z0-9_.-] → all.
  check('name: new plain spec', pr([`${T}my-new.spec.ts`], { exists: () => true }), sub('my-new.spec.ts'));
  const unsafe = (name) => pr([`${T}${name}`], { exists: () => true });
  for (const name of ['contract-(shell).spec.ts', 'my spec.spec.ts', 'a+b.spec.ts', 'a=b.spec.ts', 'a\nb.spec.ts', 'a\ne2e=none.spec.ts', '한글.spec.ts', '.hidden.spec.ts']) {
    check(`name: ${JSON.stringify(name)} → all`, unsafe(name), ALLV);
  }
  check('name: one safe + one unsafe → all', select({ event: 'pull_request', files: [`${T}hw-time.spec.ts`, `${T}a+b.spec.ts`], exists: () => true }), ALLV);
  // Events and undecidable inputs → all.
  // Sizing (#3471): a selection's shard count comes from the estimated seconds of its specs, one SHARD_BUDGET_SECONDS per shard, at most FULL_SHARDS.
  const sized = (list, total, base = 'false') => out(list, base, JSON.stringify(Array.from({ length: total }, (_, i) => i + 1)), String(total));
  // #3469: the 13 specs it changed, estimated at 1837 s (static test count × shard-weights.json); its one shard passed 276 tests and was cancelled at 30 minutes.
  const SPECS_3469 = ['configuration.spec.ts', 'contract-address-state.spec.ts', 'contract-board.spec.ts', 'contract-components.spec.ts', 'contract-context-links.spec.ts',
    'contract-features.spec.ts', 'contract-improvement-analysis-entry.spec.ts', 'contract-improvement-items.spec.ts', 'contract-object-links.spec.ts', 'contract-shell.spec.ts',
    'eqv-onboarding.spec.ts', 'eqv.spec.ts', 'hw-time.spec.ts'];
  const at = (seconds) => ({ estimate: () => seconds });
  check('size: #3469 13 specs, 329 tests → more than one shard', pr(SPECS_3469.map((n) => `${T}${n}`), { exists: () => true, ...at(1837) }), sized(SPECS_3469.join(' '), 4));
  check('size: #3469 parallel stays within the cap (non-server PR)', matrixParallel({ isPr: true, server: 'false', e2e: SPECS_3469.join(' '), total: 4 }), { e2e_parallel: 3, integration_parallel: 2 });
  check('size: #3469 parallel shares slots with integration on a server PR', matrixParallel({ isPr: true, server: 'true', e2e: SPECS_3469.join(' '), total: 4 }), { e2e_parallel: 2, integration_parallel: 2 });
  check('size: a small selection → one shard', pr([`${T}eqv.spec.ts`], at(30)), sub('eqv.spec.ts'));
  check('size: parallel of a small selection', matrixParallel({ isPr: true, server: 'false', e2e: 'eqv.spec.ts', total: 1 }), { e2e_parallel: 1, integration_parallel: 2 });
  check('size: exactly one budget → one shard', pr([`${T}eqv.spec.ts`], at(SHARD_BUDGET_SECONDS)), sub('eqv.spec.ts'));
  check('size: budget + 1 s → two shards', pr([`${T}eqv.spec.ts`], at(SHARD_BUDGET_SECONDS + 1)), sized('eqv.spec.ts', 2));
  check('size: a huge estimate clamps to FULL_SHARDS', pr([`${T}eqv.spec.ts`], at(1e9)), sized('eqv.spec.ts', FULL_SHARDS));
  check('size: base-path-only stays one shard', pr([`${T}base-path.spec.ts`], at(1e9)), out('base-path-only', 'true', '[1]', '1'));
  check('size: the estimate is not asked for an empty selection', pr(['README.md'], { estimate: () => { throw new Error('must not be called'); } }), NONEV);
  const failing = () => { throw new Error('weights unreadable'); };
  check('size: estimate failure → all', pr([`${T}eqv.spec.ts`], { estimate: failing }), ALLV);
  check('size: estimate without a number → all', pr([`${T}eqv.spec.ts`], at(Number.NaN)), ALLV);
  check('size: negative estimate → all', pr([`${T}eqv.spec.ts`], at(-1)), ALLV);
  check('size: push ignores the estimate', select({ event: 'push', files: [`${T}eqv.spec.ts`], exists, estimate: failing }), ALLV);
  check('all: computation failed (null)', pr(null), ALLV);
  check('all: empty diff', pr([]), ALLV);
  check('all: full=true wins over docs-only', pr(['README.md'], { fullInput: 'true' }), ALLV);
  check('all: full=true (boolean)', pr(['README.md'], { fullInput: true }), ALLV);
  check('docs: full=false does not widen', pr(['README.md'], { fullInput: 'false' }), NONEV);
  check('all: dispatch', select({ event: 'workflow_dispatch', files: [], exists, fullInput: 'false' }), ALLV);
  check('all: unknown event', select({ event: 'schedule', files: ['README.md'], exists }), ALLV);
  check('all: undefined event', select({ files: ['README.md'], exists }), ALLV);
  // Main pushes run the full browser suite.
  for (const f of ['docs/a.md', `${T}hw-time.spec.ts`, 'packages/sdk/kernel/src/a.ts', 'apps/platform-api/src/a.ts', 'tooling/storybook/stories/Button.stories.tsx']) {
    check(`push: ${f} → all`, push([f]), ALLV);
  }
  check('push: baseline unknown (null) → all', push(null), ALLV);
  // Parallelism: push and dispatch run both full matrices; a PR keeps total suite slots within the 4 left by workspace jobs.
  check('parallel: push', matrixParallel({ isPr: false, server: 'true', e2e: 'all' }), { e2e_parallel: FULL_SHARDS, integration_parallel: INTEGRATION_SHARDS });
  check('parallel: PR non-server selection (1 shard)', matrixParallel({ isPr: true, server: 'false', e2e: 'hw-time.spec.ts' }), { e2e_parallel: 1, integration_parallel: INTEGRATION_SHARDS });
  check('parallel: PR server selection (1 shard)', matrixParallel({ isPr: true, server: 'true', e2e: 'hw-time.spec.ts', total: 1 }), { e2e_parallel: 1, integration_parallel: INTEGRATION_SHARDS });
  check('parallel: PR server + no E2E runs every integration shard', matrixParallel({ isPr: true, server: 'true', e2e: 'none' }), { e2e_parallel: 1, integration_parallel: INTEGRATION_SHARDS });
  check('parallel: PR non-server fail-safe all uses 3 E2E shards', matrixParallel({ isPr: true, server: 'false', e2e: 'all' }), { e2e_parallel: PR_ALL_PARALLEL, integration_parallel: INTEGRATION_SHARDS });
  check('parallel: PR server fail-safe all shares 2 + 2', matrixParallel({ isPr: true, server: 'true', e2e: 'all' }), { e2e_parallel: SHARED_PARALLEL, integration_parallel: SHARED_PARALLEL });
  check('parallel: PR unknown SERVER fail-safe shares 2 + 2', matrixParallel({ isPr: true, server: undefined, e2e: 'all' }), { e2e_parallel: SHARED_PARALLEL, integration_parallel: SHARED_PARALLEL });

  // Real git: a temporary repository (removed at the end). `run` reads the environment and the checkout.
  const dir = mkdtempSync(join(tmpdir(), 'select-e2e-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try {
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 't@example.com');
    git('config', 'user.name', 't');
    git('config', 'commit.gpgsign', 'false');
    // `contents` replaces the default one-line file body (the weights file; specs with test calls).
    const commit = (name, files, remove = [], contents = {}) => {
      for (const f of files) { mkdirSync(join(dir, f, '..'), { recursive: true }); writeFileSync(join(dir, f), contents[f] ?? `${name}\n`); }
      for (const f of remove) rmSync(join(dir, f));
      git('add', '-A');
      git('commit', '-q', '-m', name);
      return git('rev-parse', 'HEAD');
    };
    const weights = 'apps/platform-e2e/shard-weights.json';
    const WEIGHTS = JSON.stringify({ default: 3, files: { 'counted.spec.ts': 7.1 } });
    const base = commit('base', ['README.md', 'packages/sdk/kernel/src/a.ts', weights, `${T}hw-time.spec.ts`, `${T}eqv.spec.ts`, `${T}${BASE_PATH_SPEC}`], [], { [weights]: WEIGHTS });
    const docs = commit('docs', ['docs/a.md']);
    const spec = commit('spec', [`${T}hw-time.spec.ts`]);
    const code = commit('code', ['packages/sdk/kernel/src/a.ts']);
    const del = commit('delete', [], [`${T}eqv.spec.ts`]);
    const r = (env, deps) => run(env, dir, deps).result;
    // Captures what a run or a CLI call writes to stderr, one string per call.
    const errs = [];
    const stderr = { write: (text) => { errs.push(text); return true; } };
    const err = () => errs.pop();
    // A CLI call with the given dependencies; returns its stdout and the line stderr got.
    const cli = (env, deps) => {
      const out = [];
      main({ env, cwd: dir, stdout: { write: (text) => { out.push(text); return true; } }, stderr, ...deps });
      return { out: out.join(''), err: errs.pop() };
    };
    check('git pr: docs range → none', r({ EVENT: 'pull_request', BASE: base, HEAD: docs }), NONEV);
    check('git pr: spec range', r({ EVENT: 'pull_request', BASE: docs, HEAD: spec }), sub('hw-time.spec.ts'));
    check('git pr: code range → none', r({ EVENT: 'pull_request', BASE: spec, HEAD: code }), NONEV);
    check('git pr: code + spec range → the spec', r({ EVENT: 'pull_request', BASE: docs, HEAD: code }), sub('hw-time.spec.ts'));
    check('git pr: deleted spec range → none', r({ EVENT: 'pull_request', BASE: code, HEAD: del }), NONEV);
    check('git pr: unknown base → all', r({ EVENT: 'pull_request', BASE: 'deadbeef'.repeat(5), HEAD: code }), ALLV);
    check('git pr: missing BASE → all', r({ EVENT: 'pull_request', HEAD: code }), ALLV);
    check('git push: → all', r({ EVENT: 'push', BASELINE: base, SHA: code }), ALLV);
    const odd = commit('odd', [`${T}a\nb.spec.ts`]);
    check('git pr: newline spec name → all', r({ EVENT: 'pull_request', BASE: del, HEAD: odd }), ALLV);
    // Whatever the file is, a name that Git quotes makes the change undecidable, and no part of it starts a line of the job log.
    let nested = odd;
    for (const name of ['docs/a "b".md', 'docs/a\\b.md', 'docs/a\n::warning::b.md', `${T}x\n::warning::y/c.spec.ts`]) {
      const quotedPr = { EVENT: 'pull_request', BASE: nested, HEAD: commit(`quoted ${JSON.stringify(name)}`, [name]) };
      check(`git pr: ${JSON.stringify(name)} → all`, r(quotedPr), ALLV);
      check(`git pr: ${JSON.stringify(name)} is not printed`, cli(quotedPr).out.includes('changed files'), false);
      nested = quotedPr.HEAD;
    }
    const localized = commit('localized documents', ['docs/사용법.md', 'docs/두 단어.md']);
    check('git pr: localized and spaced document names → none', r({ EVENT: 'pull_request', BASE: nested, HEAD: localized }), NONEV);
    nested = localized;
    // Sizing with the real estimate (#3471).
    // 250 test calls at the default weight of 3 s: 750 s, over the 600 s budget.
    const big = commit('big', [`${T}big.spec.ts`], [], { [`${T}big.spec.ts`]: `${'test(\'a\', async () => {});\n'.repeat(250)}` });
    check('git pr: a spec over the budget → two shards', r({ EVENT: 'pull_request', BASE: nested, HEAD: big }), sized('big.spec.ts', 2));
    const mixed = commit('mixed', [`${T}counted.spec.ts`, `${T}plain.spec.ts`], [], {
      [`${T}counted.spec.ts`]: [
        "test('a', async () => {});", "test.skip('b', async () => {});", "test.only('c', async () => {});",
        "test.describe('group', () => {});", "test.describe.parallel('more', () => {});", "test.step('step', async () => {});", '',
      ].join('\n'),
      [`${T}plain.spec.ts`]: `${"test('p', async () => {});\n".repeat(2)}`,
    });
    check('git pr: counted and plain specs → one shard', r({ EVENT: 'pull_request', BASE: big, HEAD: mixed }), sub('counted.spec.ts plain.spec.ts'));
    check('count: test( calls only, not test.describe( or test.step(', estimateSeconds(['counted.spec.ts'], dir), 3 * 7.1);
    check('count: an unlisted spec uses the default weight', estimateSeconds(['plain.spec.ts'], dir), 2 * 3);
    const noWeights = commit('no weights', [`${T}late.spec.ts`], [weights]);
    check('git pr: estimate failure → all', r({ EVENT: 'pull_request', BASE: big, HEAD: noWeights }), ALLV);
    check('git dispatch: needs no git', run({ EVENT: 'workflow_dispatch', FULL_INPUT: 'true' }, join(dir, 'does-not-exist')).result, ALLV);
    check('git pr: not a repository → all', run({ EVENT: 'pull_request', BASE: base, HEAD: spec }, tmpdir()).result, ALLV);
    // #3471: both scripts check the weights before using them. A bad entry makes the estimate fail, so the PR runs the full suite
    // (eight shards, three at a time), and stderr names the entry. The spec has two test calls, so its weight is used.
    const CALLS = `${"test('t', async () => {});\n".repeat(2)}`;
    for (const [label, json, why, got] of [
      ['default = 1e400', '{"default":1e400,"files":{}}', '"default" must be a number of seconds in (0, 600]', 'Infinity'],
      ['default = "x"', '{"default":"x","files":{}}', '"default" must be a number of seconds in (0, 600]', '"x"'],
      ['default = 0', '{"default":0,"files":{}}', '"default" must be a number of seconds in (0, 600]', '0'],
      ['default = -1', '{"default":-1,"files":{}}', '"default" must be a number of seconds in (0, 600]', '-1'],
      // Finite but past the cap: the sum of such weights overflows to Infinity, which would load one shard with the whole suite.
      ['default = 9e307', '{"default":9e307,"files":{}}', '"default" must be a number of seconds in (0, 600]', '9e+307'],
      ['default = 601', '{"default":601,"files":{}}', '"default" must be a number of seconds in (0, 600]', '601'],
      // An object must not break the message: the entry stays named.
      ['default = {"toString":0}', '{"default":{"toString":0},"files":{}}', '"default" must be a number of seconds in (0, 600]', '{"toString":0}'],
      ['an unused files value of {"toString":0}', '{"default":2,"files":{"unused.spec.ts":{"toString":0}}}', 'files["unused.spec.ts"] must be a number of seconds in (0, 600]', '{"toString":0}'],
      ['a files value of -250', '{"default":3,"files":{"late.spec.ts":-250}}', 'files["late.spec.ts"] must be a number of seconds in (0, 600]', '-250'],
      ['files is an array', '{"default":3,"files":[]}', '"files" must be a plain object', null],
    ]) {
      const bad = commit(`bad weights: ${label}`, [weights, `${T}late.spec.ts`], [], { [weights]: json, [`${T}late.spec.ts`]: CALLS });
      check(`weights: ${label} → all`, r({ EVENT: 'pull_request', BASE: noWeights, HEAD: bad }, { stderr }), ALLV);
      check(`weights: ${label} → the estimate failed and names the entry`, err(), `select-e2e: all because of the time estimate failed (${weights}: ${why}${got === null ? '' : `, got ${got}`})\n`);
    }
    // An estimate that returns no usable number is an estimate failure, not an unsafe spec name.
    for (const [label, value] of [['NaN', Number.NaN], ['Infinity', Number.POSITIVE_INFINITY], ['-1', -1]]) {
      check(`estimate ${label} → all`, r({ EVENT: 'pull_request', BASE: docs, HEAD: spec }, { stderr, estimateWith: () => value }), ALLV);
      check(`estimate ${label} → the reason is the estimate`, err(), `select-e2e: all because of the time estimate failed (${value})\n`);
    }
    // A thrown value that is not an Error still names the estimate as the cause.
    for (const [label, thrown, shown] of [['null', null, 'null'], ['a string', 'estimate timeout', 'estimate timeout'], ['an object', { toString: 0 }, '{"toString":0}']]) {
      check(`estimate throws ${label} → all`, r({ EVENT: 'pull_request', BASE: docs, HEAD: spec }, { stderr, estimateWith: () => { throw thrown; } }), ALLV);
      check(`estimate throws ${label} → the reason is the estimate`, err(), `select-e2e: all because of the time estimate failed (${shown})\n`);
    }
    // A non-Error escaping run() still gives the full matrix and a diagnostic.
    const escapedNull = cli({ EVENT: 'pull_request', BASE: docs, HEAD: spec }, { exists: () => { throw null; } });
    check('exception: null escaping run() → the full matrix', escapedNull.out.trim().split('\n').slice(0, 4).join('\n'), 'e2e=all\ne2e_base_path=true\ne2e_shards=[1,2,3,4,5,6,7,8]\ne2e_total=8');
    check('exception: null escaping run() → stderr', escapedNull.err, 'select-e2e: null\n');
    // An exception that escapes run() keeps its diagnostic: the full matrix, and the stack on stderr.
    const escaped = cli({ EVENT: 'pull_request', BASE: docs, HEAD: spec }, { exists: () => { throw new Error('injected exists failure'); } });
    check('exception: escaping run() → the full matrix', escaped.out.trim().split('\n').slice(0, 4).join('\n'), 'e2e=all\ne2e_base_path=true\ne2e_shards=[1,2,3,4,5,6,7,8]\ne2e_total=8');
    check('exception: escaping run() → the stack on stderr', /^select-e2e: Error: injected exists failure\n\s+at [\s\S]*\n$/.test(escaped.err), true);

    const kernel = 'packages/sdk/kernel';
    writeFileSync(join(dir, 'pnpm-workspace.yaml'), 'packages:\n  - packages/sdk/*\n');
    writeFileSync(join(dir, kernel, 'package.json'), JSON.stringify({ name: '@ap/kernel', exports: { '.': './src/a.ts' } }));
    const entry = 'fixture.ts';
    writeFileSync(join(dir, entry), 'import { missing } from "@ap/kernel/missing";\n');
    let unresolved;
    try { fixtureImportClosure(dir, entry); } catch (error) { unresolved = error.message; }
    check('watch: an unresolved workspace export fails the closure check', unresolved, 'Unsupported or missing workspace export @ap/kernel/missing from fixture.ts');

    const extra = 'apps/platform-web/src/dev/selector-test-extra.ts';
    mkdirSync(join(dir, extra, '..'), { recursive: true });
    writeFileSync(join(dir, extra), 'export const value = 1;\n');
    const specifier = `./${extra}`;
    for (const [label, statement, file, form, prefix = ''] of [
      ['second static import on one line', `import '${specifier}';`, entry, 'static import or re-export', "import 'react'; "],
      ['comment after import', `import /* reason */ '${specifier}';`, entry, 'static import or re-export'],
      ['literal dynamic import with options', `import('${specifier}', { with: { type: 'json' } });`, entry, 'dynamic import'],
      ['unquoted CSS import URL', `@import url(${specifier});`, 'fixture.css', 'CSS import or URL'],
    ]) {
      writeFileSync(join(dir, file), prefix + statement);
      let diagnostic;
      try { fixtureImportClosure(dir, file); } catch (error) { diagnostic = error.message; }
      check(`watch: rejects ${label}`, diagnostic, `Unsupported ${form} in ${file}: ${statement}`);
    }
    writeFileSync(join(dir, entry), [
      "import type { Missing } from './missing-type';",
      "export type { Other } from './missing-export';",
      "const prose = \"Use import('./missing-prose', options) to load a module\";",
      "// import('./missing-line-comment', options);",
      '/*',
      "import './missing-block-comment';",
      "import('./missing-block-comment', options);",
      '*/',
      `import '${specifier}';`,
    ].join('\n'));
    check('watch: follows a plain import and ignores prose, comments and type declarations', [...fixtureImportClosure(dir, entry)], [entry, extra]);
    writeFileSync(join(dir, 'fixture.css'), [
      '/* @import url(./missing.css); */',
      '.example::before { content: "Use url(./missing.png) here"; }',
      `@import url("${specifier}");`,
    ].join('\n'));
    check('watch: follows a quoted CSS import URL and ignores CSS prose and comments', [...fixtureImportClosure(dir, 'fixture.css')], ['fixture.css', extra]);

    const story = 'tooling/storybook/src/states/PlatformDataTableStateSample.tsx';
    const held = `${T}${HELD_TABLE_SPEC}`;
    const storyBase = commit('Storybook selection baseline', [story, held, weights], [], { [weights]: WEIGHTS });
    const storyCommit = commit('Storybook fixture only', [story]);
    const storyPr = { EVENT: 'pull_request', BASE: storyBase, HEAD: storyCommit };
    const readStorySelection = env => cli(env).out.match(/^e2e_storybook=(.*)$/m)?.[1];
    check('storybook: real Storybook-only PR selects one shard and no main/base-path specs',
      cli(storyPr).out.match(/^e2e(?:_base_path|_shards|_total|_storybook)?=.*$/gm)?.sort(),
      ['e2e=none', 'e2e_base_path=false', 'e2e_shards=[1]', 'e2e_storybook=true', 'e2e_total=1']);
    const tableCommit = commit('SDK table body', [`${C}table/TableBody.tsx`]);
    check('storybook: table PR retains held-table spec selection', cli({ EVENT: 'pull_request', BASE: storyCommit, HEAD: tableCommit }).out
      .match(/^e2e(?:_storybook)?=.*$/gm), [`e2e=${HELD_TABLE_SPEC}`, 'e2e_storybook=true']);
    const detailDefinition = `${C}drawer/__fixtures__/detail.design.ts`;
    const detailCommit = commit('Detail state definition only', [detailDefinition]);
    check('storybook: detail definition-only PR selects one shard and no main/base-path specs',
      cli({ EVENT: 'pull_request', BASE: tableCommit, HEAD: detailCommit }).out
        .match(/^e2e(?:_base_path|_shards|_total|_storybook)?=.*$/gm)?.sort(),
      ['e2e=none', 'e2e_base_path=false', 'e2e_shards=[1]', 'e2e_storybook=true', 'e2e_total=1']);
    check('storybook: unrelated PR', readStorySelection({ EVENT: 'pull_request', BASE: spec, HEAD: code }), 'false');
    // #4443: a PR that changes the benchmark launch scripts runs `launch.live.mjs` on the one shard the selection gives it.
    const readPerfSelection = env => cli(env).out.match(/^e2e_perf=(.*)$/m)?.[1];
    const perfCommit = commit('benchmark launcher', ['apps/platform-e2e/scripts/perf/record.mjs']);
    check('perf: launcher-only PR selects one shard and the launch check',
      cli({ EVENT: 'pull_request', BASE: perfCommit + '~', HEAD: perfCommit }).out.match(/^e2e(?:_perf|_shards|_total)?=.*$/gm)?.sort(),
      ['e2e=none', 'e2e_perf=true', 'e2e_shards=[1]', 'e2e_total=1']);
    check('perf: unrelated PR', readPerfSelection({ EVENT: 'pull_request', BASE: spec, HEAD: code }), 'false');
    check('perf: main push', readPerfSelection({ EVENT: 'push' }), 'true');
    check('perf: unknown PR diff', readPerfSelection({ EVENT: 'pull_request' }), 'true');
    for (const [path, wanted] of [
      ['apps/platform-e2e/scripts/perf/record.mjs', true],
      ['apps/platform-e2e/scripts/perf/launch-browser.sh', true],
      ['apps/platform-e2e/scripts/perf/BENCHMARK.md', false],
      ['"apps/platform-e2e/scripts/perf/BENCHMARK.md"', false],
      ['apps/platform-e2e/scripts/other.mjs', false],
      ['.github/scripts/e2e-verdict.sh', true],
      ['.github/scripts/last-green-main-sha.mjs', false],
    ]) check(`perf input: ${path}`, perfInput(path), wanted);
    check('storybook: main push', readStorySelection({ EVENT: 'push' }), 'true');
    check('storybook: manual full', readStorySelection({ EVENT: 'workflow_dispatch', FULL_INPUT: 'true' }), 'true');
    check('storybook: unknown PR diff', readStorySelection({ EVENT: 'pull_request' }), 'true');
    const basePathCommit = commit('base-path spec and Storybook fixture', [`${T}${BASE_PATH_SPEC}`, story]);
    check('storybook: base-path and Storybook use the same shard',
      cli({ EVENT: 'pull_request', BASE: detailCommit, HEAD: basePathCommit }).out
        .match(/^e2e(?:_base_path|_shards|_total|_storybook)?=.*$/gm)?.sort(),
      ['e2e=base-path-only', 'e2e_base_path=true', 'e2e_shards=[1]', 'e2e_storybook=true', 'e2e_total=1']);
    for (const [path, wanted] of [
      ['apps/platform-e2e/tests-storybook/platform-data-table-states.spec.ts', true],
      ['apps/platform-e2e/tests-storybook/form-states.spec.ts', true],
      ['packages/sdk/ui/src/forms/__fixtures__/formStates.design.ts', true],
      ['packages/sdk/ui/src/forms/DatePicker.tsx', true],
      ['packages/sdk/ui/src/forms/__tests__/DatePicker.test.tsx', false],
      ['packages/sdk/ui/src/decision-rules/__tests__/DecisionRules.test.tsx', false],
      ['packages/sdk/ui/src/components/shadcn/__tests__/button.test.tsx', false],
      ['packages/sdk/ui/src/components/shadcn/searchPopup.design.test.ts', false],
      ['packages/sdk/ui/src/components/KeyboardShortcut.stories.tsx', false],
      ['packages/sdk/ui/src/components/shadcn/toggle-group.tsx', true],
      ['packages/sdk/ui/src/components/shadcn/dialog.tsx', false],
      ['packages/sdk/components/src/people/EntityPicker.tsx', true],
      ['packages/sdk/components/src/people/UserDirectory.tsx', false],
      ['apps/platform-e2e/playwright.storybook.config.ts', true],
      ['apps/platform-e2e/package.json', true],
      ['.github/workflows/ci.yml', true],
      ['.github/scripts/select-e2e.mjs', true],
      ['.github/scripts/e2e-verdict.sh', true],
      ['packages/sdk/ui/src/styles/index.css', true],
      ['apps/platform-e2e/playwright.config.ts', false],
      ['.github/scripts/last-green-main-sha.mjs', false],
      ['packages/sdk/components/src/chart/EChartImpl.tsx', false],
      ['packages/sdk/components/src/chart/FrameSummary.tsx', true],
      ['packages/sdk/components/src/state/__tests__/StatCard.test.tsx', false],
      ['packages/sdk/components/src/drawer/DetailDrawer.tsx', true],
      ['packages/sdk/components/src/drawer/DetailRegions.tsx', true],
      [`${C}drawer/__fixtures__/other.design.ts`, false],
      ['packages/sdk/components/src/drawer/__tests__/DetailDrawer.tabs.test.tsx', false],
      ['packages/sdk/components/src/drawer/RowAction.tsx', false],
    ]) check(`storybook input: ${path}`, storybookInput(path), wanted);
    const estimateFailure = commit('main spec with missing weights', [`${T}hw-time.spec.ts`], [weights]);
    check('storybook: unrelated PR with a failed main estimate keeps Storybook off',
      cli({ EVENT: 'pull_request', BASE: basePathCommit, HEAD: estimateFailure }).out.match(/^e2e(?:_storybook)?=.*$/gm),
      ['e2e=all', 'e2e_storybook=false']);
    let producerBase = commit('Storybook producer selection baseline', [weights, `${T}contract-live-tabs.spec.ts`], [], { [weights]: WEIGHTS });
    for (const path of [
      'packages/sdk/ui/src/data/RowSelectionBar.tsx',
      'packages/sdk/ui/src/components/shadcn/checkbox.tsx',
      'packages/sdk/ui/src/components/shadcn/dropdown-menu.tsx',
      'packages/sdk/ui/src/components/shadcn/button.tsx',
      'packages/sdk/ui/src/components/shadcn/tooltip.tsx',
      'packages/sdk/ui/src/components/shadcn/searchPopup.design.ts',
      'packages/sdk/ui/src/components/KeyboardShortcut.tsx',
      'packages/sdk/ui/src/decision-rules/DecisionRules.tsx',
      'packages/sdk/components/src/visibleArea.ts',
      // #4522: narrow-pane geometry that only the Storybook suite measures.
      'packages/sdk/components/src/state/StatCard.tsx',
      'packages/sdk/components/src/archetypes/Panel.tsx',
    ]) {
      const producerCommit = commit(`Storybook producer only: ${path}`, [path]);
      const mainSpecs = path.endsWith('/tooltip.tsx') ? `contract-live-tabs.spec.ts ${HELD_TABLE_SPEC}` : HELD_TABLE_SPEC;
      check(`storybook: PR changes only ${path}`,
        cli({ EVENT: 'pull_request', BASE: producerBase, HEAD: producerCommit }).out
          .match(/^e2e(?:_base_path|_shards|_total|_storybook)?=.*$/gm)?.sort(),
        [`e2e=${mainSpecs}`, 'e2e_base_path=false', 'e2e_shards=[1]', 'e2e_storybook=true', 'e2e_total=1']);
      producerBase = producerCommit;
    }
    // #4443: last, so these commits are in no other case's range.
    const route = commit('shell route', ['packages/sdk/shell/src/voc/VocDrawer.tsx']);
    check('git pr: shell source range → base-path-only', r({ EVENT: 'pull_request', BASE: producerBase, HEAD: route }), out('base-path-only', 'true', '[1]', '1'));
    const hostStart = commit('app host start', ['packages/host/app-host/src/start.tsx']);
    check('git pr: app-host start range → base-path-only', r({ EVENT: 'pull_request', BASE: route, HEAD: hostStart }), out('base-path-only', 'true', '[1]', '1'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  if (bad > 0) { console.error(`select-e2e self-test: ${bad} failing`); process.exit(1); }
  console.log('select-e2e self-test passed');
}

if (process.argv[2] === '--self-test') selfTest();
else if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) main();
