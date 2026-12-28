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
//   the intro site, fixtures), local scratch and vendored skill folders (those with a SOURCE.md record).
// A path is an inline code span outside fenced blocks that starts with a repo root (apps/ packages/ menus/ platform/ tooling/ ops/ docs/
//   .agents/ .github/). A `:line`, `:line:col` or `#anchor` suffix is dropped. Spans with whitespace, glob or placeholder characters
//   (* ? { } < > $ [ ]) or an ellipsis (... or …) are not paths and are skipped.
// A path passes when git tracks it (a file, or a directory with tracked files) or when .gitignore ignores it (a generated output such as a
//   report folder; only the repo's .gitignore files count, not a user's global excludes). There is no exception list: a line that names a path that must not exist is written without backticks.
//
// Guide rules (#3744): every tracked folder `AGENTS.md` has a 4096-byte `## Invariants` cap and an 8192-byte file cap (UTF-8).
//   The temporary allowlist freezes measured ceilings by dimension. First entries require excess on origin/main. Once the list
//   is on main, changes can only lower or remove ceilings. A bullet that starts
//   with a bold ID-shaped token must read `- **<ID>** · `<repo path>` · <what must hold> · check: `<test path or command>``; other
//   bullets are free text until they are rewritten as rules. An ID (`KRN-03`) is unique across the repo; the rule path and a check that is a
//   path (no whitespace) must exist like any other path. Reviewers and implementers cite these IDs, so a renamed or deleted guard test fails
//   here instead of leaving a rule nobody can check.
//
// Claude-only documents: a tracked Markdown file under `.claude/` fails. Only Claude loads it, so the rule misses every other agent.
//
// Guide links: every tracked `AGENTS.md` has a tracked same-directory `CLAUDE.md` entry with mode 120000 whose link text is exactly `AGENTS.md`.
//   Claude reads the guide only through that link, and both this check and the link checker skip symlink content, so a missing, plain-file or
//   misdirected link would pass silently. The Git index is read once (`ls-files -s -z`) as raw bytes: only stage-zero records count, and
//   paths are compared by their bytes, so an unmerged record is neither a guide nor a sibling, and two names that decode to the same
//   U+FFFD string stay distinct (a byte that is not UTF-8 prints as `<hex>`). Link blobs are read once per object ID.
//
// Rules to check again: when a change touches a file that a rule names and leaves the rule as it was, the rule is printed (in CI as one
//   notice). It never fails: most rules still hold.
//
// Exit status: 0 = clean, 1 = at least one missing path, broken review rule, guide link or Claude-only document, 2 = usage / git error.

import { execFileSync, spawnSync } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isVendored, LOCAL_SCRATCH, scanLines } from './lib/markdown.mjs';

export const ROOTS = ['apps/', 'packages/', 'menus/', 'platform/', 'tooling/', 'ops/', 'docs/', '.agents/', '.github/'];
const EXCLUDED_PREFIXES = [
  'docs/adr/', // decisions are dated records; they cite the code of their day
  '.planning/', // planning snapshots
  'site/', // the intro site is its own product
  LOCAL_SCRATCH,
]; // plus vendored skill folders (lib/markdown.mjs isVendored)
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

/** Tracked Markdown that only Claude loads. Rules belong where every agent reads them (.agents/README.md). */
export const claudeOnlyDocs = (files) => files.filter((file) => file.startsWith('.claude/'));

const INVARIANTS_MAX_BYTES = 4096;
const GUIDE_MAX_BYTES = 8192;
const COMMON_RULES_FILE = '.agents/rules/common.md';
const COMMON_MAX_RULES = 10;
const FOLDER_MAX_RULES = 15;
const ALLOWLIST_FILE = '.github/scripts/guide-size-allowlist.json';
const GUIDE_BUDGETS = { fileBytes: GUIDE_MAX_BYTES, invariantsBytes: INVARIANTS_MAX_BYTES };
export const RULE_ID = /[A-Z][A-Z0-9]*-\d{2,}/;
// A rule-shaped start: a list item (any marker, any indentation) starting with a bold token (closed by `**`, or unclosed before ` · `).
// In common.md, rules.md and `## Invariants` of a folder AGENTS.md: bold token with a dash+digit, or ` · ` / ` · check: `.
// In other sections of a folder AGENTS.md: ` · ` after a dash-containing bold token, or ` · check: `.
const BOLD_CLOSED = /^\s*(?:[-*+]|\d+[.)])\s+\*\*([^*\n]+)\*\*(.*)$/;
const BOLD_UNCLOSED = /^\s*(?:[-*+]|\d+[.)])\s+\*\*([^*\s\n]+)( · .*)$/;
const RULE_HEAD = new RegExp(`^- \\*\\*(${RULE_ID.source})\\*\\* · (.+?)\\s*$`);

const isGuide = (file) => path.posix.basename(file) === 'AGENTS.md';
const isFolderRules = (file) => path.posix.basename(file) === 'rules.md';
const isCommonRules = (file) => file === COMMON_RULES_FILE;

function isMeantAsRule(content, inRuleSection) {
  const match = BOLD_CLOSED.exec(content) ?? BOLD_UNCLOSED.exec(content);
  if (!match) return false;
  const [, token, after] = match;
  const hasStructuredField = after.startsWith(' · ');
  const hasCheckField = content.includes(' · check: ');
  const singleToken = !/\s/.test(token);
  if (inRuleSection) {
    return (singleToken && /-\d/.test(token)) || hasStructuredField || hasCheckField;
  }
  return (singleToken && token.includes('-') && hasStructuredField) || hasCheckField;
}

function ruleCandidates(file, text, invariantBody = null) {
  if (file === 'AGENTS.md') return [];
  const guide = isGuide(file);
  if (!guide && !isCommonRules(file) && !isFolderRules(file)) return [];
  if (!guide) {
    return scanLines(text).filter((current) => !current.inFence && isMeantAsRule(current.text, true));
  }
  const invariantLines = new Set((invariantBody ?? invariants(text).body).map((current) => current.line));
  return scanLines(text).filter((current) => !current.inFence && isMeantAsRule(current.text, invariantLines.has(current.line)));
}

