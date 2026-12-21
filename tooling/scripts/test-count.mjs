#!/usr/bin/env node
// Counts test declaration sites (TypeScript AST), optional collected cases
// (Vitest JSON reports) and optional wall seconds per package, writes or checks
// tooling/test-budget.json, and emits a Markdown CI summary table.
//
// Raising a package budget or adding a package entry requires both rewriting
// tooling/test-budget.json (--write-budget) and a line in the PR body naming the new behaviour:
//   Test-Budget-Raise: <package-dir>: <reason>
// Lowering is automatic via:
//   node tooling/scripts/test-count.mjs --write-budget
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import ts from 'typescript';

import { packageDir } from './test-proof-sources.mjs';
import { git, read, requireThat } from './test-proof-tree.mjs';

export const TEST_FILE_PATTERN = /\.(test\.(ts|tsx|mjs)|spec\.ts)$/;
export const DEFAULT_BUDGET_PATH = 'tooling/test-budget.json';

const RUN = new Set(['it', 'test']);
const NON_TEST_TAIL = new Set([
  'beforeEach', 'afterEach', 'beforeAll', 'afterAll',
  'setTimeout', 'slow', 'info', 'fixme', 'configure',
]);
const ALLOWED_TAIL = new Set(['skip', 'only', 'todo', 'fails', 'concurrent', 'sequential', 'skipIf', 'runIf']);
const EXCLUDED_CHAIN = new Set(['describe', 'step', 'use', 'extend']);

function rootName(expr) {
  const chain = [];
  let node = expr;
  for (;;) {
    if (ts.isIdentifier(node)) { chain.unshift(node.text); break; }
    if (ts.isPropertyAccessExpression(node)) { chain.unshift(node.name.text); node = node.expression; continue; }
    if (ts.isCallExpression(node)) { chain.unshift('()'); node = node.expression; continue; }
    if (ts.isTaggedTemplateExpression(node)) { chain.unshift('``'); node = node.tag; continue; }
    return null;
  }
  return chain;
}

function titleOf(arg, sf) {
  if (!arg) return '';
  if (ts.isStringLiteralLike(arg)) return arg.text;
  return arg.getText(sf).slice(0, 200);
}

