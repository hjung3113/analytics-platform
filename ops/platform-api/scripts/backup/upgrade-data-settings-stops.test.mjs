import assert from 'node:assert/strict';
import { copyFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import {
  CHANGED,
  COMPOSE,
  MIGRATE_RUN,
  STOPPED,
  VERIFY,
  assertStartsContainer,
  bash,
  go,
  idx,
  printedStarts,
  recreated,
  startsBackend,
  tmp,
} from './backup.test-support.mjs';

describe('upgrade.sh ordering (stub docker)', () => {
  // Changed settings of postgres or minio: `up` recreates their containers unless it is told not to.
  describe('data services whose settings changed (#4759)', () => {
    for (const [name, env, says] of [
      [
        'another queue version',
        { STUB_QUEUE_BEFORE: '49' },
        /does not match the installed backend/,
      ],
      [
        'no queue version of the database',
        { STUB_QUEUE_BEFORE: 'x' },
        /could not read the job queue/,
      ],
      ['no queue version of the image', { STUB_BACKEND_QUEUE: '' }, /could not read the job queue/],
      ['a divergent journal', { STUB_DIVERGED: '1' }, /diverge/],
    ])
      test(`refused for ${name}: nothing is started or recreated, and no text denies a start`, () => {
        const r = go({ ...CHANGED, ...env });
        assert.equal(r.code, 1, r.err);
        assert.match(r.err, says);
        assert.equal(idx(r.calls, / up -d/), -1, r.log);
        assert.equal(recreated(r), 0, r.log);
        assert.equal(idx(r.calls, / stop |^tag |pg_dump/), -1, r.log);
        assert.doesNotMatch(r.err, /stopped or changed|nothing was (changed|started)/i);
      });
    test('success: the settings take effect after the verified backup and before the migrate job', () => {
      const r = go(CHANGED);
      assert.equal(r.code, 0, r.err);
      assert.equal(recreated(r), 1, r.log);
      const at = [/pg_dump /, / mirror /, /^recreated /, /^tag \S+ \S+:local$/, MIGRATE_RUN].map(
        (re) => idx(r.calls, re),
      );
      assert.ok(!at.includes(-1), r.log);
      assert.deepEqual(
        at,
        at.toSorted((a, b) => a - b),
        r.log,
      );
      assert.ok(
        r.err.indexOf('backup complete') < r.err.indexOf('current settings of postgres and minio'),
        r.err,
      );
    });
    test('a failed backup: not recreated, the container that is started again finds them as they were', () => {
      const r = go({ ...CHANGED, STUB_DUMP_RC: '3' });
      assert.equal(r.code, 1, r.err);
      assert.equal(recreated(r), 0, r.log);
      assertStartsContainer(r.err);
    });
    // The backend and the pin file at the start, with and without an override file: no text may contradict another one.
    const PIN = (backend) =>
      `services:\n  backend:\n    image: ${backend}\n  edge:\n    image: sha256:cedge\n`;
    const eachInstallation = (start, env, check) => {
      for (const pins of ['none', 'matching', 'other'])
        for (const withOverride of [false, true]) {
          const dir = tmp();
          const composeFile = join(dir, 'docker-compose.production.yml');
          copyFileSync(COMPOSE, composeFile);
          const pinFile = join(dir, 'docker-compose.restore-platform-api.yml');
          if (pins !== 'none')
            writeFileSync(pinFile, PIN(pins === 'matching' ? 'sha256:cbackend' : 'sha256:older'));
          const override = join(dir, 'override.yml');
          writeFileSync(override, 'services: {}\n');
          const site = withOverride ? { BK_COMPOSE_OVERRIDE: override } : {};
          const r = go({ ...CHANGED, ...env, ...start, ...site }, { composeFile });
          const files = `-f ${composeFile}${withOverride ? ` -f ${override}` : ''}`;
          const dataUp = `docker compose -p platform-api --env-file ${r.envFile} ${files} up -d --force-recreate --always-recreate-deps --wait postgres minio`;
          check(r, { pins, pinFile, dataUp });
        }
    };
    // Each text once, and in this order.
    const assertInOrder = (err, texts) => {
      const at = texts.map((text) => {
        assert.equal(err.split(text).length, 2, `once: ${text}\n${err}`);
        return err.indexOf(text);
      });
      assert.deepEqual(
        at,
        at.toSorted((a, b) => a - b),
        err,
      );
    };
    // The files of the way back, not the arguments of the failed run: those can name the other volumes again.
    const RERUN =
      'run upgrade.sh again for the same version and project, with the env file, compose file and override used for that command (--env-file, --compose-file, BK_COMPOSE_OVERRIDE) and the names it starts with';
    // The two volume variables against the env file, and the files that the printed command holds.
    const assertVolumeSettings = (r) => {
      for (const text of [
        `RELEASE_POSTGRES_VOLUME and RELEASE_MINIO_VOLUME, where an exported value wins over the one in ${r.envFile}; or the volumes of a compose file or an override)`,
        'The command below holds the -f files of this run, and names the volumes and the attachment bucket that the settings gave when it started: when the earlier volumes come from another compose file or override, name that one there.',
      ])
        assertInOrder(r.err, [text, ' up -d --force-recreate ']);
    };
    // Nothing starts and nothing is run again before the earlier volumes are named; without a changed volume only the restore is left.
    const assertUnconfirmed = (r, state, { pins, pinFile, dataUp }) => {
      assert.deepEqual(printedStarts(r.err), [dataUp]);
      assert.doesNotMatch(r.err, /Go on|same arguments|To serve again|mv -f/);
      assertInOrder(r.err, [
        'Do NOT start platform-api or run upgrade.sh on it again as it is now',
        'did not change or remove the volumes that were in use before',
        'If a volume setting was changed (RELEASE_POSTGRES_VOLUME',
        '1. Name the volumes that were in use before this run again. Without this do neither',
        dataUp,
        `3. Only when that command has succeeded, ${RERUN}`,
        ...(state === 'running' ? ['docker start platform-api-backend-1\n'] : []),
        'If no volume setting was changed, or that does not help: restore the verified backup',
        'scripts/backup/restore.sh ',
        'UPGRADE STOPPED (exit 1)',
      ]);
      assert.equal(r.err.includes('docker start'), state === 'running', r.err);
      assert.equal(r.err.includes(`${pinFile} is unchanged`), pins !== 'none', r.err);
      assertVolumeSettings(r);
    };
    const assertNotMigrated = (r) => {
      assert.equal(idx(r.calls, MIGRATE_RUN), -1, r.log);
      assert.equal(r.calls.findIndex(startsBackend), -1, r.log);
      assert.equal(idx(r.calls, /^tag \S+ \S+:local$/), -1, r.log);
      assert.equal(bash(VERIFY, [r.err.match(/backup\/restore\.sh (\S+) /)[1]], {}).code, 0);
      assert.doesNotMatch(r.err, /The maintenance lock is KEPT/);
    };
    for (const [state, start] of [
      ['running', {}],
      ['stopped', STOPPED],
    ]) {
      for (const [name, code, env, says] of [
        ['fails', 1, { STUB_DATA_RC: '1' }, /did not start with their current settings/],
        ['is interrupted', 143, { STUB_DATA_SIGNAL: 'TERM' }, /UPGRADE STOPPED \(exit 143\)/],
      ])
        test(`the start with the changed settings ${name}, backend ${state} at the start: the data services first, then the backend`, () => {
          eachInstallation(start, env, (r, { pins, pinFile, dataUp }) => {
            assert.equal(r.code, code, r.err);
            assert.match(r.err, says);
            assertNotMigrated(r);
            const last = r.err.slice(r.err.indexOf('UPGRADE STOPPED'));
            assert.match(last, /The backend was not started again .*\n.* Nothing was migrated\. /);
            // Nothing read the volumes: the operator checks them before that command, and no text says that they fit.
            const volumes = last.search(
              /make sure that the volume settings \(RELEASE_POSTGRES_VOLUME .*\) name the volumes that were in use before this run/,
            );
            assert.ok(volumes > 0 && volumes < last.indexOf(dataUp), r.err);
            assertVolumeSettings(r);
            assert.doesNotMatch(r.err, /still name|data that was checked/);
            // The only start command, and never with a pin file: that one names no data service.
            assert.deepEqual(printedStarts(r.err), [dataUp]);
            // After an interrupted start docker can hold two containers of each: the first run of that command only cleans up.
            assertInOrder(last, [
              dataUp,
              'After an interrupted start the first run of this command may only clean up and fail: run it once more then. If it fails again, correct the cause it names.\n',
              `Only when it has succeeded, ${RERUN}`,
            ]);
            // In the whole output: a rerun is named once, after that command.
            const reruns = [...r.err.matchAll(/upgrade\.sh again|Go on/g)];
            assert.equal(reruns.length, 1, r.err);
            assert.doesNotMatch(r.err, /same arguments/);
            for (const rerun of reruns) assert.ok(rerun.index > r.err.indexOf(dataUp), r.err);
            const back = last.indexOf('docker start platform-api-backend-1');
            assert.equal(back > last.indexOf(dataUp), state === 'running', r.err);
            assert.equal(r.err.includes('docker start'), state === 'running', r.err);
            assert.equal(r.err.includes(pinFile), pins !== 'none', r.err);
          });
        });
      const DATABASE = 'postgres still runs the database that was backed up';
      const BUCKET =
        'minio still has the attachment bucket platform-attachments that was backed up';
      const NOT_SHOWN = /REFUSING: minio does not show the attachment bucket platform-attachments/;
      for (const [name, env, says, what] of [
        [
          'another database runs',
          { STUB_OTHER_DATA: '1' },
          /another database than the one .*RELEASE_POSTGRES_VOLUME, a compose file or an override/,
          DATABASE,
        ],
        [
          'the database cannot be read',
          { STUB_ID_AFTER_RC: '1' },
          /could not read which database/,
          DATABASE,
        ],
        [
          'the attachment bucket is missing',
          { STUB_BUCKET_ERR_AFTER: 'Bucket does not exist.' },
          NOT_SHOWN,
          BUCKET,
        ],
        [
          'the attachment bucket cannot be read',
          { STUB_BUCKET_ERR_AFTER: 'Access Denied.' },
          NOT_SHOWN,
          BUCKET,
        ],
        [
          'the minio container gives no user',
          { STUB_MINIO_ENV_AFTER_RC: '1' },
          /could not read the MinIO user/,
          BUCKET,
        ],
      ])
        test(`after the start with the changed settings ${name}, backend ${state} at the start: the earlier volumes first, or the restore (#4759)`, () => {
          eachInstallation(start, env, (r, site) => {
            assert.equal(r.code, 1, r.err);
            assert.match(r.err, says);
            if (env.STUB_BUCKET_ERR_AFTER) assert.ok(r.err.includes(env.STUB_BUCKET_ERR_AFTER));
            for (const text of [DATABASE, BUCKET])
              assert.equal(r.err.includes(`could not confirm that ${text}.`), text === what, r.err);
            assertNotMigrated(r);
            assertUnconfirmed(r, state, site);
          });
        });
    }
  });
});
