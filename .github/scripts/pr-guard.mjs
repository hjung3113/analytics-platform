// CI `PR guard` job (#2643): the mechanical caps. Rules: .agents/conductor/steps/flow.md §Size and path, «Mechanical caps».
//
//   size    more than MAX_LINES changed lines (additions + deletions) or MAX_FILES files, tests included, generated files (the
//           contract-schemas JSON Schema artifacts, whose drift the package test catches, and drizzle-kit migration snapshots), snapshots,
//           lockfiles (EXCLUDED) and release
//           mechanical changes (isReleaseMechanical: package.json changing only its version or ap.sdk line, deleted SDK or menu change fragments)
//           excluded → fails unless the PR body has a `Size: <who> — <reason>` line (the lane's or lead's judgment that the change is simple
//           or low regression risk) or the PR carries the owner's `owner-ok:size` label.
//   scope   every issue the PR closes (`Closes|Fixes|Resolves #n` in the body, or `type(#n)` in the title) must carry an OPEN
//           GitHub milestone whose title is exactly `v<major>.<minor>.<patch>` and whose tag does not exist yet. The lead sets the
//           release milestone (before or after the PR is opened). A PR that closes nothing passes without reading any issue. A 404 or
//           a pull request number fails; any other API error fails the guard red. `--diff-only` / `--local` reports `not checked` offline.
//   budget  raising either number in .github/ci-budget.json requires the ci-budget-ok label; deletion or invalid values always fail.
//   migrations  a changed Drizzle journal appends consecutive numbers with increasing timestamps to the latest base, or removes only its tail.
//   direct reads  each seeded legacy read allowlist can only reduce paths and call counts from the merge base.
//   menu    editing a menus/<system>/<group> or platform/<feature> "version" line or CHANGELOG.md fails unless that PR also deletes one
//           changes/<issue>.md (or <issue>-<name>.md) of the same menu (the release fold). An added, removed or unedited moved menu and an ap.sdk-only
//           package.json change pass. The FAIL line names the menu and points at menus/AGENTS.md.
//   docs    the PR body has a `고친 문서: <documents>` or `고친 문서: 없음 — <reason>` line (#2284). It applies only to PRs created after
//           DOCS_LINE_FROM_PR merged, so PRs open before the rule existed keep passing. The row always shows whether the rule is on; if
//           DOCS_LINE_FROM_PR is closed unmerged the rule could never start, so every PR fails until the constant names the PR that merged.
//   intent  the rows below start the same way when INTENT_FROM_PR merges (cutOver; 0 = not set, one `intent` row says they are off):
//     sections       the PR template's headings `## 왜`, `## 무엇을 바꿨나`, `## 먼저 볼 곳 · 위험한 곳`, `## 일부러 안 한 것`, `## Decisions`,
//                    `## 검증` are present and each is filled once HTML comments, bare bullets, guard lines and the generator footer are
//                    stripped (`없음` is an answer) (#3745).
//     release notes  a `.planning/releases/v<semver>.md` that gains `## 병합 결과` in this PR (the release-docs PR) has the table
//                    columns `사용자에게 무엇이 달라졌나` and `왜` filled on every row and a filled `## 일부러 안 한 것` (#3745, lead.md §Release spec),
//                    and the PR regenerates `.agents/conductor/hotspots.json`.
//     review         a non-light PR (tier.sh's full test: a non-test, non-.md path, old or new side, under conductor.json
//                    `lanes.tier_full_regex`; tier.sh's permission flag is not recomputed) needs a passing `Review: <role>
//                    <PASS|PASS-WITH-NITS> @<sha>` line (7–40 hex digits, any case). A PASS covers the head if it identifies
//                    the head or a commit with identical changed paths, before/after modes, and object IDs from its merge base.
//                    List receipts oldest first. Only a later PASS that covers the head closes a CHANGES-REQUIRED line.
//     exemptions     a `Revert` title skips review and tests (it restores reviewed, tested code); a dependabot[bot] PR skips sections,
//                    review and tests (the bot writes and rewrites its body). The rows say «not applicable» and why.
//     tests          a modified, removed or changed-and-renamed test file (tier.sh's test paths plus `test_*.py`, `*_test.py`) needs
//                    `바꾼 시험: <file — decision that changed>`; an added one needs `변이 증명: <what was broken → which test failed>` (#3746).
//   Body lines and sections are read after HTML comments are stripped, so a template placeholder is no answer.
// Blocking API inputs fail closed. PR workflow run counts are best-effort telemetry, never a verdict.
// Node builtins only (sparse checkout, no install). Needs GITHUB_TOKEN with pull-requests: read, issues: read and actions: read (for telemetry).
//
//   node .github/scripts/pr-guard.mjs              reads GITHUB_TOKEN, REPO (owner/name), PR_NUMBER; writes GITHUB_STEP_SUMMARY when set
//   node .github/scripts/pr-guard.mjs --self-test  pure decisions only, no network
//   node .github/scripts/pr-guard.mjs --local [--base <ref>] [--head <commit>] [--body-file <path> | --diff-only] [--title <text>] [--labels <a,b>]
//       --head: the commit judged (default HEAD); the pre-push hook passes each pushed sha.
//       --diff-only (the pre-push hook `.githooks/pre-push`; the PR body rows are CI's): the body rows (docs, sections, review,
//       tests) and offline scope show «not checked»; rows a body line or an owner label can still answer (size, a CI budget raise) show
//       «warn» and pass; only rows with no such escape fail (migration order, menu changelog, release notes, a deleted or invalid CI budget).
//       Before the push (#3355, .agents/conductor/steps/launch-verify.md): the same verdicts from git and the PR body you are about to send, so a guard failure
//       costs no CI run. Reads the diff from merge-base(<ref>, HEAD) (default origin/main) and the title from the last commit unless given.
//       Scope (GitHub issue milestones) and workflow run telemetry are CI-only; pass the labels you expect the PR to carry.
//       Inputs CI has and git lacks: issue milestones and tags are read from GitHub in CI; the docs line rule, and the intent rows once INTENT_FROM_PR is set, are applied as to a PR opened now (an older PR may be exempt in CI), and the CI
//       budget compares against the merge-base, not the PR's recorded base SHA. A difference there is decided by the CI run.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { parseDirectQueryHookAllowlist } from '../../tooling/eslint/src/no-direct-query-hook.js';

export const MAX_LINES = 400;
export const MAX_FILES = 40;
export const SIZE_LABEL = 'owner-ok:size';
export const EXCLUDED = /((^|\/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock)$|\/__snapshots__\/|\.snap$|^tooling\/sdk\/api\/|^packages\/sdk\/CHANGELOG\.md$|^\.agents\/conductor\/hotspots\.json$|^packages\/sdk\/contract-schemas\/schemas\/[^/]+\.json$|^apps\/platform-api\/migrations\/meta\/\d+_snapshot\.json$)/;
const SIZE_LINE = /^[ \t]*Size:[ \t]*(\S.*)$/m;
// The PR that introduced the docs line; its merge time is when the rule starts.
export const DOCS_LINE_FROM_PR = 3135;
const DOCS_LINE = /^[ \t]*고친 문서:[ \t]*(\S.*)$/m;
const DOCS_NONE = /^없음\s*—\s*\S/;
// The PR that introduced the intent rows (sections, release notes, review, tests); its merge time is when they start. 0 = not set
// yet, so the rows are off. The lead sets it to that PR's number in the PR itself before the merge.
export const INTENT_FROM_PR = 3774;
export const INTENT_SECTIONS = ['왜', '무엇을 바꿨나', '먼저 볼 곳 · 위험한 곳', '일부러 안 한 것', 'Decisions', '검증'];
const RELEASE_CHANGE_COLUMN = '사용자에게 무엇이 달라졌나';
const RELEASE_WHY_COLUMN = '왜';
const RELEASE_NOTES_FILE = /^\.planning\/releases\/v\d+\.\d+\.\d+\.md$/;
const MIGRATION_JOURNAL = 'apps/platform-api/migrations/meta/_journal.json';
const DIRECT_READ_ALLOWLISTS = [
  'packages/feature/bridge/direct-query-hook-allowlist.txt',
  'packages/feature/screens/src/lib/query/direct-query-hook-allowlist.txt',
];
// tier.sh's test and doc paths: a change only there is light (#3746). The tests row adds the Python test names.
const TIER_TEST = /(\/__tests__\/|\.test\.[cm]?[jt]sx?$|\.spec\.[cm]?[jt]sx?$)/;
const HOST_RUNTIME = /^packages\/host\/app-host\//;
const TEST_FILE = new RegExp(`${TIER_TEST.source}|(^|/)test_[^/]*\\.py$|_test\\.py$`);
const REVIEW_LINE = /^[ \t]*Review:[ \t]*(\S.*)$/gm;
const REVIEW_RECORD = /^(\S+)\s+(PASS|PASS-WITH-NITS|CHANGES-REQUIRED)\s+@([0-9a-fA-F]{7,40})(?:\s.*)?$/;
const CHANGED_TESTS_LINE = /^[ \t]*바꾼 시험:[ \t]*(\S.*)$/m;
const MUTATION_LINE = /^[ \t]*변이 증명:[ \t]*(\S.*)$/m;
const REVERT_TITLE = /^revert\b/i;
const BOT_AUTHORS = new Set(['dependabot[bot]']);

/** Rows that do not apply to a PR (#3746 review): a revert restores code that was reviewed and tested when it merged, so it needs no
 *  new review record or test lines; a dependency bot writes and rewrites its own body, so it needs no sections or review record
 *  (CI decides its merge). Values are the reasons the rows print. */
export function intentExemption({ title, author }) {
  if (BOT_AUTHORS.has(author)) return { sections: `${author} writes its own body`, review: `${author} PR`, tests: `${author} PR` };
  if (REVERT_TITLE.test(title ?? '')) return { review: 'a revert restores reviewed code', tests: 'a revert restores tested code' };
  return {};
}
/** A body row the pre-push hook cannot read without a PR (`--local --diff-only`). */
export const NOT_CHECKED = Object.freeze({ ok: true, notChecked: true });

/** --diff-only: a failing row that a body line or an owner label can still answer becomes a warning, since the PR body that would
 *  carry the answer does not exist yet (ship-pr.sh pushes before it opens the PR). Rows with no such escape keep failing. */
export function answerable(verdict, reason) {
  return verdict.ok ? verdict : { ...verdict, ok: true, warn: reason };
}

/** The job's verdict: every row ok (a warning or «not checked» row is ok). */
export function guardOk({ size, scope, budget, migration, directReads = [], menuChangelog, docs, intent }) {
  if (migration?.ok === false || directReads.some((verdict) => !verdict.ok)) return false;
  return size.ok && scope.ok && (budget?.ok ?? true) && menuChangelog.ok && docs.ok && intent.ok;
}

export function directReadAllowlistVerdict(path, base, head) {
  if (head === null) return { ok: false, detail: `Keep ${path} even when it is empty` };
  const current = parseDirectQueryHookAllowlist(head, path);
  if (base === null) return { ok: true, detail: `Seeded ${path}` };
  const previous = parseDirectQueryHookAllowlist(base, path);
  const increases = [...current].filter(([file, count]) => count > (previous.get(file) ?? 0));
  return increases.length === 0
    ? { ok: true, detail: `${path} preserves or reduces its exceptions` }
    : { ok: false, detail: `${path} raises or adds exceptions in ${increases.map(([file]) => file).join(', ')}` };
}

function directReadVerdicts(files, mergeBase, head) {
  const paths = DIRECT_READ_ALLOWLISTS.filter((path) =>
    files.some((file) => file.filename === path || file.previous_filename === path));
  if (!paths.length) return [];
  const base = mergeBase();
  const read = (ref, path) => git(['ls-tree', '--name-only', ref, '--', path]).trim()
    ? git(['show', `${ref}:${path}`])
    : null;
  return paths.map((path) => directReadAllowlistVerdict(path, read(base, path), read(head, path)));
}

function changedJournal(files) {
  return files.find((file) => file.filename === MIGRATION_JOURNAL || file.previous_filename === MIGRATION_JOURNAL);
}

export function migrationVerdict(base, head) {
  const fail = (detail) => ({ ok: false, detail });
  let before, after;
  try {
    before = JSON.parse(base)?.entries;
    after = JSON.parse(head)?.entries;
  } catch {
    return fail('malformed migration journal');
  }
  if (!Array.isArray(before) || !Array.isArray(after)) return fail('missing migration journal or entries');
  const shared = Math.min(before.length, after.length);
  if (!isDeepStrictEqual(before.slice(0, shared), after.slice(0, shared))) {
    return fail('sync with the latest base journal; append after its last entry, or remove only its tail (revert later migration PRs first, or fix forward with a new migration)');
  }
  if (after.length < before.length) {
    return { ok: true, detail: `revert: removes ${before.length - after.length} tail entries from ${before[shared].tag}` };
  }
  let previous = before.at(-1) ?? { idx: -1, when: -1 };
  for (const next of after.slice(before.length)) {
    if (next?.idx !== previous.idx + 1 || typeof next.tag !== 'string' ||
        !next.tag.startsWith(`${String(next.idx).padStart(4, '0')}_`)) {
      return fail('appended entries need consecutive indices and matching tag numbers');
    }
    if (!Number.isSafeInteger(next.when) || next.when <= previous.when) {
      return fail('appended entries need strictly increasing integer when values');
    }
    previous = next;
  }
  return { ok: true, detail: 'journal preserves the base and appends in order' };
}
const RELEASE_MILESTONE = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const BUDGET_FILE = '.github/ci-budget.json';
const BUDGET_LABEL = 'ci-budget-ok';
const INITIAL_BUDGET = { maxParallelPrJobs: 9, maxJobMinutes: 10 };

export function budgetVerdict(base, head, labels) {
  const valid = (budget) => budget && Object.keys(INITIAL_BUDGET).every((key) => Object.hasOwn(budget, key))
    && typeof budget.reason === 'string' && /^[^\r\n]+$/.test(budget.reason.trim())
    && Object.entries(budget).every(([key, value]) => key === 'reason' || (Number.isSafeInteger(value) && value > 0));
  if (!valid(head) || (base !== null && !valid(base))) return { ok: false, invalid: true, detail: 'missing or invalid CI budget' };
  const previous = base ?? INITIAL_BUDGET;
  const raised = Object.keys(head).filter((key) => key !== 'reason')
    .filter((key) => !Object.hasOwn(previous, key) || head[key] > previous[key])
    .map((key) => Object.hasOwn(previous, key) ? `${key} ${previous[key]} → ${head[key]}` : `${key} added at ${head[key]}`);
  if (raised.length === 0) return { ok: true, detail: 'no budget increase' };
  const approved = labels.includes(BUDGET_LABEL);
  return { ok: approved, detail: `${raised.join(', ')} · ${approved ? 'approved by' : 'requires'} \`${BUDGET_LABEL}\`` };
}

// The release-docs PR bumps either line in every consumer package (lead.md §Slice close step 1).
const RELEASE_LINE = /^[-+]\s*("version":\s*"[^"]*"|"ap":\s*\{\s*"sdk":\s*"[^"]*"\s*\}),?\s*$/;
const SDK_FRAGMENT = /^packages\/sdk\/changes\/[^/]+\.md$/;
// Menu packages: menus/<system>/<group> and platform/<feature> (tooling/changes/menus.mjs).
const MENU_ROOT = String.raw`(menus\/[^/]+\/[^/]+|platform\/[^/]+)`;
const MENU_FRAGMENT = new RegExp(`^${MENU_ROOT}\\/changes\\/[^/]+\\.md$`);
const MENU_RELEASE_FILE = new RegExp(`^${MENU_ROOT}\\/(package\\.json|CHANGELOG\\.md)$`);
const VERSION_DIFF = /^[-+]\s*"version":\s*"/;

/** Release mechanical change (#2654): a `package.json` whose only change is its `version` or `ap.sdk` range line, or a deleted SDK or menu change fragment. */
export function isReleaseMechanical(f) {
  if (f.status === 'removed' && (SDK_FRAGMENT.test(f.filename) || MENU_FRAGMENT.test(f.filename))) return true;
  if (!/(^|\/)package\.json$/.test(f.filename) || f.additions !== 1 || f.deletions !== 1 || typeof f.patch !== 'string') return false;
  const changed = f.patch.split('\n').filter((l) => /^[-+]/.test(l));
  return changed.length === 2 && changed.every((l) => RELEASE_LINE.test(l)) && changed[0].replace(/^-\s*"(\w+)".*/, '$1') === changed[1].replace(/^\+\s*"(\w+)".*/, '$1');
}

function versionLineTouched(file) {
  // GitHub omits the patch on a large diff. A version change we cannot see still fails.
  if (typeof file.patch !== 'string') return true;
  return file.patch.split('\n').some((line) => VERSION_DIFF.test(line));
}

/** A menu PR must not edit `version` or CHANGELOG.md unless it deletes one fragment of that same menu. A rename or move
 *  without content changes (no added or deleted lines) is not an edit. */
export function menuChangelogVerdict(files) {
  const folded = new Set();
  for (const file of files) {
    const match = file.status === 'removed' && MENU_FRAGMENT.exec(file.filename);
    if (match) folded.add(match[1]);
  }
  const menus = new Set();
  for (const file of files) {
    if (file.status === 'added' || file.status === 'removed') continue;
    const match = MENU_RELEASE_FILE.exec(file.filename);
    if (!match || folded.has(match[1])) continue;
    if (file.status === 'renamed' && (file.additions ?? 0) + (file.deletions ?? 0) === 0) continue;
    if (match[2] === 'package.json' && !versionLineTouched(file)) continue;
    menus.add(match[1]);
  }
  const list = [...menus].sort();
  return { ok: list.length === 0, menus: list };
}

/** Changed lines and files after exclusions; `over` is true when either cap is exceeded. An over-cap PR passes with the owner label or a `Size:` body line. */
export function sizeVerdict(files, labels, body = '') {
  const counted = files.filter((f) => !EXCLUDED.test(f.filename) && !(f.previous_filename && EXCLUDED.test(f.previous_filename)) && !isReleaseMechanical(f));
  const lines = counted.reduce((n, f) => n + (f.additions ?? 0) + (f.deletions ?? 0), 0);
  const over = lines > MAX_LINES || counted.length > MAX_FILES;
  const answer = (body ?? '').match(SIZE_LINE)?.[1]?.trim() ?? null;
  const waived = over && (labels.includes(SIZE_LABEL) || answer !== null);
  return { lines, files: counted.length, excluded: files.length - counted.length, over, answer, waived, ok: !over || waived };
}

