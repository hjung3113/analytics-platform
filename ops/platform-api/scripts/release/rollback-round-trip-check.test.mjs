import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./rollback-round-trip-check.sh', import.meta.url));
const valid = ['--prev-tag', 'prev', '--tag', 'next'];
const fakeDocker = `#!/bin/sh
printf '%s\\n' "$*" >> "$DOCKER_LOG"
case "$SCENARIO" in full-*)
  # Enough of a stack for the whole rehearsal. The first migrate job moves the job queue schema from 30
  # to 49 with its migration; a later one only when it is asked to raise the version. The last writer wins.
  case "$*" in
    *"select version from pgboss.version"*)
      last="$(grep -E "run --rm --no-deps .*migrate|update pgboss.version" "$DOCKER_LOG" | tail -n 1)"
      case "$SCENARIO:$last" in
        full-same-queue-schema:*|*:) echo 30 ;;
        *:*"set version = "*) echo "\${last##*= }" ;;
        full-queue-schema:*RAISE_JOB_QUEUE_VERSION=1*) echo 49 ;;
        *) [ "$(grep -c "run --rm --no-deps .*migrate" "$DOCKER_LOG")" = 1 ] && echo 49 || echo 30 ;;
      esac
      exit 0 ;;
    # Each upgrade.sh run finds the previous backend installed.
    "run "*"--entrypoint node"*pg-boss*) echo 30; exit 0 ;;
    *"datname='platform'"*) echo '1 0 2 0'; exit 0 ;;
    *to_regclass*) printf 'core.workspaces\\ndrizzle.__drizzle_migrations\\n'; exit 0 ;;
    *"union all"*) printf 'core.workspaces|1\\ndrizzle.__drizzle_migrations|1\\n'; exit 0 ;;
    *"select id, hash, created_at"*) echo '1|fixture-hash|1'; exit 0 ;;
    *"printenv MINIO_ROOT_"*) echo fixture; exit 0 ;;
    *"pg_dump"*) echo dump; exit 0 ;;
    "image ls"*":pre-*") name="\${*##*reference=}"
      sed -n "s/^tag sha256:fixture \\(\${name%:*}:pre-.*\\)$/\\1/p" "$DOCKER_LOG"; exit 0 ;;
  esac ;;
esac
case "$1 $2" in
  "image inspect")
    # upgrade.sh reads the immutable ids of its target images.
    case "$*" in *"{{.Id}}"*) echo sha256:target; exit 0 ;; esac
    case "$*" in *"platform-release-web:next") [ "$SCENARIO" != missing ] || exit 1 ;; esac
    echo linux/amd64
    ;;
  "image ls")
    case "$SCENARIO:$*" in
      occupied:*backend:local) echo occupied ;;
      preoccupied:*migrate:pre-*) echo platform-release-migrate:pre-20200101T000000Z ;;
    esac
    ;;
  "tag platform-release-backend:prev") [ "$SCENARIO" != install-tag-fails ] || exit 17 ;;
  "inspect --format")
    case "$*" in
      *.State.Health*) echo running healthy ;;
      *'{{range .Mounts}}'*fixture-postgres) printf 'running\\0372026-01-01T00:00:00Z\\037true\\037sha256:fixture\\036M\\037volume\\037fixture_postgres\\037/var/lib/postgresql/data\\036' ;;
      *'{{range .Mounts}}'*fixture-minio) printf 'running\\0372026-01-01T00:00:00Z\\037true\\037sha256:fixture\\036M\\037volume\\037fixture_minio\\037/data\\036' ;;
      *) echo sha256:fixture ;;
    esac ;;
  "exec -u")
    case "$*" in
      *"fixture-postgres sh -c "*) printf 'S\\t/var/lib/postgresql/data\\t10:1\\t1000\\t0\\nM\\n21 1 8:1 / / rw - ext4 /dev/sda1 rw\\n22 21 8:2 /pg /var/lib/postgresql/data rw - ext4 /dev/sda2 rw\\nEND\\n' ;;
      *"fixture-minio sh -c "*) printf 'S\\t/data\\t10:2\\t1000\\t0\\nM\\n21 1 8:1 / / rw - ext4 /dev/sda1 rw\\n22 21 8:2 /minio /data rw - ext4 /dev/sda2 rw\\nEND\\n' ;;
    esac ;;
  "ps -a")
    case "$*" in
      *"service=postgres"*"oneoff=False --format {{.ID}} {{.Names}} {{.State}}") echo fixture-postgres fixture-postgres-1 running ;;
      *"service=minio"*"oneoff=False --format {{.ID}} {{.Names}} {{.State}}") echo fixture-minio fixture-minio-1 running ;;
      *"service="*"oneoff=False --format {{.ID}} {{.Names}} {{.State}}") echo fixture-container fixture-1 running ;;
    esac ;;
  "volume ls") printf 'fixture_postgres\\nfixture_minio\\n' ;;
  compose\\ *)
    case "$*" in
      "compose version --short") echo 2.29.1 ;;
      *" config --hash "*) echo "service fixture-hash" ;;
      *" config") printf 'services:\\n  backend:\\n    environment:\\n      STORAGE_S3_BUCKET: fixture-bucket\\nvolumes:\\n  release-minio-data:\\n    name: fixture_minio\\n  release-postgres-data:\\n    name: fixture_postgres\\n' ;;
      *" config postgres minio") printf 'services:\\n  minio:\\n  postgres:\\n' ;;
      *"--progress quiet run --rm --name "*-volcheck-*" --entrypoint sh postgres -c "*) printf 'S\\t/var/lib/postgresql/data\\t10:1\\t1000\\t0\\nM\\n21 1 8:1 / / rw - ext4 /dev/sda1 rw\\n22 21 8:2 /pg /var/lib/postgresql/data rw - ext4 /dev/sda2 rw\\nEND\\n' ;;
      *"--progress quiet run --rm --name "*-volcheck-*" --entrypoint sh minio -c "*) printf 'S\\t/data\\t10:2\\t1000\\t0\\nM\\n21 1 8:1 / / rw - ext4 /dev/sda1 rw\\n22 21 8:2 /minio /data rw - ext4 /dev/sda2 rw\\nEND\\n' ;;
      *"select hash from drizzle"*) echo fixture-hash ;;
    esac
    ;;
  run\\ *)
    case "$*" in
      *"--entrypoint cat"*) echo '{"entries":[{"tag":"0000_fixture"}]}' ;;
      *"--entrypoint sh"*) echo 'fixture-hash  0000_fixture.sql' ;;
    esac
    ;;
  "tag sha256:fixture")
    case "$SCENARIO:$*" in partial:*migrate:pre-*) exit 17 ;; esac
    ;;
esac
`;

