// Focused test for the reset authorization in test-integration.sh (#4382): the wrapper refuses to hand an
// unauthorized, mismatching, ambiguous or production database to vitest, and names the reason without echoing a
// URL. Every refusing case stops at the policy (scripts/db/test-db-guard.mjs) before vitest, so no database is
// ever reached. The policy itself is covered case by case in
// scripts/db/test-db-guard.test.mjs and apps/platform-api/src/test-support/__tests__/test-db-guard-policy.test.ts.
// Run: node scripts/test-integration.test.mjs

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('test-integration.sh', import.meta.url));
const PASSWORD = 'synthetic-password-value';
const url = (role, port) => `postgres://${role}:${PASSWORD}@localhost:${port}/platform`;
const DEV = 'localhost:5434/platform';
const THROWAWAY = 'localhost:5439/platform';
// The grant names the development database: the most dangerous target a case could reach, so a case passes only
// when the check it is about refuses it for its own reason.
const toDev = (role, database = 'platform') =>
  `postgres://${role}:${PASSWORD}@localhost:5434/${database}`;
const grant = (target) => `TEST_DB_ALLOW_RESET=1\nTEST_DB_RESET_TARGET=${target}\n`;

// [name, DATABASE_URL, DATABASE_URL_MIGRATE, extra env lines, expected stderr, NODE_ENV (default test)]
const cases = [
  [
    'full environment without a grant',
    toDev('platform_app'),
    toDev('platform_migrate'),
    '',
    'TEST_DB_ALLOW_RESET=1 is not set',
  ],
  [
    'grant without its target',
    toDev('platform_app'),
    toDev('platform_migrate'),
    'TEST_DB_ALLOW_RESET=1\n',
    'TEST_DB_RESET_TARGET',
  ],
  [
    'development port',
    toDev('platform_app'),
    toDev('platform_migrate'),
    grant(DEV),
    'Refusing port 5434',
  ],
  [
    'app URL on 5434 beside a 5439 grant',
    toDev('platform_app'),
    url('platform_migrate', 5439),
    grant(THROWAWAY),
    'DATABASE_URL',
  ],
  [
    'migrate URL on 5434 beside a 5439 grant',
    url('platform_app', 5439),
    toDev('platform_migrate'),
    grant(THROWAWAY),
    'DATABASE_URL_MIGRATE',
  ],
  [
    'development port with only TEST_DB_NO_RESET',
    toDev('platform_app'),
    toDev('platform_migrate'),
    'TEST_DB_NO_RESET=1\n',
    'TEST_DB_ALLOW_RESET=1 is not set',
  ],
  [
    'development port with the dev override but no grant',
    toDev('platform_app'),
    toDev('platform_migrate'),
    'PLATFORM_API_ALLOW_DEV_DB=1\n',
    'TEST_DB_ALLOW_RESET=1 is not set',
  ],
  [
    'development port with the dev override on another database',
    toDev('platform_app', 'platform_other'),
    toDev('platform_migrate', 'platform_other'),
    `PLATFORM_API_ALLOW_DEV_DB=1\n${grant('localhost:5434/platform_other')}`,
    'is not it',
  ],
];

