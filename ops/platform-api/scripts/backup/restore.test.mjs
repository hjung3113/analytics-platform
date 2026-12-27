import assert from 'node:assert/strict';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, test } from 'node:test';
import {
  COMPOSE,
  COMPOSE_REFUSED,
  COMPOSE_TAKEN,
  CONFIG_SECRET,
  CONFIG_STUB,
  DEFAULT_MINIO,
  DEFAULT_PG,
  HANG_UNTIL_CTRL_C,
  MIGRATE_RUN,
  OPS,
  RESTORE,
  SHELL_NOTE,
  assertComposeRefused,
  bash,
  makeBackup,
  readCalls,
  run,
  tmp,
  values,
  writeRestoreStubFile,
} from './backup.test-support.mjs';

describe('restore.sh refusals', () => {
  const env = (extra = {}) => ({ ...extra });
  test('usage', () => {
    assert.equal(bash(RESTORE, [], env()).code, 2);
    const dir = makeBackup(tmp());
    assert.equal(bash(RESTORE, [dir], env()).code, 2);
    assert.equal(bash(RESTORE, [dir, '--project', 'Bad Name'], env()).code, 2);
    assert.equal(bash(RESTORE, [join(tmp(), 'missing'), '--project', 'x'], env()).code, 2);
  });
  test('a damaged backup stops before anything else', () => {
    const dir = makeBackup(tmp());
    writeFileSync(join(dir, 'platform.dump'), 'tampered');
    const r = bash(RESTORE, [dir, '--project', 'restored'], env());
    assert.notEqual(r.code, 0);
    assert.match(r.err, /failed verification/);
  });
  test('the live project name needs --replace-live', () => {
    const dir = makeBackup(tmp());
    const r = bash(RESTORE, [dir, '--project', 'platform-api'], env());
    assert.notEqual(r.code, 0);
    assert.match(r.err, /--replace-live/);
  });
  test('--replace-live needs RESTORE_CONFIRM equal to the project', () => {
    const dir = makeBackup(tmp());
    for (const confirm of [undefined, 'yes', 'other']) {
      const r = bash(
        RESTORE,
        [dir, '--project', 'platform-api', '--replace-live'],
        env(confirm ? { RESTORE_CONFIRM: confirm } : {}),
      );
      assert.notEqual(r.code, 0);
      assert.match(r.err, /RESTORE_CONFIRM=platform-api/);
    }
  });
  test('--replace-live is refused for any other project name', () => {
    const dir = makeBackup(tmp());
    const r = bash(
      RESTORE,
      [dir, '--project', 'restored', '--replace-live'],
      env({ RESTORE_CONFIRM: 'restored' }),
    );
    assert.notEqual(r.code, 0);
    assert.match(r.err, /applies only to the live/);
  });
  test('the source project name of the manifest counts as live', () => {
    const dir = makeBackup(tmp(), '20260101T000000Z', { project: 'acme-prod' });
    const r = bash(RESTORE, [dir, '--project', 'acme-prod'], env());
    assert.notEqual(r.code, 0);
    assert.match(r.err, /running\/source project/);
  });
  describe('volume isolation (stub docker)', () => {
    function setup() {
      const bin = tmp();
      writeFileSync(
        join(bin, 'docker'),
        `#!/usr/bin/env bash
${CONFIG_STUB}
case "$*" in
  "volume inspect "*) [ "$3" = "$STUB_EXISTING_VOLUME" ] && exit 0 || exit 1 ;;
  "compose version --short") echo 2.29.1 ;;
esac
exit 0
`,
      );
      chmodSync(join(bin, 'docker'), 0o755);
      const envFile = join(tmp(), 'env');
      writeFileSync(
        envFile,
        'MINIO_IMAGE=site/minio:test\nPOSTGRES_PASSWORD=x\nNOTIFICATION_EMAIL_CHANNEL=mock\n',
      );
      return { bin, envFile, dir: makeBackup(tmp()) };
    }
    const base = ({ bin }, extra = {}) => ({
      PATH: `${bin}:${process.env.PATH}`,
      ...extra,
    });
    test('target volume equal to a source volume is refused', () => {
      const s = setup();
      const r = bash(
        RESTORE,
        [s.dir, '--project', 'foo', '--env-file', s.envFile, '--compose-file', COMPOSE],
        base(s, { RELEASE_POSTGRES_VOLUME: 'foo_postgres', STUB_LIVE_PG: 'foo_postgres' }),
      );
      assert.notEqual(r.code, 0);
      assert.match(r.err, /source\/live volume/);
    });
    test('a pre-existing target volume is refused before any start', () => {
      const s = setup();
      const r = bash(
        RESTORE,
        [s.dir, '--project', 'restored', '--env-file', s.envFile, '--compose-file', COMPOSE],
        base(s, { STUB_EXISTING_VOLUME: 'restored_minio' }),
      );
      assert.notEqual(r.code, 0);
      assert.match(r.err, /volume 'restored_minio' already exists/);
    });
  });
});

describe('restore.sh image pair and cleanup (stub docker)', () => {
  const writeRestoreStub = writeRestoreStubFile;
  function go(extraEnv = {}, backupOpts = {}) {
    const bin = tmp();
    const log = join(tmp(), 'calls.log');
    writeRestoreStub(bin, log);
    const envFile = join(tmp(), 'env');
    writeFileSync(
      envFile,
      'MINIO_IMAGE=site/minio:test\nPOSTGRES_PASSWORD=x\nNOTIFICATION_EMAIL_CHANNEL=mock\n',
    );
    const dir = makeBackup(tmp(), undefined, backupOpts);
    // The pin file is written next to the compose file: use a private copy so the repository stays clean.
    const composeDir = tmp();
    const compose = join(composeDir, 'docker-compose.production.yml');
    copyFileSync(COMPOSE, compose);
    const capture = tmp();
    const r = run(
      'bash',
      [RESTORE, dir, '--project', 'restored', '--env-file', envFile, '--compose-file', compose],
      {
        PATH: `${bin}:${process.env.PATH}`,
        STUB_BACKUP_DIR: dir,
        STUB_CAPTURE_DIR: capture,
        BACKUP_MAINTENANCE_DIR: tmp(),
        ...extraEnv,
      },
    );
    const calls = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
    const pinsPath = join(composeDir, 'docker-compose.restore-restored.yml');
    const captured = join(capture, 'pins.yml');
    return {
      ...r,
      calls,
      log: calls.join('\n'),
      compose,
      pinsPath,
      pinsKept: existsSync(pinsPath),
      pins: existsSync(captured) ? readFileSync(captured, 'utf8') : '',
    };
  }
  const startsBackend = (c) => / up -d/.test(c) && /(^| )backend( |$)/.test(c);
  const startsAnything = (c) =>
    / up -d/.test(c) || /(^| )start( |$)/.test(c) || / run --rm/.test(c);

  test('matching images: restore proceeds, backend starts, no migrate', () => {
    const r = go();
    assert.equal(r.code, 0, r.err + r.log);
    assert.ok(r.calls.some(startsBackend));
    const warning =
      'WARNING: this restore brings back the state of 2026-01-01T00:00:00Z. 37 API token(s) are active in it. Before switching traffic, re-apply every API token revocation, capability grant/deny change and role change made after 2026-01-01T00:00:00Z (restore never revokes anything itself).';
    assert.ok(r.err.includes(warning), r.err);
    assert.ok(r.err.indexOf(warning) < r.err.indexOf('Switch traffic:'), r.err);
    // Only the storage account is provisioned (minio-bootstrap); neither migrate nor the DB bootstrap runs.
    assert.doesNotMatch(
      r.log,
      /run --rm --no-deps (-e \S+ )?migrate|run --rm --no-deps bootstrap\b|db-bootstrap/,
    );
    assert.match(r.log, /run --rm --no-deps minio-bootstrap/);
  });
  test('#4792: a Compose version below 2.24.4, or one that cannot be read, is refused before any other docker call', () => {
    for (const [version, says] of COMPOSE_REFUSED)
      assertComposeRefused(go({ STUB_COMPOSE_VERSION: version }), says);
    for (const version of COMPOSE_TAKEN) {
      const r = go({ STUB_COMPOSE_VERSION: version });
      assert.equal(r.code, 0, r.err);
    }
  });
  test('F1: images differing from the manifest are refused before anything starts', () => {
    const r = go({ STUB_BACKEND_ID: 'sha256:other' });
    assert.notEqual(r.code, 0);
    assert.match(r.err, /not the pair this backup was taken with/);
    assert.equal(r.calls.findIndex(startsAnything), -1, r.log);
  });
  test('F1: a missing local migrate image is a mismatch too', () => {
    const r = go({ STUB_MIGRATE_ID: 'sha256:other' });
    assert.notEqual(r.code, 0);
    assert.equal(r.calls.findIndex(startsBackend), -1, r.log);
  });
  test('F1: mismatch + RESTORE_IMAGE_MISMATCH_OK with a pending migration is refused, no backend start', () => {
    const r = go({
      STUB_BACKEND_ID: 'sha256:other',
      RESTORE_IMAGE_MISMATCH_OK: '1',
      STUB_EXTRA_TAG: ',{"tag":"0002_c"}',
    });
    assert.notEqual(r.code, 0);
    assert.match(r.err, /1 pending migration/);
    assert.equal(r.calls.findIndex(startsBackend), -1, r.log);
    assert.doesNotMatch(r.log, MIGRATE_RUN);
  });
  test('F1: mismatch + ack with a divergent journal is refused', () => {
    const r = go({
      STUB_BACKEND_ID: 'sha256:other',
      RESTORE_IMAGE_MISMATCH_OK: '1',
      STUB_DB_HASHES: 'h1\\nXX\\n',
    });
    assert.notEqual(r.code, 0);
    assert.match(r.err, /diverge/);
    assert.equal(r.calls.findIndex(startsBackend), -1, r.log);
  });
  test('F1: mismatch + ack with an identical journal proceeds', () => {
    const r = go({
      STUB_BACKEND_ID: 'sha256:other',
      RESTORE_IMAGE_MISMATCH_OK: '1',
    });
    assert.equal(r.code, 0, r.err + r.log);
    assert.ok(r.calls.some(startsBackend));
  });
  test('F2: a failure after the first start stops the target and starts nothing more', () => {
    const r = go({ STUB_PGRESTORE_RC: '3' });
    assert.notEqual(r.code, 0);
    const firstUp = r.calls.findIndex((c) => / up -d/.test(c));
    const stop = r.calls.findIndex(
      (c, i) => i > firstUp && /-p restored .* stop$| stop$/.test(c) && !/stop backend/.test(c),
    );
    assert.ok(firstUp >= 0 && stop > firstUp, r.log);
    assert.equal(
      r.calls.slice(stop).findIndex((c) => / up -d|(^| )start( |$)/.test(c)),
      -1,
      r.log,
    );
    assert.equal(r.calls.findIndex(startsBackend), -1);
    assert.doesNotMatch(r.calls.join('\n'), / down|volume rm/);
    assert.match(r.err, /target project 'restored' stopped/);
  });
  test('F2: a failure before the first start runs no stop', () => {
    const r = go({ STUB_BACKEND_ID: 'sha256:other' });
    assert.equal(
      r.calls.findIndex((c) => / stop$/.test(c)),
      -1,
      r.log,
    );
  });
});

