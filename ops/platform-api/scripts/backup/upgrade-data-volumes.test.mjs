import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import {
  COMPOSE,
  ENV_SECRET,
  LIB,
  MIGRATE_RUN,
  OPS,
  UP_DATA,
  UP_LAST,
  UP_LAST_DATA,
  assertRefusedUntouched,
  dcCmd,
  escM,
  go,
  idx,
  printedStarts,
  probeOut,
  run,
  startsBackend,
  tmp,
} from './backup.test-support.mjs';

describe('upgrade.sh ordering (stub docker)', () => {
  describe('data volume identity check before stop (#4787)', () => {
    const UNNAMED_PG = 'a'.repeat(64);
    const UNNAMED_MINIO = 'b'.repeat(64);
    const IMG_ANON_1 = 'c'.repeat(64);
    const IMG_ANON_2 = 'd'.repeat(64);
    const volMount = (dest, name, rw = true) => ({
      Type: 'volume',
      Name: name,
      Source: `/var/lib/docker/volumes/${name}/_data`,
      Destination: dest,
      RW: rw,
    });
    const bindMount = (dest, src, rw = true) => ({
      Type: 'bind',
      Source: src,
      Destination: dest,
      RW: rw,
    });

    test('real probe script from lib.sh runs against a fake mountinfo and real dirs (empty, non-empty, spaces, missing)', () => {
      const work = tmp();
      const emptyDir = join(work, 'empty dir');
      const fullDir = join(work, 'full');
      const missingDir = join(work, 'absent');
      mkdirSync(emptyDir);
      mkdirSync(fullDir);
      writeFileSync(join(fullDir, '.hidden'), 'x');
      const fakeMountinfo = join(work, 'mountinfo');
      writeFileSync(
        fakeMountinfo,
        `21 1 8:1 / / rw,relatime - ext4 /dev/sda1 rw\n22 21 8:2 /e ${escM(emptyDir)} rw,relatime - ext4 /dev/sda2 rw\n`,
      );
      const r = run('bash', [
        '-Eeuo',
        'pipefail',
        '-c',
        '. "$1"; sh -c "$BK_VOLCHECK_SCRIPT" sh "$2" "$3" "$4" "$5"',
        'bash',
        LIB,
        fakeMountinfo,
        emptyDir,
        fullDir,
        missingDir,
      ]);
      assert.equal(r.code, 0, r.err);
      const lines = r.out.trimEnd().split('\n');
      assert.equal(lines.at(-1), 'END', r.out);
      const sEmpty = lines[0].split('\t');
      const sFull = lines[1].split('\t');
      const sMiss = lines[2].split('\t');
      assert.equal(sEmpty[0], 'S');
      assert.equal(sEmpty[1], emptyDir);
      assert.match(sEmpty[2], /^\d+:\d+$/);
      assert.equal(sEmpty[4], '1');
      assert.equal(sFull[1], fullDir);
      assert.match(sFull[2], /^\d+:\d+$/);
      assert.equal(sFull[4], '0');
      assert.equal(sMiss[1], missingDir);
      assert.equal(sMiss[2], 'none');
      assert.equal(sMiss[4], '0');
      assert.equal(lines[3], 'M');
      assert.ok(lines.includes(`22 21 8:2 /e ${escM(emptyDir)} rw,relatime - ext4 /dev/sda2 rw`));
    });

    test('candidate probe always uses --entrypoint sh, --no-deps, --rm, --name, closed stdin, orphans off and networks: !reset {} for both services', () => {
      const probeStdin = join(tmp(), 'probe-stdin.log');
      const r = go(
        { STUB_PROBE_STDIN_LOG: probeStdin, COMPOSE_REMOVE_ORPHANS: '1' },
        { input: 'y\ny\n' },
      );
      assert.equal(r.code, 0, r.err);
      const probeCalls = r.argv
        .map((argv, i) => ({ argv, raw: r.calls[i], orphans: r.orphans[i] }))
        .filter(
          ({ argv }) =>
            argv[0] === 'compose' &&
            argv.includes('run') &&
            !argv.includes('backend') &&
            !argv.includes('migrate'),
        );
      assert.equal(probeCalls.length, 2, r.log);
      for (const [i, svc] of ['postgres', 'minio'].entries()) {
        const { argv, orphans } = probeCalls[i];
        assert.equal(orphans, 'false');
        assert.ok(argv.includes('--rm'), argv.join(' '));
        assert.ok(argv.includes('-T'), argv.join(' '));
        assert.ok(argv.includes('--no-deps'), argv.join(' '));
        const epIdx = argv.indexOf('--entrypoint');
        assert.equal(argv[epIdx + 1], 'sh', argv.join(' '));
        const nameIdx = argv.indexOf('--name');
        assert.match(argv[nameIdx + 1] ?? '', /^platform-api-volcheck-\d+-\d+-\d+$/);
        const userIdx = argv.indexOf('--user');
        assert.equal(argv[userIdx + 1], '0:0', argv.join(' '));
        assert.ok(argv.includes(svc), argv.join(' '));
        const yml = r.probeFile(svc);
        assert.ok(yml, `no probe compose file for ${svc}`);
        assert.match(
          yml,
          new RegExp(
            `^services:\\n  ${svc}:\\n    networks: !reset \\{\\}\\n    healthcheck: \\{disable: true\\}\\n$`,
          ),
        );
        assert.doesNotMatch(yml, /pull_policy/);
      }
      // No compose run or docker run starts a data service image's own command without --entrypoint.
      for (const argv of r.argv) {
        if (
          argv[0] === 'compose' &&
          argv.includes('run') &&
          (argv.includes('postgres') || argv.includes('minio'))
        ) {
          assert.ok(argv.includes('--entrypoint'), argv.join(' '));
        }
        if (argv[0] === 'run' && argv.includes('--volumes-from')) {
          const epIdx = argv.indexOf('--entrypoint');
          assert.equal(argv[epIdx + 1], 'sh', argv.join(' '));
        }
      }
      assert.ok(existsSync(probeStdin), 'probe stdin log missing');
      assert.deepEqual(readFileSync(probeStdin, 'utf8').trim().split('\n'), [
        'PROBE:postgres:',
        'PROBE:minio:',
      ]);
    });

    for (const [at, extraEnv] of [
      ['inst', { STUB_POSTGRES: 'exited' }],
      ['cand', {}],
    ])
      for (const sig of ['TERM', 'INT'])
        test(`${sig} during ${at} container of the check: removal by name with rm -fv is tried again until docker has it`, () => {
          const r = go({ ...extraEnv, STUB_VOLCHECK_SIGNAL: at, STUB_VOLCHECK_SIGNAL_KIND: sig });
          assertRefusedUntouched(r);
          assert.equal(r.code, sig === 'INT' ? 130 : 143, r.err);
          const named = r.calls
            .filter((c) => c.includes('--name platform-api-volcheck-'))
            .map((c) => /--name (\S+)/.exec(c)?.[1]);
          assert.match(named.at(-1) ?? '', /^platform-api-volcheck-\d+-\d+-\d+$/);
          const removal = `rm -fv ${named.at(-1)}`;
          assert.deepEqual(
            r.calls.slice(-3).map((c) => c === removal),
            [false, true, true],
            r.log,
          );
          // The check runs with standard error closed off: what the exit prints must reach the caller all the same.
          assert.match(r.err, /UPGRADE STOPPED \(exit 1(30|43)\)/);
          const kept = go({
            ...extraEnv,
            STUB_VOLCHECK_SIGNAL: at,
            STUB_VOLCHECK_SIGNAL_KIND: sig,
            STUB_VOLCHECK_RM_RC: '1',
          });
          assert.match(
            kept.err,
            /remove it with: docker rm -fv platform-api-volcheck-\d+-\d+-\d+$/m,
          );
        });

    test('failed check container that cannot be removed logs its name and docker rm -fv without changing exit code', () => {
      const r = go({
        STUB_POSTGRES_CAND_RC: '125',
        STUB_VOLCHECK_RM_RC: '1',
        STUB_VOLCHECK_STILL_LISTED: '1',
      });
      assertRefusedUntouched(r);
      assert.equal(r.code, 1, r.err);
      const named = r.calls
        .filter((c) => c.includes('--name platform-api-volcheck-'))
        .map((c) => /--name (\S+)/.exec(c)?.[1]);
      const ctr = named.at(-1) ?? '';
      assert.match(ctr, /^platform-api-volcheck-\d+-\d+-\d+$/);
      assert.ok(r.err.includes(ctr), r.err);
      assert.ok(r.err.includes(`docker rm -fv ${ctr}`), r.err);
    });

    test('a check that ran to its end removes nothing by name', () => {
      const r = go();
      assert.equal(r.code, 0, r.err);
      assert.equal(idx(r.calls, /^rm /), -1, r.log);
    });

    test('standard input (C19): up in upgrade.sh records an empty answer for each up call even when y lines are piped', () => {
      const stdinLog = join(tmp(), 'upgrade-up-stdin.log');
      const r = go({ STUB_UP_STDIN_LOG: stdinLog }, { input: 'y\ny\ny\n' });
      assert.equal(r.code, 0, r.err);
      const upCalls = r.calls.filter((c) => /^compose .* up -d/.test(c));
      assert.equal(upCalls.length, 3, r.log);
      assert.ok(existsSync(stdinLog), 'STUB_UP_STDIN_LOG was not written');
      assert.deepEqual(
        readFileSync(stdinLog, 'utf8').trim().split('\n'),
        upCalls.map(() => 'UP:'),
      );
    });

    test('first install: upgrade.sh is the only caller of bk_check_data_volumes and documented first-install commands do not run upgrade.sh', () => {
      const scriptsDir = join(OPS, 'scripts');
      const callers = readdirSync(scriptsDir, { recursive: true })
        .filter((f) => f.endsWith('.sh') && !f.endsWith('lib.sh'))
        .filter((f) => readFileSync(join(scriptsDir, f), 'utf8').includes('bk_check_data_volumes'));
      assert.deepEqual(callers, ['release/upgrade.sh']);
      const composeHeader = readFileSync(COMPOSE, 'utf8').split('\n').slice(0, 20).join('\n');
      assert.match(composeHeader, /set-role-passwords/);
      assert.match(composeHeader, /cutover/);
      assert.doesNotMatch(composeHeader, /upgrade\.sh/);
      const runGuide = readFileSync(join(OPS, 'docs', 'release', 'run-guide.md'), 'utf8');
      const firstInstall = runGuide.match(/set-role-passwords[\s\S]{0,400}up -d/)?.[0] ?? '';
      assert.ok(firstInstall.length > 0, 'first-install block not found in run-guide.md');
      assert.doesNotMatch(firstInstall, /upgrade\.sh/);
    });

    for (const [svc, path] of [
      ['postgres', '/var/lib/postgresql/data'],
      ['minio', '/data'],
    ]) {
      const SVC = svc.toUpperCase();
      const instVol = `platform-api_${svc}`;
      const unnamed = svc === 'postgres' ? UNNAMED_PG : UNNAMED_MINIO;

      test(`${svc}: running (exec) and stopped (--volumes-from) containers pass with equal answers`, () => {
        const running = go();
        assert.equal(running.code, 0, running.err);
        assert.ok(
          running.calls.some((c) => c.startsWith(`exec -u 0 cid-${svc} sh -c `)),
          running.log,
        );

        const stopped = go({ [`STUB_${SVC}`]: 'exited' });
        assert.equal(stopped.code, 0, stopped.err);
        assert.ok(
          stopped.calls.some(
            (c) =>
              c.includes(`--volumes-from cid-${svc}`) &&
              c.includes('--pull never') &&
              c.includes('--network none') &&
              c.includes('--memory 64m') &&
              c.includes('--user 0:0') &&
              c.includes(`--entrypoint sh sha256:c${svc}`),
          ),
          stopped.log,
        );
      });

      test(`${svc}: empty image-only 64-hex volumes outside default dir are left out; with content they refuse`, () => {
        const extra =
          svc === 'minio'
            ? [volMount('/bitnami/minio/data', IMG_ANON_1), volMount('/certs', IMG_ANON_2)]
            : [volMount('/var/run/postgresql', IMG_ANON_1)];
        const cfgVols = Object.fromEntries(extra.map((m) => [m.Destination, {}]));
        const allDs = [path, ...extra.map((m) => m.Destination)];
        const emptyInst = probeOut(
          allDs.map((d, i) => ({ d, id: `10:${100 + i}`, empty: i === 0 ? 0 : 1 })),
          allDs.map((d, i) => ({ m: d, root: `/v/${i}` })),
        );
        const candDefaultOnly = probeOut([{ d: path, id: '10:100' }], [{ m: path, root: '/v/0' }]);
        const ok = go({
          [`STUB_${SVC}_MOUNTS_JSON`]: JSON.stringify([volMount(path, instVol), ...extra]),
          [`STUB_${SVC}_CONFIG_VOLUMES_JSON`]: JSON.stringify(cfgVols),
          [`STUB_${SVC}_INST_OUT`]: emptyInst,
          [`STUB_${SVC}_CAND_OUT`]: candDefaultOnly,
        });
        assert.equal(ok.code, 0, ok.err);

        const nonEmptyInst = probeOut(
          allDs.map((d, i) => ({ d, id: `10:${100 + i}`, empty: 0 })),
          allDs.map((d, i) => ({ m: d, root: `/v/${i}` })),
        );
        const refused = go({
          [`STUB_${SVC}_MOUNTS_JSON`]: JSON.stringify([volMount(path, instVol), ...extra]),
          [`STUB_${SVC}_CONFIG_VOLUMES_JSON`]: JSON.stringify(cfgVols),
          [`STUB_${SVC}_INST_OUT`]: nonEmptyInst,
          [`STUB_${SVC}_CAND_OUT`]: probeOut(
            allDs.map((d, i) => ({ d, id: i === 0 ? '10:100' : '10:999', empty: 1 })),
            [{ m: path, root: '/v/0' }],
          ),
        });
        assertRefusedUntouched(refused);
        assert.ok(refused.err.includes(extra[0].Destination), refused.err);
        assert.ok(refused.err.includes(IMG_ANON_1), refused.err);
      });

      test(`${svc}: same folder (space and backslash in its path), mounts below D that were there before (a tmpfs has another device in each container), differing mount outside D, and newline in non-data mount pass`, () => {
        const spaced = `${path} sp\\aced`;
        const inst = probeOut(
          [{ d: spaced, id: '10:500' }],
          [
            { m: spaced, root: '/srv/my data' },
            { m: `${spaced}/sub`, dev: '8:3', root: '/sub' },
            { m: `${spaced}/tmp`, dev: '0:77', root: '/', fs: 'tmpfs' },
            { m: '/etc/ro.conf', dev: '8:4', root: '/old-ro', opts: 'ro,relatime' },
          ],
        );
        const cand = probeOut(
          [{ d: spaced, id: '10:500' }],
          [
            { m: spaced, root: '/srv/my data' },
            { m: `${spaced}/sub`, dev: '8:3', root: '/sub' },
            { m: `${spaced}/tmp`, dev: '0:78', root: '/', fs: 'tmpfs' },
            { m: '/etc/ro.conf', dev: '8:5', root: '/new-ro', opts: 'ro,relatime' },
            { m: '/outside-new', dev: '8:6', root: '/outside' },
          ],
        );
        const r = go({
          [`STUB_${SVC}_MOUNTS_JSON`]: JSON.stringify([
            bindMount(spaced, `/srv/host-${svc}`),
            bindMount('/aux\nnotes', '/srv/aux\n', false),
          ]),
          [`STUB_${SVC}_INST_OUT`]: inst,
          [`STUB_${SVC}_CAND_OUT`]: cand,
        });
        assert.equal(r.code, 0, r.err);
      });

      test(`${svc}: a tmpfs over a folder that was mounted below D refuses`, () => {
        const below = (mount) =>
          probeOut([{ d: path }], [{ m: path }, { m: `${path}/sub`, ...mount }]);
        const r = go({
          [`STUB_${SVC}_INST_OUT`]: below({ dev: '8:3', root: '/' }),
          [`STUB_${SVC}_CAND_OUT`]: below({ dev: '0:78', root: '/', fs: 'tmpfs' }),
        });
        assertRefusedUntouched(r);
        assert.match(r.err, new RegExp(`other data at ${path}/sub`));
      });

      test(`${svc}: other identity refuses before any stop with service, D, installed mount and plain reason`, () => {
        const r = go({
          [`STUB_${SVC}_CAND_OUT`]: probeOut(
            [{ d: path, id: '10:999' }],
            [{ m: path, root: '/vol/other' }],
          ),
        });
        assertRefusedUntouched(r);
        assert.ok(r.err.includes(svc), r.err);
        assert.ok(r.err.includes(path), r.err);
        assert.ok(r.err.includes(instVol), r.err);
        assert.match(r.err, /other data at/i);
        assert.match(r.err, /Nothing was stopped or recreated/);
      });

      test(`${svc}: other root with the same stat identity is NOT ignored`, () => {
        const r = go({
          [`STUB_${SVC}_INST_OUT`]: probeOut(
            [{ d: path, id: '10:100' }],
            [{ m: path, root: '/vol/a' }],
          ),
          [`STUB_${SVC}_CAND_OUT`]: probeOut(
            [{ d: path, id: '10:100' }],
            [{ m: path, root: '/vol/b' }],
          ),
        });
        assertRefusedUntouched(r);
        assert.ok(r.err.includes(path), r.err);
        assert.match(r.err, /other data at/i);
      });

      test(`${svc}: new mount below D and mount below D gone both refuse`, () => {
        const added = go({
          [`STUB_${SVC}_CAND_OUT`]: probeOut(
            [{ d: path, id: '10:100' }],
            [
              { m: path, root: '/vol/0' },
              { m: `${path}/sub`, dev: '8:3', root: '/extra' },
            ],
          ),
        });
        assertRefusedUntouched(added);
        assert.ok(added.err.includes(`${path}/sub`), added.err);
        assert.match(added.err, /that was not there/i);

        const gone = go({
          [`STUB_${SVC}_INST_OUT`]: probeOut(
            [{ d: path, id: '10:100' }],
            [
              { m: path, root: '/vol/0' },
              { m: `${path}/sub`, dev: '8:3', root: '/sub' },
            ],
          ),
          [`STUB_${SVC}_CAND_OUT`]: probeOut(
            [{ d: path, id: '10:100' }],
            [{ m: path, root: '/vol/0' }],
          ),
        });
        assertRefusedUntouched(gone);
        assert.ok(gone.err.includes(`${path}/sub`), gone.err);
        assert.match(gone.err, /that is gone/i);
      });

      test(`${svc}: read-only at D refuses`, () => {
        const r = go({
          [`STUB_${SVC}_CAND_OUT`]: probeOut(
            [{ d: path, id: '10:100' }],
            [{ m: path, root: '/vol/0', opts: 'ro,relatime' }],
          ),
        });
        assertRefusedUntouched(r);
        assert.ok(r.err.includes(path), r.err);
        assert.match(r.err, /read-only/i);
      });

      test(`${svc}: nothing mounted at D refuses`, () => {
        const r = go({
          [`STUB_${SVC}_CAND_OUT`]: probeOut([{ d: path, id: 'none' }], []),
        });
        assertRefusedUntouched(r);
        assert.ok(r.err.includes(path), r.err);
        assert.match(r.err, /not mounted at all/i);
      });

      test(`${svc}: candidate output cut off, empty, or malformed refuses as could not check`, () => {
        for (const bad of [
          '',
          probeOut([{ d: path, id: '10:100' }], [{ m: path, root: '/vol/0' }], { end: false }),
          `S\t${path}\tnot-an-id\t1000\t0\nM\n21 1 8:1 / / rw - ext4 /dev/sda1 rw\n22 21 8:2 /vol/0 ${path} rw - ext4 /dev/sda2 rw\nEND\n`,
          'garbage\nEND\n',
        ]) {
          const r = go({ [`STUB_${SVC}_CAND_OUT`]: bad });
          assertRefusedUntouched(r);
          assert.match(r.err, /could not check/i);
          assert.match(r.err, /Nothing was stopped or recreated/);
        }
      });

      test(`${svc}: candidate probe failure hides docker stderr secret and prints config --quiet and docker load/pull hints`, () => {
        const r = go({
          [`STUB_${SVC}_CAND_RC`]: '1',
          [`STUB_${SVC}_CAND_ERR`]: `compose err: ${ENV_SECRET}`,
        });
        assertRefusedUntouched(r);
        assert.match(r.err, /could not check/i);
        assert.match(r.err, /config --quiet/);
        assert.match(r.err, /load it first: docker load or docker pull/);
      });

      test(`${svc}: installed read failure hides docker stderr secret and refuses as could not check`, () => {
        const r = go({
          [`STUB_${SVC}_INST_RC`]: '1',
          [`STUB_${SVC}_INST_ERR`]: `exec err: ${ENV_SECRET}`,
        });
        assertRefusedUntouched(r);
        assert.match(r.err, /could not check/i);
        assert.match(r.err, /Nothing was stopped or recreated/);
      });

      test(`${svc}: no data mount refuses`, () => {
        const r = go({
          [`STUB_${SVC}_MOUNTS_JSON`]: JSON.stringify([
            bindMount('/etc/ro.conf', '/etc/ro.conf', false),
          ]),
        });
        assertRefusedUntouched(r);
        assert.match(r.err, /no data mount/i);
      });

      test(`${svc}: line break in data mount destination refuses as could not check`, () => {
        const r = go({
          [`STUB_${SVC}_MOUNTS_JSON`]: JSON.stringify([bindMount(`${path}\nbad`, '/srv/host')]),
        });
        assertRefusedUntouched(r);
        assert.match(r.err, /could not check/i);
        assert.match(r.err, /line break/i);
      });

      test(`${svc}: unnamed volume refuses with its 64-hex name and the way out (default and non-default D)`, () => {
        const envVar = svc === 'postgres' ? 'RELEASE_POSTGRES_VOLUME' : 'RELEASE_MINIO_VOLUME';
        const defRef = go({
          [`STUB_${SVC}_MOUNTS_JSON`]: JSON.stringify([volMount(path, unnamed)]),
          [`STUB_${SVC}_CAND_OUT`]: probeOut(
            [{ d: path, id: '10:999', empty: 1 }],
            [{ m: path, root: '/new-anon' }],
          ),
        });
        assertRefusedUntouched(defRef);
        assert.ok(defRef.err.includes(`${envVar}=${unnamed}`), defRef.err);
        assert.match(defRef.err, /remove the unnamed entry/i);

        const customD = svc === 'postgres' ? '/srv/pg' : '/data2';
        const customRef = go({
          [`STUB_${SVC}_MOUNTS_JSON`]: JSON.stringify([volMount(customD, unnamed)]),
          [`STUB_${SVC}_CAND_OUT`]: probeOut(
            [{ d: customD, id: '10:999', empty: 1 }],
            [{ m: customD, root: '/new-anon' }],
          ),
        });
        assertRefusedUntouched(customRef);
        assert.ok(customRef.err.includes(unnamed), customRef.err);
        assert.ok(customRef.err.includes(`:${customD}`), customRef.err);
        assert.match(customRef.err, /external: true/);
        assert.ok(customRef.err.includes(`name: ${unnamed}`), customRef.err);
      });

      test(`${svc}: no container and never-started container refuse with Way out A placeholders and closed stdin`, () => {
        const expectedCmd = `RELEASE_POSTGRES_VOLUME=<volume used before> RELEASE_MINIO_VOLUME=<volume used before> STORAGE_S3_BUCKET=<bucket used before> docker compose -p platform-api --env-file <env file of the installed version> -f <compose file of the installed version> [-f <its override>] up -d --force-recreate --no-deps --wait ${svc} </dev/null`;
        const missing = go({ [`STUB_${SVC}`]: 'missing' });
        assertRefusedUntouched(missing);
        assert.match(missing.err, /nothing proves which volume holds the data/i);
        assert.doesNotMatch(missing.err, /settings of this run would attach/i);
        assert.ok(missing.err.includes(expectedCmd), missing.err);
        assert.match(missing.err, /unchanged since the installation/i);
        assert.match(missing.err, /docker compose down.*unnamed volume/i);
        printedStarts(missing.err);

        const never = go({ [`STUB_${SVC}_NEVER_STARTED`]: '1' });
        assertRefusedUntouched(never);
        assert.match(never.err, new RegExp(`platform-api-${svc}-1.*never started`, 'i'));
        assert.ok(never.err.includes(expectedCmd), never.err);
        printedStarts(never.err);
      });
    }
    test('the same volume, but its root in place of the installed subpath, after the start of step 3 (volumes_from): stops before the migration', () => {
      const volume = '/var/lib/docker/volumes/data/_data';
      const live = probeOut([{ d: '/data', id: '10:5' }], [{ m: '/data', root: `${volume}/live` }]);
      const r = go({
        STUB_MINIO_INST_OUT: live,
        STUB_MINIO_CAND_OUT: live,
        STUB_MINIO_AT_DATA: probeOut([{ d: '/data', id: '10:4' }], [{ m: '/data', root: volume }]),
      });
      assert.equal(r.code, 1, r.err);
      assert.match(r.err, /Recorded before the stop: .*mounted from \S+\/_data\/live$/m);
      assert.match(r.err, /Attached now: mounted from \S+\/_data$/m);
      assert.equal(idx(r.calls, MIGRATE_RUN), -1, r.log);
      assert.equal(r.calls.findIndex(startsBackend), -1, r.log);
    });
    test('a start of the data services that would start more is refused before anything stops; volumes_from alone is not (#4787)', () => {
      const dependsOn = (name) =>
        `    depends_on:\\n      ${name}:\\n        condition: service_started\\n`;
      const from = (name) => `    volumes_from:\\n      - ${name}\\n`;
      const probes = (r) => r.calls.filter((c) => /-volcheck-/.test(c));
      for (const [label, yaml, names] of [
        [
          'depends_on',
          `  backend:\\n    image: b\\n  migrate:\\n    image: b\\n  minio:\\n${dependsOn('migrate')}`,
          'backend, migrate',
        ],
        [
          'links',
          `  minio:\\n${dependsOn('side')}    links:\\n      - side\\n  side:\\n    image: x\\n`,
          'side',
        ],
        [
          'a dependency of the provider',
          `  minio:\\n${dependsOn('src')}${from('src')}  src:\\n${dependsOn('other')}  other:\\n    image: x\\n`,
          'other',
        ],
        [
          'a service called container, next to volumes_from of another container',
          `  container:\\n    image: x\\n  minio:\\n${dependsOn('container')}${from('container:side:ro')}`,
          'container',
        ],
      ]) {
        const r = go({ STUB_WITH_DATA_YAML: yaml });
        assertRefusedUntouched(r);
        assert.match(r.err, new RegExp(`would also start ${names} \\(`), label);
        assert.deepEqual(probes(r), [], label);
      }
      for (const [label, yaml] of [
        ['volumes_from', `  minio:\\n${dependsOn('src')}${from('src')}  src:\\n    image: x\\n`],
        ['volumes_from, read-only', `  minio:\\n${from('src:ro')}  src:\\n    image: x\\n`],
        [
          'volumes_from of the provider',
          `  minio:\\n${from('src')}  src:\\n${from('base')}  base:\\n    image: x\\n`,
        ],
        [
          'volumes_from and depends_on of the same service',
          `  minio:\\n${from('src')}${dependsOn('src')}  src:\\n    image: x\\n`,
        ],
        ['volumes_from of a container', `  minio:\\n${from('container:side')}`],
        ['one data service needs the other', `  minio:\\n${dependsOn('postgres')}`],
      ]) {
        const r = go({ STUB_WITH_DATA_YAML: yaml });
        assert.equal(r.code, 0, `${label}\n${r.err}`);
      }
      // No answer, or one without both services, is no proof.
      for (const env of [{ STUB_WITH_DATA_YAML: '' }, { STUB_HASH_RC: '1' }]) {
        const r = go(env);
        assertRefusedUntouched(r);
        assert.match(r.err, /could not read which services start with postgres and minio/);
        assert.ok(r.err.includes(`See why with: ${dcCmd(r.envFile, 'config --quiet')}`), r.err);
      }
    });
    test('success: the mounts are compared after each start, and UPGRADE OK comes after the last comparison', () => {
      const r = go();
      assert.equal(r.code, 0, r.err);
      const steps = r.calls
        .map((c) =>
          UP_DATA.test(c)
            ? 'data'
            : MIGRATE_RUN.test(c)
              ? 'migrate'
              : UP_LAST_DATA.test(c)
                ? 'last data'
                : UP_LAST.test(c)
                  ? 'last'
                  : /^exec -u 0 cid-(\w+)/.exec(c)?.[1],
        )
        .filter(Boolean);
      const read = ['postgres', 'minio'];
      assert.deepEqual(
        steps,
        [...read, 'data', ...read, 'migrate', 'last data', ...read, 'last', ...read],
        r.log,
      );
      assert.match(r.err, /UPGRADE OK/);
      assert.doesNotMatch(r.out + r.err + r.log, new RegExp(ENV_SECRET));
    });
    test(
      'a directory that cannot be listed is not called empty',
      { skip: process.getuid?.() === 0 },
      () => {
        const dir = join(tmp(), 'closed');
        mkdirSync(dir);
        chmodSync(dir, 0o000);
        const r = run('bash', [
          '-c',
          '. "$1"; sh -c "$BK_VOLCHECK_SCRIPT" sh /dev/null "$2"',
          'bash',
          LIB,
          dir,
        ]);
        chmodSync(dir, 0o700);
        assert.equal(r.out.split('\n')[0].split('\t')[4], '0', r.out);
      },
    );
    test('an installed answer that ends early is refused, also when an image volume was read as empty', () => {
      const cut = probeOut([{ d: '/data' }, { d: '/certs', empty: 1 }], [{ m: '/data' }], {
        end: false,
      });
      const r = go({
        STUB_MINIO_MOUNTS_JSON: JSON.stringify([
          volMount('/data', 'platform-api_minio'),
          volMount('/certs', 'c'.repeat(64)),
        ]),
        STUB_MINIO_CONFIG_VOLUMES_JSON: '{"/certs":{}}',
        STUB_MINIO_INST_OUT: cut,
      });
      assertRefusedUntouched(r);
      assert.match(r.err, /could not check minio/);
    });
    test('unnamed volume whole way: refuse, apply printed RELEASE_MINIO_VOLUME, pass, and step 3 up receives it', () => {
      const base = {
        STUB_MINIO_MOUNTS_JSON: JSON.stringify([volMount('/data', UNNAMED_MINIO)]),
        STUB_UNNAMED_VOL: UNNAMED_MINIO,
        STUB_UNNAMED_SVC: 'minio',
        STUB_DATA_CHANGED: '1',
      };
      const refused = go(base);
      assertRefusedUntouched(refused);
      const m = /RELEASE_MINIO_VOLUME=([0-9a-f]{64})/.exec(refused.err);
      assert.ok(m, refused.err);
      assert.equal(m[1], UNNAMED_MINIO);

      const passed = go({ ...base, RELEASE_MINIO_VOLUME: m[1] });
      assert.equal(passed.code, 0, passed.err);
      assert.equal(passed.volumes()[1], UNNAMED_MINIO);
    });

    test('difference in the second service (minio) only and at the second D only (both orders) refuses', () => {
      const ds = ['/data', '/extra'];
      for (const order of [ds, [...ds].reverse()]) {
        const r = go({
          STUB_MINIO_MOUNTS_JSON: JSON.stringify(
            order.map((d) => volMount(d, `vol_${d.slice(1)}`)),
          ),
          STUB_MINIO_INST_OUT: probeOut(
            order.map((d, i) => ({ d, id: `10:${100 + i}` })),
            order.map((d, i) => ({ m: d, root: `/v/${i}` })),
          ),
          STUB_MINIO_CAND_OUT: probeOut(
            order.map((d, i) => ({ d, id: d === '/extra' ? '10:999' : `10:${100 + i}` })),
            order.map((d, i) => ({ m: d, root: d === '/extra' ? '/v/bad' : `/v/${i}` })),
          ),
        });
        assertRefusedUntouched(r);
        assert.ok(r.err.includes('/extra'), r.err);
        assert.ok(r.err.includes('minio'), r.err);
      }
    });

    test('a new named volume is named without a command that deletes it, pre-existing and 64-hex ones are not named, list unreadable is reported', () => {
      // Empty and the very volume the check container had, another one, or one that holds something: nothing proves who made it or who uses it by now.
      for (const [label, root, empty] of [
        ['the volume of the check container', '/var/lib/docker/volumes/brand_new_vol/_data', 1],
        ['another volume', '/new', 1],
        ['not empty', '/var/lib/docker/volumes/brand_new_vol/_data', 0],
      ]) {
        const birth = Math.floor(Date.now() / 1000) + 60;
        const r = go({
          STUB_VOLUMES_BEFORE: 'platform-api_postgres platform-api_minio pre_existing_vol',
          STUB_VOLUMES_AFTER: `platform-api_postgres platform-api_minio pre_existing_vol brand_new_vol ${UNNAMED_MINIO}`,
          STUB_POSTGRES_CAND_OUT: probeOut(
            [{ d: '/var/lib/postgresql/data', id: '10:999', birth, empty }],
            [{ m: '/var/lib/postgresql/data', root }],
          ),
        });
        assertRefusedUntouched(r);
        assert.match(
          r.err,
          /Volume brand_new_vol appeared during this check.* Look at what it holds and who uses it/,
          label,
        );
        assert.doesNotMatch(r.err, /volume rm|rmdir|rm -/, label);
        assert.doesNotMatch(r.err, new RegExp(`pre_existing_vol|Volume ${UNNAMED_MINIO}`), label);
      }

      const unreadable = go({
        STUB_VOLUME_LS_AFTER_RC: '1',
        STUB_POSTGRES_CAND_OUT: probeOut(
          [{ d: '/var/lib/postgresql/data', id: '10:999' }],
          [{ m: '/var/lib/postgresql/data', root: '/new' }],
        ),
      });
      assertRefusedUntouched(unreadable);
      assert.match(unreadable.err, /could not tell/i);
    });

    test('created by this check: a new empty folder is named without a delete command; old, non-empty, or birth 0 says nothing', () => {
      const futureBirth = Math.floor(Date.now() / 1000) + 60;
      const newEmpty = go({
        STUB_POSTGRES_CAND_OUT: probeOut(
          [{ d: '/var/lib/postgresql/data', id: '10:999', birth: futureBirth, empty: 1 }],
          [{ m: '/var/lib/postgresql/data', root: '/new' }],
        ),
      });
      assertRefusedUntouched(newEmpty);
      assert.match(newEmpty.err, /is empty and new; this check may have created it/);
      assert.doesNotMatch(newEmpty.err, /rmdir|\brm /);

      const unnamed = `/var/lib/docker/volumes/${'e'.repeat(64)}/_data`;
      for (const [label, birth, empty, mount] of [
        ['old', 1000, 1],
        ['non-empty', futureBirth, 0],
        ['birth 0', 0, 1],
        ['a tmpfs is no folder', futureBirth, 1, { dev: '0:77', root: '/', fs: 'tmpfs' }],
        ['a new unnamed volume is no folder', futureBirth, 1, { root: unnamed }],
      ]) {
        const r = go({
          STUB_POSTGRES_CAND_OUT: probeOut(
            [{ d: '/var/lib/postgresql/data', id: '10:999', birth, empty }],
            [{ m: '/var/lib/postgresql/data', root: '/new', ...mount }],
          ),
        });
        assertRefusedUntouched(r);
        assert.doesNotMatch(r.err, /this check may have created it|rmdir/, label);
      }
    });

    test('both services without a started container: single refusal names both in Way out A', () => {
      const r = go({ STUB_POSTGRES: 'missing', STUB_MINIO_NEVER_STARTED: '1' });
      assertRefusedUntouched(r);
      assert.ok(
        r.err.includes(
          'RELEASE_POSTGRES_VOLUME=<volume used before> RELEASE_MINIO_VOLUME=<volume used before> STORAGE_S3_BUCKET=<bucket used before> docker compose -p platform-api --env-file <env file of the installed version> -f <compose file of the installed version> [-f <its override>] up -d --force-recreate --no-deps --wait postgres minio </dev/null',
        ),
        r.err,
      );
      printedStarts(r.err);
    });

    test('way out in step 1: missing bucket or empty postgres refuses before the first stop', () => {
      const noBucket = go({ STUB_BUCKET_ERR_BEFORE: 'Bucket does not exist.' });
      assert.equal(noBucket.code, 1, noBucket.err);
      assert.equal(idx(noBucket.calls, / stop backend$|^tag |pg_dump/), -1, noBucket.log);
      assert.match(noBucket.err, /minio may run on another volume than before/i);
      assert.match(noBucket.err, /Nothing was stopped or recreated/);

      const emptyPg = go({ STUB_DB_HASHES_RC: '1' });
      assert.equal(emptyPg.code, 1, emptyPg.err);
      assert.equal(idx(emptyPg.calls, / stop backend$|^tag |pg_dump/), -1, emptyPg.log);
      assert.match(emptyPg.err, /postgres may.*run on another volume/i);
    });

    test('several containers of minio while postgres is stopped refuses in step 0 without starting postgres (C2)', () => {
      const r = go({ STUB_POSTGRES: 'exited', STUB_EXTRA: 'minio:exited' });
      assertRefusedUntouched(r);
      assert.match(
        r.err,
        /several minio containers \(platform-api-minio-2, platform-api-minio-1\)/,
      );
      assert.match(r.err, /Nothing was stopped or recreated/);
    });

    test('the volume check runs before the menu check', () => {
      const ok = go();
      assert.equal(ok.code, 0, ok.err);
      const volIdx = idx(ok.calls, /--progress quiet run --rm --name platform-api-volcheck-/);
      const menuIdx = idx(ok.calls, / run .*--entrypoint sh backend -c /);
      assert.ok(volIdx !== -1 && menuIdx !== -1 && volIdx < menuIdx, ok.log);
    });
  });
});
