import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as guard from './pr-guard.mjs';

test('each seeded direct read allowlist permits only reductions', () => {
  const path = 'direct-query-hook-allowlist.txt';
  const before = 'src/existing.ts 2\nsrc/removed.ts 1\n';
  assert.equal(guard.directReadAllowlistVerdict(path, null, before).ok, true);
  assert.equal(guard.directReadAllowlistVerdict(path, before, before).ok, true);
  assert.equal(guard.directReadAllowlistVerdict(path, before, 'src/existing.ts 1\n').ok, true);
  assert.equal(guard.directReadAllowlistVerdict(path, before, '').ok, true);
  assert.equal(guard.directReadAllowlistVerdict(path, before, null).ok, false);
  for (const current of ['src/existing.ts 3\n', 'src/existing.ts 1\nsrc/added.ts 1\n']) {
    const verdict = guard.directReadAllowlistVerdict(path, before, current);
    assert.equal(verdict.ok, false);
    assert.match(verdict.detail, /src\/(existing|added)\.ts/);
  }
});
