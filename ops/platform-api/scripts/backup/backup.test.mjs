import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import {
  BACKUP,
  COMPAT,
  COMPOSE,
  LIB,
  MIGRATES,
  ONEOFF,
  ONEOFFS,
  REPO_BEFORE,
  SHELL_NOTE,
  START_BACKEND,
  STOPPED,
  UPGRADE,
  VERIFY,
  assertNamedBeforeStop,
  assertUnnamedRefused,
  backupRun,
  bash,
  lib,
  makeBackup,
  manifestOf,
  repoSnapshot,
  run,
  tmp,
  writeStub,
} from './backup.test-support.mjs';

describe('backup.sh refusals', () => {
  test('missing BACKUP_ROOT', () => {
    const r = bash(BACKUP, [], {});
    assert.equal(r.code, 2);
    assert.match(r.err, /set BACKUP_ROOT/);
  });
  for (const [name, root] of [
    ['relative', 'relative/dir'],
    ['slash', '/'],
    ['dotdot', '/tmp/../etc'],
  ]) {
    test(`BACKUP_ROOT ${name}`, () => {
      const r = bash(BACKUP, [], { BACKUP_ROOT: root });
      assert.equal(r.code, 2);
      assert.match(r.err, /BACKUP_ROOT/);
    });
  }
  test('BACKUP_KEEP must be a positive integer', () => {
    const r = bash(BACKUP, [], { BACKUP_ROOT: tmp(), BACKUP_KEEP: '0' });
    assert.equal(r.code, 2);
    assert.match(r.err, /BACKUP_KEEP/);
  });
  test('BACKUP_ROOT must not be world-writable', () => {
    const d = tmp();
    chmodSync(d, 0o777);
    const r = bash(BACKUP, [], { BACKUP_ROOT: d });
    assert.equal(r.code, 2);
    assert.match(r.err, /world-writable/);
  });
  test('unknown argument and --help', () => {
    assert.equal(bash(BACKUP, ['--nope'], { BACKUP_ROOT: tmp() }).code, 2);
    assert.equal(bash(BACKUP, ['--help'], {}).code, 0);
  });
  test('upgrade.sh --help prints its whole header, not the code after it', () => {
    const r = bash(UPGRADE, ['--help'], {});
    assert.equal(r.code, 0, r.err);
    assert.match(r.err, /^Upgrade entry point/);
    assert.match(r.err, /finish the identity cutover first \(\S+\)\.\s*$/);
  });
});

describe('retention', () => {
  const stamps = [
    '20260101T000000Z',
    '20260102T000000Z',
    '20260103T000000Z',
    '20260104T000000Z',
    '20260105T000000Z',
  ];
  function populate() {
    const root = tmp();
    const outside = tmp();
    writeFileSync(join(outside, 'precious'), 'keep me');
    for (const s of stamps) mkdirSync(join(root, s));
    mkdirSync(join(root, 'notes'));
    writeFileSync(join(root, 'a-file'), 'x');
    symlinkSync(outside, join(root, '20250101T000000Z'));
    return { root, outside };
  }
  test('keeps the newest N timestamp directories and nothing else is touched', () => {
    const { root, outside } = populate();
    const r = lib(`bk_retention "${root}" 2 20260105T000000Z`);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(r.out.trim().split('\n'), stamps.slice(0, 3));
    for (const s of stamps.slice(3)) assert.ok(existsSync(join(root, s)));
    assert.ok(existsSync(join(root, 'notes')) && existsSync(join(root, 'a-file')));
    assert.ok(existsSync(join(outside, 'precious')), 'a symlinked entry must never be followed');
  });
  test('never deletes the backup just written, even when it is the oldest', () => {
    const { root } = populate();
    const r = lib(`bk_retention "${root}" 1 ${stamps[0]}`);
    assert.equal(r.code, 0, r.err);
    assert.ok(existsSync(join(root, stamps[0])));
  });
  test('refuses a root of / and a non-timestamp newest name', () => {
    assert.notEqual(lib('bk_retention / 1 20260101T000000Z').code, 0);
    assert.notEqual(lib(`bk_retention "${tmp()}" 1 ../x`).code, 0);
  });
});

