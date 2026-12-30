import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { before, describe, test } from 'node:test';
import {
  BACKUP,
  COMPOSE,
  MIGRATE_RUN,
  OPS,
  RESTORE,
  START_BACKEND,
  STOPPED,
  UPGRADE,
  assertStartsContainer,
  assertStoppedBlock,
  backupRun,
  lib,
  makeBackup,
  printedStarts,
  readCalls,
  run,
  tmp,
  writeRestoreStubFile,
  writeStub,
} from './backup.test-support.mjs';

before(() => {
  // The nested backup must be able to verify the lock owner's ancestry before it can reach a stub barrier.
  const { code, out, err } = run('bash', ['-c', 'ps -o ppid= -p "$$"']);
  assert.ok(
    code === 0 && /^\s*[1-9]\d*\s*$/.test(out ?? ''),
    `maintenance lock tests require a working ps for parent PID lookup: ${err || `exit ${code}, output ${out}`}`,
  );
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// These children and their test stubs share a private process group. Keep direct
// signals to the script in the assertions, and kill the whole group only on cleanup failure.
const spawnScript = (args, options) =>
  spawn('bash', args, { ...options, cwd: OPS, detached: true });

// The limit only ends a hang. It must stay far above the run time on a busy runner.
async function waitForChild(event, pending, stderr, timeout = 60000) {
  let timer;
  try {
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`timed out waiting for script ${event}: ${stderr()}`)),
        timeout,
      );
    });
    return await Promise.race([pending, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

async function waitForBarrier(t, block, child, stderr) {
  const reached = join(block, 'reached');
  const release = join(block, 'release');
  const closed = new Promise((resolve) => child.once('close', resolve));
  // A failed assertion can leave the stub waiting even after the script under test has exited.
  t.after(async () => {
    try {
      writeFileSync(release, '');
      await waitForChild('close after releasing the barrier', closed, stderr, 5000);
    } catch (error) {
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch (killError) {
        if (killError.code !== 'ESRCH') {
          throw new AggregateError([error, killError], 'maintenance script cleanup failed');
        }
      } finally {
        child.stdout?.destroy();
        child.stderr?.destroy();
        child.unref();
      }
      throw error;
    }
  });
  const end = Date.now() + 20000;
  while (!existsSync(reached)) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`script exited before reaching ${reached}: ${stderr()}`);
    }
    if (Date.now() > end) throw new Error(`timed out waiting for ${reached}: ${stderr()}`);
    await sleep(25);
  }
}

