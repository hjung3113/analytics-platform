#!/usr/bin/env node
// check-doc-code-paths.mjs — dependency-free check that repo paths written in inline code in living Markdown still exist (#2284).
// Root script: part of `pnpm docs:links`. CI runs it with the link checker, before install.
//
// Why: a code PR that moves or deletes a file leaves every document that names it in backticks quietly stale. The link checker only sees
// Markdown links. This check reads every living document on every PR, not only the changed ones, because the stale document is usually one
// the moving PR never touched.
//
// Usage:  node check-doc-code-paths.mjs [--self-test] [--json]
//
// Scope: git-tracked *.md (symlinks skipped) except the frozen or dated records below (ADRs, any `history/`, reviews, research, planning,
//   the intro site, fixtures), local scratch and vendored skill or reference folders (those with a SOURCE.md record).
// A path is an inline code span outside fenced blocks that starts with a repo root (apps/ packages/ menus/ platform/ tooling/ ops/ docs/
//   .agents/ .github/). A `:line`, `:line:col` or `#anchor` suffix is dropped. Spans with whitespace, glob or placeholder characters
//   (* ? { } < > $ [ ]) or an ellipsis (... or …) are not paths and are skipped.
// A path passes when git tracks it (a file, or a directory with tracked files) or when .gitignore ignores it (a generated output such as a
//   report folder; only the repo's .gitignore files count, not a user's global excludes). There is no exception list: a line that names a path that must not exist is written without backticks.
//
// Guide rules (#3744): the `## Invariants` section of every folder `AGENTS.md` holds at most 25 non-empty lines. A bullet that starts
//   with a bold ID-shaped token must read `- **<ID>** · `<repo path>` · <what must hold> · check: `<test path or command>``; other
//   bullets are free text until they are rewritten as rules. An ID (`KRN-03`) is unique across the repo; the rule path and a check that is a
//   path (no whitespace) must exist like any other path. Reviewers and implementers cite these IDs, so a renamed or deleted guard test fails
//   here instead of leaving a rule nobody can check.
//
// Exit status: 0 = clean, 1 = at least one missing path or broken review rule, 2 = usage / git error.

import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isVendored, LOCAL_SCRATCH, scanLines } from './lib/markdown.mjs';

export const ROOTS = ['apps/', 'packages/', 'menus/', 'platform/', 'tooling/', 'ops/', 'docs/', '.agents/', '.github/'];
const EXCLUDED_PREFIXES = [
  'docs/adr/', // decisions are dated records; they cite the code of their day
  '.planning/', // planning snapshots
  'site/', // the intro site is its own product
  LOCAL_SCRATCH,
]; // plus vendored skill and reference folders (lib/markdown.mjs isVendored)
const EXCLUDED_SEGMENTS = ['history', 'reviews', 'research'];
// An ellipsis abbreviates a family of paths (`docs/adr/0095...`), so it is not one path either.
const NOT_A_PATH = /[\s*?{}<>$[\]…]|\.\.\./;

export function excluded(file, vendored = () => false) {
  if (EXCLUDED_PREFIXES.some((prefix) => file.startsWith(prefix)) || vendored(file)) return true;
  const segments = file.split('/').slice(0, -1);
  if (segments.some((segment) => EXCLUDED_SEGMENTS.includes(segment))) return true;
  return /(^|\/)(__)?fixtures?(__)?\//.test(file);
}