describe('verify-backup.sh', () => {
  test('an intact backup passes', () => {
    const dir = makeBackup(tmp());
    const r = bash(VERIFY, [dir], {});
    assert.equal(r.code, 0, r.err);
  });
  test('usage errors', () => {
    assert.equal(bash(VERIFY, [], {}).code, 2);
    assert.equal(bash(VERIFY, [join(tmp(), 'missing')], {}).code, 1);
  });
  test('checksum mismatch of the dump fails', () => {
    const dir = makeBackup(tmp());
    writeFileSync(join(dir, 'platform.dump'), 'tampered');
    const r = bash(VERIFY, [dir], {});
    assert.equal(r.code, 1);
    assert.match(r.err, /checksum mismatch: platform\.dump/);
  });
  test('a changed object fails', () => {
    const dir = makeBackup(tmp());
    writeFileSync(join(dir, 'objects', 'two.bin'), 'object-twoX');
    assert.equal(bash(VERIFY, [dir], {}).code, 1);
  });
  test('a missing object fails', () => {
    const dir = makeBackup(tmp());
    rmSync(join(dir, 'objects', 'a', 'one.bin'));
    assert.equal(bash(VERIFY, [dir], {}).code, 1);
  });
  test('an extra object fails', () => {
    const dir = makeBackup(tmp());
    writeFileSync(join(dir, 'objects', 'extra.bin'), 'x');
    assert.equal(bash(VERIFY, [dir], {}).code, 1);
  });
  test('a missing manifest, a missing payload file and a stray file fail', () => {
    const a = makeBackup(tmp());
    rmSync(join(a, 'manifest.json'));
    assert.equal(bash(VERIFY, [a], {}).code, 1);
    const b = makeBackup(tmp());
    rmSync(join(b, 'globals.sql'));
    assert.equal(bash(VERIFY, [b], {}).code, 1);
    const c = makeBackup(tmp());
    writeFileSync(join(c, 'notes.txt'), 'x');
    assert.equal(bash(VERIFY, [c], {}).code, 1);
  });
});

describe('journal comparison', () => {
  const pending = (db, img) => {
    const d = tmp();
    writeFileSync(join(d, 'db'), db.map((h) => `${h}\n`).join(''));
    writeFileSync(join(d, 'img'), img.map((h) => `${h}\n`).join(''));
    return lib(`bk_journal_pending "${d}/db" "${d}/img"`);
  };
  test('prefix = pending count', () => {
    assert.equal(pending(['a', 'b'], ['a', 'b', 'c', 'd']).out.trim(), '2');
    assert.equal(pending(['a', 'b'], ['a', 'b']).out.trim(), '0');
    assert.equal(pending([], ['a']).out.trim(), '1');
  });
  test('a divergent hash or an older image is refused', () => {
    assert.equal(pending(['a', 'x'], ['a', 'b', 'c']).code, 1);
    assert.equal(pending(['a', 'b', 'c'], ['a', 'b']).code, 1);
  });
});
test('#4792: the Compose version is compared by major, minor and patch, in every form Compose prints', () => {
  const check = (version) => {
    const bin = tmp();
    writeStub(bin, join(bin, 'calls.log'));
    return run('bash', ['-c', `set -Eeuo pipefail; . "${LIB}"; bk_require_compose`], {
      PATH: `${bin}:${process.env.PATH}`,
      STUB_COMPOSE_VERSION: version,
    }).code;
  };
  const taken = [
    '2.24.4',
    'v2.24.4',
    '2.24.4-desktop.1',
    '2.24.4+ds1',
    '2.24.10',
    '2.25.0',
    '5.8.0',
  ];
  for (const v of taken) assert.equal(check(v), 0, v);
  for (const v of ['2.24.3-desktop.1', '2.9.10', '1.29.9', '2.24.x', '2.24.4.1', 'dev'])
    assert.equal(check(v), 1, v);
});

