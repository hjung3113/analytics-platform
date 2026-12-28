#!/usr/bin/env node
// Fix hotspots (#3747): which source files fix and revert commits kept touching, so review planning can use failure history.
//
//   node tooling/scripts/hotspots.mjs [--ref <rev>] [--days 90] [--out <file>]
//     Writes `.agents/conductor/hotspots.json`: every source file at <ref> that at least MIN_FIXES fix or revert commits of the
//     <days> before <ref>'s commit date touched, with that count and the titles of its RECENT_TITLES most recent fix commits.
//     The window ends at <ref>'s commit date, so the same <ref> always gives the same file. A renamed file keeps the fixes made
//     under its old path. Reviewers look a changed file up in it for earlier defects (.agents/conductor/PROFILE.md §Review); it
//     sets no review tier.
//
//   node tooling/scripts/hotspots.mjs --report [--reports <dir>]... [--since <date>]
//     Slice-close lists for the lead (.agents/conductor/lead.md §Slice close): hotspot files that no rule of a folder guide
//     (`AGENTS.md`), folder `rules.md` or `.agents/rules/common.md` covers (a rule covers its path and every file under it),
//     and rules that no review report (`*REPORT*.md` under each <dir>, default `$AP_MAIN/.review` or `.review`, modified since
//     <date>) cites. <date> defaults to the commit date of the second newest `vX.Y.0` tag, so the list holds rules uncited for
//     two minor releases (two patches can come out on one day). Prereleases do not count; with fewer than two such tags --since is
//     needed. Rules added after <date> are not judged yet. A rule's added date is the first commit that brought its declaration
//     (`- **<ID>** ·`) into any guide path, so moving a rule between files keeps its date. Then the rules a report names in its
//     `Wrong rules:` line whose text has not changed since that report; the same <date> limits these reports.
//     Nothing is deleted: the lead adds rules from the first list, prunes from the second, and corrects or answers the third.
//
// Limit: the walk keeps one name map for all branches, so in a merge whose discarded side deleted and re-added a file under a
// name the kept side still uses, the kept file loses its older fixes. The 268 hotspots of the first run had no such case; a
// per-parent walk would cost more than the error it removes.
//
// Fix commit: a subject `fix…:`/`revert…:` (any scope, `!` allowed) or git's `Revert "…"`. Source file: the quality report's
// isSourceFile (tests, fixtures, stories, generated and declaration files excluded), plus CSS under the same exclusions.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { guideRules, matchesGlob, RULE_ID } from '../../.github/scripts/check-doc-code-paths.mjs';
import { isSourceFile } from './quality-report.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const DEFAULT_OUT = '.agents/conductor/hotspots.json';
export const DEFAULT_DAYS = 90;
export const MIN_FIXES = 4;
export const RECENT_TITLES = 5;

const FIX_SUBJECT = /^(?:fix|revert)(?:\([^)]*\))?!?:|^Revert "/i;
const RECORD = '\x1e';
const RULE_CITATION = new RegExp(`\\b${RULE_ID.source}\\b`, 'g');
const RULE_ID_LIST = new RegExp(`\\b${RULE_ID.source}(?:·\\d{2,})*`, 'g');
const REASON_LENGTH = 200;
const WRONG_RULES_LINE = /^[-* ]*Wrong rules:/i;
const GUIDE_PATHSPECS = ['AGENTS.md', '*/AGENTS.md', 'rules.md', '*/rules.md', '.agents/rules/common.md'];
const GIT_ENV_STRIP = [
  'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_SYSTEM', 'GIT_EXTERNAL_DIFF', 'GIT_DIFF_OPTS', 'GIT_PRINT_SHA1_ELLIPSIS',
  'GIT_LITERAL_PATHSPECS', 'GIT_GLOB_PATHSPECS', 'GIT_NOGLOB_PATHSPECS', 'GIT_ICASE_PATHSPECS',
];

export function isFixSubject(subject) {
  return FIX_SUBJECT.test(subject);
}

export function isHotspotCandidate(file) {
  return isSourceFile(file) || (file.endsWith('.css') && isSourceFile(`${file.slice(0, -4)}.ts`));
}