/** Extracts test declaration sites from a single file using the TypeScript AST. */
export function findDeclarationSites(filePath, source) {
  const kind = filePath.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, kind);
  const lineOf = (pos) => sf.getLineAndCharacterOfPosition(pos).line + 1;
  const sites = [];
  let tableSites = 0;
  let literalRows = 0;

  function visit(node) {
    if (ts.isCallExpression(node)) {
      const chain = rootName(node.expression);
      if (chain && (chain[0] === 'describe' || (RUN.has(chain[0]) && chain[1] === 'describe'))) {
        ts.forEachChild(node, visit);
        return;
      }
      if (chain && RUN.has(chain[0])) {
        const last = chain[chain.length - 1];
        const excluded = chain.some((part) => EXCLUDED_CHAIN.has(part)) || NON_TEST_TAIL.has(last);
        const isEachOuter = chain.includes('each') || chain.includes('for');
        const isInnerEach = isEachOuter && (last === 'each' || last === 'for');
        const fn = node.arguments.find((arg) => ts.isArrowFunction(arg) || ts.isFunctionExpression(arg));
        const validTail = last === '()' || last === '``' || RUN.has(last) || ALLOWED_TAIL.has(last);
        if (!excluded && !isInnerEach && (fn || node.arguments.length >= 1) && validTail) {
          let rows = null;
          if (isEachOuter && ts.isCallExpression(node.expression)) {
            const first = node.expression.arguments[0];
            if (first && ts.isArrayLiteralExpression(first)) rows = first.elements.length;
          }
          if (isEachOuter) {
            tableSites += 1;
            literalRows += rows ?? 0;
          }
          sites.push({
            line: lineOf(node.getStart(sf)),
            end: lineOf(node.getEnd()),
            title: titleOf(node.arguments[0], sf),
            each: isEachOuter,
            rows,
            mod: chain.filter((part) => !RUN.has(part) && part !== '()' && part !== '``'),
          });
          return;
        }
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sf);
  return { sites, lines: source.split('\n').length, tableSites, literalRows };
}

export function listTestFiles(root) {
  return git(root, 'ls-files', '-z')
    .split('\0')
    .filter((file) => TEST_FILE_PATTERN.test(file));
}

function loadReports(root, reportSpecs) {
  const casesByPkg = new Map();
  for (const spec of reportSpecs ?? []) {
    const eq = spec.indexOf('=');
    const explicitPkg = eq > 0 && !existsSync(resolve(spec)) ? spec.slice(0, eq) : null;
    const reportPath = resolve(explicitPkg ? spec.slice(eq + 1) : spec);
    const data = JSON.parse(read(reportPath));
    requireThat(Array.isArray(data.testResults), `Invalid runner JSON report: ${reportPath}`);
    for (const entry of data.testResults) {
      const count = Array.isArray(entry.assertionResults) ? entry.assertionResults.length : 0;
      let pkg = explicitPkg;
      if (!pkg) {
        const rel = isAbsolute(entry.name) ? relative(root, entry.name) : entry.name;
        pkg = packageDir(root, rel);
      }
      casesByPkg.set(pkg, (casesByPkg.get(pkg) ?? 0) + count);
    }
  }
  return casesByPkg;
}

function loadTimings(timingsPath, timingEntries) {
  const wallByPkg = new Map();
  if (timingsPath) {
    const raw = JSON.parse(read(resolve(timingsPath)));
    for (const [pkg, seconds] of Object.entries(raw)) {
      requireThat(typeof seconds === 'number' && Number.isFinite(seconds) && seconds >= 0, `Invalid timing for ${pkg}: ${seconds}`);
      wallByPkg.set(pkg, seconds);
    }
  }
  for (const entry of timingEntries ?? []) {
    const eq = entry.indexOf('=');
    requireThat(eq > 0, `Invalid --timing value (expected <pkg>=<seconds>): ${entry}`);
    const pkg = entry.slice(0, eq);
    const seconds = Number(entry.slice(eq + 1));
    requireThat(Number.isFinite(seconds) && seconds >= 0, `Invalid timing seconds for ${pkg}: ${entry.slice(eq + 1)}`);
    wallByPkg.set(pkg, seconds);
  }
  return wallByPkg;
}

/** Counts declarations (and optional cases/wall seconds) grouped by package dir. */
export function countRepo(root, { files, reports, timingsPath, timingEntries } = {}) {
  const testFiles = files ?? listTestFiles(root);
  const casesByPkg = loadReports(root, reports);
  const wallByPkg = loadTimings(timingsPath, timingEntries);
  const map = new Map();

  for (const file of testFiles) {
    const full = join(root, file);
    if (!existsSync(full)) continue;
    const text = readFileSync(full, 'utf8');
    const info = findDeclarationSites(file, text);
    const pkg = packageDir(root, file);
    const row = map.get(pkg) ?? {
      files: 0,
      declarations: 0,
      tableSites: 0,
      literalRows: 0,
      cases: null,
      wallSeconds: null,
    };
    row.files += 1;
    row.declarations += info.sites.length;
    row.tableSites += info.tableSites;
    row.literalRows += info.literalRows;
    map.set(pkg, row);
  }

  for (const [pkg, cases] of casesByPkg) {
    if (map.has(pkg)) map.get(pkg).cases = cases;
  }
  for (const [pkg, seconds] of wallByPkg) {
    if (map.has(pkg)) map.get(pkg).wallSeconds = seconds;
  }

  const packages = Object.fromEntries([...map.entries()].sort(([a], [b]) => a.localeCompare(b)));
  let totalFiles = 0;
  let totalDeclarations = 0;
  let totalCases = 0;
  let anyCases = false;
  let totalWall = 0;
  let anyWall = false;
  let totalTables = 0;
  let totalRows = 0;
  for (const row of Object.values(packages)) {
    totalFiles += row.files;
    totalDeclarations += row.declarations;
    totalTables += row.tableSites;
    totalRows += row.literalRows;
    if (row.cases !== null) { totalCases += row.cases; anyCases = true; }
    if (row.wallSeconds !== null) { totalWall += row.wallSeconds; anyWall = true; }
  }

  return {
    packages,
    total: {
      files: totalFiles,
      declarations: totalDeclarations,
      tableSites: totalTables,
      literalRows: totalRows,
      cases: anyCases ? totalCases : null,
      wallSeconds: anyWall ? Number(totalWall.toFixed(2)) : null,
    },
  };
}

export function buildBudget(counts) {
  const packages = Object.fromEntries(
    Object.entries(counts.packages).map(([pkg, row]) => [
      pkg,
      { declarations: row.declarations, cases: row.cases ?? null },
    ]),
  );
  return {
    schemaVersion: 1,
    packages,
    total: {
      declarations: counts.total.declarations,
      cases: counts.total.cases ?? null,
    },
  };
}

const stripHtmlComments = (text) => (text ?? '').replace(/<!--[\s\S]*?-->/g, '');

function parseBudgetJson(raw, label) {
  const parsed = JSON.parse(raw);
  requireThat(
    parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      && parsed.packages && typeof parsed.packages === 'object' && !Array.isArray(parsed.packages),
    `Invalid budget JSON in ${label}`,
  );
  return parsed;
}

/** Reads the budget file at a base commit; returns null only when the commit is readable and lacks the file. */
export function readBaseBudget(root, baseSha, budgetPath = resolve(root, DEFAULT_BUDGET_PATH)) {
  requireThat(typeof baseSha === 'string' && baseSha.trim() !== '', 'Cannot read base budget: missing base commit SHA');
  const ref = baseSha.trim();
  requireThat(!ref.startsWith('-'), `Cannot read base budget: invalid base commit ref "${ref}"`);
  try {
    git(root, 'cat-file', '-e', `${ref}^{commit}`);
  } catch (error) {
    throw new Error(`Cannot read base commit "${ref}": ${error.stderr?.toString().trim() || error.message}`);
  }

  const rel = relative(root, budgetPath).split(sep).join('/');
  requireThat(rel !== '' && !rel.startsWith('../') && rel !== '..', `Budget path must be inside repository: ${budgetPath}`);

  let treeEntry;
  try {
    treeEntry = git(root, 'ls-tree', '-z', ref, '--', rel);
  } catch (error) {
    throw new Error(`Cannot inspect base commit "${ref}" for ${rel}: ${error.stderr?.toString().trim() || error.message}`);
  }
  if (!treeEntry.replace(/\0+$/, '')) return null;

  let raw;
  try {
    raw = git(root, 'show', `${ref}:${rel}`);
  } catch (error) {
    throw new Error(`Cannot read ${rel} from base commit "${ref}": ${error.stderr?.toString().trim() || error.message}`);
  }
  try {
    return parseBudgetJson(raw, `${ref}:${rel}`);
  } catch (error) {
    throw new Error(`Cannot parse ${rel} from base commit "${ref}": ${error.message}`);
  }
}

export function parseBudgetRaises(prBody = '') {
  const raises = new Map();
  const pattern = /^\s*(?:[-*]\s*)?Test-Budget-Raise:\s*`?([^\s`:]+)`?\s*[:—-]\s*(.+?)\s*$/gim;
  for (const match of stripHtmlComments(prBody).matchAll(pattern)) {
    raises.set(match[1], match[2]);
  }
  return raises;
}

/**
 * Gate A: current counts may not exceed the head budget file (missing packages always fail).
 * Gate B (when baseBudget is given): any raised package budget or new package entry needs a
 * Test-Budget-Raise line in the PR body.
 */
export function checkBudget(counts, budget, { prBody = '', baseBudget = null } = {}) {
  const budgetPkgs = budget?.packages ?? {};
  const raiseMap = parseBudgetRaises(prBody);
  const violations = [];
  const raises = [];
  const unjustifiedRaises = [];
  const missing = [];
  const lowered = [];

  for (const [pkg, row] of Object.entries(counts.packages)) {
    if (!Object.hasOwn(budgetPkgs, pkg)) {
      missing.push({ pkg, declarations: row.declarations, cases: row.cases });
      continue;
    }
    const target = budgetPkgs[pkg];
    const declDelta = row.declarations - target.declarations;
    const casesChecked = row.cases !== null && target.cases !== null && target.cases !== undefined;
    const casesDelta = casesChecked ? row.cases - target.cases : 0;
    if (declDelta > 0 || casesDelta > 0) {
      violations.push({
        pkg,
        declarations: row.declarations,
        budgetDeclarations: target.declarations,
        cases: row.cases,
        budgetCases: target.cases ?? null,
      });
    } else if (declDelta < 0 || casesDelta < 0) {
      lowered.push({
        pkg,
        declarations: row.declarations,
        budgetDeclarations: target.declarations,
        cases: row.cases,
        budgetCases: target.cases ?? null,
      });
    }
  }

  if (baseBudget) {
    const basePkgs = baseBudget.packages ?? {};
    for (const [pkg, target] of Object.entries(budgetPkgs)) {
      if (!Object.hasOwn(basePkgs, pkg)) {
        const entry = {
          kind: 'new',
          pkg,
          baseDeclarations: null,
          budgetDeclarations: target.declarations,
          baseCases: null,
          budgetCases: target.cases ?? null,
        };
        const reason = raiseMap.get(pkg);
        if (reason) raises.push({ ...entry, reason });
        else unjustifiedRaises.push(entry);
        continue;
      }
      const baseTarget = basePkgs[pkg];
      const declRaised = target.declarations > baseTarget.declarations;
      const casesRaised = typeof baseTarget.cases === 'number'
        && (typeof target.cases !== 'number' || target.cases > baseTarget.cases);
      if (declRaised || casesRaised) {
        const entry = {
          kind: 'raised',
          pkg,
          baseDeclarations: baseTarget.declarations,
          budgetDeclarations: target.declarations,
          baseCases: baseTarget.cases ?? null,
          budgetCases: target.cases ?? null,
        };
        const reason = raiseMap.get(pkg);
        if (reason) raises.push({ ...entry, reason });
        else unjustifiedRaises.push(entry);
      }
    }
  }

  return {
    ok: missing.length === 0 && violations.length === 0 && unjustifiedRaises.length === 0,
    violations,
    raises,
    unjustifiedRaises,
    missing,
    lowered,
  };
}

export function formatSummaryMarkdown(counts, budget = null, check = null, { gating = true } = {}) {
  const lines = [
    '### Test count summary',
    '',
    '| Package | Files | Declarations | Budget | Cases | Wall (s) | Status |',
    '| --- | ---: | ---: | ---: | ---: | ---: | --- |',
  ];
  const violationSet = new Set(check?.violations.map((item) => item.pkg) ?? []);
  const unjustifiedRaiseSet = new Set(check?.unjustifiedRaises?.map((item) => item.pkg) ?? []);
  const raiseMap = new Map(check?.raises.map((item) => [item.pkg, item.reason]) ?? []);
  const missingSet = new Set(check?.missing.map((item) => item.pkg) ?? []);
  const loweredSet = new Set(check?.lowered.map((item) => item.pkg) ?? []);

  for (const [pkg, row] of Object.entries(counts.packages)) {
    const target = budget?.packages?.[pkg]?.declarations;
    let status = 'ok';
    if (missingSet.has(pkg)) status = 'missing';
    else if (violationSet.has(pkg)) status = 'OVER';
    else if (unjustifiedRaiseSet.has(pkg)) status = 'RAISED (no reason)';
    else if (raiseMap.has(pkg)) status = `raised (${raiseMap.get(pkg)})`;
    else if (loweredSet.has(pkg)) status = 'lowered';
    const casesText = row.cases === null ? '-' : String(row.cases);
    const wallText = row.wallSeconds === null ? '-' : row.wallSeconds.toFixed(2);
    lines.push(`| \`${pkg}\` | ${row.files} | ${row.declarations} | ${target ?? '-'} | ${casesText} | ${wallText} | ${status.replace(/\|/g, '\\|')} |`);
  }

  const totalBudget = budget?.total?.declarations ?? '-';
  const totalCases = counts.total.cases === null ? '-' : String(counts.total.cases);
  const totalWall = counts.total.wallSeconds === null ? '-' : counts.total.wallSeconds.toFixed(2);
  const totalStatus = check ? (check.ok ? 'pass' : (gating ? 'FAIL' : 'over (report only)')) : '-';
  lines.push(`| **Total** | **${counts.total.files}** | **${counts.total.declarations}** | **${totalBudget}** | **${totalCases}** | **${totalWall}** | ${totalStatus} |`);
  if (check?.lowered.length) {
    lines.push('', `${check.lowered.length} package(s) are below budget; run \`node tooling/scripts/test-count.mjs --write-budget\` to lower.`);
  }
  return lines.join('\n') + '\n';
}