describe('backup.sh standalone (stub docker)', () => {
  const stubDir = () => ({ bin: tmp(), log: join(tmp(), 'calls.log') });
  function runBackup(extraEnv = {}, args = []) {
    const { bin, log } = stubDir();
    writeStub(bin, log);
    const envFile = join(tmp(), 'env');
    writeFileSync(
      envFile,
      'MINIO_IMAGE=site/minio:test\nPOSTGRES_PASSWORD=x\nNOTIFICATION_EMAIL_CHANNEL=mock\n',
    );
    const root = tmp();
    const r = run('bash', [BACKUP, '--env-file', envFile, '--compose-file', COMPOSE, ...args], {
      PATH: `${bin}:${process.env.PATH}`,
      BACKUP_ROOT: root,
      ...extraEnv,
    });
    const calls = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
    return { ...r, calls, root, log: calls.join('\n') };
  }
  test('F3: a failed backend state query is a failure: no dump, no mirror, backend untouched', () => {
    const r = runBackup({ STUB_PS_RC: '1' });
    assert.notEqual(r.code, 0);
    assert.match(r.err, /could not read the backend state/);
    assert.equal(
      r.calls.findIndex((c) => /pg_dump|stop backend|^run /.test(c)),
      -1,
      r.log,
    );
    assert.deepEqual(
      readdirSync(r.root).filter((n) => /^\d{8}T/.test(n)),
      [],
    );
  });
  test('#4792: a backup has no minimum Compose version', () => {
    const r = runBackup({ STUB_COMPOSE_VERSION: '2.24.0' });
    assert.equal(r.code, 0, r.err);
  });
  test('F4: a backend that cannot be started again makes the run fail and names the valid backup', () => {
    const r = runBackup({ STUB_START_RC: '1' });
    assert.notEqual(r.code, 0);
    assert.match(r.err, /could not start the backend again/);
    const name = readdirSync(r.root).find((n) => /^\d{8}T\d{6}Z$/.test(n));
    assert.ok(name, 'the backup directory stays');
    assert.ok(r.err.includes(join(r.root, name)), 'the message names the backup directory');
    assert.equal(bash(VERIFY, [join(r.root, name)], {}).code, 0);
  });
  test('a successful standalone run starts the backend again and exits 0', () => {
    const r = runBackup();
    assert.equal(r.code, 0, r.err);
    assert.ok(r.calls.some((c) => START_BACKEND.test(c)));
  });
  test('#4737: the backend comes back without the one-shot containers, which may hold an old password', () => {
    const r = runBackup({}, ['--project', 'acme']);
    assert.equal(r.code, 0, r.err);
    const starts = r.calls.filter((c) => /(^| )start( |$)/.test(c));
    assert.deepEqual(starts, ['start acme-backend-1'], r.log);
  });
  test('#4737: a failed start prints the command the script used, runnable as printed', () => {
    const r = runBackup({ STUB_START_RC: '1' }, ['--project', 'acme']);
    assert.equal(r.code, 1, r.err);
    assert.match(r.err, /it is STOPPED\. Start it: docker start acme-backend-1$/m);
    assert.match(r.err, /BACKUP IS VALID .*start it \(docker start acme-backend-1\), then check/);
    assert.doesNotMatch(r.err, /start backend/);
  });
  test('#4737: the container docker named before the stop is the one started and printed', () => {
    for (const rc of ['0', '1']) {
      const r = runBackup({ ...COMPAT, STUB_START_RC: rc });
      assert.equal(r.code, Number(rc), r.err);
      assertNamedBeforeStop(r.calls);
      const starts = r.calls.filter((c) => /(^| )start( |$)/.test(c));
      assert.deepEqual(starts, ['start review_stack_backend_1'], r.log);
      const printed = r.err.match(/docker start [\w-]+/g) ?? [];
      assert.deepEqual(
        printed,
        Array(rc === '1' ? 2 : 0).fill('docker start review_stack_backend_1'),
      );
    }
  });
  test('#4737: two running backend containers or a docker error are refused before any stop', () => {
    assertUnnamedRefused(runBackup);
  });
  for (const [state, env, starts] of [
    ['absent', { STUB_BACKEND_NAMES: '' }, []],
    ['stopped from the start', STOPPED, []],
    ['running', {}, ['start review_stack_backend_1']],
  ])
    test(`#4737: a running one-off container, service container ${state}: ${starts.length} start(s)`, () => {
      const r = runBackup({ ...ONEOFF, ...env });
      assert.equal(r.code, 0, r.err);
      assert.deepEqual(
        r.calls.filter((c) => /(^| )start( |$)/.test(c)),
        starts,
        r.log,
      );
    });
});