/** `git log --name-status -M --format=<RS>%cI<TAB>%s` output, newest first, as [{ date, subject, changes: [{ status, path, from? }] }]. */
export function parseLog(text) {
  return text.split(RECORD).filter((block) => block.trim()).map((block) => {
    const [head, ...lines] = block.split('\n');
    const tab = head.indexOf('\t');
    const [date, subject] = [head.slice(0, tab), head.slice(tab + 1)];
    const changes = lines.filter(Boolean).map((line) => {
      const [status, a, b] = line.split('\t');
      return b === undefined ? { status, path: a } : { status, path: b, from: a };
    });
    return { date, subject, changes };
  });
}

/**
 * Per-file fix counts over commits given newest first (children before parents). The walk keeps, for each path name, which
 * file of the newest tree that name meant at the commit being read: a rename hands the old name to the renamed file, and an
 * add (or a rename's destination) ends the name's history, so fixes to an older file that once had the same name never count
 * for the new one. Only files for which keep(path) holds are returned, those with at least minFixes fixes, sorted by count
 * (then path), each with the subjects of its `titles` most recent fix commits by commit date (the walk order of two merged
 * branches is not date order). With `until`, a commit dated after it still moves names but is not counted.
 */
export function tally(commits, { keep, minFixes = MIN_FIXES, titles = RECENT_TITLES, until = null }) {
  const last = until === null ? Infinity : Date.parse(until);
  const meant = new Map(); // path name at the commit being read -> file in the newest tree, or null for a file no longer there
  const fileOf = (name) => (meant.has(name) ? meant.get(name) : name);
  const counts = new Map();
  for (const { date, subject, changes } of commits) {
    const files = changes.map((change) => fileOf(change.path));
    if (isFixSubject(subject) && !(Date.parse(date) > last)) {
      for (const file of new Set(files.filter((file) => file !== null))) {
        const fixes = counts.get(file) ?? [];
        fixes.push({ at: date === undefined ? NaN : Date.parse(date), order: fixes.length, subject });
        counts.set(file, fixes);
      }
    }
    // Before this commit: every added or rename-destination name meant another file, and every renamed source meant the file
    // the rename produced. Destinations first, so a swap (a -> b, b -> a) in one commit maps both names.
    changes.forEach((change) => { if (change.status.startsWith('A') || change.from) meant.set(change.path, null); });
    changes.forEach((change, i) => { if (change.from) meant.set(change.from, files[i]); });
  }
  const newest = (x, y) => (y.at > x.at ? 1 : y.at < x.at ? -1 : x.order - y.order); // undated: walk order
  return [...counts].filter(([file, fixes]) => fixes.length >= minFixes && keep(file))
    .map(([file, fixes]) => [file, { fixes: fixes.length, titles: fixes.sort(newest).slice(0, titles).map((fix) => fix.subject) }])
    .sort(([a, x], [b, y]) => y.fixes - x.fixes || (a < b ? -1 : 1));
}

/** One file entry per line, so a regenerated file diffs per hotspot. */
export function render({ ref, until, days, minFixes, files }) {
  const head = JSON.stringify({ ref, until, days, min_fixes: minFixes });
  const body = files.map(([file, entry]) => `    ${JSON.stringify(file)}: ${JSON.stringify(entry)}`).join(',\n');
  return `${head.slice(0, -1)},\n  "files": {\n${body}${body ? '\n' : ''}  }\n}\n`;
}

/** Hotspot files no rule covers: a rule covers its targets and, for a folder target, every file under it (globs supported). */
export function uncovered(files, rules) {
  const targets = rules.flatMap((rule) => (rule.targets ?? (rule.target ? [rule.target] : [])))
    .map((target) => target.replace(/\/$/, ''))
    .filter(Boolean);
  return files.filter(([file]) => !targets.some((target) =>
    target.includes('*') ? matchesGlob(target, file) : (file === target || file.startsWith(`${target}/`))));
}

