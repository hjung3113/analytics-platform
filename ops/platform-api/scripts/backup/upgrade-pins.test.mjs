import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, test } from 'node:test';
import {
  MIGRATE_RUN,
  OLD_PINS,
  STOPPED,
  STOP_BY_NAME,
  STOP_FIND,
  assertStartsContainer,
  pinned,
  pinsNaming,
  printedStarts,
  run,
  tmp,
  values,
} from './backup.test-support.mjs';

describe('b10b FIX3 upgrade owns the restore pin file (stub docker)', () => {
  const withPins = (c) => / -f \S*docker-compose\.restore-platform-api\.yml\.new-\S+ /.test(c);

  test('pin file present: migrate and the final up use the target ids; the pin file is rewritten and the old one kept', () => {
    const r = pinned('v2');
    assert.equal(r.code, 0, r.err);
    const migrate = r.calls.find((c) => MIGRATE_RUN.test(c));
    const up = r.calls.find((c) => / up -d --no-build$/.test(c));
    assert.ok(withPins(migrate), migrate);
    assert.ok(withPins(up), up);
    assert.doesNotMatch(
      r.log,
      /docker-compose\.restore-platform-api\.yml( |$)/,
      'the old pin file is never given to compose',
    );
    assert.match(r.pins, /image: sha256:idplatformreleasebackend\n/);
    assert.match(r.pins, /migrate:\n {4}image: sha256:idplatformreleasemigrate\n/);
    assert.match(r.pins, /edge:\n {4}image: sha256:idplatformreleaseweb\n/);
    assert.match(r.pins, /minio-bootstrap:\n {4}image: \$\{MINIO_IMAGE:\?/);
    assert.doesNotMatch(r.pins, /sha256:(old|cbackend)/);
    assert.equal(r.pre.length, 1, r.files.join(','));
    assert.match(r.pre[0], /^docker-compose\.restore-platform-api\.yml\.pre-\d{8}T\d{6}Z$/);
    assert.equal(readFileSync(join(dirname(r.pinFile), r.pre[0]), 'utf8'), OLD_PINS);
    assert.ok(!r.files.some((f) => f.includes('.new-')), 'no temporary pin file is left');
    assert.match(r.err, new RegExp(`${r.pre[0]}`));
  });

  test('the final start never builds an image, with and without a restore pin file', () => {
    // `pull_policy: build` on the service would otherwise replace the checked image after the backend was stopped.
    for (const pins of [true, false]) {
      const r = pinned('v2', { pins });
      assert.equal(r.code, 0, r.err);
      const starts = r.calls.filter(
        (c) => / up /.test(c) && !/--no-deps| --wait postgres minio$/.test(c),
      );
      assert.equal(starts.length, 1, r.log);
      assert.match(starts[0], / up -d --no-build$/);
      assert.equal(withPins(starts[0]), pins, starts[0]);
    }
  });

  // The start that upgrade.sh prints to go on is the one it ran: the same compose files, no build (#4655 with #4743).
  for (const withOverride of [false, true])
    test(`up -d failing: the printed start is the command the script ran${withOverride ? ', override file included' : ''}`, () => {
      const override = join(tmp(), 'override.yml');
      writeFileSync(override, 'services: {}\n');
      const extraEnv = {
        STUB_UP_RC: '1',
        ...(withOverride ? { BK_COMPOSE_OVERRIDE: override } : {}),
      };
      const r = pinned('v2', { pins: false, extraEnv });
      assert.equal(r.code, 1, r.err);
      const ran = r.calls.filter(
        (c) => / up /.test(c) && !/--no-deps| --wait postgres minio$/.test(c),
      );
      assert.equal(ran.length, 1, r.log);
      const [printed, ...more] = printedStarts(r.err);
      assert.deepEqual(more, []);
      // Only the place of the project name differs.
      const project = ' -p platform-api';
      assert.equal(printed.replace(project, ''), `docker ${ran[0].replace(project, '')}`);
      assert.equal(printed.includes(` -f ${override} up -d --no-build`), withOverride, printed);
    });

  test('pin file present: the menu check has its own last compose file, and no other call or printed command gets that file', () => {
    const r = pinned('v2', { extraEnv: { STUB_MIGRATE_RC: '1', STUB_TWO_TAGS: '1' } });
    assert.equal(r.code, 1, r.err);
    const last = (c) => c.match(/.* -f (\S+) /)?.[1] ?? '';
    const isCheck = (c) => / config --quiet$| --entrypoint sh backend -c /.test(c);
    const [config, run, ...more] = r.calls.filter(isCheck);
    assert.deepEqual(more, [], r.log);
    const temporary = last(config);
    assert.match(temporary, /\/menu-check-image\.yml$/);
    assert.equal(last(run), temporary);
    const others = r.calls.filter((c) => !isCheck(c));
    assert.ok(!others.some((c) => c.includes(temporary)), r.log);
    assert.ok(!r.err.includes(temporary), r.err);
    assert.ok(withPins(r.calls.find((c) => MIGRATE_RUN.test(c))), r.log);
    // The installed images are read and compared after the check as without one: the pin file is still the way back.
    assert.deepEqual(printedStarts(r.err), [`${r.dc} up -d`.replace(values(), '')]);
  });

  test('failing migrate: the pin file is unchanged, no copy, no leftover; the rollback names it', () => {
    const r = pinned('v2', { extraEnv: { STUB_MIGRATE_RC: '1' } });
    assert.equal(r.code, 1);
    assert.ok(withPins(r.calls.find((c) => MIGRATE_RUN.test(c))));
    assert.equal(r.pins, OLD_PINS);
    assert.deepEqual(r.pre, []);
    assert.ok(!r.files.some((f) => f.includes('.new-')), r.files.join(','));
    assert.match(r.err, /restore pin file \S+ is unchanged/);
  });

  // The last lines of a run whose last `up -d` failed or was interrupted (#4743): what runs is what docker says then, never assumed.
  const lastLines = (err) => err.slice(err.indexOf('[upgrade] UPGRADE STOPPED'));
  const startFailedLines = (r, { pins, state, stop, code = 1 }) => {
    const files = r.dc.replace(` -f ${r.pinFile}`, '');
    const kept = join(dirname(r.pinFile), r.files.find((f) => f.includes('.yml.new-')) ?? 'none');
    const pre = kept.replace('.yml.new-', '.yml.pre-');
    const go = pins
      ? `${files} -f ${kept} up -d --no-build </dev/null && cp -p -- ${r.pinFile} ${pre} && mv -f -- ${kept} ${r.pinFile}`
      : `${files} up -d --no-build </dev/null`;
    return [
      `UPGRADE STOPPED (exit ${code}). The last \`up -d\`, on the new images after the migrate job, failed or was interrupted. ${state}`,
      ...(stop ? [`   ${stop} before starting a restore: ${STOP_BY_NAME}`] : []),
      `   To go on with the new release, correct the cause, then start it: ${go}`,
    ]
      .map((line) => `[upgrade] ${line}\n`)
      .join('');
  };
  const NONE_RUNS = 'Running or restarting: none; not running: backend, edge.';
  const BACKEND_RUNS = 'Running or restarting: backend; not running: edge.';
  const BOTH_RUN = 'Running or restarting: backend, edge; not running: none.';
  for (const [name, env, state, stop] of [
    ['nothing runs', {}, NONE_RUNS],
    ['only a one-off backend runs', { STUB_ONEOFF_RUNNING: '1' }, NONE_RUNS],
    ['only the backend of another project runs', { STUB_OTHER_RUNNING: 'backend' }, NONE_RUNS],
    ['the backend runs', { STUB_UP_RUNNING: 'backend' }, BACKEND_RUNS, 'Stop it'],
    [
      'the backend restarts again and again',
      { STUB_UP_RESTARTING: 'backend' },
      BACKEND_RUNS,
      'Stop it',
    ],
    ['both run', { STUB_UP_RUNNING: 'backend edge' }, BOTH_RUN, 'Stop it'],
    [
      'docker cannot say what runs',
      { STUB_SERVICES_RC: '1', STUB_UP_RUNNING: 'backend' },
      'Docker could not be asked whether backend and edge are running.',
      'If one is, stop it',
    ],
  ]) {
    for (const [start, pins, startEnv] of [
      ['no pin file', false, {}],
      ['pin file', true, {}],
      ['no pin file, backend stopped at the start', false, STOPPED],
      ['pin file, backend stopped at the start', true, STOPPED],
    ]) {
      test(`up -d failing, ${name} (${start}): the state docker gives and how to go on`, () => {
        const maint = tmp();
        const r = pinned('v2', {
          pins,
          extraEnv: { STUB_UP_RC: '1', ...env, ...startEnv, BACKUP_MAINTENANCE_DIR: maint },
        });
        assert.equal(r.code, 1, r.err);
        assert.equal(lastLines(r.err), startFailedLines(r, { pins, state, stop }));
        // The installed backend can need the queue number from before the migrate job: a rerun would be refused.
        assert.doesNotMatch(r.err, /same arguments/);
        assert.deepEqual(readdirSync(maint), [], 'the lock is released');
      });
    }
  }
  test('up -d failing and docker does not answer any more: the data is not confirmed, and the backend may still run', () => {
    const r = pinned('v2', { extraEnv: { STUB_UP_RC: '1', STUB_LATE_PS_RC: '1' } });
    assert.equal(r.code, 1, r.err);
    assert.ok(
      r.err.includes(
        `The backend may still run and write into the data that is attached now. Stop it: ${STOP_FIND}\n`,
      ),
      r.err,
    );
    assert.match(r.err, /Do NOT start platform-api/);
    assert.match(
      lastLines(r.err),
      /after the migrate job: postgres or minio is not confirmed on its data/,
    );
  });
  const STACK_UP = `The stack was started (up -d) on the new images after the migrate job and stays up (restart: unless-stopped). Stop it before starting a restore: ${STOP_BY_NAME}\n`;
  test('readiness failing after a finished up -d: the text of a started stack', () => {
    const bin = tmp();
    writeFileSync(join(bin, 'sleep'), '#!/usr/bin/env bash\nexit 0\n');
    chmodSync(join(bin, 'sleep'), 0o755);
    const r = pinned('v2', { extraBin: bin, extraEnv: { STUB_READY_RC: '1' } });
    assert.equal(r.code, 1, r.err);
    assert.equal(lastLines(r.err), `[upgrade] UPGRADE STOPPED (exit 1). ${STACK_UP}`);
  });
  // The signal is noted only when the client of the last `up -d` has ended, so a finished start reads as interrupted too.
  // `group`: every process of the run gets it, as from a closed terminal.
  // The last thing the client does is look whether the pin file and the lock are still there: a removed one does not come back, so
  // one look covers its whole life, however it went. The second it waits is room for a wrong order to happen.
  for (const [signal, code, group, finished] of [
    ['TERM', 143, false, true],
    ['TERM', 143, false, false],
    ['TERM', 143, true, true],
    ['TERM', 143, true, false],
    ['HUP', 129, true, false],
  ]) {
    test(`${signal} to ${group ? 'the process group' : 'the script'} during up -d, which ${finished ? 'still finishes' : 'does not finish'}: cleanup after the client, then the state docker gives`, () => {
      const bin = tmp();
      const maint = tmp();
      const order = join(tmp(), 'order');
      // The script leads its own group (`detached`). Without one `kill -- -pid` finds no group: it can never reach the test runner.
      writeFileSync(
        join(bin, 'docker'),
        `#!/usr/bin/env bash
case "$*" in *" up -d --no-build")
  trap : TERM HUP
  owner="$(sed -n 's/^pid=//p' "${maint}/platform-api.lock/owner")"
  [ "$PPID" = "$owner" ] && by='the shell' || by='another process'
  echo "client started by $by" >"${order}"
  kill -${signal} -- "${group ? '-' : ''}$owner" || exit 99
  for pins in "$@"; do case "$pins" in *.yml.new-*) break ;; esac; done
  sleep 1
  PATH="\${PATH#*:}" docker "$@"
  rc=$?
  [ -f "$pins" ] && [ -f "${maint}/platform-api.lock/owner" ] && echo 'pin file and lock there when the client ends' >>"${order}"
  exit "$rc" ;;
esac
PATH="\${PATH#*:}" exec docker "$@"
`,
      );
      chmodSync(join(bin, 'docker'), 0o755);
      const r = pinned('v2', {
        extraBin: bin,
        extraEnv: {
          ...(finished ? { STUB_UP_RUNNING: 'backend edge' } : { STUB_UP_RC: '130' }),
          BACKUP_MAINTENANCE_DIR: maint,
        },
        detached: true,
      });
      // The first line fails for a subshell in between, however the processes are scheduled.
      assert.deepEqual(readFileSync(order, 'utf8').trimEnd().split('\n'), [
        'client started by the shell',
        'pin file and lock there when the client ends',
      ]);
      assert.equal(r.code, code, r.err);
      const state = finished ? { state: BOTH_RUN, stop: 'Stop it' } : { state: NONE_RUNS };
      assert.equal(lastLines(r.err), startFailedLines(r, { pins: true, ...state, code }));
      assert.deepEqual(readdirSync(maint), [], 'the lock is released');
    });
  }

  for (const [name, env] of [
    ['the last up', { STUB_UP_RC: '1' }],
    ['the data services of step 5', { STUB_DATA_LAST_RC: '1' }],
  ])
    test(`pin file present, ${name} failing: the printed command starts the new images and only then makes them the pinned ones`, () => {
      const r = pinned('v2', { extraEnv: env });
      assert.equal(r.code, 1, r.err);
      assert.equal(r.pins, OLD_PINS);
      const [, command] = r.err.match(/then start it: (RELEASE_POSTGRES_VOLUME=.*)$/m);
      const again = (extraEnv) =>
        run('bash', ['-c', command], { PATH: r.path, STUB_DISTINCT_IDS: '1', ...extraEnv });
      assert.notEqual(again({ STUB_UP_RC: '1' }).code, 0);
      assert.equal(readFileSync(r.pinFile, 'utf8'), OLD_PINS, 'a failed start changes nothing');
      const ok = again({});
      assert.equal(ok.code, 0, ok.err);
      assert.match(readFileSync(r.pinFile, 'utf8'), /image: sha256:idplatformreleasebackend\n/);
      const left = readdirSync(dirname(r.pinFile)).filter((f) => /\.(new|pre)-/.test(f));
      assert.equal(left.length, 1, left.join(','));
      assert.equal(readFileSync(join(dirname(r.pinFile), left[0]), 'utf8'), OLD_PINS);
    });

  const upgradeRollbackLines = (err) =>
    err.split('\n').filter((l) => /Rollback|image rollback|restore.sh/.test(l));

  test('up -d failing: nonzero, the pin is unchanged, and the output names the pin, the restore and the image rollback once', () => {
    const r = pinned('v2', { extraEnv: { STUB_UP_RC: '1' } });
    assert.notEqual(r.code, 0);
    assert.equal(r.pins, OLD_PINS);
    assert.deepEqual(r.pre, []);
    assert.equal(r.files.filter((f) => f.includes('.new-')).length, 1, 'kept for the way on');
    assert.match(r.err, /restore pin file \S+ is unchanged/);
    assert.match(r.err, /restore\.sh/);
    assert.match(r.err, /image rollback: docker tag \S+pre-/);
    assert.equal(r.err.split('Rollback: restore').length, 2, 'printed exactly once');
    assert.equal(upgradeRollbackLines(r.err).filter((l) => /image rollback/.test(l)).length, 1);
  });

  for (const [version, before] of [
    ['30', null],
    ['49', 'set version = 30'],
    ['', 'job queue schema version is unknown'],
  ]) {
    for (const [failure, env] of [
      ['migrate', { STUB_MIGRATE_RC: '1' }],
      ['start', { STUB_UP_RC: '1' }],
    ]) {
      for (const pending of [0, 1]) {
        // A migration that was applied has no start from the old pin file (next test).
        if (failure === 'start' && pending === 1) continue;
        test(`${failure} failing, ${pending} pending, job queue schema '${version}': one start of the previous release, after what has to happen to the version first`, () => {
          const r = pinned('v2', {
            extraEnv: {
              ...env,
              STUB_QUEUE_AFTER: version,
              ...(pending === 0 ? { STUB_TWO_TAGS: '1' } : {}),
            },
          });
          assert.notEqual(r.code, 0);
          assert.match(r.err, new RegExp(`pending in the target image: ${pending}\\b`));
          // After a failed start the last command is the one of the new release, with the pin file this run wrote.
          const [previous, ...more] = printedStarts(r.err);
          assert.equal(previous, `${r.dc} up -d`.replace(values(), ''));
          assert.equal(more.length, failure === 'start' ? 1 : 0, r.err);
          for (const next of more) assert.match(next, /\.yml\.new-\S+ up -d --no-build$/);
          const start = r.err.indexOf(`${r.dc} up -d`);
          if (before) {
            const at = r.err.indexOf(before);
            assert.ok(at >= 0 && at < start, r.err);
          }
          assert.equal(/shows none of the 1 pending migration/.test(r.err), pending === 1, r.err);
        });
      }
    }
  }

  test('a successful upgrade: the way back names the version statement and the kept pin file, no start command', () => {
    const r = pinned('v2', { extraEnv: { STUB_QUEUE_AFTER: '49' } });
    assert.equal(r.code, 0, r.err);
    assert.match(
      r.err,
      /set version = 30' \(backup-restore-upgrade\.md, Job queue schema version\)/,
    );
    assert.match(r.err, /to roll the pins back: mv -f/);
    assert.deepEqual(printedStarts(r.err), []);
  });

  // An earlier upgrade started the new images and failed before it replaced the pin file: the database and the installed
  // backend are at 49, the pin file still names the release before.
  describe('a pin file that does not name the installed backend image', () => {
    const PAIR_49 = { STUB_QUEUE_BEFORE: '49', STUB_BACKEND_QUEUE: '49', STUB_QUEUE_AFTER: '49' };
    const NO_START = /Do NOT start platform-api with it/;
    const GO_BACK = /restore a backup taken before the first failed upgrade into a new project/;
    const older = (extraEnv, options = {}) =>
      pinned('v2', {
        pinText: pinsNaming('sha256:older'),
        ...options,
        extraEnv: { ...PAIR_49, ...extraEnv },
      });
    const assertNoWayBackByPins = (r) => {
      assert.deepEqual(printedStarts(r.err), []);
      assert.equal(r.err.split(NO_START).length - 1, 1, r.err);
      assert.match(r.err, GO_BACK);
      assert.doesNotMatch(r.err, /still names the previous images|roll (the pins )?back.* mv -f/);
    };
    for (const [failure, env] of [
      ['migrate', { STUB_MIGRATE_RC: '1' }],
      ['readiness', { STUB_READY_RC: '1' }],
    ]) {
      for (const pending of [0, 1]) {
        for (const version of ['49', '50', '']) {
          test(`${failure} failing, ${pending} pending, job queue schema '${version}': no start with it`, () => {
            const bin = tmp();
            writeFileSync(join(bin, 'sleep'), '#!/usr/bin/env bash\nexit 0\n');
            chmodSync(join(bin, 'sleep'), 0o755);
            const r = older(
              {
                ...env,
                STUB_QUEUE_AFTER: version,
                ...(pending === 0 ? { STUB_TWO_TAGS: '1' } : {}),
              },
              { extraBin: bin },
            );
            assert.equal(r.code, 1, r.err);
            assertNoWayBackByPins(r);
            assert.match(
              r.err,
              /names other images than the installed backend \(sha256:older, installed sha256:cbackend\)/,
            );
            assert.match(
              r.err,
              /backup above holds the release that was installed when this run started, not the one/,
            );
            assert.match(r.err, /image rollback: docker tag \S+pre-/);
          });
        }
      }
    }
    for (const [name, pinText] of [
      ['no backend image', 'services: {}\n'],
      ['a backend image that is no id', pinsNaming('platform-release-backend:local')],
      [
        'only another service with the installed id',
        pinsNaming('').replaceAll('sha256:old', 'sha256:cbackend'),
      ],
    ]) {
      test(`${name}: counts as not equal`, () => {
        const r = older({ STUB_MIGRATE_RC: '1' }, { pinText });
        assert.equal(r.code, 1, r.err);
        assertNoWayBackByPins(r);
        assert.match(r.err, /names no backend image id that can be read/);
      });
    }
    test('no backend container: nothing to compare with, so the kept copy is no way back either', () => {
      for (const pinText of [pinsNaming('sha256:older'), 'services: {}\n']) {
        const r = older({ STUB_NO_CID: 'backend' }, { pinText });
        assert.equal(r.code, 0, r.err);
        assertNoWayBackByPins(r);
        assert.match(r.err, /there is no installed backend container to compare/);
      }
    });
    test('backup failure: `docker start` of the container only, and a warning about `up -d` with it', () => {
      for (const target of ['local', 'v2']) {
        const r = pinned(target, {
          pinText: pinsNaming('sha256:older'),
          extraEnv: { ...PAIR_49, STUB_DUMP_RC: '3' },
        });
        assert.equal(r.code, 1, r.err);
        assertStartsContainer(r.err);
        assertNoWayBackByPins(r);
        assert.doesNotMatch(r.err, /move :local back/);
      }
    });
    test('success: the kept copy is not offered as a way back', () => {
      const r = older({});
      assert.equal(r.code, 0, r.err);
      assert.equal(r.pre.length, 1);
      assertNoWayBackByPins(r);
    });
    test('a signal right after the pin swap: the kept copy is not offered as a way back', () => {
      const bin = tmp();
      writeFileSync(
        join(bin, 'mv'),
        `#!/usr/bin/env bash\n/bin/mv "$@" || exit $?\ncase "$*" in *.yml.new-*) kill -TERM "$PPID" ;; esac\n`,
      );
      chmodSync(join(bin, 'mv'), 0o755);
      const r = older({}, { extraBin: bin });
      assert.equal(r.code, 143, r.err);
      assert.match(r.err, /already names the new images/);
      assertNoWayBackByPins(r);
    });
  });

  for (const [tool, arg] of [
    ['cp', '.yml.pre-'],
    ['mv', '.yml.new-'],
  ]) {
    test(`a failed ${tool} of the pin file: not swapped; after an applied migration "Do NOT start" and no start command`, () => {
      const bin = tmp();
      writeFileSync(
        join(bin, tool),
        `#!/usr/bin/env bash\ncase "$*" in *${arg}*) exit 1 ;; esac\nexec /bin/${tool} "$@"\n`,
      );
      chmodSync(join(bin, tool), 0o755);
      for (const version of ['49', '']) {
        const r = pinned('v2', { extraBin: bin, extraEnv: { STUB_QUEUE_AFTER: version } });
        assert.equal(r.code, 1, r.err);
        assert.equal(r.pins, OLD_PINS);
        assert.ok(!r.files.some((f) => f.includes('.new-')), r.files.join(','));
        assert.match(r.err, /Do NOT start/);
        assert.doesNotMatch(r.err, /already names the new images/);
        assert.deepEqual(printedStarts(r.err), []);
      }
      // Nothing was migrated: the pin file still names the previous images, so its start command stays.
      const same = pinned('v2', { extraBin: bin, extraEnv: { STUB_TWO_TAGS: '1' } });
      assert.equal(same.code, 1, same.err);
      assert.doesNotMatch(same.err, /already names the new images/);
      assert.deepEqual(printedStarts(same.err), [`${same.dc} up -d`.replace(values(), '')]);
    });
  }

  test('a failure after a migration was applied never tells the operator to start the previous images from the pin file', () => {
    const r = pinned('v2', { extraEnv: { STUB_UP_RC: '1' } });
    assert.notEqual(r.code, 0);
    assert.match(
      r.err,
      /pending in the target image: [1-9]/,
      'fixture must have a pending migration',
    );
    assert.doesNotMatch(r.err, /start the previous release with it/);
    const moved = pinned('v2', { extraEnv: { STUB_UP_RC: '1', STUB_QUEUE_AFTER: '49' } });
    assert.match(moved.err, /Do NOT start/);
    // The only start is the one of the new release, with the pin file this run wrote.
    const [start, ...more] = printedStarts(moved.err);
    assert.deepEqual(more, []);
    assert.match(start, /\.yml\.new-\S+ up -d --no-build$/);
  });

  // The last start reads the compose files again and nothing identifies the database after it (#4759).
  for (const [name, env] of [
    ['the last up -d fails', { STUB_UP_RC: '1' }],
    ['the backend is not ready', { STUB_READY_RC: '1' }],
  ])
    test(`${name}, matching pin file: the ban names the migrate job of this run, not the state of the database`, () => {
      const bin = tmp();
      writeFileSync(join(bin, 'sleep'), '#!/usr/bin/env bash\nexit 0\n');
      chmodSync(join(bin, 'sleep'), 0o755);
      const r = pinned('v2', { extraBin: bin, extraEnv: env });
      assert.equal(r.code, 1, r.err);
      assert.match(
        r.err,
        /Do NOT start platform-api with it: the migrate job of this run applied migrations\. Go back by restoring/,
      );
      assert.doesNotMatch(r.err, /database is|already migrated/);
    });

  test('a signal right after the pin swap: the output says the pin already names the new images and the .pre copy exists', () => {
    const bin = tmp();
    const real = '/bin/mv';
    // The real mv, then TERM to the upgrade script (the parent of mv): the trap runs after mv returned.
    writeFileSync(
      join(bin, 'mv'),
      `#!/usr/bin/env bash\n${real} "$@" || exit $?\ncase "$*" in *.yml.new-*) kill -TERM "$PPID" ;; esac\n`,
    );
    chmodSync(join(bin, 'mv'), 0o755);
    const r = pinned('v2', { extraBin: bin });
    assert.equal(r.code, 143, r.err);
    assert.match(r.err, /already names the new images; roll back with mv -f '\S+\.pre-\S+' '\S+'/);
    assert.deepEqual(printedStarts(r.err), []);
    assert.doesNotMatch(r.err, /is unchanged/);
    assert.match(r.pins, /sha256:idplatformreleasebackend/);
    assert.equal(r.pre.length, 1);
    assert.equal(readFileSync(join(dirname(r.pinFile), r.pre[0]), 'utf8'), OLD_PINS);
  });

  test('the pin decision is made under the lock: a held lock refuses (exit 3) before any image id is read', () => {
    const maint = tmp();
    mkdirSync(join(maint, 'platform-api.lock'));
    writeFileSync(
      join(maint, 'platform-api.lock', 'owner'),
      `pid=${process.pid}\ntoken=x\noperation=restore\nsince=2026-01-01T03:15:00Z\n`,
    );
    const r = pinned('v2', { extraEnv: { BACKUP_MAINTENANCE_DIR: maint } });
    assert.equal(r.code, 3, r.err);
    assert.equal(
      r.calls.findIndex((c) => /image inspect --format \{\{\.Id\}\}/.test(c)),
      -1,
      'no image id was read before the lock',
    );
    assert.equal(r.pins, OLD_PINS);
  });

  test('a tag moved after the check changes nothing: pins and :local get the checked ids', () => {
    for (const target of ['v2', 'local'])
      for (const pins of [true, false]) {
        const r = pinned(target, { pins, extraEnv: { STUB_TAG_MOVES: '1' } });
        assert.equal(r.code, 0, r.err);
        for (const part of ['backend', 'migrate', 'web']) {
          const repo = `platform-release-${part}`;
          const id = `sha256:idplatformrelease${part}`;
          const tags = r.calls.filter((c) => c.startsWith('tag ') && c.endsWith(` ${repo}:local`));
          assert.deepEqual(tags, [`tag ${id} ${repo}:local`]);
          if (pins) assert.ok(r.pins.includes(`image: ${id}\n`), r.pins);
        }
      }
  });

  test('the journal that decides comes from the checked migrate id, not from a tag that moved', () => {
    for (const target of ['v2', 'local']) {
      const r = pinned(target, { extraEnv: { STUB_TAG_MOVES: '1' } });
      const stop = r.calls.findIndex((c) => / stop backend$/.test(c));
      const reads = r.calls
        .slice(0, stop === -1 ? undefined : stop)
        .filter((c) => /^run --rm --entrypoint (cat|sh) /.test(c));
      assert.equal(reads.length, 2, r.log);
      for (const c of reads) assert.match(c, / sha256:idplatformreleasemigrate /);
      assert.equal(r.code, 0, r.err);
    }
  });

  test('a compose file that starts another backend image is refused only when no pin file decides the image', () => {
    const extraEnv = { STUB_BACKEND_IMAGE: 'other/backend:1' };
    const r = pinned('v2', { extraEnv });
    assert.equal(r.code, 0, r.err);
    const refused = pinned('v2', { pins: false, extraEnv });
    assert.equal(refused.code, 1, refused.err);
    assert.match(refused.err, /does not start platform-release-backend:local.*nothing was stopped/);
    assert.ok(!refused.calls.some((c) => / stop backend|^tag /.test(c)), refused.log);
  });

  test('no pin file: no pin option anywhere and no pin file is created', () => {
    const r = pinned('v2', { pins: false });
    assert.equal(r.code, 0, r.err);
    assert.doesNotMatch(r.log, /docker-compose\.restore/);
    assert.equal(r.pins, null);
    assert.deepEqual(r.files, ['docker-compose.production.yml']);
  });
});