/** Inline code spans of one Markdown text outside fenced blocks, with their line numbers. */
export function codeSpans(text) {
  const spans = [];
  for (const { line, text: content, inFence } of scanLines(text)) {
    if (inFence) continue;
    for (const match of content.matchAll(/(`+)([^`]+?)\1(?!`)/g)) spans.push({ line, code: match[2].trim() });
  }
  return spans;
}

/** The repo path a code span names, or null when it is not a checkable path. */
export function pathOf(code) {
  if (!ROOTS.some((root) => code.startsWith(root)) || NOT_A_PATH.test(code)) return null;
  const bare = code.replace(/#.*$/, '').replace(/:\d+(?:[-:]\d+)*$/, '').replace(/[.,;:)]+$/, '');
  return bare.replace(/\/+$/, '') || null;
}

/** Missing paths in the given documents. `exists(path)` decides; the caller owns git. */
export function findMissing(documents, exists) {
  const missing = [];
  for (const { file, text } of documents) {
    for (const span of codeSpans(text)) {
      const target = pathOf(span.code);
      if (target !== null && !exists(target)) missing.push({ file, line: span.line, path: target });
    }
  }
  return missing;
}

export const REVIEW_SECTION_MAX_LINES = 25;
export const RULE_ID = /[A-Z][A-Z0-9]*-\d{2,}/;
// A rule-shaped start: a bold token with a dash and a digit, closed by `**` or followed by the rule separator ` ·` (a half-written
// rule still fails). Bold prose such as `**phase-2 rollout**` is free text.
const RULE_CANDIDATE = /^- \*\*[^*\s]*-\d[^*\s]*(?:\*\*| ·)/;
const RULE = new RegExp(`^- \\*\\*(${RULE_ID.source})\\*\\* · \`([^\`]+)\` · (.+?) · check: \`([^\`]+)\`\\s*$`);

/** Broken `## Invariants` rules in folder guides (`AGENTS.md`): format, duplicate IDs, missing paths, section length. */
export function findRuleProblems(documents, exists) {
  const problems = [];
  const seen = new Map(); // ID -> "file:line"
  for (const { file, text } of documents) {
    if (path.posix.basename(file) !== 'AGENTS.md') continue;
    let inSection = false;
    let sectionLine = 0;
    let count = 0;
    const close = () => {
      if (inSection && count > REVIEW_SECTION_MAX_LINES) {
        problems.push({ file, line: sectionLine, problem: `## Invariants has ${count} lines; the cap is ${REVIEW_SECTION_MAX_LINES}` });
      }
    };
    for (const { line, text: content, inFence } of scanLines(text)) {
      if (!inFence && /^#{1,2} /.test(content)) {
        close();
        inSection = /^## Invariants\s*$/.test(content);
        sectionLine = line;
        count = 0;
        continue;
      }
      if (!inSection) continue;
      if (content.trim()) count += 1;
      if (inFence || !RULE_CANDIDATE.test(content)) continue;
      const match = RULE.exec(content);
      if (!match) {
        const format = '- **<ID>** · `<path>` · <what must hold> · check: `<test or command>`';
        problems.push({ file, line, problem: `broken rule line: ${format} (ID must match ${RULE_ID.source})` });
        continue;
      }
      const [, id, target, , check] = match;
      if (seen.has(id)) problems.push({ file, line, problem: `rule ID ${id} is also used at ${seen.get(id)}` });
      else seen.set(id, `${file}:${line}`);
      if (!exists(target.replace(/:\d+(?:[-:]\d+)*$/, ''))) problems.push({ file, line, problem: `${id}: rule path \`${target}\` does not exist` });
      if (!/\s/.test(check) && !exists(check.replace(/:\d+(?:[-:]\d+)*$/, ''))) {
        problems.push({ file, line, problem: `${id}: check \`${check}\` does not exist` });
      }
    }
    close();
  }
  return problems;
}

/** Well-formed rules of folder guides as { file, line, id, target, check }; the target drops a `:line` suffix. Broken lines are
 * findRuleProblems' to report. */
export function guideRules(documents) {
  const rules = [];
  for (const { file, text } of documents) {
    if (path.posix.basename(file) !== 'AGENTS.md') continue;
    let inSection = false;
    for (const { line, text: content, inFence } of scanLines(text)) {
      if (!inFence && /^#{1,2} /.test(content)) {
        inSection = /^## Invariants\s*$/.test(content);
        continue;
      }
      const match = inSection && !inFence ? RULE.exec(content) : null;
      if (match) rules.push({ file, line, id: match[1], target: match[2].replace(/:\d+(?:[-:]\d+)*$/, ''), check: match[4] });
    }
  }
  return rules;
}

export function git(root, args, input) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, input });
}

export function repoExists(root) {
  const tracked = new Set();
  const directories = new Set();
  for (const file of git(root, ['ls-files', '-z']).split('\0').filter(Boolean)) {
    tracked.add(file);
    for (let dir = path.posix.dirname(file); dir !== '.'; dir = path.posix.dirname(dir)) directories.add(dir);
  }
  const ignored = new Map();
  const isIgnored = (target) => {
    if (!ignored.has(target)) {
      let result = false;
      // A directory pattern such as `dist/` matches only a path that ends in `/` when the folder is absent, so ask both ways.
      for (const candidate of [target, `${target}/`]) {
        // Only the repo's .gitignore files count: a user's global excludesFile would pass locally what CI fails.
        try { git(root, ['-c', 'core.excludesFile=/dev/null', 'check-ignore', '-q', '--no-index', candidate]); result = true; break; } catch { result = false; }
      }
      ignored.set(target, result);
    }
    return ignored.get(target);
  };
  return (target) => tracked.has(target) || directories.has(target) || isIgnored(target);
}