const ambiguous = [
  [
    'query port overrides the authority',
    `postgres://u:${PASSWORD}@localhost:5439/platform?port=5434`,
  ],
  ['query without authority port', `postgres://u:${PASSWORD}@localhost/platform?port=5434`],
  [
    'query host overrides the authority',
    `postgres://u:${PASSWORD}@localhost:5439/platform?host=db.invalid`,
  ],
  [
    'at sign in query',
    `postgres://u:${PASSWORD}@localhost:5439/platform?application_name=review@host`,
  ],
  ['host list', `postgres://u:${PASSWORD}@localhost,db.invalid:5439/platform`],
  ['invalid URL', `postgres://u:${PASSWORD}@[invalid/platform`],
];
// One URL under test, the other a plain development URL, and a grant for the development database: a case is
// refused only by the check it is about, not by an unrelated mismatch.
for (const variable of ['DATABASE_URL', 'DATABASE_URL_MIGRATE']) {
  const pair = (target) =>
    variable === 'DATABASE_URL'
      ? [target, toDev('platform_migrate')]
      : [toDev('platform_app'), target];
  for (const [shape, target] of ambiguous) {
    cases.push([
      `${variable}: ${shape}`,
      ...pair(target),
      grant(DEV),
      `${variable} is not a plain, explicit PostgreSQL URL`,
    ]);
  }
  for (const [shape, target, extra] of [
    ['zero-padded port', `postgres://u:${PASSWORD}@localhost:05434/platform`, ''],
    ['PGPORT fallback', `postgres://u:${PASSWORD}@localhost/platform`, 'PGPORT=5434\n'],
  ]) {
    cases.push([
      `${variable}: ${shape}`,
      ...pair(target),
      `${extra}${grant(DEV)}`,
      'Refusing port 5434',
    ]);
  }
}
// The policy refuses production itself; the wrapper adds where the env file was.
cases.push([
  'production',
  url('platform_app', 5439),
  url('platform_migrate', 5439),
  grant(THROWAWAY),
  'NODE_ENV=production',
  'production',
]);
// Cases that pass the policy reach the vitest stub (the PATH set up below provides it); they pass the wrapper.
cases.push([
  'development database with the override and the grant',
  toDev('platform_app'),
  toDev('platform_migrate'),
  `PLATFORM_API_ALLOW_DEV_DB=1\n${grant(DEV)}`,
  'PASSES',
]);
cases.push([
  'throwaway port',
  url('platform_app', 5439),
  url('platform_migrate', 5439),
  grant(THROWAWAY),
  'PASSES',
]);
cases.push([
  'default port',
  'postgres://u:p@localhost/platform',
  'postgres://u:p@localhost/platform',
  grant('localhost:5432/platform'),
  'PASSES',
]);
cases.push([
  'explicit 5439 overrides PGPORT',
  url('platform_app', 5439),
  url('platform_migrate', 5439),
  `PGPORT=5434\n${grant(THROWAWAY)}`,
  'PASSES',
]);
// An inherited dev override used to mean nothing off port 5434; it still does.
cases.push([
  'inherited dev override on a throwaway port',
  url('platform_app', 5439),
  url('platform_migrate', 5439),
  `PLATFORM_API_ALLOW_DEV_DB=1\n${grant(THROWAWAY)}`,
  'PASSES',
]);