describe('mc image is never pulled (#1617, stub docker)', () => {
  test('backup refuses before stopping anything when the mc image is not loaded, and prints the load command', () => {
    const r = backupRun({ STUB_MISSING_IMAGE: 'site/minio:test' });
    assert.notEqual(r.code, 0);
    assert.match(r.err, /is not on this host and is never pulled/);
    assert.match(r.err, /docker pull site\/minio:test/);
    assert.equal(
      r.calls.findIndex((c) => /^compose /.test(c)),
      -1,
      `no compose call:\n${r.calls.join('\n')}`,
    );
  });

  for (const [name, body] of [
    ['absent', 'POSTGRES_PASSWORD=x\nNOTIFICATION_EMAIL_CHANNEL=mock\n'],
    [
      'still CHANGE_ME',
      'MINIO_IMAGE=CHANGE_ME\nPOSTGRES_PASSWORD=x\nNOTIFICATION_EMAIL_CHANNEL=mock\n',
    ],
  ]) {
    test(`backup refuses before stopping anything when MINIO_IMAGE is ${name}`, () => {
      const r = backupRun({}, body);
      assert.notEqual(r.code, 0);
      assert.match(r.err, /no MinIO image to run mc from: set MINIO_IMAGE/);
      assert.equal(
        r.calls.findIndex((c) => /^compose /.test(c)),
        -1,
        r.calls.join('\n'),
      );
    });
  }

  test('mc runs from MINIO_IMAGE of the stack env, and BACKUP_MC_IMAGE overrides it', () => {
    const fromEnv = backupRun().calls.filter((c) => /--entrypoint mc /.test(c));
    assert.ok(fromEnv.length > 0);
    for (const c of fromEnv) assert.match(c, / site\/minio:test --quiet /);
    const override = backupRun({ BACKUP_MC_IMAGE: 'other/minio:copy' }).calls.filter((c) =>
      /--entrypoint mc /.test(c),
    );
    assert.ok(override.length > 0);
    for (const c of override) assert.match(c, / other\/minio:copy --quiet /);
  });

  test('every mc run carries --pull never', () => {
    const r = backupRun();
    const mc = r.calls.filter((c) => /--entrypoint mc /.test(c));
    assert.ok(mc.length > 0, r.calls.join('\n'));
    for (const c of mc) assert.match(c, /--pull never/);
  });
});