test('restore creates every extension the database bootstrap creates, because pg_restore skips extension entries', () => {
  const init = readFileSync(join(OPS, 'scripts/db/init.sql'), 'utf8');
  const wanted = [...init.matchAll(/^CREATE EXTENSION IF NOT EXISTS (\w+);/gm)].map((m) => m[1]);
  assert.ok(wanted.includes('pg_trgm') && wanted.includes('vector'), wanted.join(','));
  const restore = readFileSync(RESTORE, 'utf8');
  const created = restore.match(
    /^for ext in ([\w ]+); do bk_psql -d "\$DB" -c "CREATE EXTENSION \$ext"/m,
  );
  assert.ok(created, 'restore.sh creates extensions in one loop');
  assert.deepEqual(created[1].split(' ').sort(), [...wanted].sort());
});

describe('OPS-04 restore: journal check always, images pinned (stub docker)', () => {
  // Reuses the restore stub and runner of the "restore.sh image pair" suite through a local copy of its helpers.
  function writeStubAndGo(extraEnv = {}, backupOpts = {}) {
    const bin = tmp();
    const log = join(tmp(), 'calls.log');
    const envFile = join(tmp(), 'custom env');
    writeFileSync(
      envFile,
      'MINIO_IMAGE=site/minio:test\nPOSTGRES_PASSWORD=x\nNOTIFICATION_EMAIL_CHANNEL=mock\n',
    );
    const dir = makeBackup(tmp(), undefined, backupOpts);
    const composeDir = tmp();
    const compose = join(composeDir, 'custom compose.yml');
    copyFileSync(COMPOSE, compose);
    const capture = tmp();
    writeRestoreStubFile(bin, log);
    const r = run(
      'bash',
      [RESTORE, dir, '--project', 'restored', '--env-file', envFile, '--compose-file', compose],
      {
        PATH: `${bin}:${process.env.PATH}`,
        STUB_BACKUP_DIR: dir,
        STUB_CAPTURE_DIR: capture,
        BACKUP_MAINTENANCE_DIR: tmp(),
        ...extraEnv,
      },
    );
    const calls = readCalls(log);
    const pinsPath = join(composeDir, 'docker-compose.restore-restored.yml');
    const captured = join(capture, 'pins.yml');
    return {
      ...r,
      calls,
      log: calls.join('\n'),
      compose,
      envFile,
      pinsPath,
      pinsKept: existsSync(pinsPath),
      pins: existsSync(captured) ? readFileSync(captured, 'utf8') : '',
    };
  }
  const startsBackend = (c) => / up -d/.test(c) && /(^| )backend( |$)/.test(c);
  const pinned = (pins, service, id) =>
    new RegExp(`^  ${service}:\\n    image: ${id}\\n    pull_policy: never$`, 'm').test(pins);

  test('matching ids: the journal comparison runs before any backend start and all three images are pinned', () => {
    const r = writeStubAndGo();
    assert.equal(r.code, 0, r.err + r.log);
    const journal = r.calls.findIndex((c) => /run --rm --entrypoint cat sha256:m /.test(c));
    assert.ok(journal >= 0, `the journal check ran against the pinned migrate id:\n${r.log}`);
    assert.ok(journal < r.calls.findIndex(startsBackend), r.log);
    for (const svc of ['backend']) assert.ok(pinned(r.pins, svc, 'sha256:b'), r.pins);
    for (const svc of ['migrate', 'cutover', 'set-role-passwords', 'bootstrap', 'set-actor-role'])
      assert.ok(pinned(r.pins, svc, 'sha256:m'), r.pins);
    assert.ok(pinned(r.pins, 'edge', 'sha256:w'), r.pins);
    assert.match(r.pins, /minio-bootstrap:\n {4}image: \$\{MINIO_IMAGE:\?/);
    const provision = r.calls.findIndex((c) => /run --rm --no-deps minio-bootstrap/.test(c));
    assert.ok(provision >= 0 && provision < r.calls.findIndex(startsBackend), r.log);
    // The target is started through the pin file (every start), and the switch-over command uses it too.
    assert.ok(
      r.calls.filter(startsBackend).every((c) => c.includes(`-f ${r.pinsPath}`)),
      r.log,
    );
    assert.ok(r.pinsKept, 'the pin file is kept for later starts');
    assert.ok(
      r.err.includes(
        `docker compose -p restored --env-file ${r.envFile.replaceAll(' ', '\\ ')} -f ${r.compose.replaceAll(' ', '\\ ')} -f ${r.pinsPath} up -d`,
      ),
      r.err,
    );
    assert.ok(r.err.includes(`put each of them on its own line in ${r.envFile}`), r.err);
  });

  test('storage provisioning failure refuses backend startup and readiness', () => {
    const r = writeStubAndGo({ STUB_STORAGE_BOOTSTRAP_RC: '1' });
    assert.equal(r.code, 1, r.err);
    assert.match(r.err, /storage account provisioning failed/);
    assert.equal(r.calls.findIndex(startsBackend), -1, r.log);
    assert.ok(!r.calls.some((c) => c.includes('exec -T backend node')), r.log);
  });

  test('matching ids but a pending migration: refused, no backend start, no pin file left', () => {
    const r = writeStubAndGo({ STUB_EXTRA_TAG: ',{"tag":"0002_c"}' });
    assert.notEqual(r.code, 0);
    assert.match(r.err, /1 pending migration/);
    assert.equal(r.calls.findIndex(startsBackend), -1, r.log);
    assert.equal(r.pinsKept, false);
  });

  test('explicit BACKUP_*_IMAGE refs are checked and pinned by their ids', () => {
    const r = writeStubAndGo({
      BACKUP_BACKEND_IMAGE: 'registry.local/be:9',
      BACKUP_MIGRATE_IMAGE: 'registry.local/mig:9',
      BACKUP_WEB_IMAGE: 'registry.local/web:9',
    });
    assert.equal(r.code, 0, r.err + r.log);
    assert.ok(r.calls.includes('image inspect --format {{.Id}} registry.local/be:9'), r.log);
    assert.ok(
      pinned(r.pins, 'backend', 'sha256:b') && pinned(r.pins, 'migrate', 'sha256:m'),
      r.pins,
    );
    assert.ok(pinned(r.pins, 'edge', 'sha256:w'), r.pins);
    assert.match(r.pins, /minio-bootstrap:\n {4}image: \$\{MINIO_IMAGE:\?/);
    const provision = r.calls.findIndex((c) => /run --rm --no-deps minio-bootstrap/.test(c));
    assert.ok(provision >= 0 && provision < r.calls.findIndex(startsBackend), r.log);
    assert.doesNotMatch(r.pins, /:local/);
  });

  test('a changed web image is a mismatch like the others', () => {
    const r = writeStubAndGo({ STUB_WEB_ID: 'sha256:newweb' });
    assert.notEqual(r.code, 0);
    assert.match(r.err, /not the pair this backup was taken with/);
    assert.equal(
      r.calls.findIndex((c) => / up -d/.test(c)),
      -1,
      r.log,
    );
    const ok = writeStubAndGo({
      STUB_WEB_ID: 'sha256:newweb',
      RESTORE_IMAGE_MISMATCH_OK: '1',
    });
    assert.equal(ok.code, 0, ok.err + ok.log);
    assert.ok(pinned(ok.pins, 'edge', 'sha256:newweb'), ok.pins);
  });

  test('images.verified false (backend not identified) is a mismatch: refused without the acknowledgement', () => {
    const refused = writeStubAndGo({}, { images: 'unverified' });
    assert.notEqual(refused.code, 0);
    assert.match(refused.err, /images\.verified false/);
    assert.equal(
      refused.calls.findIndex((c) => / up -d/.test(c)),
      -1,
      refused.log,
    );
    const ok = writeStubAndGo({ RESTORE_IMAGE_MISMATCH_OK: '1' }, { images: 'unverified' });
    assert.equal(ok.code, 0, ok.err + ok.log);
    assert.ok(
      ok.calls.some((c) => /--entrypoint cat sha256:m /.test(c)),
      'journal check still ran',
    );
  });

  test('"unknown" ids of an old backup are never accepted as a match', () => {
    const r = writeStubAndGo({}, { images: 'unknown' });
    assert.notEqual(r.code, 0);
    assert.match(r.err, /not the pair this backup was taken with/);
  });

  test('an old two-field manifest still restores; the local web image is pinned', () => {
    const r = writeStubAndGo({}, { images: 'legacy' });
    assert.equal(r.code, 0, r.err + r.log);
    assert.match(r.err, /records no web image/);
    assert.ok(pinned(r.pins, 'edge', 'sha256:w'), r.pins);
    assert.match(r.pins, /minio-bootstrap:\n {4}image: \$\{MINIO_IMAGE:\?/);
    const provision = r.calls.findIndex((c) => /run --rm --no-deps minio-bootstrap/.test(c));
    assert.ok(provision >= 0 && provision < r.calls.findIndex(startsBackend), r.log);
  });
});

describe('b10b restore: web image, verification isolation, --replace-live lock (stub docker)', () => {
  function restoreRun(
    extraEnv = {},
    {
      backupOpts = {},
      args = [],
      project = 'restored',
      composeDir: givenComposeDir,
      envLines = '',
      earlierPins,
      extraBin = '',
      detached = false,
    } = {},
  ) {
    const bin = tmp();
    const log = join(tmp(), 'calls.log');
    writeRestoreStubFile(bin, log);
    const envFile = join(tmp(), 'env');
    writeFileSync(
      envFile,
      `MINIO_IMAGE=site/minio:test\nPOSTGRES_PASSWORD=x\nNOTIFICATION_EMAIL_CHANNEL=smtp\nSMTP_HOST=relay.example\n${envLines}`,
    );
    const dir = makeBackup(tmp(), undefined, backupOpts);
    const composeDir = givenComposeDir ?? tmp();
    const compose = join(composeDir, 'docker-compose.production.yml');
    copyFileSync(COMPOSE, compose);
    const pinFile = join(composeDir, `docker-compose.restore-${project}.yml`);
    if (earlierPins) writeFileSync(pinFile, earlierPins);
    const capture = tmp();
    const r = run(
      'bash',
      [
        RESTORE,
        dir,
        '--project',
        project,
        '--env-file',
        envFile,
        '--compose-file',
        compose,
        ...args,
      ],
      {
        PATH: `${extraBin ? `${extraBin}:` : ''}${bin}:${process.env.PATH}`,
        STUB_BACKUP_DIR: dir,
        STUB_CAPTURE_DIR: capture,
        STUB_CONFIG_LOG: join(capture, 'config.log'),
        BACKUP_MAINTENANCE_DIR: tmp(),
        ...extraEnv,
      },
      { detached },
    );
    const read = (f) =>
      existsSync(join(capture, f)) ? readFileSync(join(capture, f), 'utf8') : '';
    const composeCalls = readCalls(join(capture, 'compose-calls'));
    // From the start of the target to its last stop.
    const targetCalls = composeCalls.slice(
      composeCalls.findIndex((c) =>
        c.endsWith(' up -d --force-recreate --no-deps --wait postgres'),
      ),
      composeCalls.findLastIndex((c) => c.endsWith(' stop')) + 1,
    );
    return {
      ...r,
      calls: readCalls(log),
      envFile,
      compose,
      configEnv: read('config.log'),
      buckets: read('buckets').trimEnd().split('\n'),
      dc: `docker compose -p ${project} --env-file ${envFile} -f ${compose}`,
      targetCalls: composeCalls.some((c) => / up -d/.test(c)) ? targetCalls : [],
      pinFile,
      pinFiles: readdirSync(composeDir).filter((f) => f.includes('.restore-')),
      pinsKept: existsSync(pinFile),
      pins: read('pins.yml'),
      // `config` reads the live volume names before the new pin file exists.
      callsWithoutPins: composeCalls
        .filter((c) => !c.startsWith('new ') && !c.endsWith(' config'))
        .join('\n'),
      verify: read('verify.yml'),
    };
  }
  test('SER-15 checks ownership in every non-system schema', () => {
    const r = restoreRun();
    assert.equal(r.code, 0, r.err);
    const query = r.calls.find((call) => call.includes('c.relowner ='));
    assert.ok(query, 'ownership query executed');
    assert.match(query, /n\.nspname not in \('pg_catalog','information_schema','public'\)/);
    assert.match(query, /n\.nspname !~ '\^pg_'/);
  });
  const CLEANUP_TEXT = /half-built|docker volume rm| down\b/;
  const anyStart = (c) => / up -d/.test(c) || / run --rm/.test(c) || /(^| )start( |$)/.test(c);

  test('F3: a missing web image is a refusal for a legacy manifest, before anything starts or is written', () => {
    const r = restoreRun({ STUB_WEB_ID: 'missing' }, { backupOpts: { images: 'legacy' } });
    assert.notEqual(r.code, 0);
    assert.match(r.err, /web image platform-release-web:local is not on this host/);
    assert.equal(r.calls.findIndex(anyStart), -1);
    assert.equal(r.pinsKept, false);
    assert.doesNotMatch(r.err, /RESTORE VERIFIED/);
  });
  test('F3: a missing web image is a refusal even with RESTORE_IMAGE_MISMATCH_OK=1', () => {
    const r = restoreRun({
      STUB_WEB_ID: 'missing',
      RESTORE_IMAGE_MISMATCH_OK: '1',
    });
    assert.notEqual(r.code, 0);
    assert.match(r.err, /web image platform-release-web:local is not on this host/);
    assert.equal(r.calls.findIndex(anyStart), -1);
    assert.equal(r.pinsKept, false);
  });

  test('b10c F1: verification starts the backend with the mock channel and no relay; the kept switch-over file has neither', () => {
    const r = restoreRun({
      SMTP_HOST: 'relay.example',
      SMTP_PASSWORD: 'relaypass',
    });
    assert.equal(r.code, 0, r.err);
    assert.match(r.verify, /NOTIFICATION_EMAIL_CHANNEL: mock/);
    assert.match(r.verify, /JOBS_DISABLED: "true"/, 'no worker or cron while the copy is verified');
    assert.doesNotMatch(r.pins, /JOBS_DISABLED/, 'the kept pin file starts the jobs again');
    for (const k of ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USERNAME', 'SMTP_PASSWORD', 'SMTP_FROM'])
      assert.match(r.verify, new RegExp(`${k}: ""`), k);
    assert.ok(r.pinsKept);
    assert.doesNotMatch(
      r.pins,
      /NOTIFICATION_EMAIL_CHANNEL|SMTP_/,
      'switch-over file has the real settings',
    );
    assert.match(r.err, /docker compose -p restored --env-file \S+\/env -f \S+ -f \S+ up -d/);
    assert.doesNotMatch(
      r.err,
      /no-init|override/,
      'the switch-over command does not use the verification file',
    );
    assert.doesNotMatch(r.err, /relaypass/);
  });

  test('--replace-live refused by the lock leaves the holder pin file byte-identical', () => {
    const maint = tmp();
    const composeDir = tmp();
    const pins = join(composeDir, 'docker-compose.restore-platform-api.yml');
    const holderPins = '# holder run: pins written by the first restore\nservices: {}\n';
    writeFileSync(pins, holderPins);
    mkdirSync(join(maint, 'platform-api.lock'));
    writeFileSync(
      join(maint, 'platform-api.lock', 'owner'),
      `pid=${process.pid}\ntoken=x\noperation=restore\nsince=2026-01-01T03:15:00Z\n`,
    );
    const r = restoreRun(
      { RESTORE_CONFIRM: 'platform-api', BACKUP_MAINTENANCE_DIR: maint },
      { args: ['--replace-live'], project: 'platform-api', composeDir },
    );
    assert.equal(r.code, 3, r.err);
    assert.equal(readFileSync(pins, 'utf8'), holderPins, 'pin file untouched and not removed');
    assert.deepEqual(
      readdirSync(composeDir).sort(),
      ['docker-compose.production.yml', 'docker-compose.restore-platform-api.yml'],
      'no other file written',
    );
    assert.ok(existsSync(join(maint, 'platform-api.lock', 'owner')), 'the holder lock stays');
  });
  test("a restore into a non-live project is refused (exit 3) while that project's lock is held, and writes no pin file", () => {
    const maint = tmp();
    mkdirSync(join(maint, 'restored.lock'));
    writeFileSync(
      join(maint, 'restored.lock', 'owner'),
      `pid=${process.pid}\ntoken=x\noperation=upgrade\nsince=2026-01-01T03:15:00Z\n`,
    );
    const composeDir = tmp();
    const r = restoreRun({ BACKUP_MAINTENANCE_DIR: maint }, { composeDir });
    assert.equal(r.code, 3, r.err);
    assert.match(r.err, /another maintenance operation holds/);
    assert.equal(r.pinsKept, false);
    assert.deepEqual(readdirSync(composeDir), ['docker-compose.production.yml']);
    assert.equal(r.calls.findIndex(anyStart), -1);
    assert.doesNotMatch(r.err, CLEANUP_TEXT);
    assert.ok(existsSync(join(maint, 'restored.lock', 'owner')), 'the holder lock stays');
  });
  test('--replace-live holds the maintenance lock while the live stack is stopped, to the end', () => {
    const maint = tmp();
    const probe = join(tmp(), 'lock.log');
    const r = restoreRun(
      {
        RESTORE_CONFIRM: 'platform-api',
        BACKUP_MAINTENANCE_DIR: maint,
        STUB_LOCK_OWNER: join(maint, 'platform-api.lock', 'owner'),
        STUB_LOCK_LOG: probe,
      },
      { args: ['--replace-live'], project: 'platform-api' },
    );
    assert.equal(r.code, 0, r.err);
    assert.ok(
      readFileSync(probe, 'utf8').split('\n').includes('stop held'),
      'the first stop (live stack) ran under the lock',
    );
    assert.doesNotMatch(readFileSync(probe, 'utf8'), /stop free/);
    assert.deepEqual(readdirSync(maint), [], 'released at the end');
  });
  test('--replace-live is refused (exit 3, live stack untouched) while a backup or upgrade holds the lock', () => {
    const maint = tmp();
    mkdirSync(join(maint, 'platform-api.lock'));
    writeFileSync(
      join(maint, 'platform-api.lock', 'owner'),
      `pid=${process.pid}\ntoken=x\noperation=upgrade\nsince=2026-01-01T03:15:00Z\n`,
    );
    const r = restoreRun(
      { RESTORE_CONFIRM: 'platform-api', BACKUP_MAINTENANCE_DIR: maint },
      { args: ['--replace-live'], project: 'platform-api' },
    );
    assert.equal(r.code, 3, r.err);
    assert.match(r.err, /another maintenance operation holds/);
    assert.equal(
      r.calls.findIndex((c) => /(^| )stop$/.test(c) || anyStart(c)),
      -1,
      'nothing was stopped or started',
    );
    assert.doesNotMatch(r.err, CLEANUP_TEXT);
    assert.doesNotMatch(r.err, /--force-recreate/, 'the live stack was not touched: no way back');
    assert.ok(existsSync(join(maint, 'platform-api.lock', 'owner')), 'the foreign lock stays');
  });
  test('a failed --replace-live restore releases the lock it took', () => {
    const maint = tmp();
    const r = restoreRun(
      {
        RESTORE_CONFIRM: 'platform-api',
        BACKUP_MAINTENANCE_DIR: maint,
        STUB_PGRESTORE_RC: '1',
      },
      { args: ['--replace-live'], project: 'platform-api' },
    );
    assert.notEqual(r.code, 0);
    assert.deepEqual(readdirSync(maint), []);
  });

  // #4712: with the live project name the existing containers are on the live volumes (and after the restore on the target ones).
  const live = { args: ['--replace-live'], project: 'platform-api' };
  const confirm = { RESTORE_CONFIRM: 'platform-api' };
  for (const [name, env, opts] of [
    ['--replace-live', confirm, live],
    ['a new project', {}, {}],
  ]) {
    test(`#4712 every target start recreates only its own container: ${name}`, () => {
      const r = restoreRun(env, opts);
      assert.equal(r.code, 0, r.err);
      const ups = r.calls.filter((c) => / up /.test(c));
      assert.deepEqual(
        ups.map((c) => c.split(' ').at(-1)),
        ['postgres', 'minio', 'backend'],
      );
      for (const up of ups) {
        assert.match(up, / --force-recreate /);
        assert.match(up, / --no-deps /);
      }
    });
  }

  const COMMAND = String.raw`docker compose -p platform-api --env-file \S+/env -f \S+/docker-compose\.production\.yml`;
  const wayBack = (pg, minio, bucket) =>
    new RegExp(
      `^\\[restore\\]   ${values(pg, minio, bucket)}${COMMAND} up -d --force-recreate </dev/null$`,
      'gm',
    );
  const SWITCH_OVER = new RegExp(
    `^\\[restore\\]   ${values('platform-api_postgres', 'platform-api_minio')}${COMMAND} -f \\S+/docker-compose\\.restore-platform-api\\.yml up -d --force-recreate </dev/null$`,
    'm',
  );
  // [case, shell, env file, names as compose reports them (YAML scalars), the same names in the command]
  for (const [name, env, envLines, reported, [pg, minio] = reported] of [
    [
      'set in the shell only',
      { RELEASE_POSTGRES_VOLUME: 'old-pg', RELEASE_MINIO_VOLUME: 'old-minio' },
      '',
      ['old-pg', 'old-minio'],
    ],
    [
      'set in the env file only',
      {},
      'RELEASE_POSTGRES_VOLUME=old-pg\nRELEASE_MINIO_VOLUME=old-minio\n',
      ['old-pg', 'old-minio'],
    ],
    [
      'set in both',
      { RELEASE_POSTGRES_VOLUME: 'shell-pg', RELEASE_MINIO_VOLUME: 'shell-minio' },
      'RELEASE_POSTGRES_VOLUME=file-pg\nRELEASE_MINIO_VOLUME=file-minio\n',
      ['shell-pg', 'shell-minio'],
    ],
    [
      'an empty shell value over a file value',
      { RELEASE_MINIO_VOLUME: '' },
      'RELEASE_POSTGRES_VOLUME=file-pg\nRELEASE_MINIO_VOLUME=file-minio\n',
      ['file-pg', DEFAULT_MINIO],
    ],
    [
      'a quoted file value with an inline comment',
      {},
      'RELEASE_POSTGRES_VOLUME="1060" # kept\nRELEASE_MINIO_VOLUME=\'2060\' # kept\n',
      ['"1060"', "'2060'"],
      ['1060', '2060'],
    ],
    ['set nowhere', {}, '', [DEFAULT_PG, DEFAULT_MINIO]],
  ]) {
    test(`#4712 --replace-live prints the way back to the volumes compose reports: ${name}`, () => {
      // The live bucket is not the one of the backup: each command must name its own.
      const names = {
        STUB_LIVE_PG: reported[0],
        STUB_LIVE_MINIO: reported[1],
        STUB_LIVE_BUCKET: 'live-bucket',
      };
      const opts = { ...live, envLines };
      const failed = restoreRun({ ...confirm, ...env, ...names, STUB_PGRESTORE_RC: '1' }, opts);
      assert.notEqual(failed.code, 0);
      assert.equal(failed.err.match(wayBack(pg, minio, 'live-bucket'))?.length, 1, failed.err);

      const ok = restoreRun({ ...confirm, ...env, ...names }, opts);
      assert.equal(ok.code, 0, ok.err);
      assert.equal(ok.err.match(wayBack(pg, minio, 'live-bucket'))?.length, 1, ok.err);
      const switchOver = ok.err.search(SWITCH_OVER);
      assert.notEqual(switchOver, -1, ok.err);
      assert.ok(
        ok.err.search(wayBack(pg, minio, 'live-bucket')) > switchOver,
        'after the switch-over command',
      );

      // Compose is asked about this installation with the operator's own shell values, and once more with the names it
      // reported, before the live stack stops. The third question, for the `device` of its volumes (#4914), has the operator's values again.
      const configs = ok.calls.filter((c) => /(?<!no-init\.override\.yml .*) config$/.test(c));
      const config = `compose --env-file ${ok.envFile} -f ${ok.compose} -p platform-api config`;
      assert.deepEqual(configs, [config, config, config]);
      assert.ok(
        ok.calls.lastIndexOf(config) < ok.calls.findIndex((c) => c.endsWith(' stop')),
        ok.calls.join('\n'),
      );
      const { RELEASE_POSTGRES_VOLUME = 'unset', RELEASE_MINIO_VOLUME = 'unset' } = env;
      const asked = `pg=${RELEASE_POSTGRES_VOLUME} minio=${RELEASE_MINIO_VOLUME}\n`;
      assert.equal(
        ok.configEnv,
        `${asked}pg=${pg} minio=${minio}\n${asked}`,
      );
      for (const r of [failed, ok]) assert.ok(!(r.out + r.err).includes(CONFIG_SECRET), r.err);
    });
  }

  for (const [name, env] of [
    ['compose config fails', { STUB_CONFIG_RC: '1' }],
    ['no Postgres volume name', { STUB_LIVE_PG: '' }],
    ['no MinIO volume name', { STUB_LIVE_MINIO: '""' }],
    ['no bucket', { STUB_LIVE_BUCKET: '' }],
  ]) {
    test(`#4712 unknown live volumes refuse the restore before anything is stopped or started: ${name}`, () => {
      const r = restoreRun({ ...confirm, ...env }, live);
      assert.equal(r.code, 1, r.err);
      assert.match(
        r.err,
        /REFUSING: could not read the volume names and the attachment bucket .* Nothing was stopped/,
      );
      assert.match(r.err, /`release-postgres-data` and `release-minio-data`/);
      assert.equal(
        r.calls.findIndex((c) => c.endsWith(' stop') || anyStart(c)),
        -1,
        r.calls.join('\n'),
      );
      assert.ok(!(r.out + r.err).includes(CONFIG_SECRET), r.err);
    });
  }

  test('a name that an override makes out of the variable: the way back could not name the live volume, so nothing is stopped (#4787)', () => {
    const made = { RELEASE_POSTGRES_VOLUME: 'sample-pg', STUB_PG_SUFFIX: '-site' };
    const r = restoreRun({ ...confirm, ...made }, live);
    assert.equal(r.code, 1, r.err);
    assert.match(r.err, /REFUSING: .* out of RELEASE_POSTGRES_VOLUME, .* Nothing was stopped/);
    assert.equal(
      r.calls.findIndex((c) => c.endsWith(' stop') || anyStart(c)),
      -1,
      r.calls.join('\n'),
    );
    // A new project prints no way back: it is not refused.
    const other = restoreRun(made);
    assert.equal(other.code, 0, other.err);
  });

  test('the storage account and the backend of the check use the bucket of the backup, whatever the environment names (#4896)', () => {
    for (const env of [{}, { STORAGE_S3_BUCKET: 'other-bucket' }]) {
      const r = restoreRun(env, {
        envLines: 'STORAGE_S3_BUCKET=file-bucket\n',
        backupOpts: { bucket: 'backed-up-bucket' },
      });
      assert.equal(r.code, 0, r.err);
      assert.deepEqual(r.buckets, ['minio-bootstrap backed-up-bucket', 'backend backed-up-bucket']);
    }
  });

  for (const [name, bucket] of [
    ['only the start of the check', 'site-3001'],
    ['only the start of the installation', 'site-13001'],
  ])
    test(`a bucket named after the port, so that ${name} would use another one: refused before anything stops (#4896)`, () => {
      const r = restoreRun(
        { ...confirm, STUB_TARGET_BY_PORT: '1' },
        { ...live, backupOpts: { ...live.backupOpts, bucket } },
      );
      assert.equal(r.code, 1, r.err);
      assert.match(r.err, /the target would not use .* Nothing was stopped or started/);
      assert.equal(
        r.calls.findIndex((c) => c.endsWith(' stop') || anyStart(c)),
        -1,
        r.calls.join('\n'),
      );
    });

  test('the live stack stops with the override of the operator: a service that only it defines must stop too (#4896)', () => {
    const override = join(tmp(), 'site.yml');
    writeFileSync(override, 'services: {}\n');
    for (const [env, files] of [
      [{}, ''],
      [{ BK_COMPOSE_OVERRIDE: override }, ` -f ${override}`],
    ]) {
      const r = restoreRun({ ...confirm, ...env }, live);
      assert.equal(r.code, 0, r.err);
      const stop = r.calls.find((c) => c.endsWith(' stop'));
      const [before, pins] = stop.split(` -f ${r.pinFile}.new-`);
      assert.equal(before, `compose --env-file ${r.envFile} -f ${r.compose}${files}`);
      assert.match(pins, /^\w+ -p platform-api stop$/);
    }
  });

  test('the live stack stops with the port of the operator, not with the one of the check (#4896)', () => {
    const file = join(tmp(), 'stop-env');
    const stop = {
      STUB_ON: ' stop',
      STUB_DO: `echo "\${BACKEND_PORT-unset} \${BACKEND_BIND-unset}" >>'${file}'`,
    };
    for (const [env, want] of [
      [{}, 'unset unset'],
      [{ BACKEND_PORT: '3001', BACKEND_BIND: '0.0.0.0' }, '3001 0.0.0.0'],
    ]) {
      writeFileSync(file, '');
      const r = restoreRun({ ...confirm, ...stop, ...env }, live);
      assert.equal(r.code, 0, r.err);
      assert.equal(readFileSync(file, 'utf8').split('\n')[0], want);
    }
  });

  test('minio with the release volume at a path of its own is accepted, also with a read-only volume at /data (#4896)', () => {
    const r = restoreRun({
      STUB_TARGET_MINIO_PATH: '/objects',
      STUB_TARGET_ASIDE_PATH: '/data',
      STUB_TARGET_MINIO_LINES: '    tmpfs:\n      - /tmp',
    });
    assert.equal(r.code, 0, r.err);
    const blank = restoreRun({
      STUB_TARGET_MINIO_PATH: '/objects archive',
      STUB_TARGET_ASIDE_PATH: '/objects',
    });
    assert.equal(blank.code, 0, blank.err);
    const certs = restoreRun({
      STUB_TARGET_MINIO_OPTION: '--certs-dir',
      STUB_TARGET_MINIO_PATH: '/certs',
      STUB_TARGET_MINIO_AT: '/data',
    });
    assert.equal(certs.code, 0, certs.err);
  });

  test('a storage account behind a profile that is off is found: the restore runs it by name (#4896)', () => {
    const r = restoreRun({ STUB_TARGET_PROFILE: '1' });
    assert.equal(r.code, 0, r.err);
  });

  for (const [name, env] of [
    ['the backend on another bucket', { STUB_TARGET_BUCKET: 'platform-attachments-site' }],
    ['the storage account on another bucket', { STUB_TARGET_ACCOUNT: 'other-bucket' }],
    ['postgres on another volume', { STUB_TARGET_PG: 'site-postgres' }],
    ['the data path of postgres on another volume', { STUB_TARGET_PG_MOUNT: 'site-data' }],
    [
      'the data path of minio on another volume, with the release volume beside it',
      { STUB_TARGET_MINIO_MOUNT: 'site-objects', STUB_TARGET_ASIDE: 'release-minio-data' },
    ],
    [
      'minio on another volume at a path of its own',
      { STUB_TARGET_MINIO_MOUNT: 'site-objects', STUB_TARGET_MINIO_PATH: '/objects' },
    ],
    [
      'minio on another volume at a path of its own, with the release volume beside it',
      {
        STUB_TARGET_MINIO_MOUNT: 'site-objects',
        STUB_TARGET_MINIO_PATH: '/objects',
        STUB_TARGET_ASIDE: 'release-minio-data',
      },
    ],
    [
      'a second writable volume into minio',
      { STUB_TARGET_ASIDE: '/srv/site', STUB_TARGET_ASIDE_RO: 'false' },
    ],
    [
      'the data path of minio on no volume, with the release volume beside it',
      { STUB_TARGET_MINIO_AT: '/reference' },
    ],
    [
      'the data path of minio on a tmpfs, with the release volume above it',
      {
        STUB_TARGET_MINIO_PATH: '/data/objects',
        STUB_TARGET_MINIO_AT: '/data',
        STUB_TARGET_MINIO_LINES: '    tmpfs:\n      - /data/objects:size=1g',
      },
    ],
    [
      'the first of two data paths of minio on no volume',
      {
        STUB_TARGET_MINIO_LINES: '      - /data',
        STUB_TARGET_MINIO_PATH: '/second',
        STUB_TARGET_MINIO_AT: '/data',
      },
    ],
    [
      'the data path of minio, written with .., on no volume',
      { STUB_TARGET_MINIO_PATH: '/data/../scratch', STUB_TARGET_MINIO_AT: '/data' },
    ],
    [
      'the data path of postgres, with a blank in it, on no volume',
      { STUB_TARGET_PGDATA: '/var/lib/postgresql/data archive/pgdata' },
    ],
    ['the data path of postgres on no volume', { STUB_TARGET_PGDATA: '/srv/pgdata' }],
    [
      'the data path of postgres, with a real quote at its end, on no volume (#4914)',
      { STUB_TARGET_PGDATA: "/var/lib/postgresql/data'" },
    ],
    [
      'the data path of minio, relative to its working directory, on no known volume (#4914)',
      { STUB_TARGET_MINIO_PATH: './objects', STUB_TARGET_MINIO_AT: '/data' },
    ],
    [
      'the second data path of minio, relative without a dot, on no known volume (#4914)',
      { STUB_TARGET_MINIO_LINES: '      - objects' },
    ],
    [
      'the data path of minio, with // at its end, on an unclear place (#4914)',
      { STUB_TARGET_MINIO_PATH: '/data//', STUB_TARGET_MINIO_AT: '/data' },
    ],
    [
      'a tmpfs, with // at its end, on an unclear place (#4914)',
      { STUB_TARGET_MINIO_LINES: '    tmpfs:\n      - /tmp//:size=1g' },
    ],
    [
      'the volumes of another service into postgres',
      { STUB_TARGET_LINES: '    volumes_from:\n      - other' },
    ],
  ])
    test(`a compose file that puts ${name}: refused before anything stops, the check would not see the restored data (#4896)`, () => {
      for (const [more, opts] of [
        [{}, {}],
        [confirm, live],
      ]) {
        const r = restoreRun({ ...more, ...env }, opts);
        assert.equal(r.code, 1, r.err);
        assert.match(r.err, /the target would not use .* Nothing was stopped or started/);
        assert.equal(
          r.calls.findIndex((c) => c.endsWith(' stop') || anyStart(c)),
          -1,
          r.calls.join('\n'),
        );
      }
    });

  const stopsOrStarts = (r) => r.calls.filter((c) => c.endsWith(' stop') || anyStart(c));
  const folder = (...files) => {
    const dir = tmp();
    for (const file of files) writeFileSync(join(dir, file), '');
    return dir;
  };
  const both = [
    [{}, {}],
    [confirm, live],
  ];

  test('a volume whose driver_opts name the folder of the installation: refused before anything stops, a new name is no new folder (#4914)', () => {
    const used = folder('PG_VERSION');
    const link = join(tmp(), 'link');
    symlinkSync(used, link);
    const missing = join(tmp(), 'missing');
    for (const [service, env] of [
      ['postgres', { STUB_LIVE_PG_DEVICE: used, STUB_TARGET_PG_DEVICE: used }],
      ['minio', { STUB_LIVE_MINIO_DEVICE: used, STUB_TARGET_MINIO_DEVICE: used }],
      ['minio', { STUB_LIVE_PG_DEVICE: used, STUB_TARGET_MINIO_DEVICE: used }],
      ['postgres', { STUB_LIVE_PG_DEVICE: used, STUB_TARGET_PG_DEVICE: `'${used}/'` }],
      ['postgres', { STUB_LIVE_PG_DEVICE: used, STUB_TARGET_PG_DEVICE: link }],
      // Only the installed volume says it: the operator changed the file since, or the override of the installation holds it.
      [
        'postgres',
        { STUB_INSTALLED_DEVICE: `${DEFAULT_PG} ${used}`, STUB_TARGET_PG_DEVICE: used },
      ],
      [
        'minio',
        { STUB_INSTALLED_DEVICE: `${DEFAULT_MINIO} ${used}`, STUB_TARGET_MINIO_DEVICE: used },
      ],
      // Nothing on this host shows that these are empty.
      ['postgres', { STUB_LIVE_PG_DEVICE: ':/export/pg', STUB_TARGET_PG_DEVICE: ':/export/pg' }],
      ['postgres', { STUB_LIVE_PG_DEVICE: missing, STUB_TARGET_PG_DEVICE: missing }],
    ])
      for (const [more, opts] of both) {
        const r = restoreRun({ ...more, ...env }, opts);
        assert.equal(r.code, 1, JSON.stringify(env) + r.err);
        assert.match(
          r.err,
          new RegExp(`REFUSING: the new ${service} volume .* Nothing was stopped or started`),
        );
        assert.deepEqual(stopsOrStarts(r), []);
      }
  });

  test('a folder that cannot be listed counts as used (#4914)', { skip: process.getuid() === 0 }, () => {
    const closed = folder('PG_VERSION');
    chmodSync(closed, 0o000);
    try {
      const r = restoreRun({ STUB_LIVE_PG_DEVICE: closed, STUB_TARGET_PG_DEVICE: closed });
      assert.equal(r.code, 1, r.err);
      assert.match(r.err, /REFUSING: the new postgres volume .* Nothing was stopped or started/);
    } finally {
      chmodSync(closed, 0o700);
    }
  });

  test('empty folders, as on a new server, and folders the installation does not use are accepted (#4914)', () => {
    const [pg, minio] = [folder(), folder()];
    for (const env of [
      {
        STUB_LIVE_PG_DEVICE: pg,
        STUB_TARGET_PG_DEVICE: pg,
        STUB_LIVE_MINIO_DEVICE: minio,
        STUB_TARGET_MINIO_DEVICE: minio,
      },
      { STUB_LIVE_PG_DEVICE: folder('PG_VERSION'), STUB_TARGET_PG_DEVICE: pg },
      { STUB_LIVE_PG_DEVICE: folder('PG_VERSION') },
      { STUB_INSTALLED_DEVICE: `${DEFAULT_PG} ` },
    ])
      for (const [more, opts] of both) {
        const r = restoreRun({ ...more, ...env }, opts);
        assert.equal(r.code, 0, JSON.stringify(env) + r.err);
      }
  });

  test('a data path in quotes, with one / at its end or after an option with a value is accepted (#4914)', () => {
    for (const env of [
      { STUB_TARGET_PGDATA: "'/var/lib/postgresql/data/pg: data/'" },
      { STUB_TARGET_PGDATA: '"/var/lib/postgresql/data/"' },
      { STUB_TARGET_MINIO_PATH: "'/data/'" },
      { STUB_TARGET_MINIO_LINES: "      - --console-address\n      - ':9001'" },
      { STUB_TARGET_MINIO_LINES: '      - --address=:9000\n      - /data/two' },
    ]) {
      const r = restoreRun(env);
      assert.equal(r.code, 0, JSON.stringify(env) + r.err);
    }
  });

  for (const [name, env, code] of [
    ['fails', { STUB_STOP_RC: '1' }, 1],
    ['is interrupted', { STUB_STOP_SIGNAL: 'TERM' }, 143],
  ]) {
    test(`#4712 a stop of the live stack that ${name} still prints the way back`, () => {
      const r = restoreRun({ ...confirm, ...env }, live);
      assert.equal(r.code, code, r.err);
      assert.equal(r.calls.findIndex(anyStart), -1);
      assert.match(r.err, /containers may be stopped/);
      assert.equal(r.err.match(wayBack(DEFAULT_PG, DEFAULT_MINIO))?.length, 1, r.err);
      assert.doesNotMatch(r.err, CLEANUP_TEXT, 'the target was never started');
    });
  }

  test('#4712 the cleanup of a failed --replace-live restore never offers down', () => {
    const r = restoreRun({ ...confirm, STUB_PGRESTORE_RC: '1' }, live);
    assert.doesNotMatch(r.err, / down\b/);
    const cleanup = r.err.search(
      /once the live stack runs again: docker volume rm platform-api_postgres platform-api_minio$/m,
    );
    assert.ok(cleanup > r.err.search(wayBack(DEFAULT_PG, DEFAULT_MINIO)), r.err);
  });

  test('the way back holds the override of the operator, the start of the target does not: it could name the live volumes (#4787)', () => {
    const override = join(tmp(), 'site.yml');
    writeFileSync(override, 'services: {}\n');
    for (const env of [{}, { STUB_PGRESTORE_RC: '1' }]) {
      const r = restoreRun({ ...confirm, ...env, BK_COMPOSE_OVERRIDE: override }, live);
      const starts = r.err.split('\n').filter((l) => / up -d --force-recreate /.test(l));
      const back = starts.at(-1);
      assert.ok(back.startsWith(`[restore]   ${values()}${r.dc} -f ${override} up -d `), r.err);
      for (const other of starts.slice(0, -1)) assert.ok(!other.includes(override), other);
      assert.equal(r.err.split(SHELL_NOTE).length, 2, r.err);
    }
  });

  test('#4712 a new project: no way back, its own cleanup, and the target volumes in the switch-over command', () => {
    const names = { STUB_LIVE_PG: 'old-pg', STUB_LIVE_MINIO: 'old-minio' };
    const failed = restoreRun({ ...names, STUB_PGRESTORE_RC: '1' });
    assert.doesNotMatch(failed.err, /--force-recreate|old-pg/);
    // Pasted into a shell, the volumes go only after a successful `down`, and no placeholder is left to fill in.
    assert.match(
      failed.err,
      /^\[restore\] {3}RELEASE_POSTGRES_VOLUME=restored_postgres RELEASE_MINIO_VOLUME=restored_minio STORAGE_S3_BUCKET=platform-attachments docker compose -p restored --env-file \S+\/env -f \S+\/docker-compose\.production\.yml down && docker volume rm restored_postgres restored_minio$/m,
    );
    const running = restoreRun({ ...names, STUB_STOP_RC: '1' });
    assert.match(
      running.err,
      /stop it yourself: RELEASE_POSTGRES_VOLUME=restored_postgres RELEASE_MINIO_VOLUME=restored_minio STORAGE_S3_BUCKET=platform-attachments docker compose -p restored --env-file \S+\/env -f \S+\/docker-compose\.production\.yml stop$/m,
    );
    const ok = restoreRun(names);
    assert.doesNotMatch(ok.err, /old-pg/);
    assert.match(
      ok.err,
      /^\[restore\] {3}RELEASE_POSTGRES_VOLUME=restored_postgres RELEASE_MINIO_VOLUME=restored_minio STORAGE_S3_BUCKET=platform-attachments docker compose -p restored .* up -d --force-recreate <\/dev\/null$/m,
    );
    assert.match(ok.err, /exported in the shell .* change or unset them too/);
  });

  describe('the pin file the installation already had (#4711)', () => {
    const PIN = 'docker-compose.restore-platform-api.yml';
    const EARLIER = '# earlier pins\nservices:\n  backend:\n    image: sha256:earlier\n';
    const names = { STUB_LIVE_PG: 'old-pg', STUB_LIVE_MINIO: 'old-minio' };
    const replaceLive = (extraEnv = {}, opts = {}) =>
      restoreRun({ ...confirm, ...names, ...extraEnv }, { ...live, ...opts });
    // The way back is printed once, as a line of its own, with the pin file only when the installation had one.
    const wayBackLines = (r) => r.err.split('\n').filter((l) => /=old-pg .* up -d/.test(l));
    const assertWayBack = (r, pinArgs) =>
      assert.deepEqual(
        wayBackLines(r),
        [
          `[restore]   ${values('old-pg', 'old-minio')}${r.dc}${pinArgs} up -d --force-recreate </dev/null`,
        ],
        r.err,
      );
    // A tool that runs `body` when it is about the pin file, and is the real tool otherwise.
    function fakeTool(tool, arg, body) {
      const bin = tmp();
      writeFileSync(
        join(bin, tool),
        `#!/usr/bin/env bash\ncase "$*" in *${arg}*) ${body} ;; esac\nexec /bin/${tool} "$@"\n`,
      );
      chmodSync(join(bin, tool), 0o755);
      return bin;
    }
    const failing = (tool, arg) => ({ extraBin: fakeTool(tool, arg, 'exit 1') });
    const signalled = (tool, arg) => ({
      extraBin: fakeTool(tool, arg, `/bin/${tool} "$@"; kill -TERM "$PPID"; exit 0`),
    });

    for (const [step, code, targetStarted, env, opts] of [
      ['stopping the live stack fails', 1, false, { STUB_STOP_RC: '1' }],
      ['a signal while the live stack is stopped', 143, false, { STUB_STOP_SIGNAL: 'TERM' }],
      ['pg_restore fails', 1, true, { STUB_PGRESTORE_RC: '1' }],
      [
        'a signal during verification',
        143,
        true,
        { STUB_TERM_ON: ' up -d --force-recreate --no-deps backend' },
      ],
      ['the copy of the earlier pin file fails', 1, true, {}, failing('cp', '.yml.pre-')],
      ['the final mv fails', 1, true, {}, failing('mv', '.yml.new-')],
    ]) {
      test(`${step}: the earlier pin file is unchanged and the way back uses it`, () => {
        const r = replaceLive(env, { earlierPins: EARLIER, ...opts });
        assert.equal(r.code, code, r.err);
        assert.match(r.err, /RESTORE FAILED/);
        assert.doesNotMatch(r.err, /RESTORE VERIFIED/);
        assert.deepEqual(r.pinFiles, [PIN]);
        assert.equal(readFileSync(r.pinFile, 'utf8'), EARLIER);
        assertWayBack(r, ` -f ${r.pinFile}`);
        assert.equal(r.callsWithoutPins, '', 'compose always had the new pins, the last stop too');
        assert.equal(r.targetCalls.length > 1, targetStarted, 'the target calls were recorded');
        assert.doesNotMatch(r.pins, /sha256:earlier/, 'the target never used the earlier pins');
      });
      if (step.includes('earlier')) continue;
      test(`${step}, no earlier pin file: none is left and the way back names the images it needs`, () => {
        const r = replaceLive(env, opts);
        assert.equal(r.code, code, r.err);
        assert.match(r.err, /RESTORE FAILED/);
        assert.deepEqual(r.pinFiles, []);
        assertWayBack(r, '');
        assert.match(r.err, /:local tags must name the images that ran before/);
      });
    }

    test('a refusal before the live stack is stopped leaves the pin file and prints no start command', () => {
      const r = replaceLive({ BACKUP_MC_IMAGE: 'CHANGE_ME' }, { earlierPins: EARLIER });
      assert.equal(r.code, 1, r.err);
      assert.deepEqual(r.pinFiles, [PIN]);
      assert.equal(readFileSync(r.pinFile, 'utf8'), EARLIER);
      assert.doesNotMatch(r.err, / up -d/);
    });

    for (const [name, opts] of [
      ['success', {}],
      ['a signal at the copy is held off', signalled('cp', '.yml.pre-')],
      ['a signal at the final mv is held off', signalled('mv', '.yml.new-')],
      [
        'the final mv renames and then returns an error',
        { extraBin: fakeTool('mv', '.yml.new-', '/bin/mv "$@"; exit 46') },
      ],
      [
        'the final mv puts the content in place, leaves the temporary file and returns an error',
        { extraBin: fakeTool('mv', '.yml.new-', '/bin/cp -- "$3" "$4"; exit 1') },
      ],
    ]) {
      test(`${name}: the pin file names the verified images, the earlier one is kept and the way back restores it`, () => {
        const r = replaceLive({}, { earlierPins: EARLIER, ...opts });
        assert.equal(r.code, 0, r.err);
        assert.match(r.err, /RESTORE VERIFIED/);
        assert.doesNotMatch(r.err, /RESTORE FAILED/);
        assert.equal(r.pinFiles.length, 2, r.pinFiles.join(','));
        const pre = r.pinFiles.find((f) => f !== PIN);
        assert.match(pre, /\.yml\.pre-\d{8}T\d{6}Z$/);
        const prePath = join(dirname(r.pinFile), pre);
        assert.equal(readFileSync(prePath, 'utf8'), EARLIER);
        const pins = readFileSync(r.pinFile, 'utf8');
        for (const id of ['sha256:b', 'sha256:m', 'sha256:w']) assert.ok(pins.includes(id), pins);
        assert.doesNotMatch(pins, /sha256:earlier|\.new-/);
        const putBack = r.err.indexOf(`\n[restore]   mv -f ${prePath} ${r.pinFile}\n`);
        assert.ok(putBack >= 0 && putBack < r.err.indexOf(wayBackLines(r)[0]), r.err);
        assertWayBack(r, ` -f ${r.pinFile}`);
        assert.equal(r.callsWithoutPins, '');
        assert.match(r.targetCalls.at(-1), / stop$/);
      });
    }

    // The swap is judged by the file at its destination, not by what is left of the temporary one.
    for (const earlierPins of [EARLIER, undefined]) {
      const suffix = earlierPins ? 'with an earlier pin file' : 'without an earlier pin file';
      const assertNotSwapped = (r) => {
        assert.equal(r.code, 1, r.err);
        assert.match(r.err, /REFUSING: could not put the new pin file in place/);
        assert.match(r.err, /RESTORE FAILED/);
        assert.doesNotMatch(r.err, /RESTORE VERIFIED|Switch traffic/);
        assertWayBack(r, earlierPins ? ` -f ${r.pinFile}` : '');
      };

      test(`the temporary pin file is gone but was not put in place, ${suffix}: a failure`, () => {
        const r = replaceLive(
          {},
          { earlierPins, extraBin: fakeTool('mv', '.yml.new-', '/bin/rm -f -- "$3"; exit 1') },
        );
        assertNotSwapped(r);
        assert.deepEqual(r.pinFiles, earlierPins ? [PIN] : []);
        if (earlierPins) assert.equal(readFileSync(r.pinFile, 'utf8'), EARLIER);
      });

      // Root searches every directory: the permission proves nothing there (the test above covers the decision).
      test(
        `the directory of the pin file cannot be searched at the final mv, ${suffix}: a failure`,
        { skip: process.getuid?.() === 0 },
        () => {
          const composeDir = tmp();
          let r;
          try {
            r = replaceLive(
              {},
              {
                earlierPins,
                composeDir,
                extraBin: fakeTool('mv', '.yml.new-', `chmod 600 '${composeDir}'`),
              },
            );
          } finally {
            chmodSync(composeDir, 0o700);
          }
          assertNotSwapped(r);
          assert.match(r.err, /WARNING: could not remove \S+\.yml\.new-\d{8}T\d{6}Z/);
          assert.equal(existsSync(r.pinFile), Boolean(earlierPins));
          if (earlierPins) assert.equal(readFileSync(r.pinFile, 'utf8'), EARLIER);
        },
      );
    }

    test(
      'a pin file that cannot be read after a failed mv is not called unchanged, and its copy is kept',
      { skip: process.getuid?.() === 0 },
      () => {
        const r = replaceLive(
          {},
          {
            earlierPins: EARLIER,
            extraBin: fakeTool('mv', '.yml.new-', '/bin/mv "$@"; chmod 000 "$4"; exit 1'),
          },
        );
        assert.equal(r.code, 1, r.err);
        assert.doesNotMatch(r.err, /RESTORE VERIFIED|is unchanged \(it still names/);
        const pre = r.pinFiles.find((f) => f.includes('.pre-'));
        assert.ok(pre, `no copy of the earlier pin file: ${r.pinFiles}`);
        const prePath = join(dirname(r.pinFile), pre);
        assert.equal(readFileSync(prePath, 'utf8'), EARLIER);
        assert.ok(r.err.includes('could not be read') && r.err.includes(prePath), r.err);
      },
    );

    for (const [name, body, detached] of [
      ['fails', 'exit 1', false],
      ['hangs until Ctrl-C', HANG_UNTIL_CTRL_C, true],
    ]) {
      test(`a removal of the lock owner that ${name} after the swap: the whole result, then a warning with the lock path`, () => {
        const maint = tmp();
        const r = replaceLive(
          { BACKUP_MAINTENANCE_DIR: maint },
          {
            earlierPins: EARLIER,
            extraBin: fakeTool('rm', 'platform-api.lock/owner', body),
            detached,
          },
        );
        assert.equal(r.code, 0, r.err);
        assert.match(r.err, /RESTORE VERIFIED/);
        assert.match(r.err, /WARNING: this restore brings back the state of/);
        assert.match(r.err, SWITCH_OVER);
        const pre = r.pinFiles.find((f) => f.includes('.pre-'));
        const prePath = join(dirname(r.pinFile), pre);
        assert.equal(readFileSync(prePath, 'utf8'), EARLIER);
        assert.match(readFileSync(r.pinFile, 'utf8'), /image: sha256:b\n/);
        assert.ok(r.err.includes(`earlier pin file is kept: ${prePath}\n`), r.err);
        assert.ok(r.err.includes(`\n[restore]   mv -f ${prePath} ${r.pinFile}\n`), r.err);
        assertWayBack(r, ` -f ${r.pinFile}`);
        const lock = join(maint, 'platform-api.lock');
        assert.ok(existsSync(join(lock, 'owner')), 'the stub kept the lock');
        const warned = r.err.indexOf(`WARNING: the maintenance lock ${lock} `);
        assert.ok(warned > r.err.indexOf(wayBackLines(r)[0]), r.err);
      });
    }

    // Both signals keep their default action here, which ends the script: node resets them for a child it starts.
    for (const [name, stderr, afterSwap] of [
      [
        'a log file at its size limit (SIGXFSZ)',
        (log) => `ulimit -c 0 -f 1024\nexec 2>>'${log}'`,
        // Ignored in this stub only: if it died of the signal, the script would report that to the full log before its trap.
        (log) => `trap '' XFSZ; head -c 2000000 /dev/zero >>'${log}'`,
      ],
      [
        'a pipe whose reader has ended (SIGPIPE)',
        (log) => `exec 2> >(exec sed '/^swapped$/q' >'${log}')`,
        // Go on only when a write fails, so the reader is gone for certain.
        () =>
          `trap '' PIPE; echo swapped >&2; for i in {1..100}; do echo >&2 || exit 0; sleep 0.05; done; exit 1`,
      ],
    ]) {
      test(`a result that cannot be written after the swap, ${name}: exit 1, the new pin file and the copy stay, the lock is released`, () => {
        const maint = tmp();
        const dir = tmp();
        const errLog = join(dir, 'stderr.log');
        const setup = join(dir, 'setup.sh');
        writeFileSync(setup, `unset BASH_ENV\n${stderr(errLog)}\n`);
        const body = `/bin/mv "$@"; ${afterSwap(errLog)}; exit 0`;
        const r = replaceLive(
          { BASH_ENV: setup, BACKUP_MAINTENANCE_DIR: maint },
          { earlierPins: EARLIER, extraBin: fakeTool('mv', '.yml.new-', body) },
        );
        const written = readFileSync(errLog, 'utf8').replaceAll('\0', '');
        assert.match(written, /ok: \/health\/ready 200/);
        assert.doesNotMatch(written, /RESTORE VERIFIED|RESTORE FAILED/);
        assert.equal(r.code, 1, written);
        assert.match(readFileSync(r.pinFile, 'utf8'), /image: sha256:b\n/);
        assert.equal(r.pinFiles.length, 2, r.pinFiles.join(','));
        const pre = r.pinFiles.find((f) => f.includes('.pre-'));
        assert.equal(readFileSync(join(dirname(r.pinFile), pre), 'utf8'), EARLIER);
        assert.deepEqual(readdirSync(maint), [], 'lock released');
      });
    }

    test('success without an earlier pin file: no copy; the way back moves the new one away and names the images it needs', () => {
      const r = replaceLive();
      assert.equal(r.code, 0, r.err);
      assert.deepEqual(r.pinFiles, [PIN]);
      assert.match(readFileSync(r.pinFile, 'utf8'), /image: sha256:b\n/);
      assert.doesNotMatch(r.err, /\.pre-\d/);
      const back = r.err.slice(r.err.indexOf('Way back to the old volumes'));
      assert.match(back, /move the pin file \S+ away/);
      assert.match(back, /:local tags must name the images that ran before/);
      assertWayBack(r, '');
    });

    test('a restore into a new project prints where the earlier pin file is, and no way back', () => {
      const r = restoreRun(names, { earlierPins: EARLIER });
      assert.equal(r.code, 0, r.err);
      const pre = r.pinFiles.find((f) => f.includes('.pre-'));
      assert.ok(pre, `no copy of the earlier pin file: ${r.pinFiles}`);
      assert.ok(
        r.err.includes(`earlier pin file is kept: ${join(dirname(r.pinFile), pre)}`),
        r.err,
      );
      assert.doesNotMatch(r.err, /way back|old-pg|mv -f/i);
    });

    test('Ctrl-C ends a hung stop of the target; the cleanup, the text and the exit code stay', () => {
      const maint = tmp();
      const r = replaceLive(
        { STUB_PGRESTORE_RC: '7', STUB_HANG_CLEANUP_STOP: '1', BACKUP_MAINTENANCE_DIR: maint },
        { earlierPins: EARLIER, detached: true },
      );
      assert.equal(r.code, 7, r.err);
      assert.match(r.err, /WARNING: could not stop the target project/);
      const check = r.err.indexOf('make sure the target is stopped');
      assert.ok(check >= 0 && check < r.err.indexOf(' up -d'), r.err);
      assertWayBack(r, ` -f ${r.pinFile}`);
      assert.deepEqual(r.pinFiles, [PIN]);
      assert.deepEqual(readdirSync(maint), [], 'lock released');
    });

    test('Ctrl-C ends a hung removal after the swap; the restore is still reported as verified', () => {
      const maint = tmp();
      const r = replaceLive(
        { BACKUP_MAINTENANCE_DIR: maint },
        { extraBin: fakeTool('rm', '.restore-tmp-', HANG_UNTIL_CTRL_C), detached: true },
      );
      assert.equal(r.code, 0, r.err);
      assert.match(r.err, /WARNING: could not remove \S+\.restore-tmp-/);
      assert.match(r.err, /RESTORE VERIFIED/);
      assert.deepEqual(readdirSync(maint), [], 'lock released');
    });

    test('a failed rm in the cleanup is a warning: the text, the lock release and the exit code stay', () => {
      const maint = tmp();
      const r = replaceLive(
        { STUB_PGRESTORE_RC: '7', BACKUP_MAINTENANCE_DIR: maint },
        { earlierPins: EARLIER, ...failing('rm', '.yml.new-') },
      );
      assert.equal(r.code, 7, r.err);
      assert.match(r.err, /WARNING: could not remove \S+\.yml\.new-\d{8}T\d{6}Z/);
      assertWayBack(r, ` -f ${r.pinFile}`);
      assert.deepEqual(readdirSync(maint), [], 'lock released');
    });

    test('a pin path that is no regular file is refused before anything is stopped', () => {
      const composeDir = tmp();
      mkdirSync(join(composeDir, PIN));
      const r = replaceLive({}, { composeDir });
      assert.equal(r.code, 1, r.err);
      assert.match(
        r.err,
        /REFUSING: \S+restore-platform-api\.yml exists and is not a regular file/,
      );
      assert.equal(
        r.calls.findIndex((c) => / stop$/.test(c) || anyStart(c)),
        -1,
      );
      assert.deepEqual(readdirSync(join(composeDir, PIN)), []);
    });
  });
});