const dir = mkdtempSync(join(tmpdir(), 'test-integration-guard-'));
let failures = 0;
// Harmless vitest and pnpm: the real root backend command and every passing wrapper case end here, never in a real
// vitest. `granted` is what the bootstrap would see: a valid grant for the target that reaches it.
const probe = `#!/usr/bin/env node
const { spawnSync } = require('node:child_process');
const guard = spawnSync(process.execPath, [${JSON.stringify(fileURLToPath(new URL('db/test-db-guard.mjs', import.meta.url)))}, 'check', '--json']);
const granted = guard.status === 0 && JSON.parse(guard.stdout).mode === 'authorized';
process.stdout.write(JSON.stringify({ db: ['DATABASE_URL', 'DATABASE_URL_MIGRATE', 'WORKSPACE_ID'].some(k => k in process.env), optedOut: process.env.ALLOW_SKIPPED_INTEGRATION === '1', granted }));
`;
// pnpm stub: `pnpm run build:schemas` only records the call (no probe output); any other
// invocation (the integration script's `pnpm exec vitest run`) emits the probe.
const buildLog = join(dir, 'pnpm-build.log');
const pnpmStub = `#!/usr/bin/env node
const { appendFileSync } = require('node:fs');
if (process.argv[2] === 'run' && process.argv[3] === 'build:schemas' && process.argv.length === 4) {
  appendFileSync(${JSON.stringify(buildLog)}, 'build:schemas\\n');
  process.exit(0);
}
${probe.replace('#!/usr/bin/env node\n', '')}`;
writeFileSync(join(dir, 'vitest'), probe);
writeFileSync(join(dir, 'pnpm'), pnpmStub);
for (const bin of ['vitest', 'pnpm']) chmodSync(join(dir, bin), 0o755);
try {
  // Nothing of this process's shell reaches the wrapper: each case carries its whole authorization itself.
  const {
    PLATFORM_API_ALLOW_DEV_DB: _inherited,
    PGPORT: _pgport,
    TEST_DB_ALLOW_RESET: _g,
    TEST_DB_RESET_TARGET: _t,
    TEST_DB_NO_RESET: _n,
    PGHOST: _h,
    PGUSER: _u,
    PGDATABASE: _d,
    ...clean
  } = process.env;
  clean.PATH = `${dir}:${process.env.PATH}`;
  for (const [name, appUrl, migrateUrl, extraEnv, expected, nodeEnv = 'test'] of cases) {
    const envFile = join(dir, 'guard.env');
    writeFileSync(
      envFile,
      `DATABASE_URL=${appUrl}\nDATABASE_URL_MIGRATE=${migrateUrl}\nWORKSPACE_ID=00000000-0000-0000-0000-000000000001\n${extraEnv}`,
    );
    const run = spawnSync('bash', [SCRIPT], {
      env: { ...clean, PLATFORM_API_ENV_FILE: envFile, NODE_ENV: nodeEnv },
      encoding: 'utf8',
    });
    try {
      if (expected === 'PASSES') {
        assert.equal(run.status, 0, `${name}: exit`);
        assert.ok(
          run.stderr.includes('resetting and running against'),
          `${name}: stderr names the target`,
        );
      } else {
        assert.equal(run.status, 1, `${name}: exit`);
        assert.ok(run.stderr.includes(expected), `${name}: stderr names "${expected}"`);
      }
      assert.ok(!run.stderr.includes(PASSWORD), `${name}: stderr echoes the password`);
      process.stdout.write(`ok - ${name}\n`);
    } catch (err) {
      failures += 1;
      console.error(`not ok - ${name}\n${err.message}\nstderr: ${run.stderr}`);
    }
  }
  // #1100 b: the pre-rename FEEDBACKOPS_* keys are not read, not even as a fallback.
  const legacyEnv = join(dir, 'legacy.env');
  writeFileSync(
    legacyEnv,
    `DATABASE_URL=${url('platform_app', 5439)}\nDATABASE_URL_MIGRATE=${url('platform_migrate', 5439)}\nWORKSPACE_ID=test\n`,
  );
  const missingEnvFile = join(dir, 'does-not-exist.env');
  const legacyFile = spawnSync('bash', [SCRIPT], {
    env: {
      ...clean,
      NODE_ENV: 'test',
      PLATFORM_API_ENV_FILE: missingEnvFile,
      FEEDBACKOPS_ENV_FILE: legacyEnv,
    },
    encoding: 'utf8',
  });
  assert.equal(legacyFile.status, 1);
  assert.ok(legacyFile.stderr.includes(`no env file at ${missingEnvFile}`), legacyFile.stderr);
  const devEnvFile = join(dir, 'dev-target.env');
  writeFileSync(
    devEnvFile,
    `DATABASE_URL=${url('platform_app', 5434)}\nDATABASE_URL_MIGRATE=${url('platform_migrate', 5434)}\nWORKSPACE_ID=test\n${grant(DEV)}\n`,
  );
  const legacyOptIn = spawnSync('bash', [SCRIPT], {
    env: {
      ...clean,
      NODE_ENV: 'test',
      PLATFORM_API_ENV_FILE: devEnvFile,
      FEEDBACKOPS_ALLOW_DEV_DB: '1',
    },
    encoding: 'utf8',
  });
  assert.equal(legacyOptIn.status, 1);
  assert.ok(legacyOptIn.stderr.includes('Refusing port 5434'), legacyOptIn.stderr);
  console.log('ok - FEEDBACKOPS_ENV_FILE and FEEDBACKOPS_ALLOW_DEV_DB are not read as fallbacks');
  // Execute the actual root backend command against a harmless vitest executable.
  const caller = {
    ...clean,
    DATABASE_URL: url('platform_app', 5439),
    DATABASE_URL_MIGRATE: url('platform_migrate', 5439),
    WORKSPACE_ID: 'test',
    ALLOW_SKIPPED_INTEGRATION: '1',
    TEST_DB_ALLOW_RESET: '1',
    TEST_DB_RESET_TARGET: THROWAWAY,
    NODE_ENV: 'test',
  };
  const manifest = JSON.parse(
    readFileSync(new URL('../../../apps/platform-api/package.json', import.meta.url), 'utf8'),
  );
  const root = spawnSync('bash', ['-c', manifest.scripts.test], { env: caller, encoding: 'utf8' });
  assert.equal(root.status, 0, root.stderr);
  assert.equal(readFileSync(buildLog, 'utf8'), 'build:schemas\n', 'runtime schemas built once');
  // The caller's grant survives the unit command, but with the three reset inputs removed it authorizes nothing.
  assert.deepEqual(JSON.parse(root.stdout), { db: false, optedOut: true, granted: false });
  console.log(
    'ok - actual root backend command strips all reset inputs with a populated caller env',
  );
  const integrationEnv = join(dir, 'integration.env');
  writeFileSync(
    integrationEnv,
    `DATABASE_URL=${url('platform_app', 5439)}
DATABASE_URL_MIGRATE=${url('platform_migrate', 5439)}
WORKSPACE_ID=test
ALLOW_SKIPPED_INTEGRATION=1
${grant(THROWAWAY)}`,
  );
  const integration = spawnSync('bash', [SCRIPT], {
    env: { ...caller, PLATFORM_API_ENV_FILE: integrationEnv },
    encoding: 'utf8',
  });
  assert.equal(integration.status, 0, integration.stderr);
  assert.deepEqual(JSON.parse(integration.stdout), { db: true, optedOut: false, granted: true });
  console.log(
    'ok - separate integration path retains DB inputs and clears caller/env-file opt-out',
  );
  for (const missing of ['DATABASE_URL', 'DATABASE_URL_MIGRATE', 'WORKSPACE_ID']) {
    const env = { ...caller, PLATFORM_API_ENV_FILE: integrationEnv };
    delete env[missing];
    writeFileSync(
      integrationEnv,
      `${Object.entries(env)
        .filter(([key]) => ['DATABASE_URL', 'DATABASE_URL_MIGRATE', 'WORKSPACE_ID'].includes(key))
        .map(([key, value]) => `${key}=${value}`)
        .join('\n')}\n`,
    );
    const run = spawnSync('bash', [SCRIPT], { env, encoding: 'utf8' });
    assert.equal(run.status, 1);
    assert.ok(run.stderr.includes(`does not set ${missing}`));
  }
  console.log('ok - integration requires each of the three DB environment inputs');
  // #4771: the file `verify-db.sh create` writes goes through the wrapper and its guard, and hands the run the admin URL
  // of the same server on another database. The ordinary .env cannot supply that URL. psql and pnpm are stubs that log
  // their arguments and the libpq variables they see; psql lists ISSUE_DATABASES, or ISSUE_CLONES when asked for the
  // databases with the setting only `freshClone` makes.
  const issueRoot = join(dir, 'issue-root');
  const issueBin = join(dir, 'issue-bin');
  for (const path of [
    join(issueRoot, 'ops/platform-api'),
    join(issueRoot, 'apps/platform-api/migrations/meta'),
    issueBin,
  ]) {
    mkdirSync(path, { recursive: true });
  }
  writeFileSync(
    join(issueRoot, 'ops/platform-api/.env'),
    `WORKSPACE_ID=test\nexport CI_PG_ADMIN_URL=postgres://u:${PASSWORD}@db.invalid:5432/postgres\nPGHOSTADDR=192.0.2.1\nexport PGSERVICE=other\n`,
  );
  writeFileSync(
    join(issueRoot, 'apps/platform-api/migrations/meta/_journal.json'),
    '{"entries":[]}',
  );
  const issueLog = join(dir, 'issue-calls.log');
  const logCall = `const [tool, ...args] = [process.argv[1].split('/').pop(), ...process.argv.slice(2)];
const libpq = Object.keys(process.env).filter((key) => key.startsWith('PG') && key !== 'PGPASSWORD');
require('node:fs').appendFileSync(${JSON.stringify(issueLog)}, JSON.stringify({ tool, args, libpq }) + '\\n');
`;
  writeFileSync(
    join(issueBin, 'psql'),
    `#!/usr/bin/env node
${logCall}const list = args.find((arg) => arg.startsWith('SELECT datname FROM pg_database'));
if (list) console.log(process.env[list.includes('synchronous_commit=off') ? 'ISSUE_CLONES' : 'ISSUE_DATABASES'] ?? '');
`,
  );
  writeFileSync(
    join(issueBin, 'pnpm'),
    `#!/usr/bin/env node
${logCall}if (args[0] === 'exec') process.stdout.write(JSON.stringify([process.env.DATABASE_URL, process.env.CI_PG_ADMIN_URL]));
`,
  );
  for (const bin of ['psql', 'pnpm']) chmodSync(join(issueBin, bin), 0o755);
  const issueCaller = {
    ...clean,
    PATH: `${issueBin}:${process.env.PATH}`,
    NODE_ENV: 'test',
    WAVE_STATE: join(dir, 'issue-state'),
    VERIFY_DB_ROOT: issueRoot,
    CI_PG_ADMIN_URL: '',
  };
  const verifyDb = fileURLToPath(new URL('../conductor/scripts/verify-db.sh', import.meta.url));
  /** Runs verify-db.sh and returns the result with the psql and pnpm calls it made. */
  const runVerifyDb = (args, extraEnv = {}) => {
    writeFileSync(issueLog, '');
    const result = spawnSync('bash', [verifyDb, ...args], {
      env: { ...issueCaller, ...extraEnv },
      encoding: 'utf8',
    });
    const calls = readFileSync(issueLog, 'utf8').split('\n').filter(Boolean).map(JSON.parse);
    return { ...result, calls };
  };
  const created = runVerifyDb(['create', '4771'], {
    PGHOSTADDR: '192.0.2.1',
    PGSERVICE: 'other',
    PGOPTIONS: '-c search_path=other',
  });
  assert.equal(created.status, 0, `${created.stdout}${created.stderr}`);
  const issueEnvFile = join(issueCaller.WAVE_STATE, 'env.verify.4771');
  assert.equal(
    readFileSync(issueEnvFile, 'utf8').match(/CI_PG_ADMIN_URL=/g)?.length,
    1,
    'one admin URL: the generated one',
  );
  const issueRun = spawnSync('bash', [SCRIPT], {
    env: { ...issueCaller, PLATFORM_API_ENV_FILE: issueEnvFile },
    encoding: 'utf8',
  });
  assert.equal(issueRun.status, 0, issueRun.stderr);
  assert.deepEqual(JSON.parse(issueRun.stdout), [
    'postgres://platform_app:platform_app@localhost:5439/platform_4771',
    'postgres://postgres:postgres@localhost:5439/postgres',
  ]);
  process.stdout.write(
    'ok - the issue DB env file supplies its own CI_PG_ADMIN_URL to the integration run\n',
  );
  // Neither the caller's shell nor the ordinary .env can point psql or the migration at another server.
  assert.deepEqual(
    [...new Set(created.calls.map(({ tool }) => tool))].sort(),
    ['pnpm', 'psql'],
    'both clients ran',
  );
  for (const { tool, args, libpq } of created.calls) {
    assert.deepEqual(libpq, [], `${tool} ${args.join(' ')} sees libpq variables`);
  }
  assert.doesNotMatch(readFileSync(issueEnvFile, 'utf8'), /^(export )?PG/m);
  process.stdout.write('ok - verify-db.sh create runs without libpq variables\n');
  // `create` refuses a name whose clones could not be made, or that a cleanup would take for a clone; `drop` still
  // takes both, for databases made before the check.
  const atLimit = 'a'.repeat(35 - 'platform_'.length);
  assert.equal(runVerifyDb(['create', atLimit]).status, 0, 'a name of 35 characters is accepted');
  for (const [name, expected] of [
    [`${atLimit}a`, /35 characters or fewer/],
    ['12_c0a1b2c3d_1', /_c<8 hex>_<number>/],
    ['c0a1b2c3d_1', /_c<8 hex>_<number>/],
  ]) {
    const refused = runVerifyDb(['create', name]);
    assert.equal(refused.status, 2, `create ${name}: exit`);
    assert.match(refused.stderr, expected);
    assert.deepEqual(refused.calls, [], `create ${name}: no database client ran`);
    assert.equal(runVerifyDb(['drop', name]).status, 0, `drop ${name}: exit`);
  }
  process.stdout.write('ok - verify-db.sh create refuses names that clones cannot share\n');
  // `drop` takes the target and the clones a killed run of it left, and no other database.
  const own = ['platform_12', 'platform_12_c0a1b2c3d_1', 'platform_12_c0a1b2c3d_10'];
  // An issue database named like a clone, from before `create` refused such names.
  const legacy = 'platform_12_cfeedbeef_9';
  const otherClones = [
    `${legacy}_c00abcdef_1`,
    'platform_12_c0a1b2c3d_2_cdeadbeef_1',
    'platform_1_c0a1b2c3d_1',
    'platform_123_c0a1b2c3d_1',
    'platform_12-b_c0a1b2c3d_1',
    'platform_12_c0a1b2c3d_1_b',
    'platform_12_c0a1b2c_1',
    'platformx12_c0a1b2c3d_1',
  ];
  const clones = [...otherClones, ...own.slice(1)];
  const dropped = runVerifyDb(['drop', '12'], {
    ISSUE_CLONES: clones.join('\n'),
    ISSUE_DATABASES: [
      'postgres',
      'platform',
      'platform_12',
      'platform_123',
      legacy,
      ...clones,
    ].join('\n'),
  });
  assert.equal(dropped.status, 0, `${dropped.stdout}${dropped.stderr}`);
  const statements = dropped.calls.flatMap(({ args }) => args).join('\n');
  const named = (pattern) => [...statements.matchAll(pattern)].map(([, name]) => name).sort();
  assert.deepEqual(named(/DROP DATABASE IF EXISTS "([^"]+)"/g), own);
  assert.deepEqual(named(/pg_terminate_backend.* datname='([^']+)'/g), own);
  process.stdout.write('ok - verify-db.sh drop takes the clones of its own target only\n');
} finally {
  rmSync(dir, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`\n${failures} test case(s) failed`);
  process.exit(1);
}
process.stdout.write('\ntest-integration guard tests: OK\n');
