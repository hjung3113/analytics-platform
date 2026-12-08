import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const list = 'apps/platform-web/src/__tests__/query/endpoint-outcomes.known-failures.ts';

async function readRows(source) {
  const code = stripTypeScriptTypes(source);
  const { knownFailures } = await import(`data:text/javascript,${encodeURIComponent(code)}`);
  return knownFailures;
}

function addedFailures(base, current) {
  const allowed = new Set(base.map(row => JSON.stringify(row)));
  return current.filter(row => !allowed.has(JSON.stringify(row)));
}

async function main([base]) {
  if (base === '--self-test') {
    const original = ['home', 'home.notices', 'empty', 'endpoint', 'unchanged'];
    const remaining = ['home', 'home.other', 'empty', 'endpoint', 'unchanged'];
    const current = await readRows(`export const knownFailures: readonly string[][] = ${JSON.stringify([remaining, original])};`);
    assert.deepEqual(addedFailures([remaining], current), [original], 'A removed original fingerprint cannot be re-added');
    assert.deepEqual(addedFailures(current, [remaining]), []);
    console.log('Endpoint outcome failure check self-test passed');
    return;
  }
  if (!base) throw new Error('usage: check-endpoint-outcome-failures.mjs <base-ref> | --self-test');
  const git = args => execFileSync('git', args, { encoding: 'utf8' });
  const baseCommit = git(['rev-parse', '--verify', `${base}^{commit}`]).trim();
  if (!git(['ls-tree', '--name-only', baseCommit, '--', list]).trim()) {
    // The outcome test's release cutoff governs the initial introduction.
    console.log('Endpoint outcome failure list is absent from the base');
    return;
  }
  const before = await readRows(git(['show', `${baseCommit}:${list}`]));
  const current = await readRows(readFileSync(list, 'utf8'));
  const added = addedFailures(before, current);
  assert.deepEqual(added, [], `Known endpoint outcome failures added since ${base}:\n${added.map(row => row.join(' / ')).join('\n')}`);
}

await main(process.argv.slice(2));