export function matchesGlob(pattern, file) {
  let out = '';
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] === '*') {
      if (pattern[i + 1] === '*') {
        if (pattern[i + 2] === '/') { out += '(?:.*/)?'; i += 2; }
        else { out += '.*'; i += 1; }
      } else {
        out += '[^/]*';
      }
    } else {
      out += pattern[i].replace(/[.+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${out}$`).test(file);
}

function parseRuleLine(content, { isCommon }) {
  const head = RULE_HEAD.exec(content);
  if (!head) return null;
  const [, id, afterId] = head;
  let rest = afterId;
  const tags = { always: false, candidate: false, general: [] };
  while (true) {
    if (rest.startsWith('always · ')) { tags.always = true; rest = rest.slice('always · '.length); continue; }
    if (rest.startsWith('candidate · ')) { tags.candidate = true; rest = rest.slice('candidate · '.length); continue; }
    const generalMatch = /^general:\s*([^·]+?)\s* · /.exec(rest);
    if (generalMatch) { tags.general.push(generalMatch[1].trim()); rest = rest.slice(generalMatch[0].length); continue; }
    break;
  }
  if (isCommon) {
    const text = rest.trim();
    if (!text || /(?:^| · )check:\s*/.test(text) || /^`[^`]+`(?:,\s*`[^`]+`)*(?:\s*·|$)/.test(text)) return null;
    return { id, tags, targets: [], text, checks: [] };
  }
  const pathMatch = /^(`[^`]+`(?:,\s*`[^`]+`)*) · (.+)$/.exec(rest);
  if (!pathMatch) return null;
  const targets = [...pathMatch[1].matchAll(/`([^`]+)`/g)].map((m) => m[1].trim());
  if (!targets.length || targets.some((t) => !t)) return null;
  const checkMatch = /^(.+?) · check: (`[^`]+`(?:,\s*`[^`]+`)*)\s*$/.exec(pathMatch[2]);
  if (!checkMatch) return null;
  const text = checkMatch[1].trim();
  const checks = [...checkMatch[2].matchAll(/`([^`]+)`/g)].map((m) => m[1].trim());
  if (!text || !checks.length || checks.some((c) => !c)) return null;
  return { id, tags, targets, text, checks };
}

function invariants(text) {
  const rawLines = text.split(/(?<=\n)/);
  const body = [];
  const invalidHeadings = [];
  let active = false;
  let sectionLine = 0;
  let bytes = 0;
  for (const current of scanLines(text)) {
    if (!current.inFence) {
      const standard = /^## Invariants\s*$/.test(current.text);
      if (!standard && current.text.replace(/^\s*#+/, '').replace(/#+\s*$/, '').trim() === 'Invariants') {
        invalidHeadings.push(current.line);
      }
      if (/^#{1,2} /.test(current.text)) {
        active = standard;
        if (active && sectionLine === 0) sectionLine = current.line;
        continue;
      }
    }
    if (!active) continue;
    bytes += Buffer.byteLength(rawLines[current.line - 1] ?? '');
    if (!current.inFence) body.push(current);
  }
  return { body, bytes, sectionLine, invalidHeadings };
}

function allowlistProblems(sizes, baseSizes, guides, readBaseGuide) {
  const problems = [];
  const add = (problem) => problems.push({ file: ALLOWLIST_FILE, line: 1, problem });
  if (!sizes || typeof sizes !== 'object' || Array.isArray(sizes)) {
    add('expected a map of folder guides to byte ceilings');
    return problems;
  }
  const guideTexts = new Map(guides.filter(({ file }) => file !== 'AGENTS.md').map(({ file, text }) => [file, text]));
  for (const [file, ceilings] of Object.entries(sizes)) {
    const current = guideTexts.get(file);
    if (current === undefined || !ceilings || typeof ceilings !== 'object' || !Object.keys(ceilings).length) {
      add(`${file}: expected a tracked folder guide and at least one byte ceiling`);
      continue;
    }
    const base = baseSizes === null ? readBaseGuide(file) : null;
    for (const [dimension, ceiling] of Object.entries(ceilings)) {
      const cap = Object.hasOwn(GUIDE_BUDGETS, dimension) ? GUIDE_BUDGETS[dimension] : undefined;
      if (cap === undefined || !Number.isSafeInteger(ceiling) || ceiling <= cap) {
        add(`${file}: ${dimension} must be an integer ceiling above its standard cap`);
        continue;
      }
      if (baseSizes === null) {
        const measure = dimension === 'fileBytes' ? Buffer.byteLength : (text) => invariants(text).bytes;
        if (base === null || measure(base) <= cap || ceiling !== measure(current)) {
          add(`${file}: ${dimension} needs excess on origin/main and a ceiling equal to its measured bytes`);
        }
      } else {
        const previous = baseSizes[file]?.[dimension];
        if (!Number.isSafeInteger(previous) || ceiling > previous) {
          add(`${file}: ${dimension} cannot be added or raised above its origin/main ceiling`);
        }
      }
    }
  }
  return problems;
}

/** Broken rules in folder guides (`AGENTS.md`), folder `rules.md` and `.agents/rules/common.md`: format, duplicate IDs, missing paths/checks, `general:` IDs and caps. */
export function findRuleProblems(documents, exists, legacySizes = {}) {
  const problems = [];
  const seen = new Map(); // ID -> "file:line"
  const commonIds = new Set();
  const parsedRules = [];
  const folderFormat = '- **<ID>** · `<path>` · <what must hold> · check: `<test or command>`';
  const commonFormat = '- **<ID>** · <what must hold>';
  for (const { file, text } of documents) {
    const guide = isGuide(file);
    const common = isCommonRules(file);
    const folder = isFolderRules(file);
    if (!guide && !common && !folder) continue;
    let invariantBody = null;
    let invariantsBytes = 0;
    let sectionLine = 0;
    if (guide) {
      const section = invariants(text);
      invariantBody = section.body;
      invariantsBytes = section.bytes;
      sectionLine = section.sectionLine;
      for (const line of section.invalidHeadings) {
        problems.push({ file, line, problem: 'write the heading as `## Invariants` at column 0' });
      }
    }
    let count = 0;
    for (const { line, text: content } of ruleCandidates(file, text, invariantBody)) {
      const parsed = parseRuleLine(content, { isCommon: common });
      if (!parsed) {
        const format = common ? commonFormat : folderFormat;
        problems.push({ file, line, problem: `broken rule line: ${format} (ID must match ${RULE_ID.source})` });
        continue;
      }
      count++;
      if (common) commonIds.add(parsed.id);
      if (seen.has(parsed.id)) problems.push({ file, line, problem: `rule ID ${parsed.id} is also used at ${seen.get(parsed.id)}` });
      else seen.set(parsed.id, `${file}:${line}`);
      parsedRules.push({ file, line, parsed });
    }
    if (common && count > COMMON_MAX_RULES) {
      problems.push({ file, line: 1, problem: `common.md has ${count} rules; its ceiling is ${COMMON_MAX_RULES}` });
    }
    if (folder && count > FOLDER_MAX_RULES) {
      problems.push({ file, line: 1, problem: `rules.md has ${count} rules; its ceiling is ${FOLDER_MAX_RULES}` });
    }
    if (!guide || file === 'AGENTS.md') continue;
    const { fileBytes: fileLimit = GUIDE_MAX_BYTES, invariantsBytes: sectionLimit = INVARIANTS_MAX_BYTES } = legacySizes[file] ?? {};
    const fileBytes = Buffer.byteLength(text);
    if (fileBytes > fileLimit) {
      problems.push({ file, line: 1, problem: `guide has ${fileBytes} bytes; its ceiling is ${fileLimit}` });
    }
    if (invariantsBytes > sectionLimit) {
      problems.push({ file, line: sectionLine, problem: `## Invariants has ${invariantsBytes} bytes; its ceiling is ${sectionLimit}` });
    }
  }
  const checkExists = typeof exists.isTrackedFile === 'function' ? exists.isTrackedFile : exists;
  for (const { file, line, parsed } of parsedRules) {
    for (const generalId of parsed.tags.general) {
      if (!commonIds.has(generalId)) {
        problems.push({ file, line, problem: `${parsed.id}: general rule \`${generalId}\` does not exist` });
      }
    }
    for (const target of parsed.targets) {
      const clean = target.replace(/:\d+(?:[-:]\d+)*$/, '');
      if (!exists(clean)) problems.push({ file, line, problem: `${parsed.id}: rule path \`${target}\` does not exist` });
    }
    for (const check of parsed.checks) {
      if (/\s/.test(check)) continue;
      const clean = check.replace(/:\d+(?:[-:]\d+)*$/, '');
      if (clean.includes('*') || !checkExists(clean)) {
        problems.push({ file, line, problem: `${parsed.id}: check \`${check}\` does not exist` });
      }
    }
  }
  return problems;
}