/** Rules whose ID no report text names, skipping rules added after `since` (addedAt(rule) gives an ISO date or null). */
export function uncited(rules, reportTexts, { since, addedAt }) {
  const named = new Set(reportTexts.flatMap((text) => text.match(RULE_CITATION) ?? []));
  const open = rules.filter((rule) => !named.has(rule.id));
  const judged = open.filter((rule) => { const added = addedAt(rule); return added !== null && added <= since; });
  return { rules: judged, tooNew: open.length - judged.length };
}

function resolveRoot() {
  try {
    return git(['rev-parse', '--show-toplevel'], process.cwd(), { stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return ROOT;
  }
}

// Read no system or personal Git config (the repository's own `.git/config` stays in force).
// `core.quotePath=false` is kept because Git's default octal-escapes non-ASCII paths in `--name-status`.
function git(args, root = ROOT, options = {}) {
  const env = { ...(options.env ?? process.env), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_COUNT: '0' };
  for (const key of GIT_ENV_STRIP) delete env[key];
  return execFileSync('git', ['-c', 'core.quotePath=false', ...args], { cwd: root, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, ...options, env });
}

/** The rules a report's `Wrong rules:` line names, ID → the line that names it (the reason), with its continuation up to a blank line, a heading or the next `Label:` line. A list may follow
 * an empty line, `none` ends it, and `COM-02·04` names two. A rule named only as a comparison counts too: the lead reads the report. */
export function wrongRules(text) {
  const lines = text.split('\n');
  let start = lines.findIndex((line) => WRONG_RULES_LINE.test(line));
  if (start < 0) return new Map();
  const value = lines[start].replace(WRONG_RULES_LINE, '').replaceAll('*', '').trim();
  if (/^(?:none|없음)/i.test(value)) return new Map();
  if (!value) {
    const next = lines.findIndex((line, i) => i > start && line.trim());
    if (next > 0 && /^\s*(?:[-*+]|\d+[.)])\s+/.test(lines[next])) start = next - 1;
  }
  const length = lines.slice(start + 1).findIndex((line) => !line.trim() || /^\s*#{1,6}(?:\s|$)/.test(line) || /^[-*]*\s*\**[A-Z][\w ,]*:/.test(line));
  const named = new Map();
  for (const line of lines.slice(start, length < 0 ? undefined : start + 1 + length)) {
    const reason = line.replace(WRONG_RULES_LINE, '').replace(/^\s*(?:\d+[.)]\s+|[*+-]+\s*)/, '').trim();
    for (const [list] of line.matchAll(RULE_ID_LIST)) {
      const [first, ...rest] = list.split('·');
      for (const id of [first, ...rest.map((number) => `${first.replace(/\d+$/, '')}${number}`)]) if (!named.has(id)) named.set(id, reason);
    }
  }
  return named;
}

function readBlobs(oids, root) {
  const blobs = new Map();
  if (!oids.length) return blobs;
  const raw = git(['cat-file', '--batch'], root, { encoding: null, input: `${oids.join('\n')}\n` });
  let pos = 0;
  while (pos < raw.length) {
    const nl = raw.indexOf(10, pos);
    if (nl < 0) break;
    const [oid, type, sizeText] = raw.toString('utf8', pos, nl).split(' ');
    pos = nl + 1;
    if (type === 'missing') continue;
    const size = Number(sizeText);
    blobs.set(oid, raw.toString('utf8', pos, pos + size));
    pos += size + 1;
  }
  return blobs;
}

/** Dates (ISO) of each rule's declaration in any guide path, read with `guideRules`: `added` = first commit where the ID is active,
 * `changed` = last commit that gave it another declaration line. First-parent only: a text that a merge left out was never in force,
 * and one written in the merge itself was. */
export function ruleDates(root = ROOT) {
  const out = git([
    'log', '--first-parent', '--diff-merges=first-parent',
    '--reverse', '--raw', '--no-abbrev', '--no-renames', '-z', `--format=${RECORD}%cI`, '--', ...GUIDE_PATHSPECS,
  ], root);
  const commits = [];
  const oids = new Set();
  for (const block of out.split(RECORD)) {
    if (!block) continue;
    const parts = block.split('\0');
    const rawDate = parts[0]?.trim();
    if (!rawDate) continue;
    const iso = new Date(rawDate).toISOString();
    const changes = [];
    for (let i = 1; i + 1 < parts.length; i += 2) {
      const meta = parts[i].trim();
      const file = parts[i + 1];
      if (!meta.startsWith(':') || !file || file === 'AGENTS.md') continue;
      const [, newMode, , newOid, status] = meta.slice(1).split(' ');
      const active = status !== 'D' && newMode.startsWith('100') && !/^0+$/.test(newOid);
      if (active) oids.add(newOid);
      changes.push({ file, oid: active ? newOid : null });
    }
    commits.push({ iso, changes });
  }
  const blobs = readBlobs([...oids], root);
  const parsedCache = new Map();
  const rulesOf = (file, oid) => {
    const key = `${file}\0${oid}`;
    let cached = parsedCache.get(key);
    if (!cached) {
      const text = blobs.get(oid) ?? '';
      const lines = text.split(/\r?\n/);
      cached = new Map();
      for (const rule of guideRules([{ file, text }])) {
        if (!cached.has(rule.id)) cached.set(rule.id, lines[rule.line - 1]);
      }
      parsedCache.set(key, cached);
    }
    return cached;
  };
  const byFile = new Map();
  const dates = new Map();
  for (const { iso, changes } of commits) {
    for (const { file, oid } of changes) {
      if (oid === null) byFile.delete(file);
      else byFile.set(file, rulesOf(file, oid));
    }
    const active = new Map();
    for (const fileRules of byFile.values()) {
      for (const [id, line] of fileRules) if (!active.has(id)) active.set(id, line);
    }
    for (const [id, line] of active) {
      const known = dates.get(id);
      if (!known) dates.set(id, { added: iso, changed: iso, text: line });
      else if (line !== known.text) Object.assign(known, { changed: iso, text: line });
    }
  }
  return dates;
}

export function parseArgs(argv) {
  const options = { ref: 'HEAD', days: DEFAULT_DAYS, out: DEFAULT_OUT, report: false, reports: [], since: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => { if (i + 1 >= argv.length) throw new Error(`${arg} needs a value`); return argv[++i]; };
    if (arg === '--ref') options.ref = value();
    else if (arg === '--days') options.days = Number(value());
    else if (arg === '--out') options.out = value();
    else if (arg === '--report') options.report = true;
    else if (arg === '--reports') options.reports.push(value());
    else if (arg === '--since') options.since = value();
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!Number.isInteger(options.days) || options.days < 1) throw new Error('--days must be a positive integer');
  return options;
}

function write({ ref, days, out }, root = resolveRoot()) {
  const sha = git(['rev-parse', '--verify', `${ref}^{commit}`], root).trim();
  const until = git(['log', '-1', '--format=%cI', sha], root).trim();
  // In UTC, so lists made in different time zones keep their order; PR guard compares the dates.
  const untilDay = new Date(until).toISOString().slice(0, 10);
  const since = new Date(Date.parse(until) - days * 86_400_000).toISOString();
  // --topo-order: children before parents, which the rename walk needs; --since-as-filter: no early stop on a skewed date. No
  // --until: a later-dated rename still has to carry older fixes to today's name, so tally() leaves it out of the counts only.
  const log = git(['log', sha, '--topo-order', `--since-as-filter=${since}`, '--no-merges', '-M', '--name-status', `--format=${RECORD}%cI%x09%s`], root);
  const tracked = new Set(git(['ls-tree', '-r', '--name-only', '-z', sha], root).split('\0').filter(Boolean));
  const files = tally(parseLog(log), { keep: (file) => tracked.has(file) && isHotspotCandidate(file), until });
  writeFileSync(path.resolve(root, out), render({ ref: sha, until: untilDay, days, minFixes: MIN_FIXES, files }));
  console.log(`hotspots: ${files.length} file(s) with at least ${MIN_FIXES} fixes in the ${days} days to ${untilDay} -> ${out}`);
}

/** Every `*REPORT*.md` under dir, in any case (lane reports are `W-…-REPORT.md`, slice-close reports `rq-report.md`). An unreadable folder throws: a missing report folder must not read as «no citation». */
export function reportFiles(dir) {
  const found = [];
  const walk = (folder) => {
    let entries;
    try { entries = readdirSync(folder, { withFileTypes: true }); } catch (error) { throw new Error(`cannot read report folder ${folder}: ${error.code ?? error.message}`); }
    for (const entry of entries) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && /report.*\.md$/i.test(entry.name)) found.push(full);
    }
  };
  walk(dir);
  return found;
}

