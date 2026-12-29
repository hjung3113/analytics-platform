import assert from 'node:assert/strict';
import { copyFileSync, existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import {
  CHANGED,
  COMPOSE,
  CONFIG_SECRET,
  MIGRATE_RUN,
  SHELL_NOTE,
  STOPPED,
  STOP_FIND,
  dcCmd,
  go,
  idx,
  manifestOf,
  printedLines,
  recreated,
  run,
  tmp,
  values,
} from './backup.test-support.mjs';

describe('upgrade.sh ordering (stub docker)', () => {
  // Runs a printed line as it is, in a shell that has nothing of the run but the stub tools. Only the project name to choose is filled in.
  const inNewShell = (r, line) =>
    run('bash', ['-c', line.replace('<new-project>', 'restored')], {
      PATH: `${r.bin}:${process.env.PATH}`,
      STUB_BUCKET: 'in-use-bucket',
    });

  // Changed settings of postgres or minio: `up` recreates their containers unless it is told not to.
  describe('data services whose settings changed (#4759)', () => {
    for (const [backend, start] of [
      ['running', {}],
      ['stopped', STOPPED],
    ])
      for (const [name, env] of [
        ['did not finish', { STUB_DATA_RC: '1' }],
        [
          'put minio on a volume without the bucket',
          { STUB_BUCKET_ERR_AFTER: 'Bucket does not exist.' },
        ],
      ])
        test(`the start with other volumes ${name}, backend ${backend} at the start: the printed command puts both containers back on the earlier ones (#4759)`, () => {
          // The env file names another volume from that start on.
          const r = go(
            { ...CHANGED, ...start, ...env, STUB_ENV_LINE_BEFORE: 'RELEASE_MINIO_VOLUME=other' },
            { secretEnv: 'RELEASE_POSTGRES_VOLUME=earlier-pg\nRELEASE_MINIO_VOLUME=earlier\n' },
          );
          assert.equal(r.code, 1, r.err);
          assert.deepEqual(r.volumes(), ['earlier-pg', 'other']);
          const [line, ...more] = printedLines(r.err).filter((text) => / up -d /.test(text));
          assert.deepEqual(more, []);
          const ran = inNewShell(r, line);
          assert.equal(ran.code, 0, ran.err);
          assert.deepEqual(r.volumes(), ['earlier-pg', 'earlier']);
        });

    // A printed command must reach the data of the run in a shell that has none of its values, and whatever the env file says there.
    const USED = 'pg=in-use-pg minio=in-use-minio bucket=in-use-bucket';
    const USED_VALUES = values('in-use-pg', 'in-use-minio', 'in-use-bucket');
    const OLD =
      'RELEASE_POSTGRES_VOLUME=old-pg\nRELEASE_MINIO_VOLUME=old-minio\nSTORAGE_S3_BUCKET=old-bucket\n';
    const IN_USE = {
      RELEASE_POSTGRES_VOLUME: 'in-use-pg',
      RELEASE_MINIO_VOLUME: 'in-use-minio',
      STORAGE_S3_BUCKET: 'in-use-bucket',
      STUB_BUCKET: 'in-use-bucket',
    };
    const FAILURES = [
      ['step 3 does not start', { STUB_DATA_RC: '1' }, 1],
      ['the bucket is gone after step 3', { STUB_BUCKET_ERR_AFTER: 'Bucket does not exist.' }, 1],
      ['the migrate job fails', { STUB_MIGRATE_RC: '1' }, 0],
      ['the data services of step 5 do not start', { STUB_DATA_LAST_RC: '1' }, 1],
      ['the last start fails', { STUB_UP_RC: '1' }, 1],
      ['the last start fails, backend stopped before', { STUB_UP_RC: '1', ...STOPPED }, 1],
      ['the mounts cannot be read in step 5', { STUB_MINIO_AT_LAST: 'unreadable' }, 2],
      ['the backend is not ready', { STUB_READY_RC: '1' }, 0],
      ['the job queue is newer', { STUB_QUEUE_BEFORE: '49', STUB_BACKEND_QUEUE: '30' }, 0],
      [
        'the data services cannot be started',
        { STUB_POSTGRES: 'exited', STUB_DATA_START_RC: '1' },
        1,
      ],
    ];
    const assertAsPrinted = (r, starts) => {
      assert.equal(r.code, 1, r.err);
      const printed = [
        ...r.err.matchAll(
          /docker compose -p |(?:BK_COMPOSE_OVERRIDE=(?:\\.|\S)+ )?BACKUP_ROOT=\S+ bash /g,
        ),
      ];
      assert.ok(printed.length > 0, r.err);
      for (const { index } of printed)
        assert.ok(
          r.err.slice(0, index).endsWith(USED_VALUES),
          r.err.slice(Math.max(0, index - 150), index + 90),
        );
      const lines = printedLines(r.err);
      assert.equal(lines.filter((line) => / up -d /.test(line)).length, starts, r.err);
      for (const line of lines) {
        const before = r.configNames().length;
        const ran = inNewShell(r, line);
        if (/ up -d /.test(line)) {
          assert.equal(ran.code, 0, ran.err);
          assert.equal(r.upVolumes().at(-1), USED, line);
        } else assert.equal(r.configNames()[before], USED, `${line}\n${ran.err}`);
      }
      return lines;
    };
    for (const [name, env, starts] of FAILURES) {
      test(`names given only in the shell, ${name}: every printed line, run as it is in a new shell, is on the data of the run`, () => {
        const r = go(
          { ...CHANGED, ...IN_USE, ...env, POSTGRES_PASSWORD: 'sample-secret' },
          { secretEnv: OLD },
        );
        assertAsPrinted(r, starts);
        assert.ok(!r.err.includes('sample-secret'));
      });
      test(`names that the env file takes from other variables of the shell, ${name}: every printed line, run as it is in a new shell, is on the data of the run`, () => {
        const r = go(
          {
            ...CHANGED,
            ...env,
            SITE_PG: 'in-use-pg',
            SITE_MINIO: 'in-use-minio',
            STORAGE_S3_BUCKET: 'in-use-bucket',
            STUB_BUCKET: 'in-use-bucket',
          },
          {
            secretEnv:
              'RELEASE_POSTGRES_VOLUME=${SITE_PG:-old-pg}\nRELEASE_MINIO_VOLUME=${SITE_MINIO:-old-minio}\n',
          },
        );
        assertAsPrinted(r, starts);
      });
    }
    test('names that an override writes itself: they are in every printed line, with the override', () => {
      const override = join(tmp(), 'site override.yml');
      writeFileSync(
        override,
        'volumes:\n  release-postgres-data: {name: in-use-pg}\n  release-minio-data: {name: in-use-minio}\n',
      );
      const env = { BK_COMPOSE_OVERRIDE: override, STORAGE_S3_BUCKET: 'in-use-bucket' };
      const r = go({ ...CHANGED, ...env, STUB_BUCKET: 'in-use-bucket', STUB_DATA_RC: '1' });
      const lines = assertAsPrinted(r, 1);
      assert.equal(lines.length, 2, r.err);
      assert.match(lines[0], /restore\.sh /);
      for (const line of lines) assert.ok(line.includes('site\\ override.yml'), line);
    });
    test('a volume that no service uses is not named', () => {
      const r = go({ ...CHANGED, STUB_MINIO_UNUSED: '1', STUB_DATA_RC: '1' });
      assert.match(
        r.err,
        /recreates both containers: RELEASE_POSTGRES_VOLUME=\S+ STORAGE_S3_BUCKET=\S+ docker compose -p /,
      );
    });
    for (const [name, env, override] of [
      ['Compose cannot resolve the configuration', { STUB_NAMES_RC: '1' }],
      ['no name of the Postgres volume', { STUB_NO_NAME: 'postgres' }],
      ['no name of the MinIO volume', { STUB_NO_NAME: 'minio' }],
      ['no bucket', { STUB_NO_NAME: 'bucket' }],
      ['a name with a blank', { RELEASE_MINIO_VOLUME: 'two words' }],
      ['a name made out of the variable', {}, '${RELEASE_POSTGRES_VOLUME}-x'],
    ])
      test(`the names of the data cannot be put in a command (${name}): refused before anything stops, and no secret is shown or kept`, () => {
        const kept = tmp();
        const file = join(tmp(), 'override.yml');
        if (override)
          writeFileSync(file, `volumes:\n  release-postgres-data: {name: ${override}}\n`);
        const r = go({ ...env, ...(override ? { BK_COMPOSE_OVERRIDE: file } : {}), TMPDIR: kept });
        assert.equal(r.code, 1, r.err);
        assert.match(r.err, /REFUSING: .*(names?|bucket).* Nothing was stopped or started\./);
        assert.ok(
          !r.calls.some((c) => / (stop|up|run|exec|start) |^(stop|start|tag|run) /.test(c)),
          r.log,
        );
        assert.ok(!(r.out + r.err).includes(CONFIG_SECRET), r.err);
        assert.deepEqual(readdirSync(kept), []);
        assert.deepEqual(readdirSync(r.root), []);
      });
    test('the names are read before the data check, and the nested backup does not read them again', () => {
      const r = go(CHANGED);
      assert.equal(r.code, 0, r.err);
      const reads = r.calls.flatMap((c, i) => (/ config$/.test(c) ? [i] : []));
      assert.equal(reads.length, 2, 'once, and once more with the names in the shell');
      assert.ok(reads[1] < idx(r.calls, / config --hash /), r.log);
      assert.ok(!(r.out + r.err).includes(CONFIG_SECRET));
      assert.equal(r.err.split(SHELL_NOTE).length, 2, r.err);
    });

    for (const [name, env] of [
      ['as it is', {}],
      ['env file names another one by now', { STUB_ENV_LINE_AFTER: 'STORAGE_S3_BUCKET=sample-b' }],
    ])
      test(`an attachment bucket without an object, ${name}: the backed up one is asked for once, and the upgrade goes on (#4759)`, () => {
        const r = go({ ...CHANGED, ...env });
        assert.equal(r.code, 0, r.err);
        assert.match(manifestOf(r.root), /"objects": \{\s+"count": 0,/);
        const asked = r.calls.flatMap((c, i) => (/ ls bk\//.test(c) ? [i] : []));
        assert.equal(asked.length, 2, r.log);
        assert.match(r.calls[asked[0]], / ls bk\/platform-attachments$/);
        assert.ok(asked[0] < idx(r.calls, / stop backend$/), r.log);
        assert.match(r.calls[asked[1]], / ls bk\/platform-attachments$/);
        assert.ok(asked[1] > idx(r.calls, / up -d --wait postgres minio$/), r.log);
        assert.ok(asked[1] < idx(r.calls, MIGRATE_RUN), r.log);
      });

    // The printed stop is run as printed, with a compose file that is gone.
    for (const [name, env] of [
      ['finished, but the backend is not ready', { STUB_READY_RC: '1' }],
      ['failed', { STUB_UP_RC: '1' }],
    ])
      for (const [containers, late, names] of [
        ['one container each', {}, 'platform-api-backend-1 platform-api-edge-1'],
        [
          'several containers',
          { STUB_LATE_EXTRA: 'backend:running edge:exited' },
          'platform-api-backend-2 platform-api-backend-1 platform-api-edge-2 platform-api-edge-1',
        ],
        ['no answer of docker', { STUB_LATE_PS_RC: '1' }, null],
      ])
        test(`the last start ${name}, then the compose file is gone, ${containers}: the printed stop does not need it (#4759)`, () => {
          const composeFile = join(tmp(), 'docker-compose.production.yml');
          copyFileSync(COMPOSE, composeFile);
          const r = go(
            { STUB_UP_RUNNING: 'backend edge', STUB_GONE_FILE: composeFile, ...env, ...late },
            { composeFile },
          );
          assert.equal(r.code, 1, r.err);
          assert.ok(!existsSync(composeFile));
          // Without an answer after a finished start the mounts are not confirmed either: another message, the same command.
          const stop = r.err.match(/(?:before starting a restore|Stop it): (.*)$/m)?.[1];
          assert.equal(stop, names ? `docker stop ${names}` : STOP_FIND);
          if (!names) return;
          const sh = (command) =>
            run('bash', ['-c', command], { PATH: `${r.bin}:${process.env.PATH}`, ...late });
          const running = (service) =>
            sh(
              `docker ps --filter label=com.docker.compose.project=platform-api --filter label=com.docker.compose.service=${service} --filter label=com.docker.compose.oneoff=False --format '{{.Names}}'`,
            ).out.trim();
          for (const service of ['backend', 'edge']) assert.notEqual(running(service), '');
          const ran = sh(stop);
          assert.equal(ran.code, 0, ran.err);
          for (const service of ['backend', 'edge']) assert.equal(running(service), '');
          for (const service of ['postgres', 'minio'])
            assert.equal(running(service), `platform-api-${service}-1`);
        });

    // The first start: a container that exists is started as it is, compose only creates a missing one.
    const NETWORK = { ...CHANGED, STUB_NETWORK_CHANGED: '1' };
    const beforeStop = (r) => r.calls.slice(0, idx(r.calls, / stop backend$/));
    const dataStarts = (calls) =>
      calls.filter((c) => / up |^start cid-|^re(created|started) /.test(c));
    for (const [name, env, starts] of [
      ['both running and healthy', {}, []],
      ['postgres stopped', { STUB_POSTGRES: 'exited' }, ['start cid-postgres']],
      [
        'both stopped',
        { STUB_POSTGRES: 'exited', STUB_MINIO: 'exited' },
        ['start cid-postgres', 'start cid-minio'],
      ],
    ])
      test(`first start, ${name}, network and settings changed: nothing that exists changes before the stop (#4759)`, () => {
        const r = go({ ...NETWORK, ...env });
        assert.equal(r.code, 0, r.err);
        assert.deepEqual(dataStarts(beforeStop(r)), starts, r.log);
      });
    test('first start, one container missing: refused by the data volume check before any start or stop (#4759, #4787)', () => {
      const r = go({ STUB_MINIO: 'missing', STUB_POSTGRES: 'exited', COMPOSE_REMOVE_ORPHANS: '1' });
      assert.equal(r.code, 1, r.err);
      assert.match(r.err, /nothing proves which volume holds the data/i);
      assert.match(r.err, /REFUSING: .*Nothing was stopped or recreated/);
      assert.match(r.err, /up -d --force-recreate --no-deps --wait minio <\/dev\/null$/m);
      assert.equal(idx(r.calls, / up -d|(^| )start | stop |^tag |pg_dump/), -1, r.log);
    });
    const applied = (r) =>
      dcCmd(r.envFile, 'up -d --no-deps --wait postgres minio').replace(values(), '');
    // as printedStarts gives it
    for (const [name, env, says, fix] of [
      [
        'does not start',
        { STUB_POSTGRES: 'exited', STUB_DATA_START_RC: '1' },
        /container platform-api-postgres-1 could not be started/,
        true,
      ],
      [
        'is not healthy in time',
        { STUB_MINIO: 'unhealthy', BK_DATA_WAIT_SECONDS: '1' },
        /container platform-api-minio-1 did not become healthy within 1 s .*running unhealthy/,
        true,
      ],
      [
        'is started and not healthy in time',
        { STUB_MINIO: 'exited', STUB_NEVER_HEALTHY: 'minio', BK_DATA_WAIT_SECONDS: '1' },
        /container platform-api-minio-1 did not become healthy within 1 s/,
        true,
      ],
      [
        'has no container and no image',
        { STUB_MINIO: 'missing', STUB_CREATE_RC: '1' },
        /no started container for minio; nothing proves which volume holds the data/,
        false,
      ],
      [
        'and the other have no container and no image',
        { STUB_POSTGRES: 'missing', STUB_MINIO: 'missing', STUB_CREATE_RC: '1' },
        /no started container for postgres and minio; nothing proves which volume holds the data/,
        false,
      ],
      [
        'has two containers',
        { STUB_EXTRA: 'postgres:exited' },
        /several postgres containers \(platform-api-postgres-2, platform-api-postgres-1\)/,
        false,
      ],
      ['cannot be read', { STUB_DATA_PS_RC: '1' }, /could not ask docker for the postgres/, false],
    ])
      test(`first start, a data service ${name}: refused, nothing stopped (#4759)`, () => {
        const r = go({ ...CHANGED, ...env });
        assert.equal(r.code, 1, r.err);
        assert.match(r.err, says);
        assert.match(r.err, /REFUSING: .*Nothing was stopped or recreated/);
        assert.equal(r.err.includes(applied(r)), fix, r.err);
        if (fix)
          assert.match(
            r.err,
            /compose files and overrides\) must name the volumes these containers use now/,
          );
        assert.equal(recreated(r), 0, r.log);
        assert.equal(idx(r.calls, / stop |^tag |pg_dump/), -1, r.log);
      });
  });
});