describe('OPS-05 one maintenance lock per installation (stub docker)', () => {
  function stubbed() {
    const bin = tmp();
    const log = join(tmp(), 'calls.log');
    writeStub(bin, log);
    const envFile = join(tmp(), 'env');
    writeFileSync(
      envFile,
      'MINIO_IMAGE=site/minio:test\nPOSTGRES_PASSWORD=x\nNOTIFICATION_EMAIL_CHANNEL=mock\n',
    );
    return { bin, log, envFile };
  }

  test('a second backup during an upgrade is refused at once, touching nothing; the nested backup proceeds', async (t) => {
    const maint = tmp();
    const block = tmp();
    const up = stubbed();
    const child = spawnScript(
      [UPGRADE, 'local', '--env-file', up.envFile, '--compose-file', COMPOSE],
      {
        env: {
          PATH: `${up.bin}:${process.env.PATH}`,
          HOME: process.env.HOME,
          BACKUP_ROOT: tmp(),
          BACKUP_MAINTENANCE_DIR: maint,
          STUB_BLOCK_DIR: block,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let stderr = '';
    child.stderr.on('data', (d) => {
      stderr += d;
    });
    const closed = new Promise((resolve) => child.on('close', resolve));
    try {
      // Barrier: the upgrade is stopped inside its stop window (the stub blocks `stop backend`).
      await waitForBarrier(t, block, child, () => stderr);
      const second = stubbed();
      const other = run('bash', [BACKUP, '--env-file', second.envFile, '--compose-file', COMPOSE], {
        PATH: `${second.bin}:${process.env.PATH}`,
        BACKUP_ROOT: tmp(), // a different backup root must not bypass the lock
        BACKUP_MAINTENANCE_DIR: maint,
      });
      assert.equal(other.code, 3, other.err);
      assert.match(other.err, /another maintenance operation holds/);
      assert.match(other.err, /upgrade/);
      assert.match(other.err, /pid \d+ is running/);
      assert.match(other.err, /never taken over automatically/);
      assert.deepEqual(
        readCalls(second.log),
        [],
        'the refused backup ran no docker command at all',
      );
    } finally {
      writeFileSync(join(block, 'release'), '');
    }
    const code = await waitForChild('close', closed, () => stderr);
    assert.equal(code, 0, stderr);
    const calls = readCalls(up.log);
    assert.ok(
      calls.some((c) => /pg_dump /.test(c)),
      'the nested backup ran',
    );
    assert.ok(
      calls.findIndex((c) => /pg_dump /.test(c)) < calls.findIndex((c) => MIGRATE_RUN.test(c)),
    );
    assert.doesNotMatch(stderr, /another maintenance operation/);
    assert.deepEqual(readdirSync(maint), [], 'the lock is released at the end');
  });

  test('a stale lock is reported with its holder pid and is never taken over', () => {
    const maint = tmp();
    const lock = join(maint, 'platform-api.lock');
    mkdirSync(lock);
    writeFileSync(
      join(lock, 'owner'),
      'pid=2147483646\ntoken=x\noperation=backup\nsince=2026-01-01T03:15:00Z\n',
    );
    const r = backupRun({ BACKUP_MAINTENANCE_DIR: maint });
    assert.equal(r.code, 3);
    assert.match(r.err, /pid 2147483646 is NOT running/);
    assert.ok(r.err.includes(lock), 'names the lock to clear');
    assert.deepEqual(r.calls, []);
    assert.ok(existsSync(join(lock, 'owner')), 'the lock was not removed');
  });

  test('a lock directory of another compose project does not block', () => {
    const maint = tmp();
    mkdirSync(join(maint, 'other-project.lock'));
    const r = backupRun({ BACKUP_MAINTENANCE_DIR: maint });
    assert.equal(r.code, 0, r.err);
  });

  test('the lock is released after success and after a failure', () => {
    const maint = tmp();
    assert.equal(backupRun({ BACKUP_MAINTENANCE_DIR: maint }).code, 0);
    assert.deepEqual(readdirSync(maint), []);
    const failed = backupRun({
      BACKUP_MAINTENANCE_DIR: maint,
      STUB_PS_RC: '1',
    });
    assert.notEqual(failed.code, 0);
    assert.deepEqual(readdirSync(maint), []);
  });

  test('the backup restarts the backend only while it still holds the lock', () => {
    const maint = tmp();
    const probe = join(tmp(), 'lock-at-start.log');
    const r = backupRun({
      BACKUP_MAINTENANCE_DIR: maint,
      STUB_LOCK_OWNER: join(maint, 'platform-api.lock', 'owner'),
      STUB_LOCK_LOG: probe,
    });
    assert.equal(r.code, 0, r.err);
    assert.ok(r.calls.some((c) => START_BACKEND.test(c)));
    // The stub looks at the owner file at the very moment `docker start` runs: releasing before the restart fails this.
    assert.equal(readFileSync(probe, 'utf8').trim(), 'held');
    assert.deepEqual(readdirSync(maint), [], 'released after the restart');
  });
});

describe('N2 upgrade handles the web image with the others (stub docker)', () => {
  function upgradeRun(target, extraEnv = {}) {
    const bin = tmp();
    const log = join(tmp(), 'calls.log');
    writeStub(bin, log);
    const envFile = join(tmp(), 'env');
    writeFileSync(
      envFile,
      'MINIO_IMAGE=site/minio:test\nPOSTGRES_PASSWORD=x\nNOTIFICATION_EMAIL_CHANNEL=mock\n',
    );
    const r = run('bash', [UPGRADE, target, '--env-file', envFile, '--compose-file', COMPOSE], {
      PATH: `${bin}:${process.env.PATH}`,
      BACKUP_ROOT: tmp(),
      ...extraEnv,
    });
    return { ...r, calls: readCalls(log), log: readCalls(log).join('\n') };
  }

  test('<tag> without platform-release-web:<tag> refuses before stopping anything', () => {
    const r = upgradeRun('v2', {
      STUB_MISSING_IMAGE: 'platform-release-web:v2',
    });
    assert.notEqual(r.code, 0);
    assert.match(r.err, /platform-release-web:v2 not found/);
    assert.match(r.err, /docker tag platform-release-web:local platform-release-web:v2/);
    assert.equal(
      r.calls.findIndex((c) => /^compose (?!version )|^tag |^run /.test(c)),
      -1,
      `no compose (but its version), tag or run call:\n${r.log}`,
    );
  });

  test('<tag>: web gets a :pre tag from the running edge container and moves to :local with the others', () => {
    const r = upgradeRun('v2', { STUB_DISTINCT_IDS: '1' });
    assert.equal(r.code, 0, r.err);
    const preWeb = r.calls.findIndex((c) => /^tag sha256:cedge platform-release-web:pre-/.test(c));
    const dump = r.calls.findIndex((c) => /pg_dump /.test(c));
    const toLocal = r.calls.findIndex(
      (c) => c === 'tag sha256:idplatformreleaseweb platform-release-web:local',
    );
    const migrate = r.calls.findIndex((c) => MIGRATE_RUN.test(c));
    assert.ok(preWeb >= 0 && preWeb < dump, r.log);
    assert.ok(dump < toLocal && toLocal < migrate, r.log);
    assert.ok(
      r.calls.includes('tag sha256:idplatformreleasebackend platform-release-backend:local'),
    );
    assert.ok(
      r.calls.includes('tag sha256:idplatformreleasemigrate platform-release-migrate:local'),
    );
  });

  test('a failed migration prints the web image in the rollback command', () => {
    const r = upgradeRun('v2', { STUB_MIGRATE_RC: '1' });
    assert.equal(r.code, 1);
    assert.match(
      r.err,
      /image rollback: docker tag platform-release-backend:pre-\S+ platform-release-backend:local/,
    );
    assert.match(r.err, /docker tag platform-release-web:pre-\S+ platform-release-web:local/);
  });

  test('local warns when the web image is older than the backend image, and stays quiet otherwise', () => {
    const old = upgradeRun('local', {
      STUB_WEB_CREATED: '2025-12-31T00:00:00Z',
    });
    assert.equal(old.code, 0, old.err);
    assert.match(
      old.err,
      /platform-release-web:local .* is older than platform-release-backend:local/,
    );
    const fresh = upgradeRun('local');
    assert.doesNotMatch(fresh.err, /is older than/);
  });
});

describe('b10b F1 the lock token is bound to the owning upgrade (stub docker)', () => {
  function heldLock(owner) {
    const maint = tmp();
    const lock = join(maint, 'platform-api.lock');
    mkdirSync(lock);
    writeFileSync(
      join(lock, 'owner'),
      `pid=${owner.pid}\ntoken=COPIED\noperation=${owner.operation}\nsince=2026-01-01T03:15:00Z\n`,
    );
    return maint;
  }
  const sleeper = () => spawn('sleep', ['60'], { cwd: OPS, stdio: 'ignore' });

  test('a token copied into an unrelated process is refused: the owner pid is not its ancestor', () => {
    const other = sleeper();
    try {
      const maint = heldLock({ pid: other.pid, operation: 'upgrade' });
      const r = backupRun({
        BACKUP_MAINTENANCE_DIR: maint,
        BK_LOCK_TOKEN: 'COPIED',
      });
      assert.equal(r.code, 3, r.err);
      assert.match(r.err, /another maintenance operation holds/);
      assert.deepEqual(r.calls, [], 'no docker call');
      assert.ok(existsSync(join(maint, 'platform-api.lock', 'owner')), 'the lock was not touched');
    } finally {
      other.kill();
    }
  });
  test('a token is accepted only for an upgrade owner: a standalone backup owner cannot be borrowed', () => {
    // process.pid IS an ancestor of the script the test starts, so only the operation check can refuse here.
    const refused = backupRun({
      BACKUP_MAINTENANCE_DIR: heldLock({
        pid: process.pid,
        operation: 'backup',
      }),
      BK_LOCK_TOKEN: 'COPIED',
    });
    assert.equal(refused.code, 3, refused.err);
    assert.deepEqual(refused.calls, []);
  });
  test('the right token + an upgrade owner that is an ancestor continues under the lock and leaves it in place', () => {
    const maint = heldLock({ pid: process.pid, operation: 'upgrade' });
    const r = backupRun({
      BACKUP_MAINTENANCE_DIR: maint,
      BK_LOCK_TOKEN: 'COPIED',
    });
    assert.equal(r.code, 0, r.err);
    assert.match(r.err, /owned by the calling upgrade/);
    assert.ok(
      existsSync(join(maint, 'platform-api.lock', 'owner')),
      'the nested run never releases',
    );
  });
  test('the owner keeps the token out of the environment; the lock files are private', () => {
    const maint = tmp();
    const r = lib(
      `PROJECT=platform-api OPS_ROOT=/nonexistent; bk_lock_acquire upgrade; env | grep -c '^BK_LOCK_TOKEN=' || true; test -n "$BK_LOCK_OWN_TOKEN"`,
      { BACKUP_MAINTENANCE_DIR: maint },
    );
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out.trim(), '0', 'BK_LOCK_TOKEN is not exported');
    const lock = join(maint, 'platform-api.lock');
    assert.equal(statSync(lock).mode & 0o077, 0, 'lock dir is private');
    assert.equal(statSync(join(lock, 'owner')).mode & 0o077, 0, 'owner file is private');
  });
});

describe('b10b F2 interruption does not release a lock while work may still run (stub docker)', () => {
  function start(script, args, extraEnv = {}, composeFile = COMPOSE) {
    const bin = tmp();
    const log = join(tmp(), 'calls.log');
    writeStub(bin, log);
    const envFile = join(tmp(), 'env');
    writeFileSync(
      envFile,
      'MINIO_IMAGE=site/minio:test\nPOSTGRES_PASSWORD=x\nNOTIFICATION_EMAIL_CHANNEL=mock\n',
    );
    const maint = tmp();
    const child = spawnScript(
      [script, ...args, '--env-file', envFile, '--compose-file', composeFile],
      {
        env: {
          PATH: `${bin}:${process.env.PATH}`,
          HOME: process.env.HOME,
          BACKUP_ROOT: tmp(),
          BACKUP_MAINTENANCE_DIR: maint,
          BK_SETTLE_SECONDS: '3',
          ...extraEnv,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    const state = { stderr: '' };
    child.stderr.on('data', (d) => {
      state.stderr += d;
    });
    // 'exit', not 'close': a child that must outlive the signal still holds the pipes.
    const exited = new Promise((resolve) =>
      child.on('exit', async (code) => {
        await sleep(150);
        resolve(code);
      }),
    );
    return {
      child,
      exited,
      maint,
      log,
      state,
      envFile,
      lock: join(maint, 'platform-api.lock'),
    };
  }
  const calls = (r) => readCalls(r.log);

  test('upgrade: SIGTERM during the nested backup waits for it, then releases', async (t) => {
    const dump = tmp();
    const r = start(UPGRADE, ['local'], { STUB_BLOCK_DUMP_DIR: dump });
    await waitForBarrier(t, dump, r.child, () => r.state.stderr);
    r.child.kill('SIGTERM');
    // The nested backup is told to stop but is inside a docker call (the stub): the lock must still be there.
    await sleep(800);
    assert.ok(existsSync(join(r.lock, 'owner')), 'lock held while the nested backup still runs');
    writeFileSync(join(dump, 'release'), '');
    const code = await waitForChild('exit', r.exited, () => r.state.stderr);
    assert.equal(code, 143, r.state.stderr);
    assert.match(r.state.stderr, /interrupted: stopping the active backup/);
    assert.deepEqual(readdirSync(r.maint), [], 'released once the child was gone');
    assertStartsContainer(r.state.stderr);
    assert.match(r.state.stderr, /`up -d` would first run the NEW migrate image/);
    assert.equal(
      calls(r).findIndex((c) => MIGRATE_RUN.test(c)),
      -1,
      'no migration after the interruption',
    );
  });

  test('upgrade: a nested backup that does not stop keeps the lock and says how to check and clear it', async (t) => {
    const dump = tmp();
    const r = start(UPGRADE, ['local'], { STUB_BLOCK_DUMP_DIR: dump });
    await waitForBarrier(t, dump, r.child, () => r.state.stderr);
    r.child.kill('SIGINT');
    const code = await waitForChild('exit', r.exited, () => r.state.stderr); // settle window is 3 s; the child stays busy for longer
    try {
      assert.notEqual(code, 0);
      assert.ok(existsSync(join(r.lock, 'owner')), 'lock KEPT: the child may still run');
      assert.match(r.state.stderr, /lock is KEPT/);
      assert.match(r.state.stderr, /Check: ps -p \d+/);
      assert.match(r.state.stderr, /Only when nothing is running any more, clear the lock: rm -rf/);
      const otherEnv = join(tmp(), 'env');
      writeFileSync(
        otherEnv,
        'MINIO_IMAGE=site/minio:test\nPOSTGRES_PASSWORD=x\nNOTIFICATION_EMAIL_CHANNEL=mock\n',
      );
      const second = run('bash', [BACKUP, '--env-file', otherEnv, '--compose-file', COMPOSE], {
        BACKUP_ROOT: tmp(),
        BACKUP_MAINTENANCE_DIR: r.maint,
      });
      assert.equal(second.code, 3, 'another operation is still refused');
    } finally {
      writeFileSync(join(dump, 'release'), ''); // let the stub finish so no process outlives the test
    }
  });

  test('upgrade: SIGHUP during the migrate job stops the job container before the lock is released', async (t) => {
    const block = tmp();
    const running = join(tmp(), 'migrate-running');
    const r = start(UPGRADE, ['local'], {
      STUB_BLOCK_MIGRATE_DIR: block,
      STUB_MIGRATE_RUNNING: running,
      STUB_QUEUE_AFTER: '49',
    });
    await waitForBarrier(t, block, r.child, () => r.state.stderr);
    assert.ok(existsSync(running));
    r.child.kill('SIGHUP');
    const code = await waitForChild('exit', r.exited, () => r.state.stderr);
    assert.equal(code, 129, r.state.stderr);
    assert.ok(
      calls(r).some((c) => c === 'stop cid-migrate-run'),
      'the migrate container was stopped',
    );
    assert.equal(existsSync(running), false);
    assert.deepEqual(
      readdirSync(r.maint),
      [],
      'released after the container was confirmed stopped',
    );
    assert.equal(
      calls(r).findIndex((c) => / up -d/.test(c) && !/ --wait postgres minio$/.test(c)),
      -1,
      'the stack was not started after an interrupted migration',
    );
    // The job may have committed before it was stopped, so the version is read after that.
    assert.match(r.state.stderr, /from version 30 to 49/);
    assert.ok(
      calls(r).findLastIndex((c) => c.includes('select version from pgboss.version')) >
        calls(r).indexOf('stop cid-migrate-run'),
      'read after the container was stopped',
    );
  });

  for (const [name, pins, pending] of [
    ['no pin file', false, 1],
    ['pin file, 1 pending', true, 1],
    ['pin file, 0 pending', true, 0],
  ]) {
    test(`upgrade: a migrate container that cannot be stopped keeps the lock, and no start command is printed (${name})`, async (t) => {
      const dir = tmp();
      const composeFile = join(dir, 'docker-compose.production.yml');
      writeFileSync(composeFile, 'services: {}\n');
      if (pins)
        writeFileSync(join(dir, 'docker-compose.restore-platform-api.yml'), 'services: {}\n');
      const block = tmp();
      const running = join(tmp(), 'migrate-running');
      const r = start(
        UPGRADE,
        ['local'],
        {
          STUB_BLOCK_MIGRATE_DIR: block,
          STUB_MIGRATE_RUNNING: running,
          STUB_MIGRATE_STUCK: '1',
          ...(pending === 0 ? { STUB_TWO_TAGS: '1' } : {}),
        },
        composeFile,
      );
      await waitForBarrier(t, block, r.child, () => r.state.stderr);
      r.child.kill('SIGTERM');
      const code = await waitForChild('exit', r.exited, () => r.state.stderr);
      assert.notEqual(code, 0);
      assert.ok(existsSync(join(r.lock, 'owner')), 'lock KEPT');
      assert.match(r.state.stderr, /the migrate container is still running/);
      assert.match(r.state.stderr, /job queue schema version is unknown/);
      assert.match(r.state.stderr, /lock is KEPT/);
      assert.match(
        r.state.stderr,
        /docker ps --filter label=com\.docker\.compose\.project=platform-api/,
      );
      const err = r.state.stderr;
      const order = [
        'must have ended first',
        'select version from pgboss.version',
        'backup-restore-upgrade.md, Job queue schema version',
      ].map((text) => err.indexOf(text));
      assert.ok(order[0] >= 0 && order[0] < order[1] && order[1] < order[2], err);
      assert.deepEqual(printedStarts(err), []);
    });
  }

  for (const [phase, backup] of [
    ['backup', false],
    ['migrate container', true],
  ]) {
    test(`upgrade that found the backend stopped: a ${phase} that cannot be stopped keeps the lock and prints only the block (#4731)`, async (t) => {
      const block = tmp();
      const r = start(UPGRADE, ['local'], {
        ...STOPPED,
        ...(backup
          ? {
              STUB_BLOCK_MIGRATE_DIR: block,
              STUB_MIGRATE_RUNNING: join(tmp(), 'migrate-running'),
              STUB_MIGRATE_STUCK: '1',
            }
          : { STUB_BLOCK_DUMP_DIR: block, BK_SETTLE_SECONDS: '1' }),
      });
      await waitForBarrier(t, block, r.child, () => r.state.stderr);
      r.child.kill('SIGTERM');
      const code = await waitForChild('exit', r.exited, () => r.state.stderr);
      try {
        assert.notEqual(code, 0);
        assert.ok(existsSync(join(r.lock, 'owner')), 'lock KEPT');
        assert.match(r.state.stderr, /lock is KEPT/);
        assertStoppedBlock(r.state.stderr, { backup, settled: false });
      } finally {
        writeFileSync(join(block, 'release'), '');
      }
    });
  }

  test('backup.sh: SIGTERM during the capture waits for it, restarts the backend, then releases (standalone)', async (t) => {
    const dump = tmp();
    const maint = tmp();
    const probe = join(tmp(), 'lock-at-start.log');
    const r = start(BACKUP, [], {
      STUB_BLOCK_DUMP_DIR: dump,
      STUB_LOCK_OWNER: join(maint, 'platform-api.lock', 'owner'),
      STUB_LOCK_LOG: probe,
      BACKUP_MAINTENANCE_DIR: maint,
    });
    await waitForBarrier(t, dump, r.child, () => r.state.stderr);
    r.child.kill('SIGTERM');
    await sleep(500);
    assert.ok(
      existsSync(join(maint, 'platform-api.lock', 'owner')),
      'lock held during the capture',
    );
    writeFileSync(join(dump, 'release'), '');
    const code = await waitForChild('exit', r.exited, () => r.state.stderr);
    assert.equal(code, 143, r.state.stderr);
    assert.ok(
      calls(r).some((c) => START_BACKEND.test(c)),
      'the backend was started again',
    );
    assert.equal(readFileSync(probe, 'utf8').trim(), 'held', 'restart ran while the lock was held');
    assert.deepEqual(readdirSync(maint), []);
  });
});

describe('b10b F2 signal inside the backend stop (stub docker)', () => {
  test('backup.sh: SIGTERM delivered while docker stops the backend restarts it, then releases', async (t) => {
    const block = tmp();
    const maint = tmp();
    const probe = join(tmp(), 'lock-at-start.log');
    const bin = tmp();
    const log = join(tmp(), 'calls.log');
    writeStub(bin, log);
    const envFile = join(tmp(), 'env');
    writeFileSync(
      envFile,
      'MINIO_IMAGE=site/minio:test\nPOSTGRES_PASSWORD=x\nNOTIFICATION_EMAIL_CHANNEL=mock\n',
    );
    const child = spawnScript([BACKUP, '--env-file', envFile, '--compose-file', COMPOSE], {
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        HOME: process.env.HOME,
        BACKUP_ROOT: tmp(),
        BACKUP_MAINTENANCE_DIR: maint,
        STUB_BLOCK_DIR: block,
        STUB_LOCK_OWNER: join(maint, 'platform-api.lock', 'owner'),
        STUB_LOCK_LOG: probe,
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (d) => {
      stderr += d;
    });
    const exited = new Promise((resolve) => child.on('exit', resolve));
    await waitForBarrier(t, block, child, () => stderr);
    child.kill('SIGTERM');
    await sleep(300);
    writeFileSync(join(block, 'release'), '');
    const code = await waitForChild('exit', exited, () => stderr);
    assert.equal(code, 143, stderr);
    assert.ok(
      readCalls(log).some((c) => START_BACKEND.test(c)),
      'the backend was started again',
    );
    assert.equal(readFileSync(probe, 'utf8').trim(), 'held', 'restart ran while the lock was held');
    assert.deepEqual(readdirSync(maint), [], 'lock released');
  });
});

describe('the end of a run releases the lock (stub docker, #4896)', () => {
  const FILES = { 'backup.sh': BACKUP, 'upgrade.sh': UPGRADE, 'restore.sh': RESTORE };
  const LOCK = 'platform-api.lock';
  // `setup` is sourced by the script before its first line. `when`: the docker call at which the shell code `act` runs.
  function runScript(script, { setup = '', when = '@@none@@', act = '', env = {}, tool } = {}) {
    const bin = tmp();
    const log = join(tmp(), 'calls.log');
    (script === 'restore.sh' ? writeRestoreStubFile : writeStub)(bin, log);
    if (tool) {
      writeFileSync(join(bin, tool.name), `#!/usr/bin/env bash\n${tool.body}\n`);
      chmodSync(join(bin, tool.name), 0o755);
    }
    const dir = tmp();
    const envFile = join(dir, 'env');
    writeFileSync(
      envFile,
      'MINIO_IMAGE=site/minio:test\nPOSTGRES_PASSWORD=x\nNOTIFICATION_EMAIL_CHANNEL=mock\n',
    );
    const compose = join(dir, 'docker-compose.production.yml');
    copyFileSync(COMPOSE, compose);
    const setupFile = join(dir, 'setup.sh');
    writeFileSync(setupFile, `unset BASH_ENV\n${setup}\n`);
    const backup = makeBackup(tmp());
    const maint = tmp();
    const args = {
      'backup.sh': [],
      'upgrade.sh': ['local'],
      'restore.sh': [backup, '--project', 'platform-api', '--replace-live'],
    }[script];
    const r = run(
      'bash',
      [FILES[script], ...args, '--env-file', envFile, '--compose-file', compose],
      {
        PATH: `${bin}:${process.env.PATH}`,
        BACKUP_ROOT: tmp(),
        BACKUP_MAINTENANCE_DIR: maint,
        BK_DATA_WAIT_SECONDS: '1',
        RESTORE_CONFIRM: 'platform-api',
        BASH_ENV: setupFile,
        STUB_BACKUP_DIR: backup,
        STUB_CAPTURE_DIR: tmp(),
        STUB_ON: when,
        STUB_DO: act,
        ...env,
      },
    );
    const calls = readCalls(log);
    if (act)
      assert.ok(
        calls.some((c) => c.includes(when)),
        calls.join('\n'),
      );
    return { ...r, calls, left: readdirSync(maint) };
  }
  // A disk that is full from one docker call on: the size limit of a file stands in for it, and every later message fails.
  const full = () => {
    const file = join(tmp(), 'stderr.log');
    return {
      setup: `ulimit -c 0 -f 1024\nexec 2>>'${file}'`,
      act: `trap '' XFSZ; head -c 2000000 /dev/zero 2>/dev/null >>'${file}'`,
    };
  };
  const RESTART = 'start platform-api-backend-1';

  for (const script of ['backup.sh', 'upgrade.sh'])
    for (const [at, when, env, restarts] of [
      ['before the stop', '{{.State.Status}}', { STUB_MINIO: 'unhealthy' }, false],
      ['after the stop of the backend', ' stop backend', {}, script === 'backup.sh'],
    ])
      test(`${script}: messages that cannot be written ${at}: exit 1, and the lock is released`, () => {
        const { setup, act } = full();
        const r = runScript(script, { setup: `trap '' XFSZ\n${setup}`, when, act, env });
        assert.equal(r.code, 1, r.calls.join('\n'));
        assert.deepEqual(r.left, []);
        if (restarts) assert.ok(r.calls.includes(RESTART), r.calls.join('\n'));
      });

  // The script is ended by a signal, and its first message after that would end the shell itself: XFSZ is not ignored here.
  for (const [script, when] of [
    ['backup.sh', ' stop backend'],
    ['upgrade.sh', ' --entrypoint sh backend -c '],
    ['restore.sh', ' --wait postgres'],
  ])
    test(`${script}: a signal, then a message over the size limit: the cleanup ends, the exit code stays`, () => {
      const { setup, act } = full();
      const r = runScript(script, { setup, when, act: `${act}; kill -TERM "$PPID"` });
      assert.equal(r.code, 143, r.calls.join('\n'));
      assert.deepEqual(r.left, []);
      if (script === 'backup.sh') assert.ok(r.calls.includes(RESTART), r.calls.join('\n'));
    });

  for (const [script, when] of [
    ['backup.sh', ' stop backend'],
    ['upgrade.sh', ' stop backend'],
  ])
    test(`${script}: a lock that cannot be released is named, and the run does not end as a success`, () => {
      const r = runScript(script, { when, act: `: >"$BACKUP_MAINTENANCE_DIR/${LOCK}/other"` });
      assert.equal(r.code, 1, r.err);
      assert.deepEqual(r.left, [LOCK]);
      assert.match(
        r.err,
        /WARNING: the maintenance lock \S+\/platform-api\.lock may be left\..* rm -rf \S+\.lock$/m,
      );
    });

  for (const script of Object.keys(FILES).filter((name) => name !== 'restore.sh'))
    test(`${script}: a lock that the next run takes right after the release is not this run's failure`, () => {
      const r = runScript(script, {
        tool: {
          name: 'rmdir',
          body: `/bin/rmdir "$@" || exit; case "$*" in *${LOCK}) mkdir "\${!#}"; echo next >"\${!#}/owner" ;; esac`,
        },
      });
      assert.equal(r.code, 0, r.err);
      assert.deepEqual(r.left, [LOCK]);
      assert.doesNotMatch(r.err, /may be left/);
    });

  for (const script of Object.keys(FILES))
    test(`${script}: a lock whose owner cannot be written is given back, and nothing is done`, () => {
      const r = runScript(script, {
        tool: {
          name: 'mkdir',
          body: `/bin/mkdir "$@" || exit; case "$*" in *${LOCK}) chmod 500 "\${!#}" ;; esac`,
        },
      });
      assert.equal(r.code, 1, r.err);
      assert.match(r.err, /could not write the owner of the maintenance lock/);
      assert.deepEqual(r.left, []);
      assert.ok(!r.calls.some((c) => / (stop|up|run) |^(stop|start) /.test(c)), r.calls.join('\n'));
    });

  test('backup.sh: partial files that cannot be removed are named as left', () => {
    const r = runScript('backup.sh', {
      when: ' stop backend',
      act: 'kill -TERM "$PPID"',
      tool: {
        name: 'rm',
        body: 'case "$*" in *.tmp-*) case "$1" in -rf) exit 1 ;; esac ;; esac; exec /bin/rm "$@"',
      },
    });
    assert.equal(r.code, 143, r.err);
    assert.match(r.err, /WARNING: could not remove the partial files \S+\.tmp-/);
    assert.doesNotMatch(r.err, /partial files removed/);
  });
});