describe('OPS-04 backup records the images that produced the data (stub docker)', () => {
  test('container image ids, not the :local tags, after :local was retagged', () => {
    const r = backupRun({ STUB_LOCAL_BACKEND_ID: 'sha256:retagged' });
    assert.equal(r.code, 0, r.err);
    const m = manifestOf(r.root);
    assert.match(m, /"backend": "sha256:cbackend"/);
    assert.match(m, /"migrate": "sha256:cmigrate"/);
    assert.match(m, /"web": "sha256:cedge"/);
    assert.match(m, /"verified": true/);
    assert.doesNotMatch(m, /retagged|imageid|unknown/);
  });
  test('an unidentifiable backend image: the backup runs, verified false, no "unknown"', () => {
    const r = backupRun({ STUB_NO_CID: 'backend' });
    assert.equal(r.code, 0, r.err);
    const m = manifestOf(r.root);
    assert.match(m, /"backend": ""/);
    assert.match(m, /"verified": false/);
    assert.doesNotMatch(m, /unknown/);
    assert.match(r.err, /images\.verified is false/);
  });
  test('no migrate container: the :local ref is trusted only when its journal equals the database', () => {
    const differs = backupRun({ STUB_NO_CID: 'migrate' }); // image knows 3 migrations, database 2
    assert.equal(differs.code, 0, differs.err);
    assert.match(manifestOf(differs.root), /"migrate": ""/);
    const equal = backupRun({ STUB_NO_CID: 'migrate', STUB_TWO_TAGS: '1' });
    assert.equal(equal.code, 0, equal.err);
    assert.match(manifestOf(equal.root), /"migrate": "sha256:imageid"/);
  });
  for (const [name, env, , asItIs] of MIGRATES)
    test(`migrate container, ${name}: its image is recorded only when the installed one exited with 0, else the journal decides (#4759)`, () => {
      for (const [journal, compared] of [
        [{}, ''],
        [{ STUB_TWO_TAGS: '1' }, 'sha256:imageid'],
      ]) {
        const r = backupRun({ ...env, ...journal });
        assert.equal(r.code, 0, r.err);
        const m = manifestOf(r.root);
        assert.ok(m.includes(`"migrate": "${asItIs ? 'sha256:cmigrate' : compared}"`), m);
        assert.equal(/no migrate image could be identified/.test(r.err), !asItIs && !compared);
      }
    });
  for (const [oneoff, left] of ONEOFFS)
    for (const [service, env, id] of [
      ['running', {}, 'sha256:cbackend'],
      ['stopped', STOPPED, 'sha256:cbackend'],
      ['absent', { STUB_BACKEND_NAMES: '' }, ''],
    ])
      test(`one-off backend ${oneoff}, service container ${service}: the manifest never names the one-off image (#4759)`, () => {
        const r = backupRun({ ...left, ...env });
        assert.equal(r.code, 0, r.err);
        const m = manifestOf(r.root);
        assert.ok(m.includes(`"backend": "${id}"`), m);
        assert.ok(m.includes(`"verified": ${id !== ''}`), m);
      });
  const verified = (m) => m.match(/"verified": (\w+)/)[1];
  for (const [name, env, starts, why] of [
    [
      'a running and a stopped backend',
      { STUB_EXTRA: 'backend:exited' },
      ['start platform-api-backend-1'],
      'several backend containers (platform-api-backend-2, platform-api-backend-1)',
    ],
    [
      'two stopped backends',
      { ...STOPPED, STUB_EXTRA: 'backend:exited' },
      [],
      'several backend containers (platform-api-backend-2, platform-api-backend-1)',
    ],
  ])
    test(`${name}: the backend image stays unidentified, and the reason is given (#4759)`, () => {
      const r = backupRun(env);
      assert.equal(r.code, 0, r.err);
      const m = manifestOf(r.root);
      assert.match(m, /"backend": ""/);
      assert.equal(verified(m), 'false');
      const line = r.err.split('\n').find((l) => l.includes('WARNING'));
      assert.ok(line.includes(why) && line.includes('images.verified is false'), r.err);
      assert.deepEqual(
        r.calls.filter((c) => c.startsWith('start ')),
        starts,
      );
    });
  for (const [name, env, why] of [
    [
      'two edges',
      { STUB_EXTRA: 'edge:exited' },
      'several edge containers (platform-api-edge-2, platform-api-edge-1)',
    ],
    ['docker fails on the edge', { STUB_EDGE_PS_RC: '1' }, 'could not ask docker for the edge'],
    ['the edge image cannot be read', { STUB_EDGE_INSPECT_RC: '1' }, 'platform-api-edge-1'],
  ])
    test(`${name}: the web image stays unidentified, and the reason is given (#4759)`, () => {
      const r = backupRun(env);
      assert.equal(r.code, 0, r.err);
      const m = manifestOf(r.root);
      assert.match(m, /"web": ""/);
      assert.match(m, /"backend": "sha256:cbackend"/);
      assert.equal(verified(m), 'false');
      const line = r.err.split('\n').find((l) => l.includes('WARNING'));
      assert.ok(line.includes(why) && line.includes('images.verified is false'), r.err);
    });
  test('no edge container: nothing is unidentified, so the images stay verified (#4759)', () => {
    const r = backupRun({ STUB_NO_CID: 'edge' });
    assert.equal(r.code, 0, r.err);
    assert.equal(verified(manifestOf(r.root)), 'true');
    assert.doesNotMatch(r.err, /WARNING/);
  });
  test('data services: a stopped one is started as it is, a missing one is created with orphans off and closed stdin, one not healthy is refused (#4759)', () => {
    const changed = { STUB_DATA_CHANGED: '1', STUB_NETWORK_CHANGED: '1' };
    const r = backupRun({ ...changed, STUB_POSTGRES: 'exited' });
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(
      r.calls.filter((c) => / up |^start cid-|^re(created|started) /.test(c)),
      ['start cid-postgres'],
    );
    assert.equal(r.out.trim().split('\n').length, 1, 'stdout holds only the directory');
    const stdinLog = join(tmp(), 'backup-up-stdin.log');
    const bin = tmp();
    const log = join(tmp(), 'calls.log');
    writeStub(bin, log);
    const envFile = join(tmp(), 'env');
    writeFileSync(
      envFile,
      'MINIO_IMAGE=site/minio:test\nPOSTGRES_PASSWORD=x\nNOTIFICATION_EMAIL_CHANNEL=mock\n',
    );
    const created = run(
      'bash',
      [BACKUP, '--env-file', envFile, '--compose-file', COMPOSE],
      {
        PATH: `${bin}:${process.env.PATH}`,
        BACKUP_ROOT: tmp(),
        STUB_MINIO: 'missing',
        STUB_POSTGRES: 'exited',
        COMPOSE_REMOVE_ORPHANS: '1',
        STUB_UP_STDIN_LOG: stdinLog,
      },
      { input: 'y\ny\n' },
    );
    assert.equal(created.code, 0, created.err);
    const createdCalls = readFileSync(log, 'utf8').trim().split('\n');
    const createdOrphans = readFileSync(`${log}.orphans`, 'utf8').trim().split('\n');
    const upIdx = createdCalls.findIndex((c) =>
      / up -d --no-deps --no-recreate --wait minio$/.test(c),
    );
    assert.ok(upIdx >= 0, createdCalls.join('\n'));
    assert.equal(createdOrphans[upIdx], 'false');
    assert.ok(existsSync(stdinLog), 'stdin log was not written');
    assert.deepEqual(readFileSync(stdinLog, 'utf8').trim().split('\n'), ['UP:']);
    const failed = backupRun({ ...changed, STUB_MINIO: 'unhealthy', BK_DATA_WAIT_SECONDS: '1' });
    assert.equal(failed.code, 1, failed.err);
    assert.match(failed.err, /did not become healthy within 1 s/);
    assert.equal(failed.err.split(SHELL_NOTE).length, 2, failed.err);
    assert.ok(!failed.calls.some((c) => / stop |pg_dump/.test(c)), failed.calls.join('\n'));
  });
  test('the image ids are read before the backend is stopped', () => {
    const r = backupRun();
    const stop = r.calls.findIndex((c) => / stop backend$/.test(c));
    const inspectBackend = r.calls.findIndex((c) =>
      /^inspect --format \{\{\.Image\}\} cid-backend$/.test(c),
    );
    assert.ok(inspectBackend >= 0 && inspectBackend < stop, r.calls.join('\n'));
  });
});

test('the suite left the repository directory unchanged', () => {
  assert.deepEqual(repoSnapshot(), REPO_BEFORE);
});