function report({ out, reports, since }, root = resolveRoot()) {
  const { files: hot } = JSON.parse(readFileSync(path.resolve(root, out), 'utf8'));
  const guides = git(['ls-files', '-z', '--', ...GUIDE_PATHSPECS], root).split('\0').filter(Boolean);
  const rules = guideRules(guides.map((file) => ({ file, text: readFileSync(path.join(root, file), 'utf8') })));

  const missing = uncovered(Object.entries(hot), rules);
  console.log(`## Hotspot files without a covering rule (${missing.length} of ${Object.keys(hot).length})\n`);
  for (const [file, entry] of missing) console.log(`- \`${file}\` · ${entry.fixes} fixes · last: ${entry.titles[0]}`);

  const tags = git(['tag', '-l', 'v[0-9]*.0', '--sort=-creatordate'], root).split('\n').filter((tag) => /^v\d+\.\d+\.0$/.test(tag));
  const tagged = tags[1] ? git(['log', '-1', '--format=%cI', tags[1]], root).trim() : null;
  if (!since && !tagged) throw new Error('no --since and fewer than two vX.Y.0 tags');
  const from = since ?? new Date(tagged).toISOString();
  const dirs = reports.length ? reports : [process.env.AP_MAIN ? path.join(process.env.AP_MAIN, '.review') : path.join(root, '.review')];
  const start = Date.parse(from);
  const cited = dirs.flatMap(reportFiles).map((file) => ({ file, at: statSync(file).mtimeMs })).filter(({ at }) => at >= start)
    .map((entry) => ({ ...entry, text: readFileSync(entry.file, 'utf8') }));
  const texts = cited.map(({ text }) => text);
  const dates = ruleDates(root);
  const result = uncited(rules, texts, { since: from, addedAt: (rule) => dates.get(rule.id)?.added ?? null });
  console.log(`\n## Rules no review report cited since ${from.slice(0, 10)} (${result.rules.length} of ${rules.length}; ${texts.length} report(s) in ${dirs.join(', ')}; ${result.tooNew} newer rule(s) not judged)\n`);
  for (const rule of result.rules) console.log(`- **${rule.id}** · \`${rule.file}:${rule.line}\``);

  const wrong = cited.map((entry) => ({ ...entry, ids: wrongRules(entry.text) }));
  const open = rules.map((rule) => ({ rule, by: wrong.filter(({ at, ids }) => ids.has(rule.id) && at > Date.parse(dates.get(rule.id)?.changed ?? 0)) }))
    .filter(({ by }) => by.length);
  console.log(`\n## Rules a review called wrong and nobody changed since (${open.length})\n`);
  for (const { rule, by } of open) {
    const last = by.reduce((a, b) => (b.at > a.at ? b : a));
    const reason = last.ids.get(rule.id);
    const chars = [...reason];
    const summary = chars.length > REASON_LENGTH ? `${chars.slice(0, REASON_LENGTH).join('')}…` : reason;
    console.log(`- **${rule.id}** · \`${rule.file}:${rule.line}\` · ${by.map(({ file }) => `\`${path.basename(file)}\``).join(', ')} · ${summary}`);
  }
}

function main() {
  let options;
  try { options = parseArgs(process.argv.slice(2)); } catch (error) { console.error(error.message); process.exit(2); }
  try {
    if (options.report) report({ ...options, since: options.since && new Date(options.since).toISOString() });
    else write(options);
  } catch (error) { console.error(`hotspots: ${error.message}`); process.exit(2); }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main();