function run(args, scenario = '') {
  const dir = mkdtempSync(join(tmpdir(), 'ap-rollback-test-'));
  try {
    const log = join(dir, 'docker.log');
    writeFileSync(join(dir, 'docker'), fakeDocker, { mode: 0o755 });
    const result = spawnSync('bash', [script, ...args], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${dir}:${process.env.PATH}`,
        TMPDIR: dir,
        DOCKER_LOG: log,
        SCENARIO: scenario,
      },
    });
    const calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
    return { ...result, calls };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

for (const args of [
  [],
  ['--prev-tag'],
  ['--prev-tag', 'prev'],
  ['--tag', 'next'],
  ['--prev-tag', 'prev', '--tag', 'prev'],
  ['--prev-tag', 'local', '--tag', 'next'],
  ['--prev-tag', 'prev', '--tag', 'pre-20261125T000000Z'],
  ['--prev-tag', '../prev', '--tag', 'next'],
  [...valid, '--tag', 'again'],
  [...valid, '--unexpected'],
]) {
  test(`refuses invalid arguments before Docker: ${args.join(' ') || '(none)'}`, () => {
    const result = run(args);
    assert.equal(result.status, 2, result.stderr);
    assert.deepEqual(result.calls, []);
  });
}

for (const [scenario, diagnosis] of [
  ['missing', /platform-release-web:next/],
  ['occupied', /platform-release-backend:local/],
]) {
  test(`preflight refuses ${scenario} images before changing Docker state`, () => {
    const result = run(valid, scenario);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, diagnosis);
    assert.ok(result.calls.length > 0);
    assert.ok(
      result.calls.every((call) => /^image (inspect|ls) /.test(call)),
      result.calls,
    );
  });
}

test('names a failed install tag step and preserves its exit code', () => {
  const result = run(valid, 'install-tag-fails');
  assert.equal(result.status, 17, result.stderr);
  assert.match(result.stderr, /first install/);
  assert.equal(
    result.calls.at(-1),
    'tag platform-release-backend:prev platform-release-backend:local',
  );
});

test('cleanup never removes a :pre-* tag that existed before the run, and always drops its :local tags', () => {
  const result = run(valid, 'preoccupied');
  assert.ok(
    result.calls.some((call) => call.endsWith(' down --volumes')),
    result.stderr,
  );
  const removed = result.calls.filter((call) => call.startsWith('image rm '));
  assert.ok(
    removed.every((call) => !call.includes(':pre-')),
    `foreign rollback tag removed: ${removed.join(' | ')}`,
  );
  for (const name of ['backend', 'migrate', 'web']) {
    assert.ok(removed.includes(`image rm --no-prune platform-release-${name}:local`), removed);
  }
});

const readiness = (call) => call.includes('/health/ready');
const setsQueueVersion = (call) => call.includes('update pgboss.version');

test('the rollback puts a job queue schema version the upgrade moved back before it starts the previous backend', () => {
  const result = run(valid, 'full-queue-schema');
  assert.equal(result.status, 0, result.stderr);
  const update = result.calls.findIndex(setsQueueVersion);
  assert.match(result.calls[update] ?? '', /update pgboss\.version set version = 30$/);
  assert.equal(result.calls.filter(setsQueueVersion).length, 1);
  const stop = result.calls.findLastIndex((call, i) => i < update && / stop backend$/.test(call));
  const start = result.calls.findIndex((call) => / --force-recreate .*backend edge$/.test(call));
  assert.ok(stop < update && update < start, result.calls.join('\n'));
  assert.ok(result.calls.slice(0, stop).filter(readiness).length >= 2, 'stopped after the upgrade');
});

test('after the rollback it upgrades again without touching the version, and the new backend answers', () => {
  const result = run(valid, 'full-queue-schema');
  assert.equal(result.status, 0, result.stderr);
  const start = result.calls.findIndex((call) => / --force-recreate .*backend edge$/.test(call));
  const again = result.calls.slice(start + 1);
  const migrate = again.findIndex((call) =>
    / run --rm --no-deps -e RAISE_JOB_QUEUE_VERSION=1 migrate$/.test(call),
  );
  assert.ok(again.slice(0, migrate).some(readiness), 'the previous backend answered first');
  assert.ok(again.slice(migrate).filter(readiness).length >= 2, 'the new backend answered');
  assert.deepEqual(again.filter(setsQueueVersion), []);
  assert.match(result.stdout, /upgraded again \(next\) returned 200/);
});

test('fails when the second upgrade leaves the job queue schema version set back', () => {
  const result = run(valid, 'full-not-raised');
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /second upgrade readiness: job queue schema version 30, expected 49/);
});

test('the rollback leaves an unchanged job queue schema version alone', () => {
  const result = run(valid, 'full-same-queue-schema');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.calls.filter(setsQueueVersion), []);
});