function selfTest() {
  const assert = (condition, message) => { if (!condition) { console.error(`self-test failed: ${message}`); process.exit(1); } };
  const text = [
    'See `packages/sdk/a.ts` and `packages/sdk/gone.ts:12`, `docs/x.md#part`, `apps/web/`.',
    'Not paths: `packages/*/src`, `apps/<app>/x`, `pnpm --filter apps/web`, `README.md`.',
    '````md',
    '```ts',
    '`packages/in-fence.ts`',
    '````',
    'Generated: `apps/e2e/contract-report/index.html`.',
  ].join('\n');
  const present = new Set(['packages/sdk/a.ts', 'docs/x.md', 'apps/web', 'apps/e2e/contract-report/index.html']);
  const missing = findMissing([{ file: 'docs/guide.md', text }], (target) => present.has(target));
  assert(missing.length === 1, `one missing path, got ${JSON.stringify(missing)}`);
  assert(missing[0].path === 'packages/sdk/gone.ts' && missing[0].line === 1, 'line suffix dropped and the line reported');
  assert(excluded('docs/adr/0001-x.md') && excluded('docs/design/history/old.md') && excluded('docs/reviews/r.md'), 'dated records excluded');
  assert(excluded('packages/x/__fixtures__/a.md') && !excluded('docs/contract/kernel.md'), 'fixtures excluded, living docs kept');
  const record = (folder) => folder === '.agents/skills/vendored';
  assert(excluded('.agents/skills/vendored/SKILL.md', (f) => isVendored(f, '', record)) && !excluded('.agents/skills/ours/SKILL.md', (f) => isVendored(f, '', record)), 'only skill folders with a SOURCE.md record are vendored');
  // The git-backed half on this checkout: tracked files and folders, an absent ignored output folder (a `dir/` pattern), a missing file.
  const root = git(process.cwd(), ['rev-parse', '--show-toplevel']).trim();
  const exists = repoExists(root);
  assert(exists('docs') && exists('.github/scripts/check-doc-code-paths.mjs'), 'tracked folder and file pass');
  assert(exists('apps/platform-e2e/contract-report'), 'an ignored generated folder passes even when absent');
  assert(!exists('packages/sdk/ui/src/__missing__.ts'), 'a missing path fails');
  assert(pathOf('`x`') === null && pathOf('.github/scripts/x.mjs') === '.github/scripts/x.mjs', 'root prefixes only');
  // Guide rules: format, duplicate IDs across guides, missing rule path or check path, a command check, free text, the section cap.
  const guide = [
    '# Guide', '', '## Invariants', '',
    '- **KRN-01** · `packages/sdk/a.ts` · keys clear on Context change · check: `packages/sdk/a.test.ts`',
    '- **KRN-02** · `packages/sdk/a.ts` · no gone test · check: `packages/sdk/gone.test.ts`',
    '- **KRN-03** · `packages/sdk/moved.ts` · path gone · check: `pnpm --filter @ap/kernel test a`',
    '- **KRN-04** · free text without the format',
    '- Free-text invariant, not yet a rule: ignored.',
    '', '## Other', '', '- **KRN-05** · not a rule section, ignored',
  ].join('\n');
  const other = ['## Invariants', '', '- **KRN-01** · `packages/sdk/a.ts` · duplicate · check: `pnpm test`'].join('\n');
  const rulesPresent = new Set(['packages/sdk/a.ts', 'packages/sdk/a.test.ts']);
  const problems = findRuleProblems([
    { file: 'packages/sdk/AGENTS.md', text: guide },
    { file: 'menus/x/AGENTS.md', text: other },
    { file: 'docs/README.md', text: other },
  ], (target) => rulesPresent.has(target));
  const said = problems.map((item) => `${item.file}:${item.line} ${item.problem}`);
  assert(problems.length === 4, `four rule problems, got ${JSON.stringify(said)}`);
  assert(said.some((item) => item.startsWith('packages/sdk/AGENTS.md:6 KRN-02: check')), 'a missing check path fails');
  assert(said.some((item) => item.startsWith('packages/sdk/AGENTS.md:7 KRN-03: rule path')), 'a missing rule path fails, a command check passes');
  assert(said.some((item) => item.startsWith('packages/sdk/AGENTS.md:8 broken rule line')), 'a malformed rule fails, free text passes');
  assert(said.some((item) => item.startsWith('menus/x/AGENTS.md:3 rule ID KRN-01 is also used at packages/sdk/AGENTS.md:5')), 'duplicate IDs across guides fail');
  const malformedIds = ['MENU-SPEC-01', 'msp-01', 'MSP-1'];
  const ruleIdGuide = {
    file: 'menus/spec/AGENTS.md',
    text: [
      '## Invariants',
      ...[...malformedIds, 'MSP2-01'].map((id) =>
        `- **${id}** · \`packages/sdk/a.ts\` · an invariant · check: \`pnpm test\``),
      '- **Schema contract** uses the shared SDK.',
    ].join('\n'),
  };
  const ruleIdProblems = findRuleProblems([ruleIdGuide], (target) => rulesPresent.has(target));
  const missedIds = malformedIds.filter((id, index) =>
    !ruleIdProblems.some(({ file, line }) => file === ruleIdGuide.file && line === index + 2));
  assert(missedIds.length === 0, `malformed rule IDs were skipped: ${missedIds.join(', ')}`);
  assert(ruleIdProblems.every(({ problem }) => problem.includes('[A-Z][A-Z0-9]*-\\d{2,}')), 'malformed rule IDs report the allowed grammar');
  assert(ruleIdProblems.length === malformedIds.length, 'a valid rule and a bold free-text bullet pass');
  const unclosed = findRuleProblems([{ file: 'menus/spec/AGENTS.md', text: ['## Invariants', '- **MSP3-01 · `packages/sdk/a.ts` · an invariant · check: `pnpm test`'].join('\n') }], (target) => rulesPresent.has(target));
  assert(unclosed.length === 1 && unclosed[0].line === 2 && unclosed[0].problem.startsWith('broken rule line'), 'a rule ID without its closing ** fails');
  const prose = findRuleProblems([{ file: 'menus/spec/AGENTS.md', text: ['## Invariants', '- **phase-2 rollout** keeps the shared SDK.', '- **Phase-2 rollout** keeps the shared SDK.'].join('\n') }], () => true);
  assert(prose.length === 0, 'bold prose with a dash and a digit is free text');
  const collectedIds = guideRules([ruleIdGuide]).map(({ id }) => id);
  assert(collectedIds.length === 1 && collectedIds[0] === 'MSP2-01', 'rule collection includes only the valid rule');
  const long = ['## Invariants', ...Array.from({ length: REVIEW_SECTION_MAX_LINES + 1 }, (_, i) => `line ${i}`)].join('\n');
  const capped = findRuleProblems([{ file: 'a/AGENTS.md', text: long }], () => true);
  assert(capped.length === 1 && capped[0].problem.includes('cap is 25'), 'a section over the cap fails');
  const atCap = ['## Invariants', ...Array.from({ length: REVIEW_SECTION_MAX_LINES }, (_, i) => `line ${i}`)].join('\n');
  assert(findRuleProblems([{ file: 'a/AGENTS.md', text: atCap }], () => true).length === 0, 'a section at the cap passes');
  const parsed = guideRules([{ file: 'pkg/AGENTS.md', text: guide }, { file: 'pkg/README.md', text: guide }]);
  assert(parsed.length > 0 && parsed.every((rule) => rule.file === 'pkg/AGENTS.md' && /^[A-Z]+-\d{2,}$/.test(rule.id)), 'guideRules reads folder guides only');
  const lined = guideRules([{ file: 'a/AGENTS.md', text: ['## Invariants', '- **KRN-09** · `packages/sdk/a.ts:12-30` · x · check: `pnpm test`'].join('\n') }]);
  assert(lined.length === 1 && lined[0].target === 'packages/sdk/a.ts', 'guideRules drops a line suffix from the rule path');
  console.log('check-doc-code-paths self-test passed');
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--self-test')) { selfTest(); return; }
  const json = args.includes('--json');
  const unknown = args.filter((arg) => arg !== '--json');
  if (unknown.length) { console.error(`unknown argument: ${unknown[0]}`); process.exit(2); }
  let root;
  try { root = git(process.cwd(), ['rev-parse', '--show-toplevel']).trim(); } catch { console.error('not inside a git repository'); process.exit(2); }
  const files = git(root, ['ls-files', '-z', '--', '*.md']).split('\0').filter(Boolean)
    .filter((file) => !excluded(file, (f) => isVendored(f, root)))
    .filter((file) => { try { return !lstatSync(path.join(root, file)).isSymbolicLink(); } catch { return false; } });
  const documents = files.map((file) => ({ file, text: readFileSync(path.join(root, file), 'utf8') }));
  const exists = repoExists(root);
  const missing = findMissing(documents, exists);
  const rules = findRuleProblems(documents, exists);
  if (json) console.log(JSON.stringify({ documents: files.length, missing, rules }, null, 2));
  else {
    for (const item of missing) console.error(`${item.file}:${item.line}: \`${item.path}\` does not exist`);
    if (missing.length) console.error(`\n${missing.length} missing code path(s) in ${new Set(missing.map((item) => item.file)).size} document(s). Fix the path, move a finished record to its area's history/, or write a deliberate non-path without backticks.`);
    for (const item of rules) console.error(`${item.file}:${item.line}: ${item.problem}`);
    if (rules.length) console.error(`\n${rules.length} broken review rule(s). Fix the rule so a reviewer can check it, or delete it.`);
    if (!missing.length && !rules.length) console.log(`check-doc-code-paths passed: ${files.length} document(s)`);
  }
  process.exit(missing.length || rules.length ? 1 : 0);
}

// Imported by tooling/scripts/hotspots.mjs for guideRules: run only as a script.
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main();
