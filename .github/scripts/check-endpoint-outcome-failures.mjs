import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { cutoffFailureKey, isApprovedFailureKey, isReleaseBaselineAddition } from '../../apps/platform-web/src/__tests__/query/endpoint-outcomes.release-cutoff.ts';

const list = 'apps/platform-web/src/__tests__/query/endpoint-outcomes.known-failures.ts';
const releaseCutoff = 'apps/platform-web/src/__tests__/query/endpoint-outcomes.release-cutoff.ts';

async function readRows(source, label) {
  const code = stripTypeScriptTypes(source);
  const { knownFailures } = await import(`data:text/javascript,${encodeURIComponent(code)}`);
  assert(Array.isArray(knownFailures), `${label} must export a knownFailures array`);
  const keys = new Set();
  for (const [index, row] of knownFailures.entries()) {
    assert(Array.isArray(row) && row.length === 5, `Invalid known failure in ${label} at row ${index + 1}: expected five fields`);
    const [screen, endpoint, outcome, mode, kind] = row;
    assert(typeof screen === 'string' && screen.trim() && typeof endpoint === 'string' && endpoint.trim()
      && ['empty', 'too_large', 'forbidden'].includes(outcome)
      && (mode === 'endpoint' || (mode === 'menu-forbidden' && outcome === 'forbidden'))
      && ['unchanged', 'generic-error', 'same-notice'].includes(kind),
    `Invalid known failure in ${label} at row ${index + 1}: ${JSON.stringify(row)}`);
    const key = cutoffFailureKey(row);
    assert(!keys.has(key), `Duplicate known failure in ${label}: ${key}`);
    keys.add(key);
  }
  return knownFailures;
}

function addedFailures(base, current) {
  const allowed = new Set(base.map(cutoffFailureKey));
  return current.filter(row => !allowed.has(cutoffFailureKey(row)));
}

async function compareFailures(beforeSource, readCurrent, base, { hasCutoff = true } = {}) {
  const current = await readRows(readCurrent(), 'current list');
  // Allow initial-introduction comparison only when the base has neither the cutoff file nor the list file.
  assert(beforeSource !== undefined || !hasCutoff, `Base ${base} has the release cutoff but is missing the known failure list (${list})`);
  const added = beforeSource === undefined
    ? current.filter(row => !isApprovedFailureKey(cutoffFailureKey(row)))
    : addedFailures(await readRows(beforeSource, `base ${base}`), current)
      .filter(row => hasCutoff || !isReleaseBaselineAddition(cutoffFailureKey(row)));
  const cutoff = beforeSource === undefined ? 'the v0.62.0 release cutoff' : base;
  assert.deepEqual(added, [], `Known endpoint outcome failures added since ${cutoff}:\n${added.map(row => row.join(' / ')).join('\n')}`);
}

async function main([base]) {
  if (base === '--self-test') {
    const original = ['home', 'home.notices', 'empty', 'endpoint', 'unchanged'];
    const remaining = ['home', 'home.other', 'empty', 'endpoint', 'unchanged'];
    const current = await readRows(`export const knownFailures: readonly string[][] = ${JSON.stringify([remaining, original])};`, 'self-test');
    assert.deepEqual(addedFailures([remaining], current), [original], 'A removed original fingerprint cannot be re-added');
    assert.deepEqual(addedFailures(current, [remaining]), []);
    const source = rows => `export const knownFailures: readonly string[][] = ${JSON.stringify(rows)};`;
    const invalid = [...remaining.slice(0, 2), 'ok', ...remaining.slice(3)];
    const approved = ['log-knowledge-model', 'logKnowledge.items', 'empty', 'endpoint', 'generic-error'];
    await compareFailures(undefined, () => source([approved]), 'test base', { hasCutoff: false });
    const reclassified = [...approved.slice(0, 4), 'same-notice'];
    await compareFailures(undefined, () => source([reclassified]), 'test base', { hasCutoff: false });
    await compareFailures(source([approved]), () => source([reclassified]), 'test base');
    const baselineAddition = ['eqv-onboarding', 'eqv.fleet', 'forbidden', 'endpoint', 'same-notice'];
    await compareFailures(undefined, () => source([approved, baselineAddition]), 'base without list or cutoff', { hasCutoff: false });
    await compareFailures(source([approved]), () => source([approved, baselineAddition]), 'base before cutoff', { hasCutoff: false });
    await assert.rejects(
      compareFailures(undefined, () => source([approved, baselineAddition]), 'base with cutoff only', { hasCutoff: true }),
      /has the release cutoff but is missing the known failure list/,
    );
    await assert.rejects(
      compareFailures(source([approved]), () => source([approved, baselineAddition]), 'base with list and cutoff', { hasCutoff: true }),
      /Known endpoint outcome failures added/,
      'A removed baseline addition cannot be re-added',
    );
    await assert.rejects(
      compareFailures(source([]), () => source([approved]), 'base before cutoff', { hasCutoff: false }),
      /Known endpoint outcome failures added/,
      'An older fingerprint cannot be re-added during the baseline expansion',
    );
    const missingCurrent = () => { throw new Error('ENOENT: current failure list'); };
    const cases = [
      ['base without list or cutoff', undefined, () => source([remaining]), /Known endpoint outcome failures added/, { hasCutoff: false }],
      ['current file missing', undefined, missingCurrent, /ENOENT/, { hasCutoff: false }],
      ['duplicate current row', source([original]), () => source([original, original]), /Duplicate known failure/],
      ['invalid base tuple', source([invalid]), () => source([]), /Invalid known failure/],
      ['unapproved reclassification', source([original]), () => source([[...original.slice(0, 4), 'same-notice']]), /Known endpoint outcome failures added/],
      ['removed reclassified row', source([]), () => source([reclassified]), /Known endpoint outcome failures added/],
      ['both kinds for one reclassified row', source([approved]), () => source([approved, reclassified]), /Duplicate known failure/],
    ];
    for (const [name, before, readCurrent, expected, options] of cases) {
      await assert.rejects(compareFailures(before, readCurrent, 'test base', options), expected, name);
    }
    console.log('Endpoint outcome failure check self-test passed');
    return;
  }
  if (!base) throw new Error('usage: check-endpoint-outcome-failures.mjs <base-ref> | --self-test');
  const git = args => execFileSync('git', args, { encoding: 'utf8' });
  const baseCommit = git(['rev-parse', '--verify', `${base}^{commit}`]).trim();
  const before = git(['ls-tree', '--name-only', baseCommit, '--', list]).trim()
    ? git(['show', `${baseCommit}:${list}`])
    : undefined;
  // An earlier base can already have the initial list without the completed release cutoff.
  const hasCutoff = Boolean(git(['ls-tree', '--name-only', baseCommit, '--', releaseCutoff]).trim());
  await compareFailures(before, () => readFileSync(list, 'utf8'), base, { hasCutoff });
}

await main(process.argv.slice(2));