/** Well-formed rules of folder guides, folder `rules.md` and `.agents/rules/common.md` as `{ file, line, id, text, target, targets, check, checks, tags }`; targets drop a `:line` suffix. Broken lines are findRuleProblems' to report. */
export function guideRules(documents) {
  const rules = [];
  for (const { file, text } of documents) {
    const common = isCommonRules(file);
    for (const { line, text: content } of ruleCandidates(file, text)) {
      const parsed = parseRuleLine(content, { isCommon: common });
      if (!parsed) continue;
      const targets = parsed.targets.map((t) => t.replace(/:\d+(?:[-:]\d+)*$/, ''));
      rules.push({
        file,
        line,
        id: parsed.id,
        text: content,
        target: targets[0] ?? '',
        targets,
        check: parsed.checks[0] ?? '',
        checks: parsed.checks,
        tags: parsed.tags,
      });
    }
  }
  return rules;
}

/** Rules that name a changed file, as their path or in their check, while their own line stays as it was: `baseLines` holds the guide lines of
 * the base, wherever the guide was then. Only a file counts: a folder or glob rule would show up on nearly every change. A check command
 * names a test from its package folder or by file name alone, so there the end of the path is enough. */
export function rulesToRecheck(rules, baseLines, changed) {
  const names = (rule) => (file) => rule.targets.includes(file) || rule.checks.flatMap((check) => check.split(/\s+/)).some((word) =>
    word.replace(/:\d+(?:[-:]\d+)*$/, '') === file || (/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(word) && file.endsWith(`/${word}`)));
  return rules.filter((rule) => baseLines.has(rule.text))
    .map((rule) => ({ ...rule, touched: changed.filter(names(rule)) }))
    .filter((rule) => rule.touched.length);
}

/** Rule-shaped lines of every guide in a commit, from one search, so a moved guide keeps its rules. The options pin the output against a
 * user's `grep.*` settings. An incomplete search (status 1 = no match) gives no line: a missing notice, never a failed check. */
