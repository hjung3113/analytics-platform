import assert from 'node:assert/strict';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, test } from 'node:test';
import {
  BACKUP,
  COMPAT,
  COMPOSE,
  COMPOSE_REFUSED,
  COMPOSE_TAKEN,
  LIB,
  MIGRATE_RUN,
  OPS,
  RAISE,
  RESTORE,
  ROLE_SECRET,
  SECRET,
  SESSION_SECRET,
  STOP_BY_NAME,
  UPGRADE,
  VERIFY,
  assertComposeRefused,
  assertNamedBeforeStop,
  assertStartsContainer,
  assertUnnamedRefused,
  bash,
  dcCmd,
  go,
  idx,
  manifestOf,
  printedStarts,
  run,
  startsBackend,
  tmp,
  writeStub,
} from './backup.test-support.mjs';

describe('upgrade.sh ordering (stub docker)', () => {
  test('success: stop -> dump -> migrate -> only then any start; backup verified and secret-free', () => {
    const r = go();
    assert.equal(r.code, 0, r.err);
    const stop = idx(r.calls, /stop backend$/);
    const dump = idx(r.calls, /pg_dump /);
    const migrate = idx(r.calls, MIGRATE_RUN);
    const firstStart = r.calls.findIndex(startsBackend);
    assert.ok(stop >= 0 && stop < dump && dump < migrate, r.log);
    assert.ok(firstStart > migrate, `no backend start before the migrate succeeded:\n${r.log}`);
    // No service named: every one-shot service runs too (that backend waits for minio-bootstrap: storage-account.test.mjs).
    assert.match(r.calls[firstStart], / up -d --no-build$/);
    assert.doesNotMatch(r.log, new RegExp(SECRET));
    assert.doesNotMatch(r.out + r.err, new RegExp(SECRET));
  });
  test('#4792: a Compose version below 2.24.4, or one that cannot be read, is refused before any other docker call and leaves no backup directory', () => {
    const missing = join(tmp(), 'new', 'backups');
    for (const [version, says] of COMPOSE_REFUSED)
      assertComposeRefused(go({ STUB_COMPOSE_VERSION: version, BACKUP_ROOT: missing }), says);
    assert.equal(existsSync(dirname(missing)), false);
    for (const version of COMPOSE_TAKEN) {
      const r = go({ STUB_COMPOSE_VERSION: version });
      assert.equal(r.code, 0, r.err);
    }
  });
  test('#4792: a wrong BACKUP_ROOT is refused before docker is asked for its version', () => {
    for (const root of ['', 'relative/backups', '/srv/../backups', '/']) {
      const r = go({ BACKUP_ROOT: root });
      assert.equal(r.code, 2, r.err);
      assert.match(r.err, /BACKUP_ROOT/);
      assert.deepEqual(r.calls, []);
    }
  });
  test('only the explicit migrate call of the upgrade asks to raise the job queue schema version', () => {
    for (const env of [{}, { STUB_MIGRATE_RC: '1' }, { STUB_READY_RC: '1' }]) {
      const r = go({ ...env, STUB_QUEUE_AFTER: '49' });
      const asking = r.calls.filter((c) => c.includes(RAISE));
      assert.equal(asking.length, 1, r.log);
      assert.match(asking[0], new RegExp(` run --rm --no-deps -e ${RAISE}=1 migrate$`));
      assert.ok(!r.err.includes(RAISE), 'no printed command carries it');
    }
    // backup.sh and restore.sh start services too; the compose files would hand it to every start.
    for (const file of [BACKUP, RESTORE, LIB, COMPOSE, join(OPS, 'docker-compose.release.yml')])
      assert.ok(!readFileSync(file, 'utf8').includes(RAISE), file);
  });
  test('a job queue schema the migration moved: the going-back output names the statement for the previous backend', () => {
    const statement = 'update pgboss.version set version = 30';
    for (const env of [{}, { STUB_READY_RC: '1' }]) {
      const moved = go({ ...env, STUB_QUEUE_AFTER: '49' });
      assert.equal(moved.code, env.STUB_READY_RC ? 1 : 0, moved.err);
      assert.equal(moved.err.split(statement).length - 1, 1, moved.err);
      assert.ok(moved.err.includes(dcCmd(moved.envFile, 'stop backend')), moved.err);
      assert.ok(!moved.calls.some((c) => c.includes(statement)), 'the upgrade only prints it');
      assert.ok(!go(env).err.includes('pgboss'), 'nothing to say when the version did not move');
    }
  });
  test('going back without a pin file: the version statement or query and the runbook section, no start command', () => {
    for (const env of [{}, { STUB_READY_RC: '1' }, { STUB_MIGRATE_RC: '1' }]) {
      for (const [version, says] of [
        ['49', 'set version = 30'],
        ['', 'select version from pgboss.version'],
      ]) {
        const r = go({ ...env, STUB_QUEUE_AFTER: version });
        assert.ok(r.err.includes(says), r.err);
        assert.match(r.err, /backup-restore-upgrade\.md, Job queue schema version/);
        assert.deepEqual(printedStarts(r.err), []);
      }
    }
  });
  test('backup failure with target local: only `docker start` of the container, also without a web image to tag', () => {
    for (const env of [{}, { STUB_NO_CID: 'edge' }]) {
      const r = go({ ...env, STUB_DUMP_RC: '3' });
      assert.equal(r.code, 1, r.err);
      assert.match(r.err, /move :local back: .*docker tag platform-release-migrate:pre-/);
      assert.match(r.err, /docker tag platform-release-backend:pre-/);
      assert.equal(/docker tag platform-release-web:pre-/.test(r.err), !env.STUB_NO_CID, r.err);
      assertStartsContainer(r.err);
      assert.deepEqual(printedStarts(r.err), []);
    }
  });
  test('#4737: a step 3 failure prints the container name docker gave before the stop', () => {
    const r = go({ ...COMPAT, STUB_DUMP_RC: '3' });
    assert.equal(r.code, 1, r.err);
    assertNamedBeforeStop(r.calls);
    assert.match(r.err, /restart the existing container: docker start review_stack_backend_1$/m);
    assert.match(r.err, /Use `docker start review_stack_backend_1` only/);
    assert.doesNotMatch(r.err, /review_stack-backend-1/);
  });
  test('#4737: two running backend containers or a docker error are refused before any stop', () => {
    assertUnnamedRefused(go);
  });
  for (const [state, env, web] of [
    ['an edge service container too', {}, 'sha256:cedge'],
    ['no edge service container', { STUB_NO_CID: 'edge' }, ''],
  ])
    test(`one-off edge, ${state}: tagged and recorded is the service image (#4759)`, () => {
      const r = go({ STUB_EDGE_ONEOFF: '1', ...env });
      assert.equal(r.code, 0, r.err);
      const tags = r.calls.filter((c) => c.includes(' platform-release-web:pre-'));
      assert.deepEqual(
        tags.map((c) => c.split(' ')[1]),
        web ? [web] : [],
      );
      assert.equal(/no edge container found/.test(r.err), !web, r.err);
      assert.ok(manifestOf(r.root).includes(`"web": "${web}"`), manifestOf(r.root));
    });
  // The menu check is a one-off run of the backend service; `docker` only records it here.
  const isMenuCheck = (c) => / run .*--entrypoint sh backend -c /.test(c);
  const checkArgv = (r) => {
    const argv = r.argv.find((a) => a.includes('--entrypoint') && a.includes('backend'));
    assert.ok(argv, `no menu check in:\n${r.log}`);
    return argv;
  };
  const REFUSED = { STUB_MENU_CHECK_RC: '3' };

  // Nothing that changes the running installation may be in the call log of a refused check.
  const assertNothingTouched = (r) => {
    for (const re of [/ stop /, /pg_dump/, /^tag /, MIGRATE_RUN, / up -d/, /(^| )start \S*backend/])
      assert.equal(idx(r.calls, re), -1, `${re}:\n${r.log}`);
    assert.deepEqual(readdirSync(r.root), []);
    assert.match(r.err, /nothing was stopped/);
  };

  test('what the server refuses stops the upgrade before anything is touched, with the line of the server', () => {
    for (const line of [
      'the menu declaration snapshot has 2 endpoint(s) this server does not serve — decide for each id: ["sample.demo.x","sample.demo.y"]',
      'menu declaration snapshot at /menu-assembly/snapshot.json: schemaVersion is not 3 (this server reads only version 3)',
    ]) {
      const r = go({ ...REFUSED, STUB_MENU_CHECK_ERR: line });
      assert.equal(r.code, 1, r.err);
      assert.ok(r.err.includes(line), r.err);
      assert.match(r.err, /refuses this menu bundle and snapshot/);
      assert.match(r.err, /rebuild and stage the snapshot of the target release/);
      assert.doesNotMatch(r.err, /could not run/);
      assertNothingTouched(r);
    }
  });

  test('a menu check that cannot run stops the upgrade and does not read as missing endpoints', () => {
    for (const rc of ['1', '2', '125', '137']) {
      const r = go({ STUB_MENU_CHECK_RC: rc });
      assert.equal(r.code, 1, r.err);
      assert.match(r.err, new RegExp(`menu check could not run.*exit ${rc}`));
      assert.doesNotMatch(r.err, /refuses this menu bundle/);
      assertNothingTouched(r);
    }
  });

  test('a menu check that passes says nothing, runs once before the stop and leaves the order of the other calls', () => {
    const r = go();
    assert.equal(r.code, 0, r.err);
    assert.doesNotMatch(r.out + r.err, /menu check|menu bundle/);
    assert.equal(r.calls.filter(isMenuCheck).length, 1, r.log);
    const steps = [
      / config --quiet$/,
      / run .*--entrypoint sh backend -c /,
      / config --images backend$/,
      /pg_control_system/,
      / stop backend$/,
      /pg_dump /,
      / up -d --wait postgres minio$/,
      MIGRATE_RUN,
      / up -d --no-build$/,
    ].map((step) => idx(r.calls, step));
    assert.ok(!steps.includes(-1), `${steps}\n${r.log}`);
    assert.deepEqual(
      steps,
      [...steps].sort((a, b) => a - b),
      r.log,
    );
    // The database is identified before the stop, and again after its changed settings were applied.
    const identified = r.calls.flatMap((c, i) => (/pg_control_system/.test(c) ? [i] : []));
    assert.equal(identified.length, 2, r.log);
    assert.ok(identified[1] > steps[6] && identified[1] < steps[7], r.log);
    // Before the stop nothing is started: the data services run.
    const before = r.calls.slice(0, steps[4]);
    assert.equal(idx(before, / up |^start /), -1, r.log);
    assert.equal(before.findIndex(startsBackend), -1, r.log);
  });

  test('the check is a one-off run of the backend service with its command as one argument', () => {
    const r = go({}, { envName: 'env with space' });
    assert.equal(r.code, 0, r.err);
    const argv = checkArgv(r);
    assert.deepEqual(argv.slice(0, 5), ['compose', '--env-file', r.envFile, '-f', COMPOSE]);
    assert.deepEqual(argv.slice(argv.indexOf('run'), -1), [
      'run',
      '--rm',
      '--name',
      argv[argv.indexOf('--name') + 1],
      '-T',
      '--no-deps',
      '--entrypoint',
      'sh',
      'backend',
      '-c',
    ]);
    assert.match(argv.at(-1), /^\[ -n .* node \/app\/dist\/cli\/menu-declarations-check\.js /);
  });

  test('the command of the check, run by sh: silent without a bundle, else both paths as they are', () => {
    const command = checkArgv(go()).at(-1);
    const bin = tmp();
    writeFileSync(join(bin, 'node'), '#!/bin/sh\nprintf "<%s>" "$@"\nexit 3\n');
    chmodSync(join(bin, 'node'), 0o755);
    const sh = (env) => run('sh', ['-c', command], { PATH: `${bin}:${process.env.PATH}`, ...env });
    const cli = '</app/dist/cli/menu-declarations-check.js>';
    for (const env of [{}, { MENU_DECLARATIONS_FILE: '', MENU_DECLARATIONS_SNAPSHOT_FILE: '/s' }])
      assert.deepEqual(sh(env), { code: 0, out: '', err: '' });
    const bundle = '/menu-assembly/v2 new/$a *.json';
    assert.deepEqual(
      sh({ MENU_DECLARATIONS_FILE: bundle, MENU_DECLARATIONS_SNAPSHOT_FILE: '/m/s b.json' }),
      { code: 3, out: `${cli}<${bundle}></m/s b.json>`, err: '' },
    );
    for (const env of [{}, { MENU_DECLARATIONS_SNAPSHOT_FILE: '' }])
      assert.deepEqual(sh({ MENU_DECLARATIONS_FILE: bundle, ...env }), {
        code: 3,
        out: `${cli}<${bundle}><>`,
        err: '',
      });
  });

  test('a configuration Compose refuses stops the upgrade as a check that could not run, without its error text', () => {
    const r = go({
      STUB_CONFIG_RC: '15',
      STUB_CONFIG_ERR: `unexpected character near "${SECRET}"`,
    });
    assert.equal(r.code, 1, r.err);
    assert.match(r.err, /menu check could not run: .*config --quiet/);
    assert.equal(r.calls.filter(isMenuCheck).length, 0, r.log);
    assert.ok(!(r.out + r.err + r.log).includes(SECRET));
    assertNothingTouched(r);
  });

  for (const [sig, code] of [
    ['TERM', 143],
    ['INT', 130],
  ])
    test(`${sig} during the menu check: its container is removed by name, or named (#4896)`, () => {
      const r = go({ STUB_MENU_CHECK_SIGNAL: sig });
      assert.equal(r.code, code, r.err);
      const argv = checkArgv(r);
      const name = argv[argv.indexOf('--name') + 1];
      assert.match(name, /^platform-api-menucheck-\d+-\d+-\d+$/);
      assert.equal(r.calls.at(-1), `rm -fv ${name}`);
      const kept = go({ STUB_MENU_CHECK_SIGNAL: sig, STUB_VOLCHECK_RM_RC: '1' });
      assert.equal(kept.code, code, kept.err);
      const keptArgv = checkArgv(kept);
      const keptName = keptArgv[keptArgv.indexOf('--name') + 1];
      assert.ok(kept.err.trimEnd().endsWith(`remove it with: docker rm -fv ${keptName}`), kept.err);
    });

  test('a bundle that the check refused leaves no container to look for (#4896)', () => {
    const r = go({ ...REFUSED, STUB_VOLCHECK_RM_RC: '1', STUB_VOLCHECK_PS_RC: '1' });
    assert.equal(r.code, 1, r.err);
    assert.equal(idx(r.calls, /^rm /), -1, r.log);
    assert.doesNotMatch(r.err, /may still exist/);
  });

  test('the check gets the id of the target image last, also over an override that names another image', () => {
    const override = join(tmp(), 'override.yml');
    writeFileSync(override, 'services:\n  backend:\n    image: other/backend:1\n');
    const r = go({
      BK_COMPOSE_OVERRIDE: override,
      STUB_DISTINCT_IDS: '1',
      STUB_BACKEND_IMAGE: 'other/backend:1',
    });
    const argv = checkArgv(r);
    const files = argv.filter((_, i) => argv[i - 1] === '-f');
    assert.equal(files.length, 3, argv.join(' '));
    assert.deepEqual(files.slice(0, 2), [COMPOSE, override]);
    assert.equal(
      r.checkImage,
      'services:\n  backend:\n    image: sha256:idplatformreleasebackend\n    pull_policy: never\n    networks: !reset {}\n',
    );
    assert.ok(!existsSync(files[2]), 'the temporary file is gone');
    // Without a restore pin file the start would use the other image: refused before the stop.
    assert.equal(r.code, 1, r.err);
    assert.match(r.err, /does not start platform-release-backend:local/);
    assertNothingTouched(r);
  });

  test('a dependency that uses the expected image does not stand in for a backend that starts another one', () => {
    const dependency = { STUB_DEPENDENCY_IMAGE: 'platform-release-backend:local' };
    const passes = go(dependency);
    assert.equal(passes.code, 0, passes.err);
    const r = go({ ...dependency, STUB_BACKEND_IMAGE: 'other/backend:1' });
    assert.equal(r.code, 1, r.err);
    assert.match(r.err, /does not start platform-release-backend:local/);
    assertNothingTouched(r);
    // The comparison file is given to that one call only, and the file without the writing settings to the hash calls that name it.
    const files = (c) => c.filter((_, i) => c[i - 1] === '-f').length;
    const others = passes.argv.filter((c) => c.includes('--env-file') && !c.includes('--images'));
    for (const c of others) {
      const pinned =
        c.includes('--quiet') ||
        c.includes('--entrypoint') ||
        (c.includes('--hash') && c.some((a) => a.endsWith('/volcheck-reset.yml')));
      assert.equal(files(c), pinned ? 2 : 1, c.join(' '));
    }
  });

  test('only the one-off check runs turn the removal of orphans off in upgrade.sh, also when the host turns it on', () => {
    const r = go({ COMPOSE_REMOVE_ORPHANS: '1' });
    assert.equal(r.code, 0, r.err);
    assert.equal(r.orphans.length, r.argv.length);
    const isVolProbe = (c) => /--progress quiet run --rm --name \S+-volcheck-\S+ /.test(c);
    r.argv.forEach((c, i) => {
      const line = c.join(' ');
      const off = isMenuCheck(line) || isVolProbe(line);
      const expected = off ? 'false' : '1';
      assert.equal(r.orphans[i], expected, line);
    });
  });

  test('a temporary compose file that cannot be written is a check that could not run', () => {
    const bin = tmp();
    const log = join(tmp(), 'calls.log');
    writeStub(bin, log);
    const r = run(
      'bash',
      ['-c', `. "${LIB}"; bk_menu_check sha256:imageid "${join(tmp(), 'missing')}"`],
      {
        PATH: `${bin}:${process.env.PATH}`,
        PROJECT: 'platform-api',
        ENV_FILE: join(bin, 'env'),
        COMPOSE_FILE: COMPOSE,
      },
    );
    assert.equal(r.code, 1, r.err);
    assert.match(r.err, /menu check could not run: .*temporary compose file/);
    assert.ok(!existsSync(log), 'docker is not called');
  });

  test('image names that cannot be read stop the upgrade before the stop', () => {
    const r = go({ STUB_IMAGES_RC: '1' });
    assert.equal(r.code, 1, r.err);
    assert.match(r.err, /could not read the image names/);
    assertNothingTouched(r);
  });

  test('no secret of the env file is in a call or an output, also when bash traces', () => {
    const secretEnv = `DATABASE_PASSWORD=${SECRET}\n`;
    for (const env of [{}, REFUSED, { STUB_CONFIG_RC: '15', STUB_CONFIG_ERR: SECRET }]) {
      const r = go(env, { trace: true, secretEnv });
      assert.match(r.err, /^\+ /m, 'bash traced');
      assert.ok(!(r.out + r.err + r.log).includes(SECRET), r.err);
    }
    // upgrade.sh turns the trace off; the function alone must be safe under it too.
    const bin = tmp();
    writeStub(bin, join(tmp(), 'calls.log'));
    const envFile = join(tmp(), 'env');
    writeFileSync(envFile, secretEnv);
    const r = run('bash', ['-x', '-c', `. "${LIB}"; bk_menu_check sha256:imageid "${tmp()}"`], {
      PATH: `${bin}:${process.env.PATH}`,
      PROJECT: 'platform-api',
      ENV_FILE: envFile,
      COMPOSE_FILE: COMPOSE,
    });
    assert.equal(r.code, 0, r.err);
    assert.match(r.err, /menu-declarations-check/);
    assert.ok(!(r.out + r.err).includes(SECRET), r.err);
  });

  test('local upgrade recovery pairs the previous snapshot pointer with the previous images', () => {
    const r = go({ STUB_DUMP_RC: '3' });
    assert.equal(r.code, 1, r.err);
    assert.match(r.err, /MENU_DECLARATIONS_SNAPSHOT_FILE.*previous release/);
    assert.match(r.err, /move :local back: docker tag/);
  });

  test('the dump commands carry the secret-exclusion flags', () => {
    const r = go();
    assert.equal(r.code, 0, r.err);
    assert.ok(
      r.calls.some((c) =>
        / pg_dump -U postgres -d platform -Fc --exclude-table-data=core\.sessions$/.test(c),
      ),
      r.log,
    );
    assert.ok(
      r.calls.some((c) => / pg_dumpall -U postgres --globals-only --no-role-passwords$/.test(c)),
      r.log,
    );
  });
  test('the written backup passes verify-backup and holds no credential', () => {
    const r = go();
    assert.equal(r.code, 0, r.err);
    const name = readdirSync(r.root).find((n) => /^\d{8}T\d{6}Z$/.test(n));
    assert.ok(name, 'a backup directory exists');
    const dir = join(r.root, name);
    assert.equal(bash(VERIFY, [dir], {}).code, 0);
    // The stub leaks a role password / session row into the output when the matching dump flag is missing.
    for (const f of ['manifest.json', 'globals.sql', 'objects.sha256', 'platform.dump']) {
      const text = readFileSync(join(dir, f), 'utf8');
      for (const secret of [SECRET, ROLE_SECRET, SESSION_SECRET])
        assert.ok(!text.includes(secret), `${f} holds a credential`);
    }
    assert.match(readFileSync(join(dir, 'platform.dump'), 'utf8'), /^DUMP$/m);
    assert.match(readFileSync(join(dir, 'globals.sql'), 'utf8'), /^GLOBALS$/m);
    assert.match(readFileSync(join(dir, 'manifest.json'), 'utf8'), /"identity": "platform"/);
  });
  test('migration failure: no backend start at all, restore command printed, exit 1', () => {
    const composeFile = join(tmp(), 'custom compose.yml');
    copyFileSync(COMPOSE, composeFile);
    const r = go({ STUB_MIGRATE_RC: '1' }, { envName: 'custom env', composeFile });
    assert.equal(r.code, 1);
    assert.equal(r.calls.findIndex(startsBackend), -1, `backend must stay stopped:\n${r.log}`);
    assert.match(r.err, /MIGRATION FAILED/);
    assert.match(r.err, /restore\.sh/);
    assert.match(r.err, /MENU_DECLARATIONS_SNAPSHOT_FILE.*previous release/);
    assert.match(r.err, /image rollback: docker tag/);
    assert.ok(
      r.err.includes(
        `--project <new-project> --env-file ${r.envFile.replaceAll(' ', '\\ ')} --compose-file ${composeFile.replaceAll(' ', '\\ ')}`,
      ),
      r.err,
    );
    assert.match(r.err, /clear or restore any exported MENU_DECLARATIONS_SNAPSHOT_FILE/);
  });
  test('readiness failure after up -d: the last line says the stack is up and how to stop it', () => {
    const r = go({ STUB_READY_RC: '1' });
    assert.equal(r.code, 1, r.err);
    assert.ok(
      r.calls.some((c) => / up -d --no-build$/.test(c)),
      r.log,
    );
    assert.match(r.err, /backend not ready/);
    assert.ok(r.err.includes(`Read: ${dcCmd(r.envFile, 'logs backend')}`), r.err);
    assert.match(
      r.err,
      /UPGRADE STOPPED \(exit 1\)\. The stack was started \(up -d\) on the new images/,
    );
    assert.ok(r.err.includes(`before starting a restore: ${STOP_BY_NAME}\n`), r.err);
    // Nothing reads the database again after the last start.
    assert.doesNotMatch(r.err, /migrated database/);
    assert.doesNotMatch(r.err, /not started again/);
  });
  for (const target of ['local', 'v2']) {
    test(`backup failure (${target}): migrate never runs, the backend stays stopped, the safe start is named`, () => {
      const bin = tmp();
      const log = join(tmp(), 'calls.log');
      writeStub(bin, log);
      // dump fails: replace the pg_dump answer
      const text = readFileSync(join(bin, 'docker'), 'utf8').replace(
        '*"exec -T postgres pg_dump "*)',
        '*"exec -T postgres pg_dump "*) exit 3 ;;\n  *"unused-pattern"*)',
      );
      writeFileSync(join(bin, 'docker'), text);
      const envFile = join(tmp(), 'env');
      writeFileSync(
        envFile,
        'MINIO_IMAGE=site/minio:test\nPOSTGRES_PASSWORD=x\nNOTIFICATION_EMAIL_CHANNEL=mock\n',
      );
      const r = run('bash', [UPGRADE, target, '--env-file', envFile, '--compose-file', COMPOSE], {
        PATH: `${bin}:${process.env.PATH}`,
        BACKUP_ROOT: tmp(),
      });
      const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean);
      assert.notEqual(r.code, 0);
      assert.equal(
        calls.findIndex((c) => MIGRATE_RUN.test(c)),
        -1,
      );
      assert.equal(calls.findIndex(startsBackend), -1);
      assert.match(r.err, /backup failed; nothing was migrated/);
      assertStartsContainer(r.err);
      if (target === 'local') {
        assert.match(
          r.err,
          /`up -d` would first run the NEW migrate image .*docker tag platform-release-migrate:pre-\d{8}T\d{6}Z platform-release-migrate:local/,
        );
      } else {
        assert.doesNotMatch(r.err, /would first run the NEW migrate image/);
      }
    });
  }
  test('a divergent journal is refused before the backend is touched', () => {
    const bin = tmp();
    const log = join(tmp(), 'calls.log');
    writeStub(bin, log);
    const text = readFileSync(join(bin, 'docker'), 'utf8').replace("'h1\\nh2\\n'", "'h1\\nXX\\n'");
    writeFileSync(join(bin, 'docker'), text);
    const envFile = join(tmp(), 'env');
    writeFileSync(
      envFile,
      'MINIO_IMAGE=site/minio:test\nPOSTGRES_PASSWORD=x\nNOTIFICATION_EMAIL_CHANNEL=mock\n',
    );
    const r = run('bash', [UPGRADE, 'local', '--env-file', envFile, '--compose-file', COMPOSE], {
      PATH: `${bin}:${process.env.PATH}`,
      BACKUP_ROOT: tmp(),
    });
    const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean);
    assert.notEqual(r.code, 0);
    assert.match(r.err, /diverge/);
    assert.equal(
      calls.findIndex((c) => /stop backend/.test(c)),
      -1,
    );
  });
  test('usage', () => {
    assert.equal(bash(UPGRADE, [], { BACKUP_ROOT: tmp() }).code, 2);
    assert.equal(bash(UPGRADE, ['local'], {}).code, 2);
    assert.equal(bash(UPGRADE, ['bad tag!'], { BACKUP_ROOT: tmp() }).code, 2);
  });
});
