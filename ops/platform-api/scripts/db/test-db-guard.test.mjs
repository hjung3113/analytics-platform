// Focused test for the test-database reset policy CLI (scripts/db/test-db-guard.mjs): `check` is what the
// test:integration wrapper runs before vitest, and `grant` is what CI (ci/gate.sh integration) and the issue DB
// provisioning (conductor/scripts/verify-db.sh create) use to authorize the target they created. Pure: no network,
// no database, synthetic values only.
// Run: node scripts/db/test-db-guard.test.mjs

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('test-db-guard.mjs', import.meta.url));
const PASSWORD = 'synthetic-password-value';
const TARGET = 'db.invalid:5439/platform_synthetic';
const url = (role) => `postgres://${role}:${PASSWORD}@${TARGET}`;
const FULL = {
  DATABASE_URL: url('platform_app'),
  DATABASE_URL_MIGRATE: url('platform_migrate'),
  WORKSPACE_ID: '00000000-0000-0000-0000-000000000001',
};
const GRANT = { TEST_DB_ALLOW_RESET: '1', TEST_DB_RESET_TARGET: TARGET };

const run = (args, vars) =>
  spawnSync(process.execPath, [SCRIPT, ...args], {
    env: { PATH: process.env.PATH ?? '', NODE_ENV: 'test', ...vars },
    encoding: 'utf8',
  });

let failed = 0;
function check(name, body) {
  try {
    body();
    process.stdout.write(`ok - ${name}\n`);
  } catch (error) {
    failed += 1;
    console.error(`not ok - ${name}\n${error.message}`);
  }
}

const cases = [
  ['no database environment: silent, exit 0', {}, 0],
  ['authorized disposable target', { ...FULL, ...GRANT }, 0],
  ['no grant', { ...FULL }, 2],
  ['partial environment', { DATABASE_URL: FULL.DATABASE_URL }, 2],
  [
    'mismatching app URL',
    {
      ...FULL,
      ...GRANT,
      DATABASE_URL: `postgres://platform_app:${PASSWORD}@${TARGET.replace('5439', '5440')}`,
    },
    2,
  ],
  [
    'ambiguous migrate URL',
    { ...FULL, ...GRANT, DATABASE_URL_MIGRATE: `${url('platform_migrate')}?port=5434` },
    2,
  ],
  [
    'malformed URL',
    { ...FULL, ...GRANT, DATABASE_URL: `postgres://platform_app:${PASSWORD}@[${PASSWORD}` },
    2,
  ],
  [
    'a URL with a raw space beside a percent-encoded database',
    {
      ...FULL,
      ...GRANT,
      DATABASE_URL_MIGRATE: `postgres://platform_migrate:raw pass@${TARGET.replace('platform_synthetic', 'platform%5Fsynthetic')}`,
    },
    2,
  ],
  [
    'a URL with a percent-encoded database',
    {
      ...FULL,
      ...GRANT,
      DATABASE_URL: `postgres://platform_app:${PASSWORD}@${TARGET.replace('platform_synthetic', 'platform%5Fsynthetic')}`,
    },
    2,
  ],
  [
    'a URL with a malformed percent escape',
    { ...FULL, ...GRANT, DATABASE_URL: `postgres://platform_app:%zz@${TARGET}` },
    2,
  ],
  [
    'development port without the override',
    {
      ...FULL,
      TEST_DB_ALLOW_RESET: '1',
      TEST_DB_RESET_TARGET: 'localhost:5434/platform',
      DATABASE_URL: `postgres://platform_app:${PASSWORD}@localhost:5434/platform`,
    },
    2,
  ],
];
for (const [name, vars, status] of cases) {
  check(`check: ${name}`, () => {
    for (const args of [['check'], ['check', '--json']]) {
      const result = run(args, vars);
      assert.equal(result.status, status, `${args.join(' ')}: exit\n${result.stderr}`);
      assert.ok(
        !`${result.stdout}${result.stderr}`.includes(PASSWORD),
        `${args.join(' ')}: output echoes the password`,
      );
      if (status === 2) {
        if (args.includes('--json')) {
          const refusal = JSON.parse(result.stdout);
          assert.ok(typeof refusal.code === 'string' && refusal.code.length > 0, 'names a code');
          assert.ok(refusal.message.length > 0, 'names the reason');
        } else {
          assert.equal(result.stdout, '', 'prints the refusal nowhere but stderr');
          assert.ok(result.stderr.includes('test-db-guard: '), 'names itself on stderr');
        }
      } else if (args.includes('--json')) {
        assert.ok(['unit', 'authorized'].includes(JSON.parse(result.stdout).mode));
      } else {
        assert.equal(result.stdout, '', 'prints nothing on success without --json');
      }
    }
  });
}

check('check --json refusal is one JSON line with code and message', () => {
  const result = run(['check', '--json'], FULL);
  const lines = result.stdout.trim().split('\n');
  assert.equal(lines.length, 1);
  assert.deepEqual(Object.keys(JSON.parse(lines[0])).sort(), ['code', 'message']);
  assert.equal(JSON.parse(lines[0]).code, 'not-authorized');
});

check('grant prints the two grant lines for a disposable target', () => {
  const result = run(['grant', 'localhost', '5439', 'platform_4382']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    result.stdout,
    'TEST_DB_ALLOW_RESET=1\nTEST_DB_RESET_TARGET=localhost:5439/platform_4382\n',
  );
});

const badGrants = [
  ['the development port', 'localhost', '5434', 'platform'],
  ['a port out of range', 'localhost', '70000', 'platform'],
  ['a non-numeric port', 'localhost', '5439x', 'platform'],
  ['a database with a slash', 'localhost', '5439', 'platform/other'],
  ['a URL as host', 'postgres://u', '5439', 'platform'],
];
for (const [name, ...args] of badGrants) {
  check(`grant refuses ${name}`, () => {
    const result = run(['grant', ...args]);
    assert.equal(result.status, 2, result.stderr);
    assert.equal(result.stdout, '', 'prints no grant lines');
  });
}

check('usage errors exit 1 and print no grant', () => {
  for (const args of [[], ['other'], ['check', '--strict']]) {
    const result = run(args, FULL);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
  }
});

if (failed > 0) {
  console.error(`\n${failed} test case(s) failed`);
  process.exit(1);
}
process.stdout.write('\ntest-db-guard tests: OK\n');