export function ruleLinesAt(root, commit) {
  const found = spawnSync('git', ['grep', '-h', '--no-color', '--no-line-number', '--no-column', '-E', '^[-*+] \\*\\*', commit, '--',
    ':(glob)**/AGENTS.md', ':(glob)**/rules.md', COMMON_RULES_FILE], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return new Set(found.status === 0 && !found.stderr ? found.stdout.split(/\r?\n/) : []);
}

/** One workflow command is one line; the runner turns these escapes back. */
const commandText = (text) => text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');

export function git(root, args, input, encoding = 'utf8') {
  return execFileSync('git', args, { cwd: root, encoding, maxBuffer: 256 * 1024 * 1024, input });
}

// Git prints path bytes as they are. A path is kept as a latin1 string, which holds every byte, so two names that decode to the same
// replacement character stay distinct. The header (mode, object ID, stage) is ASCII.
const PATH_ENCODING = 'latin1';
const shown = (file) => file.replace(/[\x80-\xff]+/g, (bytes) => {
  const text = Buffer.from(bytes, PATH_ENCODING).toString('utf8');
  return Buffer.from(text, 'utf8').equals(Buffer.from(bytes, PATH_ENCODING)) ? text : `<${Buffer.from(bytes, PATH_ENCODING).toString('hex')}>`;
});

/** Guides (`AGENTS.md`) that Claude cannot read through a sibling link. `index` is the raw bytes of `git ls-files -s -z`; only stage-zero
 * records count. `readLink(oid)` returns the text of a link blob. */
export function guideLinkProblems(index, readLink) {
  const entries = new Map(); // path bytes -> { mode, oid }
  for (let start = 0; start < index.length;) {
    const end = index.indexOf(0, start) < 0 ? index.length : index.indexOf(0, start);
    const tab = index.indexOf(9, start);
    if (tab < 0 || tab > end) { start = end + 1; continue; }
    const [mode, oid, stage] = index.toString('latin1', start, tab).split(' ');
    start = end + 1;
    if (stage === '0') entries.set(index.toString(PATH_ENCODING, tab + 1, end), { mode, oid });
  }
  const problems = [];
  const targets = new Map(); // oid -> link text
  for (const file of entries.keys()) {
    if (path.posix.basename(file) !== 'AGENTS.md') continue;
    const link = path.posix.join(path.posix.dirname(file), 'CLAUDE.md');
    const entry = entries.get(link);
    if (!entry) { problems.push({ file: shown(file), problem: `missing link: no tracked ${shown(link)}` }); continue; }
    if (entry.mode !== '120000') { problems.push({ file: shown(file), problem: `wrong mode: ${shown(link)} is ${entry.mode}, not a symlink (120000)` }); continue; }
    if (!targets.has(entry.oid)) targets.set(entry.oid, readLink(entry.oid));
    const target = targets.get(entry.oid);
    if (target !== 'AGENTS.md') problems.push({ file: shown(file), problem: `wrong target: ${shown(link)} points to \`${target}\`, not \`AGENTS.md\`` });
  }
  return problems;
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
  const trackedList = [...tracked];
  const exists = (target) => {
    if (target.includes('*')) return trackedList.some((file) => matchesGlob(target, file));
    return tracked.has(target) || directories.has(target) || isIgnored(target);
  };
  exists.isTrackedFile = (target) => tracked.has(target);
  return exists;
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
  assert(claudeOnlyDocs(['.claude/rules/a.md', '.claude/x.local.md', '.agents/README.md', 'docs/.claude.md']).length === 2, 'Markdown under .claude/ is reported');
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
    '', '## Other', '', '- **KRN-05** · malformed rule outside Invariants still fails',
  ].join('\n');
  const other = ['## Invariants', '', '- **KRN-01** · `packages/sdk/a.ts` · duplicate · check: `pnpm test`'].join('\n');
  const rulesPresent = new Set(['packages/sdk/a.ts', 'packages/sdk/a.test.ts']);
  const problems = findRuleProblems([
    { file: 'packages/sdk/AGENTS.md', text: guide },
    { file: 'menus/x/AGENTS.md', text: other },
    { file: 'docs/README.md', text: other },
  ], (target) => rulesPresent.has(target));
  const said = problems.map((item) => `${item.file}:${item.line} ${item.problem}`);
  assert(problems.length === 5, `five rule problems, got ${JSON.stringify(said)}`);
  assert(said.some((item) => item.startsWith('packages/sdk/AGENTS.md:6 KRN-02: check')), 'a missing check path fails');
  assert(said.some((item) => item.startsWith('packages/sdk/AGENTS.md:7 KRN-03: rule path')), 'a missing rule path fails, a command check passes');
  assert(said.some((item) => item.startsWith('packages/sdk/AGENTS.md:8 broken rule line')), 'a malformed rule fails, free text passes');
  assert(said.some((item) => item.startsWith('packages/sdk/AGENTS.md:13 broken rule line')), 'a malformed rule outside Invariants also fails');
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
  const cappedGuide = { file: 'a/AGENTS.md', text: '## Invariants\n' };
  const limits = (text, legacy = {}, file = cappedGuide.file) =>
    findRuleProblems([{ file, text }], () => true, legacy).map(({ problem }) => problem);
  const exactSection = '한'.repeat(1365) + '\n';
  assert(limits(cappedGuide.text + exactSection).length === 0, 'a UTF-8 section at 4096 bytes passes');
  assert(limits(cappedGuide.text + exactSection + 'x').some((p) => p.includes('4097')), 'a UTF-8 section one byte over fails');
  assert(limits(cappedGuide.text + 'a'.repeat(4095) + '\r\n').some((p) => p.includes('4097')), 'CRLF counts as two bytes');
  assert(limits(cappedGuide.text + 'a'.repeat(4090) + '\n### Coupling\nx').some((p) => p.includes('## Invariants')), 'a subsection counts toward the cap');
  assert(limits('x'.repeat(8192)).length === 0, 'a file at 8192 bytes passes');
  assert(limits('x'.repeat(8193)).some((p) => p.includes('8193')), 'an oversized file without Invariants fails');
  assert(limits('x'.repeat(8193), {}, 'AGENTS.md').length === 0, 'root guide has a separate budget');
  const legacyText = cappedGuide.text + exactSection + 'x\n## Other\n' + 'x'.repeat(5000);
  const legacy = { [cappedGuide.file]: { fileBytes: Buffer.byteLength(legacyText), invariantsBytes: 4098 } };
  assert(limits(legacyText, legacy).length === 0, 'an exact allowlist baseline passes');
  assert(limits(legacyText + 'y', legacy).length === 1, 'an allowlisted file cannot grow');
  assert(limits(legacyText.replace('x\n## Other\nx', 'xy\n## Other\n'), legacy).length === 1, 'an allowlisted section cannot grow within the same file size');
  assert(limits(legacyText, legacy, 'b/AGENTS.md').length === 2, 'an allowlist entry cannot cover another guide');
  const rule = '- **KRN-09** · `packages/sdk/a.ts` · an invariant · check: `pnpm test`';
  const nestedHeading = { ...cappedGuide, text: `${cappedGuide.text}- List item\n\n  ## Nested heading\n\n${exactSection}${rule}\n` };
  assert(limits(nestedHeading.text).some((p) => p.startsWith('## Invariants has')),
    'a list-nested heading does not end the Invariants byte count');
  assert(guideRules([nestedHeading]).some(({ id }) => id === 'KRN-09'), 'a list-nested heading does not stop rule collection');
  for (const heading of [' ## Invariants', '## Invariants ##', '##\tInvariants', '### Invariants', 'Invariants\n----------']) {
    const problems = findRuleProblems([{ ...cappedGuide, text: `# Guide\n${heading}\n` }], () => true);
    assert(problems.length === 1 && problems[0].line === 2 && problems[0].problem.includes('write the heading as `## Invariants` at column 0'),
      `reject alternate spelling at the heading line: ${JSON.stringify(heading)}`);
  }
  const fencedHeading = { ...cappedGuide, text: `${cappedGuide.text}\`\`\`md\n## Other\n\`\`\`\n${exactSection}${rule}\n` };
  assert(limits(fencedHeading.text).some((p) => p.startsWith('## Invariants has')),
    'a fenced heading does not end the Invariants byte count');
  assert(guideRules([fencedHeading]).some(({ id }) => id === 'KRN-09'), 'a fenced heading does not stop rule collection');
  const frozen = { [cappedGuide.file]: { fileBytes: 9000 } };
  const initial = (baseText, sizes = frozen) => allowlistProblems(sizes, null, [{ ...cappedGuide, text: 'x'.repeat(9000) }], () => baseText);
  assert(initial('x'.repeat(8193)).length === 0, 'the initial measured ceiling is allowed for existing excess');
  assert(initial(null).length === 1, 'a guide added by the PR cannot get a ceiling');
  assert(initial('x'.repeat(8192)).length === 1, 'a guide within the base cap cannot get a ceiling');
  const sectionFreeze = { [cappedGuide.file]: { invariantsBytes: 4098 } };
  const documents = [{ ...cappedGuide, text: legacyText }];
  assert(allowlistProblems(sectionFreeze, null, documents, () => 'x'.repeat(9000)).length === 1,
    'an existing file excess cannot grandfather a newly oversized section');
  assert(initial('x'.repeat(8193), { [cappedGuide.file]: { fileBytes: 9001 } }).length === 1, 'the initial ceiling must equal measured bytes');
  assert(initial('x'.repeat(8193), { [cappedGuide.file]: { fileBytes: 'unlimited' } }).length === 1, 'a ceiling must be a safe integer');
  assert(allowlistProblems(frozen, {}, documents, () => legacyText).length === 1, 'a frozen list rejects new paths');
  assert(allowlistProblems(legacy, frozen, documents, () => legacyText).length === 2, 'a frozen list rejects raised ceilings and new dimensions');
  assert(allowlistProblems({ [cappedGuide.file]: { fileBytes: '9000' } }, frozen, documents, () => legacyText).length === 1,
    'a frozen list rejects a numeric string ceiling');
  assert(allowlistProblems({ [cappedGuide.file]: { fileBytes: 8500 } }, frozen, documents, () => legacyText).length === 0,
    'a frozen list accepts lower ceilings');
  const parsed = guideRules([{ file: 'pkg/AGENTS.md', text: guide }, { file: 'pkg/README.md', text: guide }]);
  assert(parsed.length > 0 && parsed.every((rule) => rule.file === 'pkg/AGENTS.md' && /^[A-Z]+-\d{2,}$/.test(rule.id)), 'guideRules reads folder guides only');
  const lined = guideRules([{ file: 'a/AGENTS.md', text: ['## Invariants', '- **KRN-09** · `packages/sdk/a.ts:12-30` · x · check: `pnpm test`'].join('\n') }]);
  assert(lined.length === 1 && lined[0].target === 'packages/sdk/a.ts', 'guideRules drops a line suffix from the rule path');
  // Guide links: every tracked `AGENTS.md` needs a sibling `CLAUDE.md` symlink whose target is exactly `AGENTS.md`.
  // Index records as Git writes them: raw path bytes, so a name that is not UTF-8 keeps its identity.
  const entry = (mode, oid, file, stage = '0') => Buffer.concat([Buffer.from(`${mode} ${oid} ${stage}\t`, 'latin1'), Buffer.isBuffer(file) ? file : Buffer.from(file, 'latin1'), Buffer.from([0])]);
  const linkProblems = (entries, targets = {}) =>
    guideLinkProblems(Buffer.concat(entries), (oid) => targets[oid]).map(({ file, problem }) => `${file} ${problem}`);
  const good = [entry('100644', 'g1', 'AGENTS.md'), entry('100644', 'g2', 'packages/sdk/AGENTS.md'), entry('120000', 'l1', 'CLAUDE.md'), entry('120000', 'l2', 'packages/sdk/CLAUDE.md')];
  assert(linkProblems(good, { l1: 'AGENTS.md', l2: 'AGENTS.md' }).length === 0, 'root and nested guides with correct links pass');
  assert(linkProblems([entry('100644', 'g2', 'packages/sdk/AGENTS.md')])[0] === 'packages/sdk/AGENTS.md missing link: no tracked packages/sdk/CLAUDE.md', 'a missing link is reported');
  assert(linkProblems([entry('100644', 'g2', 'packages/sdk/AGENTS.md'), entry('100644', 'p', 'packages/sdk/CLAUDE.md')])[0]
    === 'packages/sdk/AGENTS.md wrong mode: packages/sdk/CLAUDE.md is 100644, not a symlink (120000)', 'a plain file is reported');
  const wrongTarget = linkProblems([entry('100644', 'g2', 'packages/sdk/AGENTS.md'), entry('120000', 'l9', 'packages/sdk/CLAUDE.md')], { l9: '../AGENTS.md' });
  assert(wrongTarget.length === 1 && wrongTarget[0] === 'packages/sdk/AGENTS.md wrong target: packages/sdk/CLAUDE.md points to `../AGENTS.md`, not `AGENTS.md`', 'a misdirected link is reported');
  assert(linkProblems([entry('100644', 'r', 'README.md'), entry('120000', 'l', 'CLAUDE.md')], { l: 'README.md' }).length === 0, 'a `CLAUDE.md` without a guide is not this check\'s problem');
  let blobReads = 0;
  const reads = () => { blobReads++; return 'AGENTS.md'; };
  assert(guideLinkProblems(Buffer.concat([entry('100644', 'g1', 'AGENTS.md'), entry('100644', 'g2', 'packages/sdk/AGENTS.md'), entry('120000', 'l1', 'CLAUDE.md'), entry('120000', 'l1', 'packages/sdk/CLAUDE.md')]), reads).length === 0 && blobReads === 1,
    'a link blob shared by several links is read once');
  // Only stage-zero records count (#4488 C1): an unmerged record is not a guide and cannot satisfy a guide's required sibling.
  const unmergedLink = linkProblems([entry('100644', 'g2', 'packages/sdk/AGENTS.md'), entry('120000', 'l2', 'packages/sdk/CLAUDE.md', '3')], { l2: 'AGENTS.md' });
  assert(unmergedLink.length === 1 && unmergedLink[0] === 'packages/sdk/AGENTS.md missing link: no tracked packages/sdk/CLAUDE.md',
    `an unmerged sibling link does not satisfy a stage-zero guide, got ${JSON.stringify(unmergedLink)}`);
  const unmergedGuide = linkProblems([entry('100644', 'g2', 'packages/sdk/AGENTS.md', '3')]);
  assert(unmergedGuide.length === 0, `an unmerged guide is out of scope, got ${JSON.stringify(unmergedGuide)}`);
  // Sibling paths match by bytes (#4488 C2): `ff` and `fe` each decode to U+FFFD, so they must not merge.
  const feGuide = 'fixture-\xfe/AGENTS.md';
  const feLink = 'fixture-\xfe/CLAUDE.md';
  const ffGuide = 'fixture-\xff/AGENTS.md';
  const merged = linkProblems([entry('100644', 'g2', ffGuide), entry('120000', 'l2', feLink)], { l2: 'AGENTS.md' });
  assert(merged.length === 1 && merged[0] === 'fixture-<ff>/AGENTS.md missing link: no tracked fixture-<ff>/CLAUDE.md',
    `a link under a different folder with the same decoded name is not a sibling, got ${JSON.stringify(merged)}`);
  const distinct = linkProblems([entry('100644', 'g2', feGuide), entry('120000', 'l2', feLink), entry('100644', 'p', 'fixture-\xff/CLAUDE.md')], { l2: 'AGENTS.md' });
  assert(distinct.length === 0, `a plain file under an undecodable folder name is nobody's sibling, got ${JSON.stringify(distinct)}`);
  assert(linkProblems([entry('100644', 'g2', feGuide), entry('120000', 'l2', feLink)], { l2: 'AGENTS.md' }).length === 0, 'a correct pair under an undecodable folder name passes');
  const utf8 = (text) => Buffer.from(text, 'utf8');
  const korean = linkProblems([entry('100644', 'g2', utf8('패키지/sdk/AGENTS.md')), entry('120000', 'l2', utf8('패키지/sdk/CLAUDE.md'))], { l2: 'AGENTS.md' });
  assert(korean.length === 0, 'a correct pair with a multi-byte UTF-8 folder name passes');
  const koreanMissing = linkProblems([entry('100644', 'g2', utf8('패키지/AGENTS.md'))]);
  assert(koreanMissing[0] === '패키지/AGENTS.md missing link: no tracked 패키지/CLAUDE.md',
    `a UTF-8 path prints its own characters, got ${JSON.stringify(koreanMissing)}`);
  assert(linkProblems([entry('100644', 'g2', 'a b/AGENTS.md')])[0] === 'a b/AGENTS.md missing link: no tracked a b/CLAUDE.md', 'a decodable path keeps its characters');
  // Guide format v1: .agents/rules/common.md, folder rules.md, tags (always, candidate, general: <ID>), globs, multiple paths/checks, rule caps.
  const commonOk = [
    '# Common rules',
    '',
    '- **COM-01** · Retire a late result by its owner and generation.',
    '- **COM-05** · always · Missing, partial and failed never look like empty data.',
  ].join('\n');
  const folderRulesOk = [
    '# Chart rules',
    '',
    '- **CHT-04** · general: COM-01 · `packages/sdk/a.ts`, `packages/sdk/*.ts` · Measure after fonts load · extra note · check: `packages/sdk/a.test.ts`, `pnpm test`',
    '- **CHT-17** · candidate · always · general: COM-05 · `packages/sdk/a.ts` · Keep it · check: `packages/sdk/a.test.ts`',
  ].join('\n');
  const globFiles = ['packages/sdk/a.ts', 'packages/sdk/a.test.ts'];
  const globExists = (target) => (target.includes('*') ? globFiles.some((f) => matchesGlob(target, f)) : globFiles.includes(target));
  assert(exists('.github/scripts/*.mjs') && !exists('.github/scripts/*.nonexistent-ext'), 'repoExists matches globs against tracked files');
  const v1Ok = findRuleProblems([
    { file: '.agents/rules/common.md', text: commonOk },
    { file: 'packages/sdk/rules.md', text: folderRulesOk },
  ], globExists);
  assert(v1Ok.length === 0, `valid common.md and rules.md pass, got ${JSON.stringify(v1Ok)}`);
  const v1Rules = guideRules([
    { file: '.agents/rules/common.md', text: commonOk },
    { file: 'packages/sdk/rules.md', text: folderRulesOk },
  ]);
  assert(v1Rules.some((r) => r.id === 'CHT-04') && v1Rules.some((r) => r.id === 'CHT-17') && v1Rules.some((r) => r.id === 'COM-01'),
    `guideRules returns rules from rules.md and common.md, got ${JSON.stringify(v1Rules.map((r) => r.id))}`);
  // 1. missing check test in rules.md
  const missingCheck = findRuleProblems([
    { file: 'packages/sdk/rules.md', text: '- **CHT-20** · `packages/sdk/a.ts` · x · check: `packages/sdk/missing.test.ts`' },
  ], globExists);
  assert(missingCheck.length === 1 && missingCheck[0].problem.includes('missing.test.ts'), `missing check test fails, got ${JSON.stringify(missingCheck)}`);
  // 2. double number across AGENTS.md and rules.md
  const doubleId = findRuleProblems([
    { file: 'packages/sdk/AGENTS.md', text: '## Invariants\n- **CHT-01** · `packages/sdk/a.ts` · x · check: `pnpm test`' },
    { file: 'packages/sdk/rules.md', text: '- **CHT-01** · `packages/sdk/a.ts` · y · check: `pnpm test`' },
  ], globExists);
  assert(doubleId.length === 1 && doubleId[0].problem.includes('CHT-01') && doubleId[0].problem.includes('AGENTS.md:2'), `double ID across AGENTS.md and rules.md fails, got ${JSON.stringify(doubleId)}`);
  // 3. 11 common rules
  const elevenCommon = Array.from({ length: 11 }, (_, i) => `- **COM-${String(i + 1).padStart(2, '0')}** · rule ${i + 1}`).join('\n');
  const commonCap = findRuleProblems([{ file: '.agents/rules/common.md', text: elevenCommon }], globExists);
  assert(commonCap.some((p) => p.problem.includes('11') && p.problem.includes('10')), `11 common rules fails, got ${JSON.stringify(commonCap)}`);
  // 4. 16 folder rules
  const sixteenRules = Array.from({ length: 16 }, (_, i) => `- **CHT-${String(i + 1).padStart(2, '0')}** · \`packages/sdk/a.ts\` · rule ${i + 1} · check: \`pnpm test\``).join('\n');
  const folderCap = findRuleProblems([{ file: 'packages/sdk/rules.md', text: sixteenRules }], globExists);
  assert(folderCap.some((p) => p.problem.includes('16') && p.problem.includes('15')), `16 folder rules fails, got ${JSON.stringify(folderCap)}`);
  // 5. unknown general ID
  const unknownGen = findRuleProblems([
    { file: '.agents/rules/common.md', text: commonOk },
    { file: 'packages/sdk/rules.md', text: '- **CHT-21** · general: COM-99 · `packages/sdk/a.ts` · x · check: `pnpm test`' },
  ], globExists);
  assert(unknownGen.length === 1 && unknownGen[0].problem.includes('COM-99'), `unknown general ID fails, got ${JSON.stringify(unknownGen)}`);
  // 6. glob without a file
  const emptyGlob = findRuleProblems([
    { file: 'packages/sdk/rules.md', text: '- **CHT-22** · `packages/sdk/*.nope` · x · check: `pnpm test`' },
  ], globExists);
  assert(emptyGlob.length === 1 && emptyGlob[0].problem.includes('packages/sdk/*.nope'), `glob without a file fails, got ${JSON.stringify(emptyGlob)}`);
  // C1 & GUIDE-FORMAT shared cases:
  // 1. `- **TST-XX** · `packages/a.ts` · x · check: `pnpm test`` in rules.md = problem
  // 2. same line with good ID, indented by two spaces = problem
  // 3. good rule under `## Rules` of a folder AGENTS.md = collected, and its ID counts as used
  // 4. `- **LLC-17** Link …` under `## Records` = free text, under `## Invariants` = problem
  // 5. `- **phase-2 rollout** starts` = free text outside `## Invariants`
  // 6. rule inside a fence = ignored
  // 7. `check: `packages/*.test.ts`` = problem
  // 8. `check: `packages/a.test.ts:12-20`` with the file tracked = fine
  const c1Malformed = findRuleProblems([
    { file: 'packages/sdk/rules.md', text: [
      '- **TST-XX** · `packages/sdk/a.ts` · x · check: `pnpm test`',
      '- **TST-XX** · `packages/sdk/a.ts` · missing check',
      '  - **TST-01** · `packages/sdk/a.ts` · x · check: `pnpm test`',
      '-  **TST-03** · `packages/sdk/a.ts` · x · check: `pnpm test`',
      '* **TST-04** · `packages/sdk/a.ts` · x · check: `pnpm test`',
      '1. **TST-05** · `packages/sdk/a.ts` · x · check: `pnpm test`',
      '```md',
      '- **TST-98** · `packages/sdk/a.ts` · fenced · check: `pnpm test`',
      '```',
    ].join('\n') },
  ], globExists);
  assert(c1Malformed.length === 6 && c1Malformed.every((p) => p.problem.startsWith('broken rule line')),
    `C1: bad ID with structured fields, indented rule and other list markers must fail while fenced rule is ignored, got ${JSON.stringify(c1Malformed)}`);
  const c1AnySection = [
    { file: 'packages/sdk/AGENTS.md', text: '## Rules\n- **TST-02** · `packages/sdk/a.ts` · in Rules · check: `pnpm test`\n\n## Records\n- **LLC-17** Link the uploads to their owner.\n- **phase-2 rollout** starts next month.\n' },
    { file: 'packages/sdk/rules.md', text: '- **TST-02** · `packages/sdk/a.ts` · dup · check: `pnpm test`\n' },
  ];
  const c1Dup = findRuleProblems(c1AnySection, globExists);
  assert(c1Dup.length === 1 && c1Dup[0].problem.includes('TST-02'),
    `C1: rule in folder AGENTS.md outside ## Invariants is checked and deduplicated, numbered/bold prose under ## Records is free text, got ${JSON.stringify(c1Dup)}`);
  assert(guideRules([c1AnySection[0]]).some((r) => r.id === 'TST-02'),
    'C1: guideRules collects rules from any section of a folder AGENTS.md');
  const c1InvariantsLlc = findRuleProblems([
    { file: 'packages/sdk/AGENTS.md', text: '## Invariants\n- **LLC-17** Link the uploads to their owner.\n' },
  ], globExists);
  assert(c1InvariantsLlc.length === 1 && c1InvariantsLlc[0].problem.startsWith('broken rule line'),
    `C1: numbered prose like LLC-17 under ## Invariants fails, got ${JSON.stringify(c1InvariantsLlc)}`);
  assert(findRuleProblems([{ file: 'AGENTS.md', text: '## Invariants\n- **TST-99** · not parsed in root AGENTS.md\n' }], globExists).length === 0,
    'C1: root AGENTS.md is not parsed for rules');
  assert(guideRules([{ file: 'AGENTS.md', text: '## Invariants\n- **TST-99** · `packages/sdk/a.ts` · root · check: `pnpm test`\n' }]).length === 0,
    'C1: guideRules skips root AGENTS.md');
  // C9: check: must be one tracked file (not glob, folder, or ignored path); line suffix on tracked file passes; common rule rejects path or check field.
  const c9Check = findRuleProblems([
    { file: 'packages/sdk/rules.md', text: [
      '- **CHK-01** · `.github/scripts/check-doc-code-paths.mjs` · glob check · check: `.github/scripts/*.mjs`',
      '- **CHK-02** · `.github/scripts/check-doc-code-paths.mjs` · folder check · check: `docs`',
      '- **CHK-03** · `.github/scripts/check-doc-code-paths.mjs` · ignored check · check: `apps/platform-e2e/contract-report`',
      '- **CHK-04** · `.github/scripts/check-doc-code-paths.mjs` · tracked file check · check: `.github/scripts/check-doc-code-paths.mjs:12-20`',
    ].join('\n') },
  ], exists);
  assert(c9Check.length === 3 && ['CHK-01', 'CHK-02', 'CHK-03'].every((id) => c9Check.some((p) => p.problem.startsWith(`${id}: check`))),
    `C9: glob, folder and ignored check paths must fail while tracked file with line suffix passes, got ${JSON.stringify(c9Check)}`);
  const c9Common = findRuleProblems([
    { file: '.agents/rules/common.md', text: [
      '- **COM-01** · `packages/sdk/a.ts` · path after id',
      '- **COM-02** · always · `packages/sdk/a.ts` · path after tag',
      '- **COM-03** · check: `pnpm test`',
      '- **COM-04** · always · check: `pnpm test`',
    ].join('\n') },
  ], globExists);
  assert(c9Common.length === 4 && c9Common.every((p) => p.problem.startsWith('broken rule line')),
    `C9: common rule with path or check field must fail, got ${JSON.stringify(c9Common)}`);
  const named = guideRules([{ file: 'packages/sdk/rules.md', text: [
    '- **RCK-01** · `packages/sdk/a.ts` · kept · check: `packages/sdk/a.test.ts:12-20`',
    '- **RCK-02** · `packages/sdk/b.ts` · new text · check: `pnpm --filter x test packages/sdk/c.test.ts`',
    '- **RCK-03** · `packages/sdk` · folder rule · check: `pnpm test`',
    '- **RCK-04** · `packages/sdk/a.ts` · new rule · check: `pnpm test`',
    '- **RCK-05** · `packages/sdk/d.ts` · short names · check: `pnpm --filter x exec vitest run src/__tests__/e.test.tsx f.test.ts -t "a.ts"`',
  ].join('\n') }]);
  const was = named.filter(({ id }) => id !== 'RCK-04').map(({ text: line }) => line);
  const again = (changed, baseLines = was) => rulesToRecheck(named, new Set(baseLines), changed).map(({ id, touched }) => `${id} ${touched.join(' ')}`);
  const expectAgain = (actual, expected, message) => assert(JSON.stringify(actual) === JSON.stringify(expected), `${message}, got ${JSON.stringify(actual)}`);
  expectAgain(again(['packages/sdk/a.ts', 'packages/sdk/other.ts']), ['RCK-01 packages/sdk/a.ts'], 'a changed file names its rule; a folder rule and a new rule stay out');
  expectAgain(again(['packages/sdk/a.test.ts', 'packages/sdk/c.test.ts']), ['RCK-01 packages/sdk/a.test.ts', 'RCK-02 packages/sdk/c.test.ts'], 'a changed check counts, with a line suffix or inside a command');
  expectAgain(again(['packages/sdk/src/__tests__/e.test.tsx', 'packages/sdk/src/f.test.ts', 'packages/sdk/xf.test.ts']), ['RCK-05 packages/sdk/src/__tests__/e.test.tsx packages/sdk/src/f.test.ts'],
    'a check command names a test from its package folder or by file name');
  expectAgain(again(['packages/sdk/b.ts'], was.map((line) => line.replace('new text', 'old text'))), [], 'a rule corrected in the same change is not listed');
  const repo = mkdtempSync(path.join(tmpdir(), 'rule-lines-'));
  const env = { ...process.env };
  try {
    const line = '- **RCK-01** · `packages/sdk/a.ts` · kept · check: `pnpm test`';
    mkdirSync(path.join(repo, 'packages/sdk'), { recursive: true });
    writeFileSync(path.join(repo, 'packages/sdk/AGENTS.md'), `# Guide\r\n\r\n## Invariants\r\n\r\n${line}\r\n`);
    git(repo, ['init', '-q']);
    git(repo, ['add', '-A']);
    git(repo, ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'base']);
    for (const [i, key] of ['grep.lineNumber', 'grep.column', 'grep.fullName'].entries()) Object.assign(process.env, { [`GIT_CONFIG_KEY_${i}`]: key, [`GIT_CONFIG_VALUE_${i}`]: 'true' });
    process.env.GIT_CONFIG_COUNT = '3';
    assert(ruleLinesAt(repo, 'HEAD').has(line), 'the base rules do not depend on the grep settings of the user or on CRLF');
    assert(ruleLinesAt(repo, 'missing').size === 0, 'a failed search gives no rule');
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
    Object.assign(process.env, env);
    rmSync(repo, { recursive: true, force: true });
  }
  assert(commandText('a%0A:\r\nb') === 'a%250A:%0D%0Ab', 'a notice stays one line');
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
  const files = git(root, ['ls-files', '-z', '--', '*.md']).split('\0').filter(Boolean);
  const claudeOnly = claudeOnlyDocs(files);
  const documents = [];
  const guides = [];
  const ruleDocs = [];
  for (const file of files) {
    const checkPaths = !excluded(file, (f) => isVendored(f, root));
    const guideFile = isGuide(file);
    const ruleFile = guideFile || isCommonRules(file) || (checkPaths && isFolderRules(file));
    if (!checkPaths && !ruleFile) continue;
    const absolute = path.join(root, file);
    try { if (lstatSync(absolute).isSymbolicLink()) continue; } catch { continue; }
    const document = { file, text: readFileSync(absolute, 'utf8') };
    if (checkPaths) documents.push(document);
    if (guideFile) guides.push(document);
    if (ruleFile) ruleDocs.push(document);
  }
  const exists = repoExists(root);
  const missing = findMissing(documents, exists);
  const guideLinks = guideLinkProblems(git(root, ['ls-files', '-s', '-z'], undefined, 'buffer'), (oid) => git(root, ['cat-file', '-p', oid]));
  const legacySizes = JSON.parse(readFileSync(new URL('./guide-size-allowlist.json', import.meta.url), 'utf8'));
  const base = git(root, ['merge-base', 'origin/main', 'HEAD']).trim();
  const basePaths = new Set(git(root, ['ls-tree', '-r', '--name-only', '-z', base]).split('\0'));
  const readBase = (file) => basePaths.has(file) ? git(root, ['show', `${base}:${file}`]) : null;
  const baseAllowlist = readBase(ALLOWLIST_FILE);
  const ceilings = allowlistProblems(legacySizes, baseAllowlist === null ? null : JSON.parse(baseAllowlist), guides, readBase);
  const rules = ceilings.length ? ceilings : findRuleProblems(ruleDocs, exists, legacySizes);
  // Against the working tree, so a local run sees uncommitted work; --no-renames also gives the old path of a moved file.
  const changed = git(root, ['diff', '--name-only', '--no-renames', '-z', base]).split('\0').filter(Boolean);
  const recheck = rulesToRecheck(guideRules(ruleDocs), ruleLinesAt(root, base), changed);
  if (json) console.log(JSON.stringify({ documents: documents.length, missing, rules, guideLinks, claudeOnly, recheck: recheck.map(({ id, file, line, touched }) => ({ id, file, line, touched })) }, null, 2));
  else {
    for (const item of missing) console.error(`${item.file}:${item.line}: \`${item.path}\` does not exist`);
    if (missing.length) console.error(`\n${missing.length} missing code path(s) in ${new Set(missing.map((item) => item.file)).size} document(s). Fix the path, move a finished record to its area's history/, or write a deliberate non-path without backticks.`);
    for (const item of rules) console.error(`${item.file}:${item.line}: ${item.problem}`);
    if (rules.length) console.error(`\n${rules.length} guide problem(s). Fix the rule format, path or byte budget above.`);
    for (const item of guideLinks) console.error(`${item.file}: ${item.problem}`);
    if (guideLinks.length) console.error(`\n${guideLinks.length} guide link problem(s). Add a \`CLAUDE.md\` symlink to \`AGENTS.md\` beside each guide (.agents/README.md).`);
    for (const file of claudeOnly) console.error(`${file}: only Claude loads this file. Move the rule to the folder guide or a docs/ file it points to (.agents/README.md).`);
    if (!missing.length && !rules.length && !guideLinks.length && !claudeOnly.length) console.log(`check-doc-code-paths passed: ${documents.length} document(s)`);
  }
  if (recheck.length && !json) {
    const lines = [`${recheck.length} rule(s) name a file this change touches. Check that each still holds, and correct it here if not:`,
      ...recheck.map((rule) => `${rule.id} ${rule.file}:${rule.line} (${rule.touched.join(', ')})`)];
    console.log(process.env.GITHUB_ACTIONS ? `::notice title=Folder guide rules::${commandText(lines.join('\n'))}` : `\n${lines.join('\n')}`);
  }
  process.exit(missing.length || rules.length || guideLinks.length || claudeOnly.length ? 1 : 0);
}

// Imported by tooling/scripts/hotspots.mjs for guideRules: run only as a script.
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main();
