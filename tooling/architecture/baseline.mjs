// Shared shrink-only baseline helpers and merge-base growth gate for check-boundaries.mjs (rules 12 and 13).
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { relative, sep } from 'node:path';

export const GROWTH_TRAILER_VALUE = /^#\d+[ \t]+\S/;
// Events that run after the PR gate. Any other event compares, so a future trigger is not exempt by default.
const GROWTH_SKIPPED_EVENTS = new Set(['push', 'workflow_dispatch']);

export function loadBaseline(path) {
  if (!existsSync(path)) return { pairs: null };
  const { total, pairs } = JSON.parse(readFileSync(path, 'utf8'));
  return { total, pairs: new Set(pairs) };
}

export function writeBaseline(path, pairs) {
  const sorted = [...pairs].sort();
  writeFileSync(path, `${JSON.stringify({ total: sorted.length, pairs: sorted }, null, 2)}\n`);
}

// Baseline growth against the merge-base (#1675). Skipped on a main push and a manual release run: PRs are the gate, and
// a squash commit has lost the PR commits' trailers. Base: FEATURE_LINT_BASE, as lint-root.mjs.
export function checkBaselineGrowth(
  root,
  path,
  headPairs,
  {
    strict = false,
    // Paths tried in order at the merge-base; `path` (the head location) is the default.
    basePaths,
    trailerKey = 'Boundary-Baseline-Growth',
    label = 'boundaries',
    prefix = '[boundary]',
    pairLabel = 'pair',
    hint = 'Import an approved surface instead',
    strictMessage = 'the schema baseline may only shrink',
    missingMessage = 'deleting it would re-freeze every off-surface pair',
    baseEnv = 'FEATURE_LINT_BASE',
    extractPairs = (parsed) => parsed.pairs,
    // Whether the merge-base's pairs already permit a head pair.
    covered = (basePairs, pair) => basePairs.has(pair),
    error = (message) => console.error(message),
    log = (message) => console.log(message),
    git = (...args) =>
      execFileSync('git', args, {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }),
  } = {},
) {
  if (GROWTH_SKIPPED_EVENTS.has(process.env.GITHUB_EVENT_NAME)) return 0;
  const base = process.env[baseEnv] || 'origin/main';
  let mergeBase;
  try {
    mergeBase = git('merge-base', base, 'HEAD').trim();
  } catch {
    if (process.env.CI) {
      error(
        `${prefix} cannot compare the baseline: no merge-base between ${base} and HEAD (fetch the base ref with full history)`,
      );
      return 1;
    }
    log(`${label}: baseline growth check skipped (no merge-base with ${base})`);
    return 0;
  }
  const rel = relative(root, path).split(sep).join('/');
  const candidates = basePaths ?? [rel];
  let listed;
  try {
    listed = new Set(
      git('ls-tree', '--full-tree', '-z', '--name-only', mergeBase, '--', ...candidates)
        .split('\0')
        .filter(Boolean),
    );
  } catch (err) {
    const detail = String(err?.stderr || err?.message || err).trim();
    error(
      `${prefix} cannot inspect baseline at ${mergeBase} (${candidates.join(', ')}): ${detail}`,
    );
    return 1;
  }
  const basePath = candidates.find((candidate) => listed.has(candidate));
  if (!basePath) return 0; // the merge-base tree confirmed no baseline file exists
  let baseText;
  try {
    baseText = git('show', `${mergeBase}:${basePath}`);
  } catch (err) {
    const detail = String(err?.stderr || err?.message || err).trim();
    error(`${prefix} cannot read baseline at ${mergeBase}:${basePath}: ${detail}`);
    return 1;
  }
  if (headPairs === null) {
    error(`${prefix} ${rel} exists at the merge-base but is missing here; ${missingMessage}`);
    return 1;
  }
  const basePairs = new Set(extractPairs(JSON.parse(baseText)));
  const added = [...headPairs].filter((pair) => !covered(basePairs, pair));
  if (added.length === 0) return 0;
  if (strict) {
    for (const pair of added) {
      error(
        `${prefix} ${rel}: ${pairLabel} added since the merge-base (${pair}); ${strictMessage}`,
      );
    }
    return added.length;
  }
  // git parses the trailer block, so a matching line in the message body does not count.
  const trailers = git(
    'log',
    `--format=%(trailers:key=${trailerKey},valueonly,unfold)`,
    `${mergeBase}..HEAD`,
  );
  if (trailers.split('\n').some((value) => GROWTH_TRAILER_VALUE.test(value.trim()))) {
    log(
      `${label}: ${added.length} baseline ${pairLabel}(s) added, approved by a ${trailerKey} trailer`,
    );
    return 0;
  }
  for (const pair of added) {
    error(
      `${prefix} ${rel}: ${pairLabel} added since the merge-base (${pair}); the baseline may only shrink. ${hint}, or add a commit trailer \`${trailerKey}: #<issue> <reason>\`.`,
    );
  }
  return added.length;
}