/** Issue numbers a PR closes: closing keywords in the body (comma/and lists too) and the conventional `type(#n …)` title scope. */
export function closingIssues(title, body) {
  const out = new Set();
  for (const m of (body ?? '').matchAll(/(?:close|closes|closed|fix|fixes|fixed|resolve|resolves|resolved)\s*:?\s+((?:#\d+(?:\s*(?:,|and)?\s*)?)+)/gi)) {
    for (const n of m[1].matchAll(/#(\d+)/g)) out.add(Number(n[1]));
  }
  const scope = (title ?? '').match(/^\w+\(((?:#\d+[\s,]*)+)\)/);
  if (scope) for (const n of scope[1].matchAll(/#(\d+)/g)) out.add(Number(n[1]));
  return [...out].sort((a, b) => a - b);
}

/** Scope from GitHub issue milestones: each closed issue needs an OPEN `v<major>.<minor>.<patch>` milestone with no existing tag. */
export function scopeVerdict({ closes, issues = new Map(), tags = [], prCreatedAt } = {}) {
  if (closes.length === 0) return { ok: true, empty: true, details: [] };
  const tagged = new Set(tags);
  let ok = true;
  const details = [];
  for (const n of closes) {
    const entry = issues.get(n);
    if (!entry || entry.notFound) {
      ok = false;
      details.push(`#${n} is not an issue (404 not found)`);
      continue;
    }
    if (entry.isPullRequest) {
      ok = false;
      details.push(`#${n} is a pull request, not an issue`);
      continue;
    }
    const ms = entry.milestone;
    if (!ms) {
      ok = false;
      details.push(`#${n} has no milestone (the lead sets the release milestone)`);
      continue;
    }
    if (!RELEASE_MILESTONE.test(ms.title)) {
      ok = false;
      details.push(`#${n} milestone \`${ms.title}\` is not a release milestone \`v<major>.<minor>.<patch>\` (the lead sets the release milestone)`);
      continue;
    }
    if (ms.state !== 'open') {
      ok = false;
      details.push(`#${n} milestone \`${ms.title}\` is closed (the lead sets the release milestone)`);
      continue;
    }
    if (tagged.has(ms.title)) {
      ok = false;
      details.push(`#${n} milestone \`${ms.title}\` is already tagged (the lead sets the release milestone)`);
      continue;
    }
    let latest = null;
    for (const e of entry.events ?? []) {
      if (e?.event === 'milestoned' && e.milestone?.title === ms.title && typeof e.created_at === 'string') {
        const time = Date.parse(e.created_at);
        if (Number.isFinite(time) && (!latest || time >= latest.time)) latest = { event: e, time };
      }
    }
    const setBy = latest ? (latest.event.actor?.login || 'unknown') : null;
    const setAt = latest ? latest.event.created_at : null;
    const afterOpen = Boolean(latest && prCreatedAt && latest.time > Date.parse(prCreatedAt));
    const who = latest ? `set by ${setBy} at ${setAt}${afterOpen ? ', after the PR was opened' : ''}` : 'set by unknown';
    details.push(`#${n} (${ms.title}, ${who})`);
  }
  return { ok, empty: false, details };
}

function labelsNote(size) {
  return size.answer ? `, Size: ${size.answer}` : `, waived by \`${SIZE_LABEL}\``;
}

/**
 * Whether a rule that starts when a PR merges applies to a PR created at `createdAt`: `since` is the start PR's merge time (null while
 * it is unmerged or not set), `startClosed` is true when it closed unmerged. 'dead' means the rule can never start, so every PR fails
 * until the constant names the PR that merged; 'pending' and 'before' are off, so PRs opened before the rule keep passing.
 */
export function cutOver({ createdAt, since, startClosed = false }) {
  if (!since) return startClosed ? 'dead' : 'pending';
  return createdAt < since ? 'before' : 'on';
}

function offNote(state, fromPr, constant) {
  if (state === 'pending') return fromPr ? `off until #${fromPr} merges` : `off: ${constant} is not set yet`;
  if (state === 'dead') return `#${fromPr} closed unmerged, so the rule can never start: set ${constant} to the PR that merged it`;
  return `off: this PR was opened before #${fromPr} merged`;
}

// The template's placeholders are HTML comments; a line or section left at its placeholder is no answer.
const stripComments = (text) => (text ?? '').replace(/<!--[\s\S]*?-->/g, '');
const lineAnswer = (body, pattern) => stripComments(body).match(pattern)?.[1]?.trim() ?? null;

/** `since` is DOCS_LINE_FROM_PR's merge time, or null while it is unmerged; `startClosed` is true when that PR is closed. */
export function docsVerdict({ body, createdAt, since, startClosed = false }) {
  const state = cutOver({ createdAt, since, startClosed });
  if (state !== 'on') return { ok: state !== 'dead', applies: false, state };
  const answer = lineAnswer(body, DOCS_LINE);
  const ok = answer !== null && (!answer.startsWith('없음') || DOCS_NONE.test(answer));
  return { ok, applies: true, answer };
}

/** Level-2 sections of a Markdown text: heading text → the lines up to the next `#` or `##` heading. */
function sections(markdown) {
  const out = new Map();
  let current = null;
  for (const line of markdown.split('\n')) {
    const heading = /^(#{1,2})\s+(.*?)\s*$/.exec(line);
    if (heading) {
      current = heading[1] === '##' ? heading[2] : null;
      if (current !== null) out.set(current, '');
    } else if (current !== null) out.set(current, `${out.get(current)}${line}\n`);
  }
  return out;
}

// A section holding only bullets, checkboxes, guard lines (including legacy Round cap lines) or the generator footer says nothing.
const NOT_CONTENT = /^\s*(?:[-*]\s*\[[ xX]\]|(?:Size|Round cap|고친 문서|Review|바꾼 시험|변이 증명|규칙):.*$|🤖 Generated with .*$)/gm;
const hasText = (text) => /[^\s\-*]/.test((text ?? '').replace(NOT_CONTENT, ''));

/** The PR template's fixed sections (#3745): each heading present and its section filled once comments are stripped. */
export function sectionsVerdict(body) {
  const found = sections(stripComments(body));
  const missing = INTENT_SECTIONS.filter((h) => !found.has(h));
  const empty = INTENT_SECTIONS.filter((h) => found.has(h) && !hasText(found.get(h)));
  return { ok: missing.length === 0 && empty.length === 0, missing, empty };
}

const splitRow = (line) => line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map((cell) => cell.trim());
const MERGED = /^## 병합 결과\s*$/m;
export const HOTSPOTS_FILE = '.agents/conductor/hotspots.json';

/**
 * Release notes (#3745): a `.planning/releases/v<semver>.md` that gains its `## 병합 결과` section in this PR (the release-docs PR) has a
 * table with the columns `사용자에게 무엇이 달라졌나` and `왜`, both filled on every row, and a filled `## 일부러 안 한 것` (`없음` is an
 * answer). Notes written before this PR are not re-checked. That PR also regenerates HOTSPOTS_FILE: the file names the commit it was made from
 * (`ref`) and that commit's date (`until`), so a file with the base's `ref` or an earlier date is from an earlier release. `pairs`: the PR's changed release files,
 * `{ name, base, head }` texts (null when absent); `lists`: the two texts of HOTSPOTS_FILE. Base texts are those at the PR's merge base.
 */
export function releaseNotesVerdict(pairs, lists = { base: null, head: null }) {
  const targets = pairs.filter((p) => p.head !== null && MERGED.test(p.head) && !(p.base !== null && MERGED.test(p.base)));
  const problems = [];
  for (const { name, head } of targets) {
    const found = sections(stripComments(head));
    const table = (found.get('병합 결과') ?? '').split('\n').filter((l) => l.trim().startsWith('|'));
    const columns = table.length ? splitRow(table[0]) : [];
    const change = columns.indexOf(RELEASE_CHANGE_COLUMN);
    const why = columns.indexOf(RELEASE_WHY_COLUMN);
    if (change < 0 || why < 0) problems.push(`${name}: the \`## 병합 결과\` table needs the columns \`${RELEASE_CHANGE_COLUMN}\` and \`${RELEASE_WHY_COLUMN}\``);
    else {
      const rows = table.slice(1).filter((l) => !/^\s*\|?[\s:|-]+$/.test(l)).map(splitRow);
      if (rows.length === 0) problems.push(`${name}: the \`## 병합 결과\` table has no rows`);
      for (const row of rows) {
        const blank = [[change, RELEASE_CHANGE_COLUMN], [why, RELEASE_WHY_COLUMN]].filter(([i]) => !/[^\s—–-]/.test(row[i] ?? '')).map(([, c]) => c);
        if (blank.length) problems.push(`${name}: row ${row[0]} has no ${blank.join(', ')}`);
      }
    }
    if (!hasText(found.get('일부러 안 한 것'))) problems.push(`${name}: no filled \`## 일부러 안 한 것\` (\`없음\` is an answer)`);
  }
  const madeFrom = (text) => { try { return JSON.parse(text) ?? {}; } catch { return {}; } };
  const [was, now] = [madeFrom(lists.base), madeFrom(lists.head)];
  // Two releases can come out on one day, so an equal date is fine.
  if (targets.length && (!now.ref || now.ref === was.ref || (now.until ?? '') < (was.until ?? ''))) {
    problems.push(`${HOTSPOTS_FILE} is stale: run \`bash tooling/scripts/release-close.sh hotspots\` and commit the file`);
  }
  return { ok: problems.length === 0, files: targets.map((t) => t.name), problems };
}

/** `lanes.tier_full_regex` from the conductor settings (included in the policy step's sparse checkout). */
export function loadFullRegex() {
  return new RegExp(JSON.parse(readFileSync(new URL('../../.agents/conductor/conductor.json', import.meta.url), 'utf8')).lanes.tier_full_regex);
}

/** Like tier.sh, except that even an unchanged-content rename can break host runtime exports or imports. */
export function nonLightPaths(files, fullRegex) {
  const out = new Set();
  for (const f of files) {
    const pureRename = f.status === 'renamed' && (f.additions ?? 0) + (f.deletions ?? 0) === 0;
    for (const path of [f.previous_filename, f.filename]) {
      if (path && (!pureRename || HOST_RUNTIME.test(path)) && !/\.md$/.test(path) && !TIER_TEST.test(path) && fullRegex.test(path)) out.add(path);
    }
  }
  return [...out];
}

const reviewRecords = (body) => [...stripComments(body).matchAll(REVIEW_LINE)].map((m) => REVIEW_RECORD.exec(m[1].trim())).filter(Boolean);

/** Body order records verdict chronology. The engine owns reviewer independence. */
export function reviewVerdict({ body, files, fullRegex, history, exempt }) {
  const full = nonLightPaths(files, fullRegex);
  if (exempt) return { ok: true, full, exempt };
  const offBranch = [];
  const unfetched = [];
  const stale = [];
  let blocker = null;
  let answer = null;
  for (const [record, , verdict, ref] of reviewRecords(body)) {
    if (verdict === 'CHANGES-REQUIRED') {
      blocker = record;
      answer = null;
      continue;
    }
    const resolved = history.resolve(ref.toLowerCase());
    const status = typeof resolved === 'string' || !resolved ? (resolved ? 'resolved' : 'refused') : resolved.status;
    const sha = typeof resolved === 'string' ? resolved : resolved?.sha;
    if (status === 'unfetched') unfetched.push(ref);
    else if (status !== 'resolved' || !sha) offBranch.push(ref);
    else if (!history.coversHead(sha)) stale.push(ref);
    else {
      blocker = null;
      answer = record;
    }
  }
  return { ok: !blocker && (full.length === 0 || answer !== null), full, answer, offBranch, unfetched, stale, blocker };
}

/** Test changes (#3746): a modified, removed or changed-and-renamed test file needs `바꾼 시험: <file — decision>`, an added one
 *  `변이 증명: <what was broken → which test failed>`. */
export function testsVerdict({ body, files, exempt }) {
  if (exempt) return { ok: true, changed: [], added: [], exempt };
  const isTest = (path) => Boolean(path) && TEST_FILE.test(path);
  const added = files.filter((f) => (f.status === 'added' || f.status === 'copied') && isTest(f.filename)).map((f) => f.filename);
  const changed = files.filter((f) => f.status !== 'added' && f.status !== 'copied' && (isTest(f.filename) || isTest(f.previous_filename))
    && !(f.status === 'renamed' && (f.additions ?? 0) + (f.deletions ?? 0) === 0)).map((f) => f.filename);
  const changedAnswer = lineAnswer(body, CHANGED_TESTS_LINE);
  const mutationAnswer = lineAnswer(body, MUTATION_LINE);
  return { ok: (changed.length === 0 || changedAnswer !== null) && (added.length === 0 || mutationAnswer !== null), changed, added, changedAnswer, mutationAnswer };
}

/** The rows that start when INTENT_FROM_PR merges (#3745 #3746): one verdict, off as a whole until then. `body` null = no PR body
 *  (--diff-only): sections are not checked and the caller passes NOT_CHECKED for review and tests. */
export function intentVerdict({ state, body, releaseNotes, review, tests, exempt = {} }) {
  if (state !== 'on') return { ok: state !== 'dead', state };
  const sectionRow = body === null ? NOT_CHECKED : exempt.sections ? { ok: true, exempt: exempt.sections } : sectionsVerdict(body);
  return { ok: sectionRow.ok && releaseNotes.ok && review.ok && tests.ok, state, sections: sectionRow, releaseNotes, review, tests };
}

/** The exit line's part for the intent rows: `intent=off` or `intent=dead` while the rows are off, else one flag per row. */
function intentFlags(intent) {
  if (intent.state !== 'on') return `intent=${intent.state === 'dead' ? 'dead' : 'off'}`;
  return ['sections', 'releaseNotes', 'review', 'tests'].map((k) => `${k === 'releaseNotes' ? 'release-notes' : k}=${intent[k].notChecked ? 'unchecked' : intent[k].ok}`).join(' ');
}

const cell = (text) => text.replaceAll('|', '\\|');

const unchecked = (name) => `| ${name} | not checked | no PR body (--diff-only) |`;

function intentRows(intent, mark) {
  if (intent.state !== 'on') return [`| intent | ${mark(intent.ok)} | ${offNote(intent.state, INTENT_FROM_PR, 'INTENT_FROM_PR')} (sections, release notes, review, tests) |`];
  const { sections: s, releaseNotes: r, review: v, tests: t } = intent;
  const na = (name, why) => `| ${name} | ok | not applicable: ${why} |`;
  const rows = [s.notChecked ? unchecked('sections') : s.exempt ? na('sections', s.exempt) : `| sections | ${mark(s.ok)} | ${s.ok ? `${INTENT_SECTIONS.length} fixed sections filled` : [...s.missing.map((h) => `missing \`## ${h}\``), ...s.empty.map((h) => `empty \`## ${h}\``)].join(', ')} |`];
  if (r.files.length) rows.push(`| release notes | ${mark(r.ok)} | ${r.ok ? `${r.files.join(', ')}: fixed parts filled` : cell(r.problems.join('; '))} |`);
  const missing = v.offBranch?.length ? `; unknown commit: ${v.offBranch.map((sha) => `@${sha}`).join(' ')} (unavailable on GitHub). Review a pushed commit or record a passing review at the head` : '';
  const unfetched = v.unfetched?.length ? `; ${v.unfetched.map((sha) => `@${sha}`).join(' ')} (commit exists on GitHub but could not be fetched; rerun the job)` : '';
  const stale = v.stale?.length ? `; stale review: ${v.stale.map((sha) => `@${sha}`).join(' ')}` : '';
  if (v.notChecked) rows.push(unchecked('review'));
  else if (v.exempt) rows.push(na('review', v.exempt));
  else if (v.blocker) rows.push(`| review | FAIL | unresolved newer \`Review: ${cell(v.blocker)}\`; record a later passing review that covers the head and the blocker${missing}${unfetched}${stale} |`);
  else if (v.full.length === 0) rows.push(`| review | ok | light: no change under tier_full_regex |`);
  else {
    const where = `full (${v.full[0]}${v.full.length > 1 ? ` +${v.full.length - 1}` : ''})`;
    const detail = v.answer ? `Review: ${cell(v.answer)}` : `no passing \`Review: <role> <PASS\\|PASS-WITH-NITS> @<sha>\` line covering the head${missing}${unfetched}${stale}`;
    rows.push(`| review | ${mark(v.ok)} | ${where}: ${detail} |`);
  }
  if (t.notChecked) rows.push(unchecked('tests'));
  else if (t.exempt) rows.push(na('tests', t.exempt));
  else {
    const parts = [];
    if (t.changed.length) parts.push(t.changedAnswer ? `바꾼 시험: ${cell(t.changedAnswer)}` : `changed ${t.changed.join(', ')} without \`바꾼 시험:\``);
    if (t.added.length) parts.push(t.mutationAnswer ? `변이 증명: ${cell(t.mutationAnswer)}` : `added ${t.added.join(', ')} without \`변이 증명:\``);
    rows.push(`| tests | ${mark(t.ok)} | ${parts.join('; ') || 'no test file changed or added'} |`);
  }
  return rows;
}

export function summarize({ size, workflowRuns, scope, budget, migration, directReads = [], labelEvents, menuChangelog, docs, intent }) {
  const mark = (ok) => (ok ? 'ok' : 'FAIL');
  const markOf = (v) => (v.warn ? 'warn' : mark(v.ok));
  const warned = (v) => (v.warn ? `; warn: ${v.warn}` : '');
  const scopeRow = scope.notChecked
    ? `| scope | not checked | ${scope.reason ?? 'offline (--diff-only)'} |`
    : `| scope | ${mark(scope.ok)} | ${scope.empty ? 'closes nothing' : cell(scope.details.join('; '))} |`;
  const rows = [
    `| size | ${markOf(size)} | ${size.lines} lines, ${size.files} files (cap ${MAX_LINES}/${MAX_FILES}; ${size.excluded} generated/snapshot/lockfile/release-mechanical excluded)${size.waived ? (labelsNote(size)) : ''}${warned(size)} |`,
    scopeRow,
  ];
  if (workflowRuns !== undefined) rows.push(`| PR workflow runs | telemetry | ${workflowRuns ?? 'unavailable'} (not a push or review count) |`);
  if (docs?.notChecked) rows.push(unchecked('docs'));
  else if (docs) {
    const detail = docs.applies === false ? offNote(docs.state, DOCS_LINE_FROM_PR, 'DOCS_LINE_FROM_PR') : (docs.answer === null
      ? 'no `고친 문서:` line at the line start of the PR body'
      : `고친 문서: ${docs.answer.replaceAll('|', '\\|')}${docs.ok ? '' : ' (없음 needs `— <reason>`)'}`);
    rows.push(`| docs | ${mark(docs.ok)} | ${detail} |`);
  }
  if (budget) rows.push(`| CI budget | ${markOf(budget)} | ${budget.detail}${warned(budget)} |`);
  if (migration) rows.push(`| migration order | ${mark(migration.ok)} | ${migration.detail} |`);
  for (const verdict of directReads) rows.push(`| legacy direct reads | ${mark(verdict.ok)} | ${cell(verdict.detail)} |`);
  if (menuChangelog) {
    const detail = menuChangelog.ok
      ? 'version and CHANGELOG change only when that menu deletes a fragment'
      : `${menuChangelog.menus.join(', ')} changes version or CHANGELOG without a deleted fragment (menus/AGENTS.md)`;
    rows.push(`| menu changelog | ${mark(menuChangelog.ok)} | ${detail} |`);
  }
  if (intent) rows.push(...intentRows(intent, mark));
  const events = labelEvents.length ? labelEvents.map((e) => `- \`${e.label}\` applied by ${e.actor} at ${e.at}`).join('\n') : '- none';
  return `## PR guard\n\n| check | verdict | detail |\n| --- | --- | --- |\n${rows.join('\n')}\n\nOwner labels:\n${events}\n`;
}

/** The PR files API shape from `git diff -z --name-status -M` and `git diff -z --numstat -M` over the same range (same order).
 *  NUL-separated output keeps paths unquoted. Binary files count zero lines, as GitHub reports them. `patches` maps a path to its
 *  unified diff when the caller has it (see `hunks`). */
export function gitFiles(nameStatus, numstat, patches = {}) {
  const kind = { A: 'added', D: 'removed', M: 'modified', T: 'modified', R: 'renamed', C: 'copied' };
  const names = nameStatus.split('\0');
  const statuses = [];
  for (let i = 0; i < names.length && names[i] !== '';) {
    const code = names[i];
    const two = code[0] === 'R' || code[0] === 'C';
    statuses.push(two ? { code, previous: names[i + 1], filename: names[i + 2] } : { code, filename: names[i + 1] });
    i += two ? 3 : 2;
  }
  const nums = numstat.split('\0');
  const counts = [];
  for (let i = 0; i < nums.length && nums[i] !== '';) {
    const [additions, deletions, path] = nums[i].split('\t');
    counts.push([additions, deletions].map((n) => (n === '-' ? 0 : Number(n))));
    i += path === '' ? 3 : 1; // a rename lists its two paths as the next two fields
  }
  assert.equal(statuses.length, counts.length, 'name-status and numstat list different files');
  return statuses.map(({ code, previous, filename }, i) => {
    const file = { filename, status: kind[code[0]] ?? 'modified', additions: counts[i][0], deletions: counts[i][1] };
    if (previous !== undefined) file.previous_filename = previous;
    if (Object.hasOwn(patches, filename)) file.patch = patches[filename];
    return file;
  });
}

/** The hunks of a `git diff` text, without the `diff --git`/`---`/`+++` headers: the `patch` the PR files API returns. */
export function hunks(diff) {
  const lines = diff.split('\n');
  const start = lines.findIndex((line) => line.startsWith('@@'));
  return start < 0 ? '' : lines.slice(start).filter((line) => !line.startsWith('\\ ')).join('\n').replace(/\n$/, '');
}

async function selfTest() {
  const currentBudget = { maxParallelPrJobs: 9, maxJobMinutes: 10, reason: 'Fixture budget.' };
  assert.equal(budgetVerdict(currentBudget, currentBudget, []).ok, true);
  assert.equal(budgetVerdict(null, currentBudget, []).ok, true);
  assert.equal(budgetVerdict(currentBudget, { ...currentBudget, maxParallelPrJobs: 8 }, []).ok, true);
  assert.equal(budgetVerdict(currentBudget, { ...currentBudget, maxParallelPrJobs: 10 }, []).ok, false);
  assert.equal(budgetVerdict(currentBudget, { ...currentBudget, maxJobMinutes: 11 }, ['ci-budget-ok']).ok, true);
  assert.equal(budgetVerdict(currentBudget, null, ['ci-budget-ok']).ok, false);
  const extended = { ...currentBudget, maxRunnerMinutes: 90 };
  assert.equal(budgetVerdict(currentBudget, extended, []).ok, false);
  assert.equal(budgetVerdict(currentBudget, extended, ['ci-budget-ok']).ok, true);
  assert.equal(budgetVerdict(null, extended, []).ok, false);
  assert.equal(budgetVerdict(extended, { ...extended, maxRunnerMinutes: 80 }, []).ok, true);
  assert.equal(budgetVerdict({ ...extended, maxRunnerMinutes: '90' }, extended, ['ci-budget-ok']).ok, false);
  assert.equal(budgetVerdict(currentBudget, { ...extended, maxRunnerMinutes: 0 }, ['ci-budget-ok']).ok, false);
  const f = (filename, additions, deletions, previous_filename) => ({ filename, additions, deletions, previous_filename });
  // size
  assert.deepEqual(sizeVerdict([f('a.ts', 10, 5), f('pnpm-lock.yaml', 900, 0), f('x/__snapshots__/a.snap', 50, 0), f('tooling/sdk/api/ui.md', 70, 0), f('packages/sdk/CHANGELOG.md', 20, 0), f('packages/sdk/contract-schemas/schemas/chartConfig.json', 130, 0), f('apps/platform-api/migrations/meta/0024_snapshot.json', 28729, 0)], []), { lines: 15, files: 1, excluded: 6, over: false, answer: null, waived: false, ok: true });
  assert.equal(sizeVerdict([f('apps/platform-api/migrations/meta/_journal.json', 8, 0), f('apps/platform-api/migrations/0024_x.sql', 30, 0)], []).files, 2, 'the migration SQL and journal count');
  assert.equal(sizeVerdict([f(HOTSPOTS_FILE, 309, 228)], []).lines, 0, 'the generated hotspots list does not count');
  assert.equal(sizeVerdict([f('a.ts', 401, 0)], []).ok, false);
  assert.equal(sizeVerdict([f('a.ts', 400, 0)], []).ok, true);
  assert.equal(sizeVerdict([f('a.test.ts', 300, 101)], []).ok, false, 'tests count');
  assert.equal(sizeVerdict(Array.from({ length: 41 }, (_, i) => f(`f${i}.ts`, 1, 0)), []).ok, false);
  assert.equal(sizeVerdict(Array.from({ length: 40 }, (_, i) => f(`f${i}.ts`, 1, 0)), []).ok, true);
  assert.deepEqual(sizeVerdict([f('a.ts', 401, 0)], [SIZE_LABEL]), { lines: 401, files: 1, excluded: 0, over: true, answer: null, waived: true, ok: true });
  assert.deepEqual(sizeVerdict([f('a.ts', 401, 0)], [], 'x\nSize: lead — one surface, tests are half\ny'), { lines: 401, files: 1, excluded: 0, over: true, answer: 'lead — one surface, tests are half', waived: true, ok: true });
  assert.equal(sizeVerdict([f('a.ts', 401, 0)], [], 'Size:   ').ok, false, 'an empty size answer is no answer');
  assert.equal(sizeVerdict([f('a.ts', 401, 0)], [], 'Page size: 25').ok, false, 'the line must start with Size:');
  assert.equal(sizeVerdict([f('b.ts', 1, 0, 'tooling/sdk/api/old.md')], []).files, 0, 'a rename out of an excluded path stays excluded');
  // release mechanical changes (#2654): a version-only package.json bump and a deleted SDK change fragment
  const bump = (filename, patch) => ({ filename, additions: 1, deletions: 1, status: 'modified', patch });
  const versionOnly = '@@ -2,3 +2,3 @@\n   "name": "@ap/x",\n-  "version": "0.44.0",\n+  "version": "0.45.0",\n   "private": true,';
  const fragment = (n) => ({ filename: `packages/sdk/changes/${n}.md`, additions: 0, deletions: 4, status: 'removed' });
  const release = [...Array.from({ length: 34 }, (_, i) => bump(`menus/s/m${i}/package.json`, versionOnly)), ...Array.from({ length: 20 }, (_, i) => fragment(i)), f('.planning/README.md', 30, 10)];
  assert.deepEqual(sizeVerdict(release, []), { lines: 40, files: 1, excluded: 54, over: false, answer: null, waived: false, ok: true }, 'release-docs PR fits the caps');
  assert.equal(sizeVerdict([bump('menus/s/m/package.json', '@@ -5 +5 @@\n-    "react": "18.2.0"\n+    "react": "18.3.1"')], []).files, 1, 'a dependency change counts');
  assert.equal(sizeVerdict([{ ...bump('menus/s/m/package.json', versionOnly.replace('+  "version"', '+  "ap": {},\n+  "version"')), additions: 2 }], []).files, 1, 'a version bump mixed with another change counts');
  assert.equal(sizeVerdict([{ ...bump('menus/s/m/package.json', versionOnly), patch: undefined }], []).files, 1, 'no patch (GitHub omits large diffs) counts');
  assert.equal(sizeVerdict([bump('menus/s/m/package.json', '@@ -2,3 +2,3 @@\n   "version": "0.1.1",\n-  "ap": { "sdk": ">=0.43.0 <0.44.0" },\n+  "ap": { "sdk": ">=0.44.0 <0.45.0" },\n   "type": "module",')], []).files, 0, 'an ap.sdk range bump is mechanical (#2636)');
  assert.equal(sizeVerdict([bump('menus/s/m/package.json', '@@ -2 +2 @@\n-  "version": "0.1.1",\n+  "ap": { "sdk": ">=0.44.0 <0.45.0" },')], []).files, 1, 'swapping one release line for another counts');
  assert.equal(sizeVerdict([{ ...fragment(1), status: 'added', additions: 4, deletions: 0 }], []).files, 1, 'an added change fragment counts');
  assert.equal(sizeVerdict([{ ...fragment(1), filename: 'packages/sdk/changes/sub/1.md' }], []).files, 1, 'only top-level fragments');
  assert.equal(sizeVerdict([{ ...fragment('4934-strip'), status: 'removed' }], []).files, 0, 'a deleted <issue>-<name>.md SDK fragment is release-mechanical');
  // closing refs
  assert.deepEqual(closingIssues('fix(#2632): x', 'Closes #2632'), [2632]);
  assert.deepEqual(closingIssues('feat(ui): x', 'Closes #2619 #2621\n\nFixes #7, #8 and #9'), [7, 8, 9, 2619, 2621]);
  assert.deepEqual(closingIssues('fix(#2619 #2621): x', ''), [2619, 2621]);
  assert.deepEqual(closingIssues('fix(main): x', 'Part of #2643. See #2534.'), []);
  assert.deepEqual(closingIssues('chore: x', 'closes: #12'), [12]);
  // scope verdict (release milestone)
  const guardBase = { size: sizeVerdict([], []), scope: scopeVerdict({ closes: [] }), labelEvents: [] };
  const msIssue = (title, state = 'open', events = []) => ({ milestone: title === null ? null : { title, state }, events });
  const msEvent = (title, login, created_at) => ({ event: 'milestoned', milestone: { title }, actor: { login }, created_at });
  const issueMap = (...pairs) => new Map(pairs);
  assert.deepEqual(scopeVerdict({ closes: [] }), { ok: true, empty: true, details: [] }, 'closes nothing passes');
  assert.match(summarize({ ...guardBase, scope: scopeVerdict({ closes: [] }) }), /\| scope \| ok \| closes nothing \|/);
  {
    const ev = [msEvent('v0.69.0', 'oldlead', '2026-12-20T00:00:00Z'), msEvent('v0.70.0', 'lead1', '2026-12-27T00:00:00Z'), msEvent('v0.70.0', 'lead2', '2026-12-28T00:00:00Z')];
    const inScope = scopeVerdict({ closes: [5004], issues: issueMap([5004, msIssue('v0.70.0', 'open', ev)]), tags: ['v0.69.0', 'v0.70.0-rc.1', 'sdk-v0.70.0'], prCreatedAt: '2026-12-29T00:00:00Z' });
    assert.equal(inScope.ok, true, 'open untagged semver milestone is in scope; prerelease and sdk tags do not close it');
    const rowText = summarize({ ...guardBase, scope: inScope });
    assert.match(rowText, /\| scope \| ok \| #5004 \(v0\.70\.0, set by lead2 at 2026-12-28T00:00:00Z\) \|/);
    assert.doesNotMatch(rowText, /after the PR was opened/);
  }
  {
    const afterPr = scopeVerdict({ closes: [5004], issues: issueMap([5004, msIssue('v0.70.0', 'open', [msEvent('v0.70.0', 'lead2', '2026-12-29T01:00:00Z')])]), tags: [], prCreatedAt: '2026-12-29T00:00:00Z' });
    assert.equal(afterPr.ok, true, 'milestone set after PR opened still passes');
    assert.match(summarize({ ...guardBase, scope: afterPr }), /\| scope \| ok \| #5004 \(v0\.70\.0, set by lead2 at 2026-12-29T01:00:00Z, after the PR was opened\) \|/);
  }
  {
    const noEvent = scopeVerdict({ closes: [5004], issues: issueMap([5004, msIssue('v0.70.0', 'open', [msEvent('v0.69.0', 'oldlead', '2026-12-20T00:00:00Z'), msEvent('v0.70.0', 'badtime', 'not-a-date')])]), tags: [] });
    assert.equal(noEvent.ok, true, 'missing or unusable milestoned event for current milestone stays ok');
    assert.match(summarize({ ...guardBase, scope: noEvent }), /\| scope \| ok \| #5004 \(v0\.70\.0, set by unknown\) \|/);
  }
  {
    const twoOpen = scopeVerdict({
      closes: [5004, 5005],
      issues: issueMap([5004, msIssue('v0.70.0', 'open', [msEvent('v0.70.0', 'lead1', '2026-12-28T00:00:00Z')])], [5005, msIssue('v0.71.0', 'open', [msEvent('v0.71.0', 'lead2', '2026-12-28T01:00:00Z')])]),
      tags: ['v0.70.0-rc.1', 'sdk-v0.70.0'],
      prCreatedAt: '2026-12-29T00:00:00Z',
    });
    assert.equal(twoOpen.ok, true, 'two issues of two open releases pass');
    assert.match(summarize({ ...guardBase, scope: twoOpen }), /\| scope \| ok \| #5004 \(v0\.70\.0, set by lead1 at 2026-12-28T00:00:00Z\); #5005 \(v0\.71\.0, set by lead2 at 2026-12-28T01:00:00Z\) \|/);
    const oneTagged = scopeVerdict({
      closes: [5004, 5005],
      issues: issueMap([5004, msIssue('v0.70.0', 'open')], [5005, msIssue('v0.71.0', 'open')]),
      tags: ['v0.70.0'],
    });
    assert.equal(oneTagged.ok, false, 'two issues with one in a tagged release fails');
    assert.match(summarize({ ...guardBase, scope: oneTagged }), /\| scope \| FAIL \| #5004 milestone `v0\.70\.0` is already tagged.*#5005 \(v0\.71\.0/);
  }
  {
    const noMs = scopeVerdict({ closes: [5004], issues: issueMap([5004, msIssue(null)]), tags: [] });
    assert.equal(noMs.ok, false, 'no milestone fails');
    assert.match(summarize({ ...guardBase, scope: noMs }), /\| scope \| FAIL \| #5004 has no milestone \(the lead sets the release milestone\) \|/);
    const nonSemver = scopeVerdict({ closes: [5004], issues: issueMap([5004, msIssue('M7 backlog')]), tags: [] });
    assert.equal(nonSemver.ok, false, 'non-semver milestone title fails');
    assert.match(summarize({ ...guardBase, scope: nonSemver }), /\| scope \| FAIL \| #5004 milestone `M7 backlog` is not a release milestone `v<major>\.<minor>\.<patch>` \(the lead sets the release milestone\) \|/);
    const closedMs = scopeVerdict({ closes: [5004], issues: issueMap([5004, msIssue('v0.70.0', 'closed')]), tags: [] });
    assert.equal(closedMs.ok, false, 'closed milestone fails');
    assert.match(summarize({ ...guardBase, scope: closedMs }), /\| scope \| FAIL \| #5004 milestone `v0\.70\.0` is closed \(the lead sets the release milestone\) \|/);
    const taggedMs = scopeVerdict({ closes: [5004], issues: issueMap([5004, msIssue('v0.70.0', 'open')]), tags: ['v0.70.0'] });
    assert.equal(taggedMs.ok, false, 'tagged milestone fails');
    assert.match(summarize({ ...guardBase, scope: taggedMs }), /\| scope \| FAIL \| #5004 milestone `v0\.70\.0` is already tagged \(the lead sets the release milestone\) \|/);
    const notFound = scopeVerdict({ closes: [9999], issues: issueMap([9999, { notFound: true }]), tags: [] });
    assert.equal(notFound.ok, false, '404 issue fails');
    assert.match(summarize({ ...guardBase, scope: notFound }), /\| scope \| FAIL \| #9999 is not an issue/);
    const isPr = scopeVerdict({ closes: [9998], issues: issueMap([9998, { isPullRequest: true }]), tags: [] });
    assert.equal(isPr.ok, false, 'PR number fails');
    assert.match(summarize({ ...guardBase, scope: isPr }), /\| scope \| FAIL \| #9998 is a pull request, not an issue/);
  }
  // summary renders every row
  const text = summarize({ size: sizeVerdict([f('a.ts', 401, 0)], []), workflowRuns: 4, scope: scopeVerdict({ closes: [1], issues: issueMap([1, msIssue(null)]), tags: [] }), labelEvents: [] });
  assert.match(text, /\| size \| FAIL \| 401 lines/);
  assert.match(summarize({ size: sizeVerdict([f('a.ts', 401, 0)], [], 'Size: lead — simple'), scope: scopeVerdict({ closes: [] }), labelEvents: [] }), /\| size \| ok \| 401 lines.*Size: lead — simple \|/);
  assert.match(text, /\| PR workflow runs \| telemetry \| 4 /);
  assert.match(text, /\| scope \| FAIL \| #1 has no milestone/);
  const menuFragment = (n) => ({ filename: `menus/mars/hw-time/changes/${n}.md`, additions: 0, deletions: 3, status: 'removed' });
  const versionPatch = '@@ -3 +3 @@\n-  "version": "0.11.34",\n+  "version": "0.11.35",\n';
  const row = (filename, status, patch, additions = 1, deletions = 1) => ({ filename, status, patch, additions, deletions });
  const menuOk = (files) => menuChangelogVerdict(files).ok;
  assert.equal(sizeVerdict([menuFragment(3113)], []).files, 0, 'a deleted menu change fragment is release-mechanical');
  assert.equal(sizeVerdict([menuFragment('4934-strip')], []).files, 0, 'a deleted <issue>-<name>.md menu fragment is release-mechanical');
  assert.equal(menuOk([row('menus/mars/hw-time/CHANGELOG.md', 'modified', '@@\n-a\n+b\n'), menuFragment('4934-strip')]), true, 'a deleted <issue>-<name>.md fragment marks the release fold');
  assert.equal(sizeVerdict([{ ...menuFragment(1), filename: 'menus/mars/changes/1.md' }], []).files, 1, 'only fragments inside a menu package');
  assert.equal(sizeVerdict([{ ...menuFragment(1), status: 'added', additions: 3, deletions: 0 }], []).files, 1, 'an added menu fragment counts');
  assert.deepEqual(menuChangelogVerdict([row('menus/mars/hw-time/package.json', 'modified', versionPatch)]).menus, ['menus/mars/hw-time']);
  assert.equal(menuOk([row('menus/mars/hw-time/CHANGELOG.md', 'modified', '@@\n-a\n+b\n')]), false);
  assert.equal(menuOk([row('menus/mars/hw-time/package.json', 'modified', versionPatch), row('menus/mars/hw-time/CHANGELOG.md', 'modified', '@@\n-a\n+b\n'), menuFragment(3113)]), true, 'a deleted fragment marks the release fold');
  assert.equal(menuOk([row('menus/mars/hw-time/CHANGELOG.md', 'modified', '@@\n-a\n+b\n'), { filename: 'menus/bravo/metrics/changes/1.md', status: 'removed', additions: 0, deletions: 2 }]), false, 'another menu fragment does not cover this one');
  assert.equal(menuOk([row('menus/mars/hw-time/package.json', 'added', versionPatch, 20, 0), row('menus/mars/hw-time/CHANGELOG.md', 'added', '@@\n+## 0.1.0\n', 10, 0)]), true, 'an added menu');
  assert.equal(menuOk([row('menus/mars/hw-time/package.json', 'removed', versionPatch, 0, 20), row('menus/mars/hw-time/CHANGELOG.md', 'removed', '@@\n-## 0.1.0\n', 0, 10)]), true, 'a removed menu');
  assert.equal(menuOk([row('menus/mars/hw-time/package.json', 'modified', '@@ -5 +5 @@\n-  "ap": { "sdk": ">=0.49.0 <0.50.0" },\n+  "ap": { "sdk": ">=0.50.0 <0.51.0" },\n')]), true, 'an ap.sdk-only package.json change');
  assert.equal(menuOk([row('menus/mars/hw-time/package.json', 'modified', '@@ -20 +20 @@\n-    "react": "19.0.0"\n+    "react": "19.1.0"\n')]), true, 'a dependency change is not a version bump');
  assert.equal(menuOk([{ filename: 'menus/mars/hw-time/package.json', status: 'modified', additions: 1, deletions: 1 }]), false, 'no patch fails closed');
  const moved = (filename) => ({ filename, previous_filename: filename.replace('mars', 'bravo'), status: 'renamed', additions: 0, deletions: 0 });
  assert.equal(menuOk([moved('menus/mars/hw-time/package.json'), moved('menus/mars/hw-time/CHANGELOG.md')]), true, 'moving a menu without edits');
  assert.equal(menuOk([{ ...moved('menus/mars/hw-time/package.json'), additions: 1, deletions: 1, patch: versionPatch }]), false, 'a move that bumps the version');
  assert.deepEqual(menuChangelogVerdict([row('platform/home/CHANGELOG.md', 'modified', '@@\n-a\n+b\n')]).menus, ['platform/home']);
  assert.equal(menuOk([row('platform/home/CHANGELOG.md', 'modified', '@@\n-a\n+b\n'), { filename: 'platform/home/changes/2.md', status: 'removed', additions: 0, deletions: 2 }]), true);
  assert.equal(sizeVerdict([{ filename: 'platform/home/changes/2.md', status: 'removed', additions: 0, deletions: 2 }], []).files, 0);
  assert.match(summarize({ size: sizeVerdict([], []), scope: scopeVerdict({ closes: [] }), labelEvents: [], menuChangelog: menuChangelogVerdict([row('menus/mars/hw-time/CHANGELOG.md', 'modified', '@@\n-a\n+b\n')]) }), /\| menu changelog \| FAIL \| menus\/mars\/hw-time .*menus\/AGENTS\.md/);
  const docsAt = (body, createdAt = '2026-12-02T00:00:00Z', since = '2026-12-01T00:00:00Z') => docsVerdict({ body, createdAt, since });
  assert.equal(docsAt('no line', '2026-12-02T00:00:00Z', null).ok, true, 'rule off until DOCS_LINE_FROM_PR merges');
  assert.equal(docsAt('no line', '2026-11-30T00:00:00Z').ok, true, 'a PR opened before the rule passes');
  assert.equal(docsAt('no line').ok, false);
  assert.equal(docsAt('고친 문서: docs/contract/layout.md').ok, true);
  assert.equal(docsAt('x\n  고친 문서: 없음 — 테스트만 바꿈\n').ok, true);
  assert.equal(docsAt('고친 문서: 없음').ok, false, '없음 needs a reason');
  assert.equal(docsAt('고친 문서: <!-- 고친 소유 문서들 -->\n').ok, false, 'the template placeholder is no answer');
  assert.equal(docsAt('- 고친 문서: docs/a.md').ok, false, 'the line starts the line, not a bullet');
  assert.match(summarize({ ...guardBase, docs: docsAt('고친 문서: 없음') }), /\| docs \| FAIL \| 고친 문서: 없음 \(없음 needs/);
  assert.match(summarize({ ...guardBase, docs: docsAt('', '2026-11-30T00:00:00Z') }), /\| docs \| ok \| off: this PR was opened before #3135 merged \|/);
  assert.match(summarize({ ...guardBase, docs: docsAt('', undefined, null) }), /\| docs \| ok \| off until #3135 merges \|/, 'the off state is visible');
  const dead = docsVerdict({ body: '고친 문서: docs/a.md', createdAt: '2026-12-02T00:00:00Z', since: null, startClosed: true });
  assert.equal(dead.ok, false, 'a start PR closed unmerged fails every PR');
  assert.match(summarize({ ...guardBase, docs: dead }), /\| docs \| FAIL \| #3135 closed unmerged/);
  assert.match(summarize({ ...guardBase, docs: docsAt('- 고친 문서: docs/a.md') }), /no `고친 문서:` line at the line start/);
  // Rule cut-over (#3745): one helper for every rule that starts when a PR merges.
  assert.equal(cutOver({ createdAt: '2026-12-02T00:00:00Z', since: null }), 'pending');
  assert.equal(cutOver({ createdAt: '2026-12-02T00:00:00Z', since: null, startClosed: true }), 'dead');
  assert.equal(cutOver({ createdAt: '2026-11-30T00:00:00Z', since: '2026-12-01T00:00:00Z' }), 'before');
  assert.equal(cutOver({ createdAt: '2026-12-02T00:00:00Z', since: '2026-12-01T00:00:00Z' }), 'on');
  // Intent sections (#3745): every fixed heading present and filled once comments are stripped.
  const filled = '## 왜\n사용자 문제\n\n## 무엇을 바꿨나\n- a\n\n## 먼저 볼 곳 · 위험한 곳\n- b.ts\n\n## 일부러 안 한 것\n없음\n\n## Decisions\n- c\n\n## 검증\n- d\n';
  assert.deepEqual(sectionsVerdict(filled), { ok: true, missing: [], empty: [] });
  assert.deepEqual(sectionsVerdict(filled.replace('## 왜\n사용자 문제\n', '')).missing, ['왜'], 'a missing heading fails');
  assert.deepEqual(sectionsVerdict(filled.replace('사용자 문제', '<!-- 사용자에게 보이는 문제 -->')).empty, ['왜'], 'a section left at its placeholder is empty');
  assert.deepEqual(sectionsVerdict(filled.replace('- b.ts', '-')).empty, ['먼저 볼 곳 · 위험한 곳'], 'a bare bullet is empty');
  assert.equal(sectionsVerdict(filled.replace('## 검증', '<!-- ## 검증 -->')).ok, false, 'a heading inside a comment is no heading');
  assert.equal(sectionsVerdict(filled.replace('## Decisions\n- c', '## Decisions\n### 범위\n- c')).ok, true, 'a subheading is section content');
  assert.deepEqual(sectionsVerdict(filled.replace('- a\n', '고친 문서: 없음 — 테스트만\n')).empty, ['무엇을 바꿨나'], 'a guard line is not section content');
  assert.deepEqual(sectionsVerdict(filled.replace('- d\n', '<!-- 돌린 검사 -->\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)\n')).empty, ['검증'], 'the generator footer is not content');
  assert.deepEqual(sectionsVerdict(readFileSync(new URL('../pull_request_template.md', import.meta.url), 'utf8')), { ok: false, missing: [], empty: INTENT_SECTIONS }, 'the template has every heading and fills none');
  // Release notes (#3745): a release file that gains `## 병합 결과` in this PR carries the fixed parts.
  const notes = (rows, notDone = '## 일부러 안 한 것\n\n- #9 — 다음 릴리스\n') => `# v0.62.0\n\n## 범위\n- #1\n\n## 병합 결과\n\n| PR | 이슈 | 사용자에게 무엇이 달라졌나 | 왜 |\n| --- | --- | --- | --- |\n${rows}\n\n${notDone}`;
  const goodNotes = notes('| #10 | #1 | 표가 줄었다 | 소유자 요청 |');
  const madeFrom = (ref, until = '2026-12-20') => `{"ref":"${ref}","until":"${until}","files":{}}\n`;
  const lists = { base: madeFrom('old'), head: madeFrom('new') };
  const releaseOf = (head, base = '# v0.62.0\n\n## 범위\n- #1\n', texts = lists) => releaseNotesVerdict([{ name: '.planning/releases/v0.62.0.md', base, head }], texts);
  assert.deepEqual(releaseOf(goodNotes), { ok: true, files: ['.planning/releases/v0.62.0.md'], problems: [] });
  assert.equal(releaseOf(goodNotes, goodNotes.replace('표가 줄었다', '')).files.length, 0, 'an edit to notes written before this PR is not checked');
  // The release-docs PR carries hotspots.json regenerated for this release.
  const old = madeFrom('old');
  for (const texts of [undefined, { base: old, head: old }, { base: old, head: `${old}\n` }, { base: old, head: null }, { base: old, head: 'not json' }, { base: old, head: '{}' }, { base: old, head: '{"until":"2026-12-30"}' }, { base: old, head: madeFrom('older', '2026-12-10') }]) {
    const stale = releaseNotesVerdict([{ name: '.planning/releases/v0.62.0.md', base: null, head: goodNotes }], texts);
    assert.equal(stale.ok, false, 'release notes without a regenerated hotspots.json fail');
    assert.match(stale.problems.join(), /hotspots\.json is stale.*release-close\.sh hotspots/, 'the message names the command');
  }
  assert.equal(releaseOf(goodNotes, undefined, { base: null, head: old }).ok, true, 'the first list of a repository is new');
  assert.equal(releaseOf('# v0.62.0\n\n## 범위\n- #1\n- #2\n', undefined, { base: old, head: old }).ok, true, 'a scope edit needs no lists');
  assert.equal(releaseOf(goodNotes, goodNotes.replace('표가 줄었다', ''), { base: old, head: old }).ok, true, 'a later edit of the notes needs no lists');
  assert.equal(releaseNotesVerdict([]).ok, true, 'no release file in the PR');
  assert.equal(releaseOf('# v0.62.0\n\n## 범위\n- #1\n- #2\n').files.length, 0, 'a scope edit adds no notes');
  assert.match(releaseOf(goodNotes.replace('| 사용자에게 무엇이 달라졌나 | 왜 |', '| 바뀐 내용 |').replace('| --- | --- | --- | --- |', '| --- | --- | --- |').replace('| 표가 줄었다 | 소유자 요청 |', '| 표가 줄었다 |')).problems.join(), /columns/, 'the old one-column table fails');
  assert.match(releaseOf(notes('| #10 | #1 | 표가 줄었다 |  |')).problems.join(), /#10.*왜/, 'an empty why cell fails');
  assert.match(releaseOf(notes('| #10 | #1 | 표가 줄었다 | — |')).problems.join(), /#10.*왜/, 'a dash is no reason');
  assert.match(releaseOf(notes('| #10 | #1 | 표가 줄었다 | 이유', '')).problems.join(), /일부러 안 한 것/, 'a missing not-done section fails');
  assert.match(releaseOf(notes('| #10 | #1 | 표가 줄었다 | 이유 |', '## 일부러 안 한 것\n\n<!-- 없으면 없음 -->\n')).problems.join(), /일부러 안 한 것/, 'an empty not-done section fails');
  assert.equal(releaseOf(notes('| #10 | #1 | 표가 줄었다 | 이유 |', '## 일부러 안 한 것\n\n없음\n')).ok, true, '없음 is an answer');
  assert.match(releaseOf(notes('')).problems.join(), /no rows/, 'a table without rows fails');
  assert.equal(releaseOf(notes('| #10 \\| #11 | #1 | 표 \\| 차트 | 이유 |')).ok, true, 'an escaped pipe stays inside its cell');
  assert.equal(releaseOf(notes('| #10 | #1 | 표 \\| 차트 |  |')).ok, false, 'an escaped pipe does not shift an empty why cell');
  // Review and test rows (#3746).
  const fullRegex = loadFullRegex();
  assert.equal(fullRegex.test('packages/sdk/ui/src/a.ts'), true, 'conductor.json lanes.tier_full_regex loads');
  const src = (filename, status = 'modified', extra = {}) => ({ filename, status, additions: 3, deletions: 1, ...extra });
  assert.deepEqual(nonLightPaths([src('packages/sdk/ui/src/a.ts')], fullRegex), ['packages/sdk/ui/src/a.ts']);
  const hostEntry = 'packages/host/app-host/src/start.tsx';
  assert.deepEqual(nonLightPaths([src(hostEntry)], fullRegex), [hostEntry], 'the host entrypoint stays reviewed without hotspot promotion');
  assert.deepEqual(nonLightPaths([src('packages/sdk/ui/src/__tests__/a.test.ts'), src('packages/sdk/ui/README.md'), src('site/x/a.ts')], fullRegex), [], 'tests, docs and paths outside the full regex are light');
  assert.deepEqual(nonLightPaths([src('site/x/a.ts', 'renamed', { previous_filename: 'packages/sdk/ui/src/a.ts' })], fullRegex), ['packages/sdk/ui/src/a.ts'], 'the old side of a rename counts');
  assert.deepEqual(nonLightPaths([src('site/x/a.ts', 'renamed', { previous_filename: 'packages/sdk/ui/src/a.ts', additions: 0, deletions: 0 })], fullRegex), [], 'a pure rename is light, as in tier.sh');
  const fullFiles = [src('apps/platform-web/src/a.ts')];
  const commits = ['0123456789abcdef0123456789abcdef01234567', 'fedcba9876543210fedcba9876543210fedcba98'];
  const history = {
    resolve: (ref) => commits.find((sha) => sha.startsWith(ref)),
    coversHead: (sha) => sha === commits.at(-1),
  };
  const reviewOf = (body, files = fullFiles) => reviewVerdict({ body, files, fullRegex, history });
  const unresolvedReview = 'Review: review-final PASS @0123456\nReview: review-recheck CHANGES-REQUIRED @fedcba9';
  assert.equal(reviewOf(unresolvedReview).ok, false, 'a newer unresolved CHANGES-REQUIRED overrides a PASS');
  assert.equal(reviewOf('').ok, false, 'a full PR without a Review line fails');
  assert.equal(reviewOf('Review: review-final PASS @0123456').ok, false, 'an unreviewed behavior-changing commit cannot inherit a PASS');
  assert.equal(reviewOf('Review: review-final PASS-WITH-NITS @fedcba9876543210fedcba9876543210fedcba98').ok, true, 'a full sha');
  assert.equal(reviewOf('Review: review-final CHANGES-REQUIRED @0123456 round 1\nReview: review-final PASS @fedcba9 round 2').ok, true, 'a head review closes an earlier blocker');
  assert.equal(reviewOf('Review: review-final PASS @abcdef0').ok, false, 'a sha that is no commit of the PR fails');
  assert.equal(reviewOf('Review: review-final PASS @012345').ok, false, 'six hex digits are too short');
  assert.equal(reviewOf('Review: review-final LGTM @0123456').ok, false, 'an unknown verdict fails');
  assert.equal(reviewOf('Review: PASS @0123456').ok, false, 'the role is required');
  assert.equal(reviewOf('<!-- Review: review-final PASS @0123456 -->').ok, false, 'the template placeholder is no line');
  assert.equal(reviewOf('', [src('site/x/a.ts')]).ok, true, 'a light PR needs no Review line');
  assert.equal(reviewOf('Review: review-final CHANGES-REQUIRED @0123456').ok, false, 'a CHANGES-REQUIRED record alone does not pass');
  assert.equal(reviewOf('Review: review-final CHANGES-REQUIRED @0123456').blocker, 'review-final CHANGES-REQUIRED @0123456');
  assert.equal(reviewOf('Review: review-final PASS @ABCDEF9').ok, false, 'case is ignored, and ABCDEF9 is still no commit');
  assert.equal(reviewOf('Review: review-final PASS @FEDCBA9').ok, true, 'an uppercase sha matches');
  assert.deepEqual(intentExemption({ title: 'Revert "feat(#1): x"' }), { review: 'a revert restores reviewed code', tests: 'a revert restores tested code' });
  assert.deepEqual(intentExemption({ title: 'feat(#1): revert x' }), {}, 'only a title that starts with Revert');
  assert.equal(intentExemption({ title: 'Bump x', author: 'dependabot[bot]' }).sections, 'dependabot[bot] writes its own body');
  assert.equal(reviewVerdict({ body: '', files: fullFiles, fullRegex, history, exempt: 'a revert restores reviewed code' }).ok, true, 'a revert needs no Review line');
  assert.equal(testsVerdict({ body: '', files: [src('a/__tests__/b.test.ts', 'removed')], exempt: 'a revert restores tested code' }).ok, true, 'nor test lines');
  const testsOf = (body, files) => testsVerdict({ body, files });
  assert.equal(testsOf('', [src('packages/x/src/a.ts')]).ok, true, 'no test file');
  assert.equal(testsOf('', [src('packages/x/src/__tests__/a.test.ts')]).ok, false, 'a modified test needs 바꾼 시험');
  assert.equal(testsOf('바꾼 시험: a.test.ts — 기본값이 바뀜(#1)', [src('packages/x/src/__tests__/a.test.ts')]).ok, true);
  assert.equal(testsOf('', [src('packages/x/src/__tests__/a.test.ts', 'removed')]).ok, false, 'a removed test needs 바꾼 시험');
  assert.equal(testsOf('', [src('packages/x/__tests__/b.test.ts', 'renamed', { previous_filename: 'packages/x/src/b.test.ts' })]).ok, false, 'a rename with changes needs 바꾼 시험');
  assert.equal(testsOf('', [src('packages/x/__tests__/b.test.ts', 'renamed', { previous_filename: 'packages/x/src/b.test.ts', additions: 0, deletions: 0 })]).ok, true, 'a pure move does not');
  assert.equal(testsOf('', [src('packages/x/src/fixture.ts', 'renamed', { previous_filename: 'packages/x/src/__tests__/fixture.ts' })]).ok, false, 'a test moved out of __tests__ with changes needs 바꾼 시험');
  assert.equal(testsOf('', [src('packages/x/src/__tests__/a.test.ts', 'added')]).ok, false, 'an added test needs 변이 증명');
  assert.equal(testsOf('변이 증명: 경계 <=를 <로 → a.test.ts «limit» 실패', [src('packages/x/src/__tests__/a.test.ts', 'added')]).ok, true);
  assert.equal(testsOf('바꾼 시험: x — y', [src('packages/x/src/__tests__/a.test.ts', 'added')]).ok, false, 'the other line does not answer');
  assert.equal(testsOf('변이 증명: <!-- 무엇을 깨뜨림 -->', [src('packages/x/src/__tests__/a.test.ts', 'added')]).ok, false, 'the placeholder is no answer');
  for (const path of ['apps/platform-e2e/tests/a.spec.ts', 'ops/platform-api/tests/test_jobs.py', 'ops/x/jobs_test.py', 'tooling/scripts/quality-report.test.mjs']) {
    assert.equal(testsOf('', [src(path, 'added')]).ok, false, `${path} is a test file`);
  }
  assert.equal(testsOf('', [src('ops/x/testing.py', 'added'), src('docs/test_plan.md', 'added')]).ok, true, 'not test files');
  const quiet = { review: reviewOf('', []), tests: testsOf('', []) };
  const intentFull = (body, extra = {}) => intentVerdict({ ...quiet, state: 'on', body, releaseNotes: releaseNotesVerdict([]), ...extra });
  assert.equal(intentFull(filled, { review: reviewOf('') }).ok, false, 'a failing review row fails the intent rows');
  assert.equal(intentFull(filled, { tests: testsOf('', [src('a/__tests__/b.test.ts', 'added')]) }).ok, false);
  assert.match(summarize({ ...guardBase, intent: intentFull(filled, { review: reviewOf('Review: review-final PASS @abcdef0') }) }), /\| review \| FAIL \| full \(apps\/platform-web\/src\/a\.ts\): no passing `Review: .*unknown commit: @abcdef0/);
  assert.match(summarize({ ...guardBase, intent: intentFull(filled, { review: reviewOf('Review: review-final PASS @fedcba9') }) }), /\| review \| ok \| full .*Review: review-final PASS @fedcba9 \|/);
  assert.match(summarize({ ...guardBase, intent: intentFull(filled) }), /\| review \| ok \| light: no change under tier_full_regex \|/);
  assert.match(summarize({ ...guardBase, intent: intentFull(filled, { review: reviewOf('Review: r CHANGES-REQUIRED @0123456') }) }), /\| review \| FAIL \| unresolved newer `Review: r CHANGES-REQUIRED @0123456`/);
  assert.equal(reviewOf(`${unresolvedReview}\nReview: r PASS-WITH-NITS @fedcba9`).ok, true, 'a later same-SHA pass closes the blocker');
  assert.equal(reviewOf(`${unresolvedReview}\nReview: r PASS @abcdef0`).ok, false, 'an off-PR pass cannot close a blocker');
  assert.equal(reviewOf(unresolvedReview.replace('@fedcba9', '@abcdef0')).ok, false, 'rebasing does not erase a recorded blocker');
  assert.equal(reviewOf(unresolvedReview, [src('site/x/a.ts')]).ok, false, 'a recorded blocker applies even on a light path');
  assert.equal(reviewOf(unresolvedReview.replace('@fedcba9', '@0123456')).ok, false, 'a later review can block the same SHA');
  assert.equal(reviewOf('Review: r CHANGES-REQUIRED @abcdef0\nReview: r PASS @fedcba9').ok, true, 'a head PASS closes an unresolvable blocker');
  const reviewed = intentFull(filled, { review: reviewOf('Review: r PASS @fedcba9') });
  const fourRuns = { ...guardBase, workflowRuns: 4, intent: reviewed, menuChangelog: menuChangelogVerdict([]),
    docs: docsVerdict({ body: '고친 문서: 없음 — 시험', createdAt: '2026-01-02', since: '2026-01-01' }) };
  assert.equal(guardOk(fourRuns), true, 'four PR workflow runs cannot block an otherwise valid PR');
  assert.equal(guardOk({ ...fourRuns, workflowRuns: null }), true, 'unavailable telemetry cannot block a PR');
  assert.equal(guardOk({ ...fourRuns, intent: intentFull(filled, { review: reviewOf(unresolvedReview) }) }), false,
    'a newer blocker fails the full guard even with a prior pass');
  assert.equal(guardOk({ ...fourRuns, intent: intentFull(filled, { review: reviewOf('Review: r PASS @0123456') }) }), false,
    'four-run PR with an unreviewed round-2 fix fails, even without a recorded blocker');
  assert.equal(reviewOf('Review: r CHANGES-REQUIRED @fedcba9\nReview: r PASS @0123456').ok, false,
    'a stale PASS listed later cannot close a blocker');
  const barrel = 'packages/host/app-host/src/index.ts';
  const manifest = 'packages/host/app-host/package.json';
  const renamedHostEntry = 'packages/host/app-host/src/start-app-host.tsx';
  const hostRename = src(renamedHostEntry, 'renamed', { previous_filename: hostEntry, additions: 0, deletions: 0 });
  assert.ok(nonLightPaths([
    hostRename,
    src(barrel),
  ], fullRegex).includes(barrel), 'renaming start.tsx and rewiring the host barrel is never light');
  assert.deepEqual(nonLightPaths([src(manifest)], fullRegex), [manifest], 'host package exports stay reviewed');
  assert.deepEqual(nonLightPaths([hostRename], fullRegex), [hostEntry, renamedHostEntry], 'an unchanged-content host rename alone stays reviewed');
  const bot = intentExemption({ title: 'Bump x', author: 'dependabot[bot]' });
  const botRows = summarize({ ...guardBase, intent: intentVerdict({ state: 'on', body: '', exempt: bot, releaseNotes: releaseNotesVerdict([]),
    review: reviewVerdict({ body: '', files: fullFiles, fullRegex, history, exempt: bot.review }), tests: testsVerdict({ body: '', files: [], exempt: bot.tests }) }) });
  for (const row of ['sections', 'review', 'tests']) assert.match(botRows, new RegExp(`\\| ${row} \\| ok \\| not applicable: dependabot`), `${row} is exempt for the bot`);
  assert.match(summarize({ ...guardBase, intent: intentFull(filled, { tests: testsOf('', [src('a/__tests__/b.test.ts'), src('a/__tests__/c.test.ts', 'added')]) }) }), /\| tests \| FAIL \| changed a\/__tests__\/b\.test\.ts without `바꾼 시험:`; added a\/__tests__\/c\.test\.ts without `변이 증명:` \|/);
  // --diff-only (pre-push without a PR): body rows are not checked, diff rows still decide.
  const diffOnly = summarize({ ...guardBase, docs: NOT_CHECKED, intent: intentVerdict({ state: 'on', body: null, releaseNotes: releaseOf(notes('| #10 | #1 | 표가 줄었다 |  |')), review: NOT_CHECKED, tests: NOT_CHECKED }) });
  for (const row of ['docs', 'sections', 'review', 'tests']) assert.match(diffOnly, new RegExp(`\\| ${row} \\| not checked \\| no PR body \\(--diff-only\\) \\|`), `${row} is a body row`);
  assert.match(diffOnly, /\| release notes \| FAIL \|/, 'release notes are read from the diff');
  // --diff-only never fails a row a body line or an owner label can still answer: it warns (the PR body does not exist yet).
  const bigDiff = answerable(sizeVerdict([f('a.ts', 401, 0)], []), 'a `Size:` line or `owner-ok:size` can answer');
  assert.equal(bigDiff.ok, true, 'a >400-line diff-only push passes');
  assert.match(summarize({ ...guardBase, size: bigDiff }), /\| size \| warn \| 401 lines.*; warn: a `Size:` line or `owner-ok:size` can answer \|/);
  assert.equal(answerable(sizeVerdict([f('a.ts', 4, 0)], []), 'x').warn, undefined, 'a passing row stays ok');
  const scopeNotChecked = { ok: true, notChecked: true, reason: 'offline (--diff-only)' };
  assert.match(summarize({ ...guardBase, scope: scopeNotChecked }), /\| scope \| not checked \| offline \(--diff-only\) \|/);
  const raised = budgetVerdict(currentBudget, { ...currentBudget, maxJobMinutes: 11 }, []);
  assert.equal(answerable(raised, '`ci-budget-ok` can answer').ok, true, 'a budget raise warns');
  const broken = budgetVerdict(currentBudget, null, []);
  assert.equal(broken.invalid, true);
  assert.equal((broken.invalid ? broken : answerable(broken, 'x')).ok, false, 'a deleted or invalid budget still fails');
  const menuFail = menuChangelogVerdict([row('menus/mars/hw-time/CHANGELOG.md', 'modified', '@@\n-a\n+b\n')]);
  assert.equal(guardOk({ size: bigDiff, scope: scopeNotChecked, budget: answerable(raised, 'x'), menuChangelog: menuFail, docs: NOT_CHECKED, intent: { ok: true } }), false, 'menu changelog still fails diff-only');
  assert.equal(guardOk({ size: bigDiff, scope: scopeNotChecked, budget: undefined, menuChangelog: menuChangelogVerdict([]), docs: NOT_CHECKED, intent: { ok: true } }), true);
  assert.equal(intentVerdict({ state: 'on', body: null, releaseNotes: releaseNotesVerdict([]), review: NOT_CHECKED, tests: NOT_CHECKED }).ok, true);
  // The intent rows are one off row until INTENT_FROM_PR merges, then one row each.
  const intentOn = intentVerdict({ ...quiet, state: 'on', body: filled, releaseNotes: releaseNotesVerdict([]) });
  assert.equal(intentOn.ok, true);
  assert.equal(intentVerdict({ ...quiet, state: 'on', body: '', releaseNotes: releaseNotesVerdict([]) }).ok, false, 'an empty body fails once the rule is on');
  for (const state of ['pending', 'before']) assert.equal(intentVerdict({ ...quiet, state, body: '', releaseNotes: releaseOf(notes('')) }).ok, true, `${state}: off`);
  assert.equal(intentVerdict({ ...quiet, state: 'dead', body: filled, releaseNotes: releaseNotesVerdict([]) }).ok, false, 'dead: every PR fails');
  assert.match(summarize({ ...guardBase, intent: intentVerdict({ ...quiet, state: 'pending', body: '', releaseNotes: releaseNotesVerdict([]) }) }), new RegExp(`\\| intent \\| ok \\| off until #${INTENT_FROM_PR} merges`));
  assert.equal(offNote('pending', 0, 'INTENT_FROM_PR'), 'off: INTENT_FROM_PR is not set yet');
  assert.match(summarize({ ...guardBase, intent: intentVerdict({ ...quiet, state: 'before', body: '', releaseNotes: releaseNotesVerdict([]) }) }), new RegExp(`\\| intent \\| ok \\| off: this PR was opened before #${INTENT_FROM_PR} merged`));
  assert.match(summarize({ ...guardBase, intent: intentVerdict({ ...quiet, state: 'dead', body: '', releaseNotes: releaseNotesVerdict([]) }) }), new RegExp(`\\| intent \\| FAIL \\| #${INTENT_FROM_PR} closed unmerged`));
  assert.match(summarize({ ...guardBase, intent: intentVerdict({ ...quiet, state: 'on', body: filled.replace('## 왜\n사용자 문제\n', ''), releaseNotes: releaseNotesVerdict([]) }) }), /\| sections \| FAIL \| missing `## 왜`/);
  assert.match(summarize({ ...guardBase, intent: intentOn }), /\| sections \| ok \| 6 fixed sections filled \|/);
  assert.match(summarize({ ...guardBase, intent: intentVerdict({ ...quiet, state: 'on', body: filled, releaseNotes: releaseOf(notes('| #10 | #1 | 표가 줄었다 |  |')) }) }), /\| release notes \| FAIL \| \.planning\/releases\/v0\.62\.0\.md: /);
  // --local reads the same file shape from git (#3355).
  const local = gitFiles('M\0packages/sdk/ui/src/a.ts\0A\0menus/x/y/src/__tests__/b.test.ts\0D\0packages/sdk/changes/12.md\0R090\0old/c.png\0new/c.png\0',
    '10\t2\tpackages/sdk/ui/src/a.ts\x005\t0\tmenus/x/y/src/__tests__/b.test.ts\x000\t3\tpackages/sdk/changes/12.md\x00-\t-\t\x00old/c.png\x00new/c.png\x00', { 'packages/sdk/ui/src/a.ts': '@@\n-a\n+b' });
  assert.deepEqual(local, [
    { filename: 'packages/sdk/ui/src/a.ts', status: 'modified', additions: 10, deletions: 2, patch: '@@\n-a\n+b' },
    { filename: 'menus/x/y/src/__tests__/b.test.ts', status: 'added', additions: 5, deletions: 0 },
    { filename: 'packages/sdk/changes/12.md', status: 'removed', additions: 0, deletions: 3 },
    { filename: 'new/c.png', status: 'renamed', additions: 0, deletions: 0, previous_filename: 'old/c.png' },
  ]);
  assert.equal(sizeVerdict(local, []).lines, 17, 'the deleted SDK fragment is release-mechanical');
  assert.throws(() => gitFiles('M\0a\0', ''), /different files/);
  assert.deepEqual(gitFiles('M\0menus/한글 x/package.json\0', '1\t1\tmenus/한글 x/package.json\0').map((f) => f.filename), ['menus/한글 x/package.json'], 'NUL output keeps paths unquoted');
  // Real `git diff` text: the headers are not changed lines, so a one-line version bump stays release-mechanical (review C2).
  const gitBump = 'diff --git a/menus/x/y/package.json b/menus/x/y/package.json\nindex 1..2 100644\n--- a/menus/x/y/package.json\n+++ b/menus/x/y/package.json\n@@ -2,3 +2,3 @@\n   "name": "@ap/y",\n-  "version": "0.1.0",\n+  "version": "0.1.1",\n   "private": true\n';
  assert.equal(isReleaseMechanical({ filename: 'menus/x/y/package.json', status: 'modified', additions: 1, deletions: 1, patch: hunks(gitBump) }), true);
  assert.equal(isReleaseMechanical({ filename: 'menus/x/y/package.json', status: 'modified', additions: 1, deletions: 1, patch: gitBump }), false, 'raw headers would count');
  assert.equal(hunks('diff --git a/x b/x\nnew mode 100755\n'), '', 'a mode-only change has no hunk');
  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => ({ ok: false, status: 404, text: () => Promise.reject(new Error('body stream aborted')) });
    assert.equal(await api('/repos/fake/repo/contents/missing.md', { raw: true }), null, 'an expected 404 on an optional raw read returns null before reading the body');
  } finally {
    globalThis.fetch = origFetch;
  }
  localSelfTest();
  const e0 = { idx: 0, when: 10, tag: '0000_first' };
  const e1 = { idx: 1, when: 20, tag: '0001_second' };
  const e2 = { idx: 2, when: 30, tag: '0002_third' };
  const entries = [e0, e1, e2];
  const journal = (items) => JSON.stringify({ entries: items });
  const verdict = (items) => migrationVerdict(journal(entries), journal(items));
  assert.deepEqual({
    removeOne: verdict([e0, e1]),
    removeTwo: verdict([e0]),
    replaceTail: verdict([e0, e1, { ...e2, when: 31 }]).ok,
    removeAndReplace: verdict([e0, { ...e1, when: 21 }]).ok,
    removeMiddle: verdict([e0, e2]).ok,
    unchanged: verdict(entries).ok,
  }, {
    removeOne: { ok: true, detail: 'revert: removes 1 tail entries from 0002_third' },
    removeTwo: { ok: true, detail: 'revert: removes 2 tail entries from 0001_second' },
    replaceTail: false,
    removeAndReplace: false,
    removeMiddle: false,
    unchanged: true,
  });
  console.log('pr-guard self-test passed');
}

/** local() wired end to end on a throwaway repo (#3746 review): the intent rows are on, --diff-only leaves the body rows unchecked
 *  but still fails a deleted CI budget, and --head judges the given commit, not the checkout's HEAD. */
function localSelfTest() {
  const dir = mkdtempSync(join(tmpdir(), 'pr-guard-local-'));
  const cleanup = [dir];
  const cwd = process.cwd();
  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  const run = (...args) => {
    const r = spawnSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, env, encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const put = (path, text) => { spawnSync('mkdir', ['-p', join(dir, path, '..')]); writeFileSync(join(dir, path), text); };
  const out = [];
  const { log, error } = console;
  try {
    run('init', '-q', '-b', 'main');
    put(BUDGET_FILE, readFileSync(new URL(`../../${BUDGET_FILE}`, import.meta.url), 'utf8'));
    run('add', '-A'); run('commit', '-q', '-m', 'base');
    run('checkout', '-q', '-b', 'topic');
    put('apps/platform-web/src/a.ts', 'export const a = 1;\n');
    run('add', '-A'); run('commit', '-q', '-m', 'fix: review round 2');
    const first = run('rev-parse', 'HEAD');
    run('rm', '-q', BUDGET_FILE); run('commit', '-q', '-m', 'feat(#1): drop the budget');
    put('body.md', '고친 문서: 없음 — 시험\n');
    process.chdir(dir);
    console.log = (...a) => out.push(a.join(' '));
    console.error = (...a) => out.push(a.join(' '));
    const local = (...args) => { out.length = 0; return localCheck(['--local', ...args, '--base', 'main']); };
    assert.equal(local('--body-file', 'body.md', '--head', first), 1, 'a body without the sections fails locally');
    assert.match(out.join('\n'), /\| sections \| FAIL \|/, 'the intent rows are on locally');
    assert.match(out.join('\n'), /\| review \| FAIL \| full \(apps\/platform-web\/src\/a\.ts\)/, 'the review row reads the diff');
    put('body.md', [
      ...INTENT_SECTIONS.map((heading) => `## ${heading}\n\n설명`),
      `Review: review-final PASS @${first}`,
      '고친 문서: 없음 — 시험',
    ].join('\n\n'));
    assert.equal(local('--body-file', 'body.md', '--head', first, '--title', 'fix: a'), 0, out.join('\n'));
    assert.doesNotMatch(out.join('\n'), /\| (?:rule|rounds|PR workflow runs) \|/, 'local checks do not require review-round paperwork or fetch telemetry');
    assert.equal(local('--diff-only', '--head', first), 0, 'the body rows are not checked before a PR exists');
    assert.match(out.join('\n'), /\| review \| not checked \|/);
    assert.match(out.join('\n'), /\| scope \| not checked \|/);
    assert.equal(local('--diff-only'), 1, 'a deleted CI budget fails even with --diff-only, and HEAD is the default head');
    const goodBody = readFileSync(join(dir, 'body.md'), 'utf8');
    const checkCandidate = (base, head) => local('--base', base, '--head', head, '--body-file', 'body.md', '--title', 'fix: a');
    run('checkout', '-qb', 'round-2', first);
    put('apps/platform-web/src/a.ts', 'export const a = 2;\n');
    run('add', 'apps'); run('commit', '-qm', 'fix: review round 2');
    const fix = run('rev-parse', 'HEAD');
    assert.equal(checkCandidate('main', fix), 1, 'an unreviewed round-2 fix fails');
    assert.match(out.join('\n'), /stale review/);
    put('body.md', `${goodBody}\nReview: review-final CHANGES-REQUIRED @${first}\n`);
    assert.equal(checkCandidate('main', first), 1, 'a body-only edit adding a blocker fails the same head');
    put('body.md', `${goodBody}\nReview: review-final CHANGES-REQUIRED @${fix}\nReview: review-final PASS @${first}\n`);
    assert.equal(checkCandidate('main', first), 0, 'a later head PASS closes a blocker whose SHA is a descendant');
    put('body.md', `${goodBody}\nReview: review-final CHANGES-REQUIRED @${fix}\n`);
    assert.equal(checkCandidate('main', first), 1, 'a blocker listed after the head PASS stays open');
    assert.match(out.join('\n'), /unresolved newer/);
    put('body.md', goodBody);
    run('update-ref', 'refs/remotes/origin/main', 'main');
    const unknownReview = 'abcdef0';
    const mockedCi = (head, body, statuses = {}, { cwd: runCwd = dir, routes: extraRoutes = {}, env: extraEnv = {}, title = 'fix: a', prCreatedAt = '2026-01-01T00:00:00Z' } = {}) => {
      const base = run('rev-parse', 'main');
      const routes = {
        '/pulls/1': { head: { sha: head, ref: 'topic', repo: { full_name: 'fake/repo' } }, base: { sha: base, ref: 'main' },
          created_at: prCreatedAt, body, title, labels: [] },
        [`/pulls/${DOCS_LINE_FROM_PR}`]: { state: 'closed', merged_at: '2025-01-01' },
        [`/pulls/${INTENT_FROM_PR}`]: { state: 'closed', merged_at: '2025-01-01' },
        '/pulls/1/files': [{ filename: 'apps/platform-web/src/a.ts', status: 'added', additions: 1, deletions: 0 }],
        '/actions/workflows/ci.yml/runs': { workflow_runs: Array.from({ length: 4 }, () => ({ head_repository: { full_name: 'fake/repo' }, created_at: '2026-01-02' })) },
        '/git/matching-refs/tags/v': [], '/issues/1/events': [],
        ...extraRoutes,
      };
      const preload = `const routes = ${JSON.stringify(routes)};
        const statuses = ${JSON.stringify(statuses)};
        routes['/commits/${unknownReview}'] = null;
        globalThis.fetch = async (url) => {
          const parsed = new URL(url);
          const path = parsed.pathname.replace('/repos/fake/repo', '');
          const page = parsed.searchParams.get('page');
          // A test may answer one page of a list, or one exact query (a file at one ref).
          const pagedKey = page ? path + '?page=' + page : parsed.search ? path + parsed.search : null;
          const statusKey = pagedKey && pagedKey in statuses ? pagedKey : path;
          if (statusKey in statuses) {
            const spec = typeof statuses[statusKey] === 'number'
              ? { status: statuses[statusKey], body: statuses[statusKey] === 422 ? 'No commit found for SHA: ${unknownReview}' : 'error' }
              : statuses[statusKey];
            if (spec.throw) throw new Error(spec.throw);
            return new Response(spec.body, { status: spec.status });
          }
          const routeKey = pagedKey && pagedKey in routes ? pagedKey : path;
          if (!(routeKey in routes)) throw new Error('Unexpected API call: ' + routeKey);
          return routes[routeKey] === null ? new Response(null, { status: 404 }) : Response.json(routes[routeKey]);
        };`;
      return spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(preload)}`, fileURLToPath(import.meta.url)],
        { cwd: runCwd, env: { ...env, REPO: 'fake/repo', GITHUB_TOKEN: 'fake', PR_NUMBER: '1', PR_HEAD_SHA: head, GITHUB_STEP_SUMMARY: '', ...extraEnv }, encoding: 'utf8' });
    };
    // A release-docs PR, locally and in CI: only a list made from another commit counts, and base texts come from the merge base.
    const notesFile = '.planning/releases/v9.9.0.md';
    const commit = (message, files) => { for (const [path, text] of Object.entries(files)) put(path, text); run('add', ...Object.keys(files)); run('commit', '-qm', message); return run('rev-parse', 'HEAD'); };
    const listsOf = (ref, until = '2026-12-20') => `{"ref":"${ref}","until":"${until}","files":{}}\n`;
    const plan = '# v9.9.0\n\n## 범위\n- #1\n';
    const closed = `${plan}\n## 병합 결과\n\n| PR | 사용자에게 무엇이 달라졌나 | 왜 |\n| --- | --- | --- |\n| #1 | 표 | 요청 |\n\n## 일부러 안 한 것\n\n없음\n`;
    run('checkout', '-qb', 'release-base', 'main');
    const earlier = '.planning/releases/v9.7.0.md';
    const before = { [notesFile]: plan, [earlier]: closed, [HOTSPOTS_FILE]: listsOf('old') };
    const planned = commit('docs: plan', before);
    const releaseHeads = [
      ['notes without the list', { [notesFile]: closed }, true],
      ['a blank line in the old list', { [notesFile]: closed, [HOTSPOTS_FILE]: `${listsOf('old')}\n` }, true],
      ['the list of an older release', { [notesFile]: closed, [HOTSPOTS_FILE]: listsOf('older', '2026-12-10') }, true],
      ['a regenerated list', { [notesFile]: closed, [HOTSPOTS_FILE]: listsOf('new') }, false],
      ['a later edit of the plan', { [notesFile]: `${plan}- #2\n` }, false],
      ['a correction of notes closed earlier', { [earlier]: closed.replace('요청', '소유자 요청') }, false],
    ].map(([name, files, stale], i) => { run('checkout', '-qb', `release-${i}`, planned); return { name, files, stale, sha: commit('docs: close', files) }; });
    // main then renames both files and gets another list, so a lookup at main's tip would see other texts.
    run('checkout', '-q', 'release-base');
    for (const [i, path] of [notesFile, earlier].entries()) run('mv', path, `.planning/releases/v9.8.${i}.md`);
    const moved = commit('docs: rename', { [HOTSPOTS_FILE]: listsOf('main') });
    run('update-ref', 'refs/remotes/origin/main', moved);
    const contents = (path, ref) => `/contents/${path}?ref=${ref}`;
    for (const { name, files, stale, sha } of releaseHeads) {
      const judge = (text) => (stale ? assert.match : assert.doesNotMatch)(text, /hotspots\.json is stale/, name);
      assert.equal(local('--diff-only', '--base', 'release-base', '--head', sha), stale ? 1 : 0, `${name}: ${out.join('\n')}`);
      judge(out.join('\n'));
      const at = (ref, texts) => Object.keys(before).map((path) => [contents(path, ref), { status: 200, body: texts[path] }]);
      const ci = mockedCi(sha, goodBody.replace(first, sha), {
        ...Object.fromEntries([...at(planned, before), ...at(sha, { ...before, ...files })]),
        [contents(notesFile, 'main')]: 404, [contents(earlier, 'main')]: 404, [contents(HOTSPOTS_FILE, 'main')]: { status: 200, body: listsOf('main') },
      }, { routes: { '/pulls/1/files': Object.keys(files).map((filename) => ({ filename, status: 'modified', additions: 1, deletions: 0 })) } });
      assert.match(ci.stdout, /## PR guard/, ci.stderr);
      assert.equal(ci.status, stale ? 1 : 0, `${name}: ${ci.stdout}`);
      judge(ci.stdout);
    }
    run('update-ref', 'refs/remotes/origin/main', 'main');
    run('checkout', '-q', 'round-2');
    const reviewedCi = mockedCi(first, goodBody);
    assert.equal(reviewedCi.status, 0, reviewedCi.stderr);
    assert.match(reviewedCi.stdout, /PR workflow runs \| telemetry \| 4/);
    assert.match(reviewedCi.stdout, /\| scope \| ok \| closes nothing \|/);
    // Live milestone scope checks via fake fetch
    const scopeCi = (bodyExtra, routes, statuses = {}, extra = {}) =>
      mockedCi(first, `${goodBody}\n${bodyExtra}`, statuses, { routes, ...extra });
    const inScopeCi = scopeCi('Closes #5004', {
      '/issues/5004': { number: 5004, state: 'open', milestone: { title: 'v0.70.0', state: 'open' } },
      '/issues/5004/events': [
        { event: 'milestoned', milestone: { title: 'v0.69.0' }, actor: { login: 'oldlead' }, created_at: '2025-12-20T00:00:00Z' },
        { event: 'milestoned', milestone: { title: 'v0.70.0' }, actor: { login: 'lead2' }, created_at: '2025-12-28T00:00:00Z' },
      ],
    });
    assert.equal(inScopeCi.status, 0, inScopeCi.stderr || inScopeCi.stdout);
    assert.match(inScopeCi.stdout, /\| scope \| ok \| #5004 \(v0\.70\.0, set by lead2 at 2025-12-28T00:00:00Z\) \|/);
    assert.doesNotMatch(inScopeCi.stdout, /oldlead/);
    const afterOpenCi = scopeCi('Closes #5004', {
      '/issues/5004': { number: 5004, state: 'open', milestone: { title: 'v0.70.0', state: 'open' } },
      '/issues/5004/events': [{ event: 'milestoned', milestone: { title: 'v0.70.0' }, actor: { login: 'lead2' }, created_at: '2026-01-02T00:00:00Z' }],
    });
    assert.equal(afterOpenCi.status, 0, afterOpenCi.stderr || afterOpenCi.stdout);
    assert.match(afterOpenCi.stdout, /after the PR was opened/);
    for (const [label, issueBody, extraRoutes, pattern] of [
      ['no milestone', { number: 5004, state: 'open', milestone: null }, {}, /#5004 has no milestone/],
      ['other title', { number: 5004, state: 'open', milestone: { title: 'M7', state: 'open' } }, {}, /#5004 milestone `M7` is not a release milestone/],
      ['closed milestone', { number: 5004, state: 'open', milestone: { title: 'v0.70.0', state: 'closed' } }, {}, /#5004 milestone `v0\.70\.0` is closed/],
      ['tagged milestone', { number: 5004, state: 'open', milestone: { title: 'v0.70.0', state: 'open' } }, { '/git/matching-refs/tags/v': [{ ref: 'refs/tags/v0.70.0' }] }, /#5004 milestone `v0\.70\.0` is already tagged/],
      ['404 issue', null, {}, /#5004 is not an issue/],
      ['pull request', { number: 5004, state: 'open', milestone: { title: 'v0.70.0', state: 'open' }, pull_request: { url: 'x' } }, {}, /#5004 is a pull request, not an issue/],
    ]) {
      const res = scopeCi('Closes #5004', { '/issues/5004': issueBody, ...extraRoutes });
      assert.equal(res.status, 1, `${label}: must fail`);
      assert.match(res.stdout, new RegExp(`\\| scope \\| FAIL \\| .*${pattern.source}`), `${label}: ${res.stdout}`);
    }
    const issue403 = scopeCi('Closes #5004', {
      '/issues/5004/events': [{ event: 'milestoned', milestone: { title: 'v0.70.0' }, actor: { login: 'lead2' }, created_at: '2025-12-28T00:00:00Z' }],
    }, { '/issues/5004': 403 });
    assert.equal(issue403.status, 1, '403 on issue stops the guard');
    assert.match(issue403.stderr, /\/issues\/5004.*HTTP 403/);
    assert.doesNotMatch(issue403.stdout, /## PR guard/);
    const events500 = scopeCi('Closes #5004', {
      '/issues/5004': { number: 5004, state: 'open', milestone: { title: 'v0.70.0', state: 'open' } },
    }, { '/issues/5004/events': 500 });
    assert.equal(events500.status, 1, '500 on events stops the guard');
    assert.match(events500.stderr, /\/issues\/5004\/events.*HTTP 500/);
    assert.doesNotMatch(events500.stdout, /## PR guard/);
    const badIssueBody = scopeCi('Closes #5004', { '/issues/5004': { unexpected: true } });
    assert.equal(badIssueBody.status, 1, 'malformed issue body stops the guard');
    assert.match(badIssueBody.stderr, /\/issues\/5004/);
    assert.doesNotMatch(badIssueBody.stdout, /## PR guard/);
    const pagedEventsCi = scopeCi('Closes #5004', {
      '/issues/5004': { number: 5004, state: 'open', milestone: { title: 'v0.70.0', state: 'open' }, repository_url: 'https://api.github.com/repos/Fake/Repo' },
      '/issues/5004/events?page=1': Array.from({ length: 100 }, () => ({ event: 'labeled', created_at: '2025-12-01T00:00:00Z' })),
      '/issues/5004/events?page=2': [{ event: 'milestoned', milestone: { title: 'v0.70.0' }, actor: { login: 'page2lead' }, created_at: '2025-12-28T00:00:00Z' }],
    });
    assert.equal(pagedEventsCi.status, 0, pagedEventsCi.stderr || pagedEventsCi.stdout);
    assert.match(pagedEventsCi.stdout, /\| scope \| ok \| #5004 \(v0\.70\.0, set by page2lead at 2025-12-28T00:00:00Z\) \|/);
    const twoOpenCi = scopeCi('Closes #5004, #5005', {
      '/git/matching-refs/tags/v': [{ ref: 'refs/tags/v0.70.0-rc.1' }, { ref: 'refs/tags/sdk-v0.70.0' }],
      '/issues/5004': { number: 5004, state: 'open', milestone: { title: 'v0.70.0', state: 'open' } },
      '/issues/5004/events': [{ event: 'milestoned', milestone: { title: 'v0.70.0' }, actor: { login: 'lead1' }, created_at: '2025-12-27T00:00:00Z' }],
      '/issues/5005': { number: 5005, state: 'open', milestone: { title: 'v0.71.0', state: 'open' } },
      '/issues/5005/events': [{ event: 'milestoned', milestone: { title: 'v0.71.0' }, actor: { login: 'lead2' }, created_at: '2025-12-28T00:00:00Z' }],
    });
    assert.equal(twoOpenCi.status, 0, twoOpenCi.stderr || twoOpenCi.stdout);
    assert.match(twoOpenCi.stdout, /\| scope \| ok \| #5004 \(v0\.70\.0, set by lead1 at 2025-12-27T00:00:00Z\); #5005 \(v0\.71\.0, set by lead2 at 2025-12-28T00:00:00Z\) \|/);
    const twoOneTaggedCi = scopeCi('Closes #5004, #5005', {
      '/git/matching-refs/tags/v': [{ ref: 'refs/tags/v0.70.0' }],
      '/issues/5004': { number: 5004, state: 'open', milestone: { title: 'v0.70.0', state: 'open' } },
      '/issues/5005': { number: 5005, state: 'open', milestone: { title: 'v0.71.0', state: 'open' } },
      '/issues/5005/events': [{ event: 'milestoned', milestone: { title: 'v0.71.0' }, actor: { login: 'lead2' }, created_at: '2025-12-28T00:00:00Z' }],
    });
    assert.equal(twoOneTaggedCi.status, 1, 'two issues with one in a tagged release fails');
    assert.match(twoOneTaggedCi.stdout, /\| scope \| FAIL \| #5004 milestone `v0\.70\.0` is already tagged.*#5005 \(v0\.71\.0/);
    const fetchThrowCi = scopeCi('Closes #5004', {}, { '/issues/5004': { throw: 'socket hang up' } });
    assert.equal(fetchThrowCi.status, 1, 'thrown fetch stops the guard');
    assert.match(fetchThrowCi.stderr, /\/issues\/5004.*socket hang up/);
    assert.doesNotMatch(fetchThrowCi.stdout, /## PR guard/);
    const nonJsonCi = scopeCi('Closes #5004', {}, { '/issues/5004': { status: 200, body: 'not-json' } });
    assert.equal(nonJsonCi.status, 1, 'non-JSON body stops the guard');
    assert.match(nonJsonCi.stderr, /\/issues\/5004/);
    assert.doesNotMatch(nonJsonCi.stdout, /## PR guard/);
    const nullIssue200Ci = scopeCi('Closes #5004', {}, { '/issues/5004': { status: 200, body: 'null' } });
    assert.equal(nullIssue200Ci.status, 1, 'HTTP 200 null issue body stops the guard and is not 404');
    assert.match(nullIssue200Ci.stderr, /\/issues\/5004/);
    assert.doesNotMatch(nullIssue200Ci.stdout, /## PR guard/);
    const redirectedNumberCi = scopeCi('Closes #5004', {
      '/issues/5004': { number: 5005, state: 'open', milestone: { title: 'v0.70.0', state: 'open' } },
      '/issues/5004/events': [{ event: 'milestoned', milestone: { title: 'v0.70.0' }, actor: { login: 'lead2' }, created_at: '2025-12-28T00:00:00Z' }],
    });
    assert.equal(redirectedNumberCi.status, 1, 'redirected issue with another number stops the guard');
    assert.match(redirectedNumberCi.stderr, /\/issues\/5004/);
    assert.doesNotMatch(redirectedNumberCi.stdout, /## PR guard/);
    const redirectedRepoCi = scopeCi('Closes #5004', {
      '/issues/5004': { number: 5004, state: 'open', milestone: { title: 'v0.70.0', state: 'open' }, repository_url: 'https://api.github.com/repos/other/repo' },
      '/issues/5004/events': [{ event: 'milestoned', milestone: { title: 'v0.70.0' }, actor: { login: 'lead2' }, created_at: '2025-12-28T00:00:00Z' }],
    });
    assert.equal(redirectedRepoCi.status, 1, 'redirected issue from another repo stops the guard');
    assert.match(redirectedRepoCi.stderr, /\/issues\/5004/);
    assert.doesNotMatch(redirectedRepoCi.stdout, /## PR guard/);
    const envelopeTagsCi = scopeCi('Closes #5004', {
      '/git/matching-refs/tags/v': { jobs: [] },
      '/issues/5004': { number: 5004, state: 'open', milestone: { title: 'v0.70.0', state: 'open' } },
      '/issues/5004/events': [{ event: 'milestoned', milestone: { title: 'v0.70.0' }, actor: { login: 'lead2' }, created_at: '2025-12-28T00:00:00Z' }],
    });
    assert.equal(envelopeTagsCi.status, 1, 'non-array tag response stops the guard');
    assert.match(envelopeTagsCi.stderr, /\/git\/matching-refs\/tags\/v/);
    const badTagRefCi = scopeCi('Closes #5004', {
      '/git/matching-refs/tags/v': [{ ref: 'refs/heads/v0.70.0' }],
      '/issues/5004': { number: 5004, state: 'open', milestone: { title: 'v0.70.0', state: 'open' } },
      '/issues/5004/events': [{ event: 'milestoned', milestone: { title: 'v0.70.0' }, actor: { login: 'lead2' }, created_at: '2025-12-28T00:00:00Z' }],
    });
    assert.equal(badTagRefCi.status, 1, 'tag ref without refs/tags/ prefix stops the guard');
    assert.match(badTagRefCi.stderr, /\/git\/matching-refs\/tags\/v/);
    const envelopeEventsCi = scopeCi('Closes #5004', {
      '/issues/5004': { number: 5004, state: 'open', milestone: { title: 'v0.70.0', state: 'open' } },
      '/issues/5004/events': { jobs: [] },
    });
    assert.equal(envelopeEventsCi.status, 1, 'non-array events response stops the guard');
    assert.match(envelopeEventsCi.stderr, /\/issues\/5004\/events/);
    const round2Ci = mockedCi(fix, goodBody);
    assert.equal(round2Ci.status, 1, round2Ci.stderr);
    assert.match(round2Ci.stdout, /stale review/);
    const editedCi = mockedCi(first, `${goodBody}\nReview: review-final CHANGES-REQUIRED @${first}\n`);
    assert.equal(editedCi.status, 1, editedCi.stderr);
    assert.match(editedCi.stdout, /unresolved newer/);
    const unresolvableBlockerCi = mockedCi(first, goodBody.replace('Review: review-final PASS', `Review: review-final CHANGES-REQUIRED @${unknownReview}\nReview: review-final PASS`));
    assert.equal(unresolvableBlockerCi.status, 0, 'CI accepts a head PASS after a blocker with an unresolvable SHA');
    const unresolvablePassCi = mockedCi(first, goodBody.replace(first, unknownReview));
    assert.equal(unresolvablePassCi.status, 1, 'an unresolvable PASS fails CI');
    assert.match(unresolvablePassCi.stdout, /unknown commit: @abcdef0.*Review a pushed commit or record a passing review at the head/);
    const unpushedPassCi = mockedCi(first, goodBody.replace(first, unknownReview), { [`/commits/${unknownReview}`]: 422 });
    assert.equal(unpushedPassCi.status, 1, 'a 422 commit lookup alone fails CI with the review table');
    assert.match(unpushedPassCi.stdout, /\| review \| FAIL \|.*unknown commit: @abcdef0/);
    const unpushedThenHeadPassCi = mockedCi(first, `${goodBody.replace(first, unknownReview)}\nReview: review-final PASS @${first}\n`, { [`/commits/${unknownReview}`]: 422 });
    assert.equal(unpushedThenHeadPassCi.status, 0, `a 422 commit lookup plus a head PASS passes CI: ${unpushedThenHeadPassCi.stderr}`);
    for (const status of [403, 500]) {
      const lookupErrCi = mockedCi(first, goodBody.replace(first, unknownReview), { [`/commits/${unknownReview}`]: status });
      assert.equal(lookupErrCi.status, 1, `${status} on commit lookup stops the guard`);
      assert.match(lookupErrCi.stderr, new RegExp(`HTTP ${status}`));
      assert.doesNotMatch(lookupErrCi.stdout, /## PR guard/);
    }
    const other422Ci = mockedCi(first, goodBody, { '/pulls/1/files': 422 });
    assert.equal(other422Ci.status, 1, '422 on another request stops the guard');
    assert.match(other422Ci.stderr, /HTTP 422/);
    assert.doesNotMatch(other422Ci.stdout, /## PR guard/);
    const runAt = (at, ...args) => {
      const r = spawnSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: at, env, encoding: 'utf8' });
      assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
      return r.stdout.trim();
    };
    const remote = mkdtempSync(join(tmpdir(), 'pr-guard-remote-'));
    const alt = mkdtempSync(join(tmpdir(), 'pr-guard-alt-'));
    cleanup.push(remote, alt);
    runAt(remote, 'init', '--bare', '-q');
    runAt(remote, 'config', 'uploadpack.allowTipSHA1InWant', 'true');
    runAt(remote, 'config', 'uploadpack.allowAnySHA1InWant', 'false');
    runAt(remote, 'config', 'uploadpack.allowReachableSHA1InWant', 'false');
    const mainSha = run('rev-parse', 'main');
    runAt(alt, 'clone', '-q', dir, '.');
    runAt(alt, 'checkout', '-qb', 'alt-head', mainSha);
    spawnSync('mkdir', ['-p', join(alt, 'apps/platform-web/src')]);
    writeFileSync(join(alt, 'apps/platform-web/src/a.ts'), 'export const a = 1;\n');
    runAt(alt, 'add', 'apps/platform-web/src/a.ts');
    runAt(alt, 'commit', '-qm', 'equiv head');
    const equiv = runAt(alt, 'rev-parse', 'HEAD');
    const equivShort = equiv.slice(0, 7);
    writeFileSync(join(alt, 'apps/platform-web/src/a.ts'), 'export const a = 99;\n');
    runAt(alt, 'add', 'apps/platform-web/src/a.ts');
    runAt(alt, 'commit', '-qm', 'stale descendant');
    const staleDesc = runAt(alt, 'rev-parse', 'HEAD');
    runAt(alt, 'push', '-q', remote, 'HEAD:refs/heads/stale-desc');
    const freshClone = (originUrl = remote) => {
      const clone = mkdtempSync(join(tmpdir(), 'pr-guard-clone-'));
      cleanup.push(clone);
      runAt(clone, 'clone', '-q', dir, '.');
      runAt(clone, 'config', 'protocol.version', '0');
      runAt(clone, 'remote', 'set-url', 'origin', originUrl);
      runAt(clone, 'update-ref', 'refs/remotes/origin/main', mainSha);
      return clone;
    };
    const reviewBody = (lines) => [
      ...INTENT_SECTIONS.map((heading) => `## ${heading}\n\n설명`),
      `Review: review-final CHANGES-REQUIRED @${first}`,
      ...lines,
      '고친 문서: 없음 — 시험',
    ].join('\n\n');
    for (const status of [422, 404]) {
      const refusedSpec = status === 422 ? { status: 422, body: `No commit found for SHA: ${equivShort}` } : 404;
      for (const [label, lines] of [
        ['refused then descendant', [`Review: review-final PASS @${equivShort}`, `Review: review-final PASS @${staleDesc}`]],
        ['descendant then refused', [`Review: review-final PASS @${staleDesc}`, `Review: review-final PASS @${equivShort}`]],
      ]) {
        const clone = freshClone();
        const ci = mockedCi(first, reviewBody(lines),
          { [`/commits/${equivShort}`]: refusedSpec },
          { cwd: clone, routes: { [`/commits/${staleDesc}`]: { sha: staleDesc } } });
        assert.equal(ci.status, 1, `${status} (${label}): a refused PASS must not resolve after a descendant fetch`);
        assert.match(ci.stdout, new RegExp(`\\| review \\| FAIL \\|.*@${equivShort}`), `${status} (${label}): review row must name @${equivShort}`);
        assert.match(ci.stdout, new RegExp(`stale review: @${staleDesc}`), `${status} (${label}): descendant fetch must have run and been reported as stale`);
      }
    }
    const confirmedRoutes = { [`/commits/${equivShort}`]: { sha: equiv }, [`/commits/${staleDesc}`]: { sha: staleDesc } };
    const noFetchClone = freshClone(dir);
    for (const [label, lines] of [
      ['confirmed then descendant', [`Review: review-final PASS @${equivShort}`, `Review: review-final PASS @${staleDesc}`]],
      ['descendant then confirmed', [`Review: review-final PASS @${staleDesc}`, `Review: review-final PASS @${equivShort}`]],
    ]) {
      const clone = freshClone();
      const partialCi = mockedCi(first, reviewBody(lines), {}, { cwd: clone, routes: confirmedRoutes });
      assert.equal(partialCi.status, 0, `${label}: a confirmed commit brought in by a later descendant fetch must pass: ${partialCi.stdout}\n${partialCi.stderr}`);
      const unfetchedCi = mockedCi(first, reviewBody(lines), {}, { cwd: noFetchClone, routes: confirmedRoutes });
      assert.equal(unfetchedCi.status, 1, `${label}: when no fetch succeeds, the review gate must fail`);
      assert.match(unfetchedCi.stdout, new RegExp(`\\| review \\| FAIL \\|.*@${equivShort}.*commit exists on GitHub but could not be fetched; rerun the job`), `${label}: review row must report fetch failure`);
      assert.doesNotMatch(unfetchedCi.stdout, /unavailable on GitHub/, `${label}: confirmed commit must never be reported as unavailable on GitHub`);
    }
    // Independent confirmed commits (neither an ancestor of the other) with transient first-fetch failure and total fetch failure.
    runAt(alt, 'checkout', '-qb', 'indep-cover', mainSha);
    spawnSync('mkdir', ['-p', join(alt, 'apps/platform-web/src')]);
    writeFileSync(join(alt, 'apps/platform-web/src/a.ts'), 'export const a = 1;\n');
    runAt(alt, 'add', 'apps/platform-web/src/a.ts');
    runAt(alt, 'commit', '-qm', 'independent equiv head');
    const indepCover = runAt(alt, 'rev-parse', 'HEAD');
    runAt(alt, 'push', '-q', remote, 'HEAD:refs/heads/indep-cover');
    runAt(alt, 'checkout', '-qb', 'indep-stale', mainSha);
    spawnSync('mkdir', ['-p', join(alt, 'apps/platform-web/src')]);
    writeFileSync(join(alt, 'apps/platform-web/src/a.ts'), 'export const a = 77;\n');
    runAt(alt, 'add', 'apps/platform-web/src/a.ts');
    runAt(alt, 'commit', '-qm', 'independent stale');
    const indepStale = runAt(alt, 'rev-parse', 'HEAD');
    runAt(alt, 'push', '-q', remote, 'HEAD:refs/heads/indep-stale');
    assert.notEqual(spawnSync('git', ['merge-base', '--is-ancestor', indepCover, indepStale], { cwd: alt }).status, 0);
    assert.notEqual(spawnSync('git', ['merge-base', '--is-ancestor', indepStale, indepCover], { cwd: alt }).status, 0);
    const gitWrapDir = mkdtempSync(join(tmpdir(), 'pr-guard-git-wrap-'));
    cleanup.push(gitWrapDir);
    const realGit = spawnSync('sh', ['-c', 'command -v git'], { env, encoding: 'utf8' }).stdout.trim();
    writeFileSync(join(gitWrapDir, 'git'), [
      '#!/bin/sh',
      'if [ "$1" = "fetch" ]; then',
      '  count=0',
      '  [ -f "$GIT_WRAP_COUNT" ] && count=$(cat "$GIT_WRAP_COUNT")',
      '  count=$((count + 1))',
      '  printf "%s" "$count" > "$GIT_WRAP_COUNT"',
      '  for sha in "$@"; do :; done',
      '  printf "%s\\n" "$sha" >> "$GIT_WRAP_LOG"',
      '  if [ "$GIT_WRAP_FAIL" = "all" ] || { [ "$GIT_WRAP_FAIL" = "first" ] && [ "$count" -eq 1 ]; }; then',
      '    exit 1',
      '  fi',
      'fi',
      `exec "${realGit}" "$@"`,
      '',
    ].join('\n'), { mode: 0o755 });
    const indepRoutes = { [`/commits/${indepCover}`]: { sha: indepCover }, [`/commits/${indepStale}`]: { sha: indepStale } };
    const sortedIndep = [indepCover, indepStale].sort();
    for (const [idx, [label, lines]] of [
      ['covering then stale', [`Review: review-final PASS @${indepCover}`, `Review: review-final PASS @${indepStale}`]],
      ['stale then covering', [`Review: review-final PASS @${indepStale}`, `Review: review-final PASS @${indepCover}`]],
    ].entries()) {
      const firstCount = join(gitWrapDir, `first-${idx}.count`);
      const firstLog = join(gitWrapDir, `first-${idx}.log`);
      const firstFailCi = mockedCi(first, reviewBody(lines), {}, {
        cwd: freshClone(),
        routes: indepRoutes,
        env: { PATH: `${gitWrapDir}:${env.PATH ?? ''}`, GIT_WRAP_FAIL: 'first', GIT_WRAP_COUNT: firstCount, GIT_WRAP_LOG: firstLog },
      });
      assert.equal(firstFailCi.status, 0, `${label}: transient first-fetch failure must still pass: ${firstFailCi.stdout}\n${firstFailCi.stderr}`);
      assert.deepEqual(readFileSync(firstLog, 'utf8').trim().split('\n'), [sortedIndep[0], sortedIndep[1], sortedIndep[0]],
        `${label}: fetches must run in sha order and retry the failed first sha once`);
      const allCount = join(gitWrapDir, `all-${idx}.count`);
      const allLog = join(gitWrapDir, `all-${idx}.log`);
      const allFailCi = mockedCi(first, reviewBody(lines), {}, {
        cwd: freshClone(),
        routes: indepRoutes,
        env: { PATH: `${gitWrapDir}:${env.PATH ?? ''}`, GIT_WRAP_FAIL: 'all', GIT_WRAP_COUNT: allCount, GIT_WRAP_LOG: allLog },
      });
      assert.equal(allFailCi.status, 1, `${label}: when every fetch fails, the review gate must fail`);
      assert.match(allFailCi.stdout, /\| review \| FAIL \|.*commit exists on GitHub but could not be fetched; rerun the job/, `${label}: review row must report fetch failure`);
      assert.doesNotMatch(allFailCi.stdout, /unavailable on GitHub/, `${label}: confirmed commit must never be reported as unavailable on GitHub`);
      assert.deepEqual(readFileSync(allLog, 'utf8').trim().split('\n'), [...sortedIndep, ...sortedIndep],
        `${label}: when every fetch fails, each sha must be tried exactly twice in sha order`);
    }
    const nonMissing422Ci = mockedCi(first, goodBody.replace(first, unknownReview),
      { [`/commits/${unknownReview}`]: { status: 422, body: 'Validation Failed' } });
    assert.equal(nonMissing422Ci.status, 1, 'a 422 commit lookup with another message stops the guard');
    assert.match(nonMissing422Ci.stderr, /HTTP 422/);
    assert.doesNotMatch(nonMissing422Ci.stdout, /## PR guard/);
    run('checkout', '-qb', 'upstream', 'main');
    put('upstream.ts', 'export const upstream = 1;\n');
    run('add', '--', 'upstream.ts'); run('commit', '-qm', 'main advances');
    run('checkout', '-qb', 'rebased', first);
    run('rebase', 'upstream');
    assert.equal(checkCandidate('upstream', 'rebased'), 0, `a pure rebase preserves the review: ${out.join('\n')}`);
    run('checkout', '-qb', 'merged', first);
    run('merge', '--no-edit', 'upstream');
    assert.equal(checkCandidate('upstream', 'merged'), 0, `a clean merge from main preserves the review: ${out.join('\n')}`);
    put('apps/platform-web/src/a.ts', 'export const a = 3;\n');
    run('add', 'apps'); run('commit', '--amend', '--no-edit', '-q');
    assert.equal(checkCandidate('upstream', 'merged'), 1, 'behavior changes introduced in a merge invalidate the PASS');
    assert.match(out.join('\n'), /stale review/);
    run('checkout', '-qb', 'amended', first);
    run('commit', '--amend', '-qm', 'reword the reviewed commit');
    assert.notEqual(run('rev-parse', 'HEAD'), first);
    assert.equal(checkCandidate('main', 'amended'), 0, 'a message-only amend preserves the PASS');

    run('checkout', '-qb', 'reverted', fix);
    run('revert', '--no-edit', fix);
    assert.equal(checkCandidate('main', 'reverted'), 0, 'a commit followed by its revert preserves the PASS');

    const path = 'apps/platform-web/src/a.ts';
    const block = ['padding 1', 'padding 2', 'padding 3', 'same', 'padding 4', 'padding 5', 'padding 6'];
    const original = [...block, 'separator', ...block, 'upstream before', ''];
    const commitLines = (lines, message) => {
      put(path, lines.join('\n'));
      run('add', path);
      run('commit', '-qm', message);
    };
    run('checkout', '-qb', 'repeated-base', 'main');
    commitLines(original, 'file with repeated lines');
    run('checkout', '-qb', 'reviewed-position');
    commitLines(original.with(3, 'changed'), 'change first occurrence');
    const reviewedPosition = run('rev-parse', 'HEAD');
    put('body.md', goodBody.replace(first, reviewedPosition));
    run('checkout', '-qb', 'different-position', 'repeated-base');
    commitLines(original.with(block.length + 4, 'changed'), 'change last occurrence');
    assert.equal(checkCandidate('repeated-base', 'different-position'), 1, 'a change in a different position invalidates the PASS');

    run('checkout', '-qb', 'same-file-upstream', 'repeated-base');
    commitLines(original.with(-2, 'upstream after'), 'main changes the same file');
    run('checkout', '-qb', 'same-file-rebase', reviewedPosition);
    run('rebase', 'same-file-upstream');
    assert.equal(checkCandidate('same-file-upstream', 'same-file-rebase'), 1, 'a rebase onto a changed source blob invalidates the PASS');

    const baseTree = run('rev-parse', 'repeated-base^{tree}');
    const reviewedTree = run('rev-parse', `${reviewedPosition}^{tree}`);
    const forkLeft = run('commit-tree', baseTree, '-p', 'repeated-base', '-m', 'left fork');
    const forkRight = run('commit-tree', baseTree, '-p', 'repeated-base', '-m', 'right fork');
    const crossedBase = run('commit-tree', baseTree, '-p', forkLeft, '-p', forkRight, '-m', 'merge right into left');
    const crossedTopic = run('commit-tree', baseTree, '-p', forkRight, '-p', forkLeft, '-m', 'merge left into right');
    const crossedReview = run('commit-tree', reviewedTree, '-p', crossedTopic, '-m', 'reviewed change');
    const crossedHead = run('commit-tree', reviewedTree, '-p', crossedTopic, '-m', 'reworded reviewed change');
    assert.deepEqual(run('merge-base', '--all', crossedBase, crossedHead).split('\n').sort(), [forkLeft, forkRight].sort());
    put('body.md', goodBody.replace(first, crossedReview));
    assert.equal(checkCandidate(crossedBase, crossedHead), 1, 'multiple merge bases invalidate a non-head PASS');

    const journal = MIGRATION_JOURNAL;
    const entry = (idx, when, name = 'migration') => ({ idx, when, tag: `${String(idx).padStart(4, '0')}_${name}` });
    const writeJournal = (...entries) => put(journal, JSON.stringify({ entries }));
    const firstEntry = entry(0, 10);
    const parallel = entry(1, 20, 'parallel');
    run('checkout', '-q', 'main');
    writeJournal(firstEntry);
    run('add', '-A', '--', journal); run('commit', '-qm', 'journal base');
    run('checkout', '-qb', 'migration');
    writeJournal(firstEntry, entry(1, 25));
    run('add', '-A', '--', journal); run('commit', '-qm', 'append');
    assert.equal(local('--diff-only'), 0, 'appending a migration passes');
    run('checkout', '-q', 'main');
    writeJournal(firstEntry, parallel);
    run('add', '-A', '--', journal); run('commit', '-qm', 'parallel append');
    run('checkout', '-q', 'migration');
    assert.equal(local('--diff-only'), 1, 'a collision with the latest base fails before push');
    assert.match(out.join('\n'), /\| migration order \| FAIL \|/);
    for (const next of [entry(2, 20), entry(3, 30), { ...entry(2, 30), tag: '0001_duplicate' }]) {
      writeJournal(firstEntry, parallel, next);
      run('add', '-A', '--', journal); run('commit', '-qm', 'invalid append');
      assert.equal(local('--diff-only'), 1, `invalid journal entry fails: ${JSON.stringify(next)}`);
    }
    writeJournal(firstEntry, parallel, entry(2, 30));
    run('add', '-A', '--', journal); run('commit', '-qm', 'ordered append');
    assert.equal(local('--diff-only'), 0, 'renumbering and retiming after syncing the base passes');
    run('checkout', '-qb', 'migration-revert', 'main');
    writeJournal(firstEntry);
    run('add', '-A', '--', journal); run('commit', '-qm', 'Revert parallel append');
    const revert = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--local', '--base', 'main', '--diff-only'], { cwd: dir, env, encoding: 'utf8' });
    assert.equal(revert.status, 0, `${revert.stdout}\n${revert.stderr}`);
    assert.match(revert.stdout, /\| migration order \| ok \| revert:.*0001_parallel/);
  } finally {
    console.log = log; console.error = error;
    process.chdir(cwd);
    for (const tmp of cleanup) rmSync(tmp, { recursive: true, force: true });
  }
}

const NOT_FOUND = Symbol('not-found');

async function api(path, { raw = false, missing = raw, missingValue = null, isMissing = null, signal } = {}) {
  const url = path.startsWith('https://') ? path : `https://api.github.com${path}`;
  let res;
  try {
    res = await fetch(url, { signal, headers: { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' } });
  } catch (e) {
    throw new Error(`${path}: ${e?.message ?? e}`, { cause: e });
  }
  if (missing && res.status === 404) return missingValue;
  if (!res.ok) {
    const body = await res.text();
    if (isMissing?.(res.status, body)) return missingValue;
    throw new Error(`${path}: HTTP ${res.status} ${body}`);
  }
  if (raw) return res.text();
  try {
    return await res.json();
  } catch (e) {
    throw new Error(`${path}: invalid JSON (${e?.message ?? e})`, { cause: e });
  }
}

async function resolveReviewRefs(repo, body) {
  const isMissing422 = (status, text) => status === 422 && text.includes('No commit found for SHA');
  const refs = [...new Set(reviewRecords(body).filter((m) => m[2] !== 'CHANGES-REQUIRED').map((m) => m[3].toLowerCase()))];
  // Phase 1: decide each distinct ref before any fetch.
  const decided = new Map();
  for (const ref of refs) {
    const local = resolveCommit(ref);
    if (local) decided.set(ref, { kind: 'known', sha: local });
    else {
      // A force-pushed pre-rebase SHA may not be reachable from any fetched ref; GitHub answers 422 for an unknown short SHA.
      const commit = await api(`/repos/${repo}/commits/${ref}`, { missing: true, isMissing: isMissing422 });
      if (commit && /^[a-f0-9]{40}$/.test(commit.sha)) decided.set(ref, { kind: 'confirmed', sha: commit.sha });
      else decided.set(ref, { kind: 'refused' });
    }
  }
  // Phase 2: fetch distinct confirmed full shas in sha order, then retry any still missing once in the same order.
  const toFetch = [...new Set([...decided.values()].filter((e) => e.kind === 'confirmed').map((e) => e.sha))].sort();
  for (let pass = 0; pass < 2; pass++) {
    for (const sha of toFetch) {
      if (!resolveCommit(sha)) spawnSync('git', ['fetch', '--no-tags', '--no-write-fetch-head', 'origin', sha]);
    }
  }
  // Phase 3: settle after all fetches. Refused refs stay refused whatever became local.
  const settled = new Map();
  for (const [ref, entry] of decided) {
    if (entry.kind === 'known') settled.set(ref, { status: 'resolved', sha: entry.sha });
    else if (entry.kind === 'confirmed') {
      const local = resolveCommit(entry.sha);
      settled.set(ref, local ? { status: 'resolved', sha: local } : { status: 'unfetched', sha: entry.sha });
    } else settled.set(ref, { status: 'refused' });
  }
  return settled;
}

async function paged(path, options = {}) {
  const { arrayOnly = false, ...apiOptions } = options;
  const out = [];
  for (let page = 1; page <= 50; page++) {
    const chunk = await api(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`, apiOptions);
    const items = Array.isArray(chunk) ? chunk : arrayOnly ? null : chunk?.workflow_runs ?? chunk?.jobs;
    if (!Array.isArray(items)) throw new Error(`${path}: unexpected paged response body`);
    out.push(...items);
    if (items.length < 100) break;
  }
  return out;
}

async function readScopeInputs(repo, closes) {
  if (closes.length === 0) return { issues: new Map(), tags: [] };
  const tagsPath = `/repos/${repo}/git/matching-refs/tags/v`;
  const tags = (await paged(tagsPath, { arrayOnly: true })).map((r) => {
    if (!r || typeof r.ref !== 'string' || !r.ref.startsWith('refs/tags/')) throw new Error(`${tagsPath}: unexpected tag ref`);
    return r.ref.slice('refs/tags/'.length);
  });
  const tagged = new Set(tags);
  const expectedRepoSuffix = `/repos/${repo.toLowerCase()}`;
  const pairs = await Promise.all(closes.map(async (issueNumber) => {
    const path = `/repos/${repo}/issues/${issueNumber}`;
    const issue = await api(path, { missing: true, missingValue: NOT_FOUND });
    if (issue === NOT_FOUND) return [issueNumber, { notFound: true }];
    if (!issue || typeof issue !== 'object' || Array.isArray(issue) || typeof issue.number !== 'number' || typeof issue.state !== 'string' || !Object.hasOwn(issue, 'milestone')) {
      throw new Error(`${path}: unexpected issue response body`);
    }
    if (issue.number !== issueNumber) {
      throw new Error(`${path}: unexpected issue number ${issue.number}`);
    }
    if (typeof issue.repository_url === 'string' && !issue.repository_url.toLowerCase().endsWith(expectedRepoSuffix)) {
      throw new Error(`${path}: unexpected issue repository ${issue.repository_url}`);
    }
    if (issue.pull_request) return [issueNumber, { isPullRequest: true }];
    if (issue.milestone !== null) {
      if (!issue.milestone || typeof issue.milestone !== 'object' || typeof issue.milestone.title !== 'string' || typeof issue.milestone.state !== 'string') {
        throw new Error(`${path}: unexpected milestone response body`);
      }
    }
    let events = [];
    if (issue.milestone && RELEASE_MILESTONE.test(issue.milestone.title) && issue.milestone.state === 'open' && !tagged.has(issue.milestone.title)) {
      events = await paged(`/repos/${repo}/issues/${issueNumber}/events`, { arrayOnly: true });
    }
    return [issueNumber, { milestone: issue.milestone, events }];
  }));
  return { issues: new Map(pairs), tags };
}

async function main() {
  const repo = process.env.REPO;
  const n = process.env.PR_NUMBER;
  if (!repo || !n || !process.env.GITHUB_TOKEN) throw new Error('REPO, PR_NUMBER and GITHUB_TOKEN are required');
  const pr = await api(`/repos/${repo}/pulls/${n}`);
  if (process.env.PR_HEAD_SHA && pr.head.sha !== process.env.PR_HEAD_SHA) throw new Error('PR head changed since this workflow was queued');
  // Cancelled and superseded runs still count. A failed or slow telemetry lookup cannot turn the guard red.
  const workflowRuns = paged(`/repos/${repo}/actions/workflows/ci.yml/runs?event=pull_request&branch=${encodeURIComponent(pr.head.ref)}`,
    { signal: AbortSignal.timeout(5000) })
    .then((runs) => runs.filter((r) => r.head_repository?.full_name === pr.head.repo?.full_name && r.created_at >= pr.created_at).length)
    .catch(() => null);
  const labels = pr.labels.map((l) => l.name);
  const files = await paged(`/repos/${repo}/pulls/${n}/files`);
  const directReads = directReadVerdicts(files,
    () => git(['merge-base', `origin/${pr.base.ref}`, pr.head.sha]).trim(), pr.head.sha);
  let budget;
  if (files.some((file) => file.filename === BUDGET_FILE || file.previous_filename === BUDGET_FILE)) {
    const readBudget = async (ref) => JSON.parse(await api(`/repos/${repo}/contents/${BUDGET_FILE}?ref=${ref}`, { raw: true }));
    const [baseBudget, headBudget] = await Promise.all([readBudget(pr.base.sha), readBudget(pr.head.sha)]);
    budget = budgetVerdict(baseBudget, headBudget, labels);
  }
  const baseRef = encodeURIComponent(pr.base.ref);
  const journal = changedJournal(files);
  const readJournal = (ref) => api(`/repos/${repo}/contents/${MIGRATION_JOURNAL}?ref=${ref}`, { raw: true });
  const migration = journal && migrationVerdict(...await Promise.all([
    readJournal(baseRef),
    journal.status === 'removed' || journal.filename !== MIGRATION_JOURNAL ? null : readJournal(pr.head.sha),
  ]));
  const labelEvents = (await paged(`/repos/${repo}/issues/${n}/events`))
    .filter((e) => e.event === 'labeled' && (e.label?.name?.startsWith('owner-ok:') || e.label?.name === BUDGET_LABEL))
    .map((e) => ({ label: e.label.name, actor: e.actor?.login ?? '?', at: e.created_at }));

  const docsFrom = await api(`/repos/${repo}/pulls/${DOCS_LINE_FROM_PR}`);
  const docs = docsVerdict({ body: pr.body, createdAt: pr.created_at, since: docsFrom.merged_at, startClosed: docsFrom.state === 'closed' });
  const intentFrom = INTENT_FROM_PR ? await api(`/repos/${repo}/pulls/${INTENT_FROM_PR}`) : null;
  const intentState = cutOver({ createdAt: pr.created_at, since: intentFrom?.merged_at, startClosed: intentFrom?.state === 'closed' });
  let releaseNotes = releaseNotesVerdict([]);
  if (intentState === 'on') {
    const changed = files.filter((f) => f.status !== 'removed' && RELEASE_NOTES_FILE.test(f.filename));
    if (changed.length) {
      // The base branch may have renamed or closed the file since; the PR's own change starts at the merge base.
      const from = git(['merge-base', `origin/${pr.base.ref}`, pr.head.sha]).trim();
      const textAt = (path, ref) => api(`/repos/${repo}/contents/${path}?ref=${ref}`, { raw: true });
      const pairs = await Promise.all(changed.map(async (f) => ({
        name: f.filename,
        base: f.status === 'added' ? null : await textAt(f.previous_filename ?? f.filename, from),
        head: await textAt(f.filename, pr.head.sha),
      })));
      const [base, head] = await Promise.all([from, pr.head.sha].map((ref) => textAt(HOTSPOTS_FILE, ref)));
      releaseNotes = releaseNotesVerdict(pairs, { base, head });
    }
  }
  const closes = closingIssues(pr.title, pr.body);
  const exempt = intentExemption({ title: pr.title, author: pr.user?.login });
  const fullRegex = loadFullRegex();
  const resolved = intentState === 'on' && !exempt.review && (nonLightPaths(files, fullRegex).length || reviewRecords(pr.body).some((m) => m[2] === 'CHANGES-REQUIRED'))
    ? await resolveReviewRefs(repo, pr.body)
    : new Map();
  const intent = intentVerdict({
    state: intentState, body: pr.body ?? '', releaseNotes, exempt,
    review: intentState === 'on' ? reviewVerdict({ body: pr.body, files, fullRegex, history: reviewHistory(`origin/${pr.base.ref}`, pr.head.sha, resolved), exempt: exempt.review }) : NOT_CHECKED,
    tests: testsVerdict({ body: pr.body, files, exempt: exempt.tests }),
  });
  const size = sizeVerdict(files, labels, pr.body);
  const { issues: scopeIssuesMap, tags: scopeTags } = await readScopeInputs(repo, closes);
  const scope = scopeVerdict({ closes, issues: scopeIssuesMap, tags: scopeTags, prCreatedAt: pr.created_at });
  const menuChangelog = menuChangelogVerdict(files);
  const text = summarize({ size, workflowRuns: await workflowRuns, scope, budget, migration, directReads, labelEvents, menuChangelog, docs, intent });
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  if (!guardOk({ size, scope, budget, migration, directReads, menuChangelog, docs, intent })) {
    const menuFail = menuChangelog.ok ? '' : ` ${menuChangelog.menus.join(', ')} (menus/AGENTS.md).`;
    console.error(`pr-guard: FAIL (size=${size.ok} scope=${scope.ok} budget=${budget?.ok ?? 'unchanged'} migrations=${migration?.ok ?? 'unchanged'} menu=${menuChangelog.ok} docs=${docs.ok} ${intentFlags(intent)}).${menuFail} Rules: .agents/conductor/steps/flow.md §Size and path, Mechanical caps.`);
    process.exit(1);
  }
}

function git(args, { encoding = 'utf8', allowMissing = false } = {}) {
  const result = spawnSync('git', args, { encoding, maxBuffer: 64 * 1024 * 1024 });
  if (allowMissing && [1, 128].includes(result.status)) return '';
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr.trim()}`);
  return result.stdout;
}

function resolveCommit(ref) {
  return git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { allowMissing: true }).trim();
}

function reviewHistory(base, head, resolved = null) {
  const changes = (tip) => {
    const forks = git(['merge-base', '--all', base, tip], { allowMissing: true }).trim().split('\n');
    if (forks.length !== 1 || !forks[0]) return '';
    // Preserve every pathname byte in the raw comparison, including non-UTF-8 bytes.
    return git(['diff-tree', '-r', '--no-renames', '-z', forks[0], tip], { encoding: 'latin1' });
  };
  let headChanges;
  return {
    resolve: (ref) => (resolved ? (resolved.get(ref) ?? { status: 'refused' }) : resolveCommit(ref)),
    coversHead(sha) {
      if (sha === head) return true;
      const reviewedChanges = changes(sha);
      return reviewedChanges !== '' && reviewedChanges === (headChanges ??= changes(head));
    },
  };
}

function option(argv, name) {
  const i = argv.indexOf(name);
  if (i < 0) return undefined;
  if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) throw new Error(`${name} needs a value`);
  return argv[i + 1];
}

/** --local: the CI verdicts without workflow telemetry from git and a body file, before anything is pushed. */
function localCheck(argv) {
  const base = option(argv, '--base') ?? 'origin/main';
  // --head: the commit to judge (the pre-push hook passes each pushed sha, which need not be the checkout's HEAD).
  const head = option(argv, '--head') ?? 'HEAD';
  const bodyFile = option(argv, '--body-file');
  // --diff-only (the pre-push hook before a PR exists): the body rows are reported as not checked; the diff rows still fail.
  const diffOnly = argv.includes('--diff-only');
  if (diffOnly && bodyFile) throw new Error('--diff-only takes no --body-file');
  const body = bodyFile ? readFileSync(bodyFile, 'utf8') : '';
  const labels = (option(argv, '--labels') ?? '').split(',').map((l) => l.trim()).filter(Boolean);
  const from = git(['merge-base', base, head]).trim();
  const title = option(argv, '--title') ?? git(['log', '-1', '--format=%s', head]).trim();
  const files = gitFiles(git(['diff', '-z', '--name-status', '-M', from, head]), git(['diff', '-z', '--numstat', '-M', from, head]));
  const directReads = directReadVerdicts(files, () => from, head);
  // Patches only where a verdict reads them (package.json); a rename diffs both paths so git pairs them as GitHub does.
  for (const file of files) {
    if (!/(^|\/)package\.json$/.test(file.filename) || file.status === 'removed') continue;
    const paths = file.previous_filename ? [file.previous_filename, file.filename] : [file.filename];
    file.patch = hunks(git(['diff', '-M', from, head, '--', ...paths]));
  }
  const show = (ref, path) => {
    const result = spawnSync('git', ['show', `${ref}:${path}`], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    return result.status === 0 ? result.stdout : null;
  };
  const migration = changedJournal(files) && migrationVerdict(show(base, MIGRATION_JOURNAL), show(head, MIGRATION_JOURNAL));
  let budget;
  if (files.some((file) => file.filename === BUDGET_FILE || file.previous_filename === BUDGET_FILE)) {
    const read = (ref) => { const text = show(ref, BUDGET_FILE); return text === null ? null : JSON.parse(text); };
    budget = budgetVerdict(read(from), read(head), labels);
    if (diffOnly && !budget.invalid) budget = answerable(budget, `\`${BUDGET_LABEL}\` can answer`);
  }
  // The PR does not exist yet, so the docs rule applies as it will to a PR opened now.
  const docs = diffOnly ? NOT_CHECKED : docsVerdict({ body, createdAt: new Date().toISOString(), since: '1970-01-01T00:00:00Z' });
  // The intent rows likewise, once INTENT_FROM_PR is set; while it is 0 they are off here as in CI.
  const intentState = INTENT_FROM_PR ? 'on' : 'pending';
  const releaseNotes = releaseNotesVerdict(files.filter((f) => f.status !== 'removed' && RELEASE_NOTES_FILE.test(f.filename))
    .map((f) => ({ name: f.filename, base: f.status === 'added' ? null : show(from, f.previous_filename ?? f.filename), head: show(head, f.filename) })), { base: show(from, HOTSPOTS_FILE), head: show(head, HOTSPOTS_FILE) });
  const exempt = intentExemption({ title });
  const intent = intentVerdict(diffOnly
    ? { state: intentState, body: null, releaseNotes, review: NOT_CHECKED, tests: NOT_CHECKED }
    : { state: intentState, body, releaseNotes, exempt, review: reviewVerdict({ body, files, fullRegex: loadFullRegex(), history: reviewHistory(base, resolveCommit(head)), exempt: exempt.review }), tests: testsVerdict({ body, files, exempt: exempt.tests }) });
  const sizeRow = sizeVerdict(files, labels, body);
  const size = diffOnly ? answerable(sizeRow, `a \`Size:\` line or \`${SIZE_LABEL}\` can answer`) : sizeRow;
  const scope = { ok: true, notChecked: true, reason: diffOnly ? 'offline (--diff-only)' : 'offline (--local)' };
  const menuChangelog = menuChangelogVerdict(files);
  console.log(summarize({ size, scope, budget, migration, directReads, labelEvents: [], menuChangelog, docs, intent }));
  if (!bodyFile && !diffOnly) console.error('pr-guard --local: no --body-file, so the body lines and sections were read from an empty body');
  const ok = guardOk({ size, scope, budget, migration, directReads, menuChangelog, docs, intent });
  if (!ok) console.error(`pr-guard --local: FAIL (size=${size.ok} scope=${scope.notChecked ? 'unchecked' : scope.ok} budget=${budget?.ok ?? 'unchanged'} migrations=${migration?.ok ?? 'unchanged'} menu=${menuChangelog.ok} docs=${docs.notChecked ? 'unchecked' : docs.ok} ${intentFlags(intent)}). Fix the PR body or the diff before the push; rules: .agents/conductor/steps/flow.md §Size and path, Mechanical caps.`);
  return ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/^.*\//, ''))) {
  if (process.argv.includes('--self-test')) selfTest().catch((e) => { console.error(e); process.exit(1); });
  else if (process.argv.includes('--local')) {
    try { process.exitCode = localCheck(process.argv.slice(2)); } catch (e) { console.error(`pr-guard --local: ${e.message}`); process.exitCode = 2; }
  } else main().catch((e) => { console.error(`pr-guard: ${e.message}`); process.exit(1); });
}