function main() {
  const { values } = parseArgs({
    options: {
      root: { type: 'string' },
      budget: { type: 'string' },
      'write-budget': { type: 'boolean' },
      'check-budget': { type: 'boolean' },
      report: { type: 'string', multiple: true },
      timings: { type: 'string' },
      timing: { type: 'string', multiple: true },
      'pr-body': { type: 'string' },
      event: { type: 'string' },
      base: { type: 'string' },
      summary: { type: 'string' },
      json: { type: 'boolean' },
    },
  });

  const root = values.root ? resolve(values.root) : git(process.cwd(), 'rev-parse', '--show-toplevel');
  const budgetPath = resolve(root, values.budget ?? DEFAULT_BUDGET_PATH);
  const counts = countRepo(root, {
    reports: values.report,
    timingsPath: values.timings,
    timingEntries: values.timing,
  });

  if (values['write-budget']) {
    const budget = buildBudget(counts);
    mkdirSync(dirname(budgetPath), { recursive: true });
    writeFileSync(budgetPath, JSON.stringify(budget, null, 2) + '\n');
    console.log(`Wrote ${relative(root, budgetPath) || budgetPath} (${Object.keys(budget.packages).length} packages, ${budget.total.declarations} declarations)`);
    return;
  }

  const eventName = values.event ?? process.env.EVENT_NAME ?? process.env.GITHUB_EVENT_NAME ?? '';
  const isPrEvent = eventName === 'pull_request';
  const gating = !eventName || isPrEvent;
  const baseSha = values.base !== undefined ? values.base : (process.env.BASE_SHA || undefined);

  let budget = null;
  let check = null;
  if (values['check-budget']) {
    requireThat(
      existsSync(budgetPath),
      `Budget file not found: ${budgetPath} — rewrite ${DEFAULT_BUDGET_PATH} with \`node tooling/scripts/test-count.mjs --write-budget\``,
    );
    budget = parseBudgetJson(read(budgetPath), budgetPath);
    const prBody = values['pr-body'] ? read(resolve(values['pr-body'])) : (process.env.PR_BODY ?? '');
    const baseBudget = (isPrEvent || baseSha !== undefined) ? readBaseBudget(root, baseSha, budgetPath) : null;
    check = checkBudget(counts, budget, { prBody, baseBudget });
  }

  const markdown = formatSummaryMarkdown(counts, budget, check, { gating });
  const summaryTarget = values.summary ?? (values['check-budget'] ? process.env.GITHUB_STEP_SUMMARY : undefined);
  if (summaryTarget) {
    appendFileSync(summaryTarget, markdown);
  }

  if (values.json) {
    console.log(JSON.stringify(check ? { ...counts, check } : counts, null, 2));
  } else {
    process.stdout.write(markdown);
  }

  if (check && !check.ok && gating) {
    const bothSteps = (pkg) => `rewrite ${DEFAULT_BUDGET_PATH} with \`node tooling/scripts/test-count.mjs --write-budget\` and add "Test-Budget-Raise: ${pkg}: <reason>" to the PR body`;
    for (const item of check.missing) {
      console.error(`MISSING from budget: ${item.pkg} (${item.declarations} declarations) — ${bothSteps(item.pkg)}`);
    }
    for (const item of check.violations) {
      const casesText = item.cases !== null && item.budgetCases !== null && item.cases > item.budgetCases
        ? `, cases ${item.cases} > ${item.budgetCases}`
        : '';
      console.error(`OVER budget: ${item.pkg} (${item.declarations} > ${item.budgetDeclarations}${casesText}) — ${bothSteps(item.pkg)}`);
    }
    for (const item of check.unjustifiedRaises) {
      const detail = item.kind === 'new'
        ? `new package entry, ${item.budgetDeclarations} declarations`
        : `${item.baseDeclarations} -> ${item.budgetDeclarations}${typeof item.baseCases === 'number' && (typeof item.budgetCases !== 'number' || item.budgetCases > item.baseCases) ? `, cases ${item.baseCases} -> ${item.budgetCases}` : ''}`;
      console.error(`RAISED budget without PR body line: ${item.pkg} (${detail}) — ${bothSteps(item.pkg)}`);
    }
    process.exitCode = 1;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main();
