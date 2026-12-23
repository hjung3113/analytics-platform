// Tests for the backup scripts (#1266 b6): argument and safety refusals, retention, manifest verification and the
// upgrade ordering (a stub `docker` records every call; no Docker, no database). The live path (real dump, restore,
// MinIO mirror) is the conductor's rehearsal on a disposable compose project.
// Run: node --test scripts/backup/backup.test.mjs

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const OPS = join(HERE, '..', '..');
const BACKUP = join(HERE, 'backup.sh');
const RESTORE = join(HERE, 'restore.sh');
const VERIFY = join(HERE, 'verify-backup.sh');
const LIB = join(HERE, 'lib.sh');
const UPGRADE = join(OPS, 'scripts', 'release', 'upgrade.sh');
const COMPOSE = join(OPS, 'docker-compose.production.yml');

// What is in the repository's ops directory before the suite runs (names, sizes, mtimes; node_modules left out).
function repoSnapshot() {
  return readdirSync(OPS, { recursive: true })
    .filter((f) => !f.split('/').includes('node_modules'))
    .sort()
    .map((f) => {
      const st = statSync(join(OPS, f));
      return `${f}:${st.isDirectory() ? 'dir' : `${st.size}:${st.mtimeMs}`}`;
    });
}
const REPO_BEFORE = repoSnapshot();

const SECRET = 'secretpass0123456789';
const ROLE_SECRET = 'SCRAM-SHA-256:4096:roleSecretSalt:roleSecretHash';
const SESSION_SECRET = 'sess-token-0123456789abcdef';
const roots = [];
function tmp() {
  const d = mkdtempSync(join(tmpdir(), 'backup-test-'));
  chmodSync(d, 0o700);
  roots.push(d);
  return d;
}
after(() => {
  for (const d of roots) rmSync(d, { recursive: true, force: true });
});

// Default maintenance directory of every script run (never the repository's ops/.maintenance); tests that look at the
// lock pass their own.
const MAINT = tmp();
const sha = (s) => createHash('sha256').update(s).digest('hex');

function run(cmd, args, env = {}, extra = {}) {
  const r = spawnSync(cmd, args, {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      BACKUP_MAINTENANCE_DIR: MAINT,
      ...env,
    },
    ...extra,
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
const bash = (script, args, env) => run('bash', [script, ...args], env);

// A hand-built backup directory in the exact manifest layout backup.sh writes.
const IMAGE_BLOCKS = {
  new: `  "images": {
    "backend": "sha256:b",
    "migrate": "sha256:m",
    "web": "sha256:w",
    "verified": true
  },`,
  // Backups written before the web image and the verified flag existed.
  legacy: `  "images": {
    "backend": "sha256:b",
    "migrate": "sha256:m"
  },`,
  unverified: `  "images": {
    "backend": "",
    "migrate": "sha256:m",
    "web": "sha256:w",
    "verified": false
  },`,
  unknown: `  "images": {
    "backend": "unknown",
    "migrate": "unknown"
  },`,
};
function makeBackup(
  root,
  stamp = '20260101T000000Z',
  { project = 'platform-api', images = 'new' } = {},
) {
  const dir = join(root, stamp);
  mkdirSync(join(dir, 'objects', 'a'), { recursive: true, mode: 0o700 });
  const objects = { './a/one.bin': 'object-one', './two.bin': 'object-two!' };
  writeFileSync(join(dir, 'objects', 'a', 'one.bin'), objects['./a/one.bin']);
  writeFileSync(join(dir, 'objects', 'two.bin'), objects['./two.bin']);
  const inventory = Object.keys(objects)
    .sort()
    .map((k) => `${sha(objects[k])}  ${k}\n`)
    .join('');
  const bytes = Object.values(objects).reduce((n, v) => n + v.length, 0);
  writeFileSync(join(dir, 'objects.sha256'), inventory);
  writeFileSync(join(dir, 'platform.dump'), 'PGDMP-fake');
  writeFileSync(join(dir, 'globals.sql'), 'CREATE ROLE platform_app;\n');
  const manifest = `{
  "format": 1,
  "createdAt": "2026-01-01T00:00:00Z",
  "identity": "platform",
  "database": "platform",
  "project": "${project}",
  "bucket": "platform-attachments",
  "backendDowntimeSeconds": 3,
${IMAGE_BLOCKS[images]}
  "journal": {
    "count": 2,
    "lastHash": "h2",
    "digest": "d"
  },
  "rowCounts": {
    "core.workspaces": 1,
    "drizzle.__drizzle_migrations": 2
  },
  "objects": {
    "count": 2,
    "bytes": ${bytes}
  },
  "files": {
    "globals.sql": "${sha('CREATE ROLE platform_app;\n')}",
    "objects.sha256": "${sha(inventory)}",
    "platform.dump": "${sha('PGDMP-fake')}"
  }
}
`;
  writeFileSync(join(dir, 'manifest.json'), manifest);
  return dir;
}

function lib(snippet, env = {}) {
  return run('bash', ['-c', `set -Eeuo pipefail; BK_TAG=t; . "${LIB}"; ${snippet}`], env);
}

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
        base(s, { RELEASE_POSTGRES_VOLUME: 'foo_postgres' }),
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

// Stub `docker` for the backup/upgrade flows: records every call and answers the queries the scripts make.
function writeStub(bin, logFile) {
  writeFileSync(
    join(bin, 'docker'),
    `#!/usr/bin/env bash
printf '%s\\n' "$*" >>"${logFile}"
printf '%s\\0' "$#" "$@" >>"${logFile}.argv"
printf '%s\\n' "\${COMPOSE_REMOVE_ORPHANS-unset}" >>"${logFile}.orphans"
case "$*" in
"compose version --short") echo 2.29.1; exit 0 ;;
"image inspect --format {{.Id}}"*)
  if [ -n "\${STUB_TAG_MOVES:-}" ] && [ -e "${logFile}.check" ]; then echo sha256:moved; exit 0; fi
  [ -n "\${STUB_DISTINCT_IDS:-}" ] || { echo sha256:imageid; exit 0; }; echo "sha256:id\$(printf %s "\${5%%:*}" | tr -d -)"; exit 0 ;;
"image inspect --format {{.Created}}"*platform-release-web*) echo "\${STUB_WEB_CREATED:-2026-01-02T00:00:00Z}"; exit 0 ;;
"image inspect --format {{.Created}}"*platform-release-backend*) echo 2026-01-01T00:00:00Z; exit 0 ;;
"image inspect --format"*platform-release-backend:local) echo "\${STUB_LOCAL_BACKEND_ID:-sha256:imageid}"; exit 0 ;;
"image inspect --format"*) echo sha256:imageid; exit 0 ;;
"image inspect"*) case "$*" in *"\${STUB_MISSING_IMAGE:-@@none@@}"*) exit 1 ;; esac; exit 0 ;;
*" --entrypoint sh backend -c "*)
  prev=''; for arg in "$@"; do [ "\$prev" != -f ] || last="\$arg"; prev="\$arg"; done
  cat "\$last" >"${logFile}.check"
  [ -z "\${STUB_MENU_CHECK_ERR:-}" ] || printf '%s\\n' "\$STUB_MENU_CHECK_ERR" >&2
  exit "\${STUB_MENU_CHECK_RC:-0}" ;;
*" config --quiet") [ -z "\${STUB_CONFIG_ERR:-}" ] || echo "\$STUB_CONFIG_ERR" >&2; exit "\${STUB_CONFIG_RC:-0}" ;;
*" config --images backend")
  # Like Compose: also the images of dependencies, and the last compose file that names the backend image decides it.
  img="\${STUB_BACKEND_IMAGE:-platform-release-backend:local}"; n=0; prev=''
  for arg in "$@"; do
    if [ "\$prev" = -f ]; then
      n=$((n + 1))
      named="\$(sed -n '/^  backend:/,/^  [a-z]/s/^    image: //p' "\$arg")"
      [ "\$n" -eq 1 ] || img="\${named:-\$img}"
    fi
    prev="\$arg"
  done
  printf '%s\\n' "\$img" pgvector/pgvector:pg16 \${STUB_DEPENDENCY_IMAGE:-}; exit "\${STUB_IMAGES_RC:-0}" ;;
*" config"*) echo '{"services":{"backend":{"environment":{"MENU_DECLARATIONS_FILE":"/m/a.json","DATABASE_PASSWORD":"${SECRET}"}}}}'; exit 0 ;;
"tag "*) exit 0 ;;
*" up -d --no-build") exit "\${STUB_UP_RC:-0}" ;;
*"exec -T backend node -e "*"/health/ready"*) exit "\${STUB_READY_RC:-0}" ;;
"inspect --format {{.State.ExitCode}}"*) echo 0; exit 0 ;;
"inspect --format {{.Image}} cid-"*) echo "sha256:c\${4#cid-}"; exit 0 ;;
"inspect --format"*) echo sha256:oldimage; exit 0 ;;
*"ps --status running --services"*) [ -n "\${STUB_PS_RC:-}" ] && exit "\$STUB_PS_RC"; echo backend; exit 0 ;;
*" start backend"*) if [ -n "\${STUB_LOCK_OWNER:-}" ]; then if [ -f "\$STUB_LOCK_OWNER" ]; then echo held; else echo free; fi >>"\${STUB_LOCK_LOG:?}"; fi; exit "\${STUB_START_RC:-0}" ;;
*"ps -a -q"*) case " \${STUB_NO_CID:-} " in *" \${@: -1} "*) exit 0 ;; esac; echo "cid-\${@: -1}"; exit 0 ;;
*" stop backend"*) if [ -n "\${STUB_BLOCK_DIR:-}" ]; then : >"\$STUB_BLOCK_DIR/reached"; while [ ! -e "\$STUB_BLOCK_DIR/release" ]; do sleep 0.05; done; fi; exit 0 ;;
*"exec -T minio printenv MINIO_ROOT_USER"*) echo minioadmin; exit 0 ;;
*"exec -T minio printenv MINIO_ROOT_PASSWORD"*) echo ${SECRET}; exit 0 ;;
*"datname='platform'"*) echo '1 0 2 0'; exit 0 ;;
*to_regclass*) printf 'core.workspaces\\ndrizzle.__drizzle_migrations\\n'; exit 0 ;;
*"union all"*) printf 'core.workspaces|1\\ndrizzle.__drizzle_migrations|2\\n'; exit 0 ;;
*"__drizzle_migrations order by id"*) printf 'h1\\nh2\\n'; exit 0 ;;
*"exec -T postgres pg_dumpall"*)
  case "$*" in *--globals-only*--no-role-passwords*) echo GLOBALS ;; *) echo "ALTER ROLE platform_app PASSWORD '${ROLE_SECRET}'" ;; esac
  exit 0 ;;
*"exec -T postgres pg_dump "*)
  if [ -n "\${STUB_DUMP_RC:-}" ]; then exit "$STUB_DUMP_RC"; fi
  if [ -n "\${STUB_BLOCK_DUMP_DIR:-}" ]; then : >"\$STUB_BLOCK_DUMP_DIR/reached"; while [ ! -e "\$STUB_BLOCK_DUMP_DIR/release" ]; do sleep 0.05; done; fi
  case "$*" in *--exclude-table-data=core.sessions*) echo DUMP ;; *) echo "COPY core.sessions FROM stdin; ${SESSION_SECRET}" ;; esac
  exit 0 ;;
*"--entrypoint cat"*) if [ -n "\${STUB_TWO_TAGS:-}" ]; then echo '{"entries":[{"tag":"0000_a"},{"tag":"0001_b"}]}'; else echo '{"entries":[{"tag":"0000_a"},{"tag":"0001_b"},{"tag":"0002_c"}]}'; fi; exit 0 ;;
*"--entrypoint sh"*)
  # A name whose tag moved after the ids were read has the journal of another image.
  if [ -n "\${STUB_TAG_MOVES:-}" ]; then case "\$5" in sha256:*|*:pre-*) ;; *) printf 'x1  0000_a.sql\\nx2  0001_b.sql\\nx3  0002_c.sql\\n'; exit 0 ;; esac; fi
  printf 'h1  0000_a.sql\\nh2  0001_b.sql\\nh3  0002_c.sql\\n'; exit 0 ;;
*"ps -q --filter label=com.docker.compose.project="*"service=migrate"*) [ -e "\${STUB_MIGRATE_RUNNING:-@@none@@}" ] && echo cid-migrate-run; exit 0 ;;
"stop cid-migrate-run"*) [ -n "\${STUB_MIGRATE_STUCK:-}" ] || rm -f "\${STUB_MIGRATE_RUNNING:-@@none@@}"; exit 0 ;;
*"run --rm --no-deps migrate"*)
  if [ -n "\${STUB_BLOCK_MIGRATE_DIR:-}" ]; then : >"\${STUB_MIGRATE_RUNNING:?}"; : >"\$STUB_BLOCK_MIGRATE_DIR/reached"; while [ ! -e "\$STUB_BLOCK_MIGRATE_DIR/release" ]; do sleep 0.05; done; fi
  exit "\${STUB_MIGRATE_RC:-0}" ;;
esac
exit 0
`,
  );
  chmodSync(join(bin, 'docker'), 0o755);
}

// The recorded calls as argument lists: `$*` in the plain log loses where one argument ends.
function readArgv(logFile) {
  const words = readFileSync(`${logFile}.argv`, 'utf8').split('\0');
  const calls = [];
  for (let i = 0; i < words.length - 1; i += Number(words[i]) + 1)
    calls.push(words.slice(i + 1, i + 1 + Number(words[i])));
  return calls;
}

describe('upgrade.sh ordering (stub docker)', () => {
  function go(
    extraEnv = {},
    { envName = 'env', composeFile = COMPOSE, secretEnv = '', trace = false } = {},
  ) {
    const bin = tmp();
    const log = join(tmp(), 'calls.log');
    writeStub(bin, log);
    const envFile = join(tmp(), envName);
    writeFileSync(
      envFile,
      `MINIO_IMAGE=site/minio:test\nPOSTGRES_PASSWORD=x\nNOTIFICATION_EMAIL_CHANNEL=mock\n${secretEnv}`,
    );
    // The readiness loop waits 2 s between 60 tries: a stub `sleep` keeps a failing check fast.
    if (extraEnv.STUB_READY_RC) {
      writeFileSync(join(bin, 'sleep'), '#!/usr/bin/env bash\nexit 0\n');
      chmodSync(join(bin, 'sleep'), 0o755);
    }
    const root = tmp();
    const r = run(
      'bash',
      [
        ...(trace ? ['-x'] : []),
        ...[UPGRADE, 'local', '--env-file', envFile, '--compose-file', composeFile],
      ],
      {
        PATH: `${bin}:${process.env.PATH}`,
        BACKUP_ROOT: root,
        ...extraEnv,
      },
    );
    const calls = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
    const checkImage = existsSync(`${log}.check`) ? readFileSync(`${log}.check`, 'utf8') : null;
    return {
      ...r,
      calls,
      argv: existsSync(log) ? readArgv(log) : [],
      orphans: existsSync(log) ? readFileSync(`${log}.orphans`, 'utf8').trim().split('\n') : [],
      checkImage,
      root,
      envFile,
      log: calls.join('\n'),
    };
  }
  // The compose command the operator is told to run, with the values of this run (CI--16).
  const dcCmd = (envFile, rest) =>
    `docker compose -p platform-api --env-file ${envFile} -f ${COMPOSE} ${rest}`;
  const idx = (calls, re) => calls.findIndex((c) => re.test(c));
  // Any way to start the backend: `start backend`, or `up -d` that names backend (with or without --no-deps) or names nothing.
  const startsBackend = (c) =>
    /(^| )start backend$/.test(c) ||
    (/ up -d/.test(c) && (/(^| )backend( |$)/.test(c) || !/--no-deps/.test(c)));

  test('success: stop -> dump -> migrate -> only then any start; backup verified and secret-free', () => {
    const r = go();
    assert.equal(r.code, 0, r.err);
    const stop = idx(r.calls, /stop backend$/);
    const dump = idx(r.calls, /pg_dump /);
    const migrate = idx(r.calls, /run --rm --no-deps migrate/);
    const firstStart = r.calls.findIndex(startsBackend);
    assert.ok(stop >= 0 && stop < dump && dump < migrate, r.log);
    assert.ok(firstStart > migrate, `no backend start before the migrate succeeded:\n${r.log}`);
    assert.doesNotMatch(r.log, new RegExp(SECRET));
    assert.doesNotMatch(r.out + r.err, new RegExp(SECRET));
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
    for (const re of [
      / stop /,
      /pg_dump/,
      /^tag /,
      /run --rm --no-deps migrate/,
      / up -d/,
      / start backend/,
    ])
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
      / up -d --no-deps --wait postgres minio$/,
      / stop backend$/,
      /pg_dump /,
      /run --rm --no-deps migrate$/,
      / up -d --no-build$/,
    ].map((step) => idx(r.calls, step));
    assert.ok(!steps.includes(-1), `${steps}\n${r.log}`);
    assert.deepEqual(
      steps,
      [...steps].sort((a, b) => a - b),
      r.log,
    );
    // Before the stop only the data services are brought up.
    const before = r.calls.slice(0, steps[4]);
    assert.equal(before.filter((c) => / up /.test(c)).length, 1, r.log);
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
    // The comparison file is given to that one call only.
    const files = (c) => c.filter((_, i) => c[i - 1] === '-f').length;
    const others = passes.argv.filter((c) => c.includes('--env-file') && !c.includes('--images'));
    for (const c of others) {
      const pinned = c.includes('--quiet') || c.includes('--entrypoint');
      assert.equal(files(c), pinned ? 2 : 1, c.join(' '));
    }
  });

  test('only the one-off run turns the removal of orphans off, also when the host turns it on', () => {
    const r = go({ COMPOSE_REMOVE_ORPHANS: '1' });
    assert.equal(r.code, 0, r.err);
    assert.equal(r.orphans.length, r.argv.length);
    r.argv.forEach((c, i) => {
      const expected = isMenuCheck(c.join(' ')) ? 'false' : '1';
      assert.equal(r.orphans[i], expected, c.join(' '));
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
    assert.ok(
      r.err.includes(`before starting a restore: ${dcCmd(r.envFile, 'stop backend edge')}`),
      r.err,
    );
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
        calls.findIndex((c) => /run --rm --no-deps migrate/.test(c)),
        -1,
      );
      assert.equal(calls.findIndex(startsBackend), -1);
      assert.match(r.err, /backup failed; nothing was migrated/);
      assert.ok(r.err.includes(dcCmd(envFile, 'start backend')), r.err);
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

describe('backup.sh standalone (stub docker)', () => {
  const stubDir = () => ({ bin: tmp(), log: join(tmp(), 'calls.log') });
  function runBackup(extraEnv = {}) {
    const { bin, log } = stubDir();
    writeStub(bin, log);
    const envFile = join(tmp(), 'env');
    writeFileSync(
      envFile,
      'MINIO_IMAGE=site/minio:test\nPOSTGRES_PASSWORD=x\nNOTIFICATION_EMAIL_CHANNEL=mock\n',
    );
    const root = tmp();
    const r = run('bash', [BACKUP, '--env-file', envFile, '--compose-file', COMPOSE], {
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
    assert.ok(r.calls.some((c) => /start backend$/.test(c)));
  });
});

function writeRestoreStubFile(bin, logFile) {
  writeFileSync(
    join(bin, 'docker'),
    `#!/usr/bin/env bash
printf '%s\\n' "$*" >>"${logFile}"
for a in "$@"; do case "$a" in *docker-compose.restore-*.yml) [ -f "$a" ] && cp "$a" "\${STUB_CAPTURE_DIR:?}/pins.yml" ;; *no-init.override.yml) [ -f "$a" ] && cp "$a" "\${STUB_CAPTURE_DIR:?}/verify.yml" ;; esac; done
case "$*" in *" -p "*" stop") if [ -n "\${STUB_LOCK_OWNER:-}" ]; then if [ -f "\$STUB_LOCK_OWNER" ]; then echo "stop held"; else echo "stop free"; fi >>"\${STUB_LOCK_LOG:?}"; fi ;; esac
case "$*" in
  "volume inspect "*) exit 1 ;;
  "compose version --short") echo 2.29.1; exit 0 ;;
  "image inspect --format"*platform-release-backend*) echo "\${STUB_BACKEND_ID:-sha256:b}"; exit 0 ;;
  "image inspect --format"*platform-release-migrate*) echo "\${STUB_MIGRATE_ID:-sha256:m}"; exit 0 ;;
  "image inspect --format"*platform-release-web*) [ "\${STUB_WEB_ID:-sha256:w}" = missing ] && exit 1; echo "\${STUB_WEB_ID:-sha256:w}"; exit 0 ;;
  "image inspect --format"*registry.local/be*) echo sha256:b; exit 0 ;;
  "image inspect --format"*registry.local/mig*) echo sha256:m; exit 0 ;;
  "image inspect --format"*registry.local/web*) echo sha256:w; exit 0 ;;
  *"psql"*"-f -"*) cat >/dev/null; exit 0 ;;
  *"pg_restore --exit-on-error"*) exit "\${STUB_PGRESTORE_RC:-0}" ;;
  *"run --rm --no-deps minio-bootstrap"*) exit "\${STUB_STORAGE_BOOTSTRAP_RC:-0}" ;;
  *"exec -T backend node"*) exit 0 ;;
  *"pg_roles where rolname !~"*) echo 0; exit 0 ;;
  *"datname not in"*) echo 0; exit 0 ;;
  *"select count(*) from core.workspaces"*) echo 1; exit 0 ;;
  *"select count(*) from drizzle.__drizzle_migrations"*) echo 2; exit 0 ;;
  *"select count(*) from core.api_tokens where revoked_at is null and (expires_at is null or expires_at > now())"*) echo 37; exit 0 ;;
  *"select count(*) from core.sessions"*) echo 0; exit 0 ;;
  *"string_agg(rolname"*) echo 'platform_app:true:true,platform_migrate:true:true'; exit 0 ;;
  *"like 'fops"*) echo 0; exit 0 ;;
  *"_owner' and rolcanlogin"*) echo 0; exit 0 ;;
  *"pg_auth_members"*) echo 7; exit 0 ;;
  *"pg_get_userbyid"*) echo platform_migrate; exit 0 ;;
  *"pg_extension"*) echo 1; exit 0 ;;
  *"relowner"*) echo 0; exit 0 ;;
  *"has_database_privilege"*) echo t; exit 0 ;;
  *"encode(sha256"*) echo d; exit 0 ;;
  *"__drizzle_migrations order by id"*) printf '%s' "\${STUB_DB_HASHES:-h1\\nh2\\n}" | sed 's/\\\\n/\\n/g'; exit 0 ;;
  *"--entrypoint cat"*) echo '{"entries":[{"tag":"0000_a"},{"tag":"0001_b"}'"\${STUB_EXTRA_TAG:-}"']}'; exit 0 ;;
  *"--entrypoint sh"*) printf 'h1  0000_a.sql\\nh2  0001_b.sql\\nh3  0002_c.sql\\n'; exit 0 ;;
  *"exec -T minio printenv MINIO_ROOT_USER"*) echo minioadmin; exit 0 ;;
  *"exec -T minio printenv MINIO_ROOT_PASSWORD"*) echo ${SECRET}; exit 0 ;;
  *"--entrypoint mc"*"ls --recursive"*) printf '{"type":"file","size":10}\\n{"type":"file","size":11}\\n'; exit 0 ;;
  *"--entrypoint mc"*"mirror bk/"*)
    for a in "$@"; do case "$a" in *:/data) cp -R "\${STUB_BACKUP_DIR}/objects/." "\${a%:/data}/" ;; esac; done
    exit 0 ;;
esac
exit 0
`,
  );
  chmodSync(join(bin, 'docker'), 0o755);
}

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
      /run --rm --no-deps migrate|run --rm --no-deps bootstrap\b|db-bootstrap/,
    );
    assert.match(r.log, /run --rm --no-deps minio-bootstrap/);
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
    assert.doesNotMatch(r.log, /run --rm --no-deps migrate/);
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

const readCalls = (log) =>
  existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
const manifestOf = (root) => {
  const name = readdirSync(root).find((n) => /^\d{8}T\d{6}Z$/.test(n));
  assert.ok(name, 'a backup directory exists');
  return readFileSync(join(root, name, 'manifest.json'), 'utf8');
};
function backupRun(
  extraEnv = {},
  envBody = 'MINIO_IMAGE=site/minio:test\nPOSTGRES_PASSWORD=x\nNOTIFICATION_EMAIL_CHANNEL=mock\n',
) {
  const bin = tmp();
  const log = join(tmp(), 'calls.log');
  writeStub(bin, log);
  const envFile = join(tmp(), 'env');
  writeFileSync(envFile, envBody);
  const root = tmp();
  const r = run('bash', [BACKUP, '--env-file', envFile, '--compose-file', COMPOSE], {
    PATH: `${bin}:${process.env.PATH}`,
    BACKUP_ROOT: root,
    ...extraEnv,
  });
  return { ...r, root, calls: readCalls(log) };
}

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
  test('the image ids are read before the backend is stopped', () => {
    const r = backupRun();
    const stop = r.calls.findIndex((c) => / stop backend$/.test(c));
    const inspectBackend = r.calls.findIndex((c) =>
      /^inspect --format \{\{\.Image\}\} cid-backend$/.test(c),
    );
    assert.ok(inspectBackend >= 0 && inspectBackend < stop, r.calls.join('\n'));
  });
});

describe('OPS-05 one maintenance lock per installation (stub docker)', () => {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  async function waitFor(path, ms = 20000) {
    const end = Date.now() + ms;
    while (!existsSync(path)) {
      if (Date.now() > end) throw new Error(`timed out waiting for ${path}`);
      await sleep(25);
    }
  }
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

  test('a second backup during an upgrade is refused at once, touching nothing; the nested backup proceeds', async () => {
    const maint = tmp();
    const block = tmp();
    const up = stubbed();
    const child = spawn(
      'bash',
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
    const exited = new Promise((resolve) => child.on('close', resolve));
    try {
      // Barrier: the upgrade is stopped inside its stop window (the stub blocks `stop backend`).
      await waitFor(join(block, 'reached'));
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
    const code = await exited;
    assert.equal(code, 0, stderr);
    const calls = readCalls(up.log);
    assert.ok(
      calls.some((c) => /pg_dump /.test(c)),
      'the nested backup ran',
    );
    assert.ok(
      calls.findIndex((c) => /pg_dump /.test(c)) <
        calls.findIndex((c) => /run --rm --no-deps migrate/.test(c)),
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
    assert.ok(r.calls.some((c) => / start backend$/.test(c)));
    // The stub looks at the owner file at the very moment `start backend` runs: releasing before the restart fails this.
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
      r.calls.findIndex((c) => /^compose |^tag |^run /.test(c)),
      -1,
      `no compose, tag or run call:\n${r.log}`,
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
    const migrate = r.calls.findIndex((c) => /run --rm --no-deps migrate/.test(c));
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
    assert.ok(r.err.includes(`put both lines in ${r.envFile}`), r.err);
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
  const sleeper = () => spawn('sleep', ['60'], { stdio: 'ignore' });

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
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  async function waitFor(path, ms = 20000) {
    const end = Date.now() + ms;
    while (!existsSync(path)) {
      if (Date.now() > end) throw new Error(`timed out waiting for ${path}`);
      await sleep(25);
    }
  }
  function start(script, args, extraEnv = {}) {
    const bin = tmp();
    const log = join(tmp(), 'calls.log');
    writeStub(bin, log);
    const envFile = join(tmp(), 'env');
    writeFileSync(
      envFile,
      'MINIO_IMAGE=site/minio:test\nPOSTGRES_PASSWORD=x\nNOTIFICATION_EMAIL_CHANNEL=mock\n',
    );
    const maint = tmp();
    const child = spawn(
      'bash',
      [script, ...args, '--env-file', envFile, '--compose-file', COMPOSE],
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

  test('upgrade: SIGTERM during the nested backup waits for it, then releases', async () => {
    const dump = tmp();
    const r = start(UPGRADE, ['local'], { STUB_BLOCK_DUMP_DIR: dump });
    await waitFor(join(dump, 'reached'));
    r.child.kill('SIGTERM');
    // The nested backup is told to stop but is inside a docker call (the stub): the lock must still be there.
    await sleep(800);
    assert.ok(existsSync(join(r.lock, 'owner')), 'lock held while the nested backup still runs');
    writeFileSync(join(dump, 'release'), '');
    const code = await r.exited;
    assert.equal(code, 143, r.state.stderr);
    assert.match(r.state.stderr, /interrupted: stopping the active backup/);
    assert.deepEqual(readdirSync(r.maint), [], 'released once the child was gone');
    assert.ok(
      r.state.stderr.includes(
        `docker compose -p platform-api --env-file ${r.envFile} -f ${COMPOSE} start backend`,
      ),
      r.state.stderr,
    );
    assert.match(r.state.stderr, /`up -d` would first run the NEW migrate image/);
    assert.equal(
      calls(r).findIndex((c) => /run --rm --no-deps migrate/.test(c)),
      -1,
      'no migration after the interruption',
    );
  });

  test('upgrade: a nested backup that does not stop keeps the lock and says how to check and clear it', async () => {
    const dump = tmp();
    const r = start(UPGRADE, ['local'], { STUB_BLOCK_DUMP_DIR: dump });
    await waitFor(join(dump, 'reached'));
    r.child.kill('SIGINT');
    const code = await r.exited; // settle window is 3 s; the child stays busy for longer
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

  test('upgrade: SIGHUP during the migrate job stops the job container before the lock is released', async () => {
    const block = tmp();
    const running = join(tmp(), 'migrate-running');
    const r = start(UPGRADE, ['local'], {
      STUB_BLOCK_MIGRATE_DIR: block,
      STUB_MIGRATE_RUNNING: running,
    });
    await waitFor(join(block, 'reached'));
    assert.ok(existsSync(running));
    r.child.kill('SIGHUP');
    const code = await r.exited;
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
      calls(r).findIndex((c) => / up -d/.test(c) && !/--no-deps/.test(c)),
      -1,
      'the stack was not started after an interrupted migration',
    );
  });

  test('upgrade: a migrate container that cannot be stopped keeps the lock', async () => {
    const block = tmp();
    const running = join(tmp(), 'migrate-running');
    const r = start(UPGRADE, ['local'], {
      STUB_BLOCK_MIGRATE_DIR: block,
      STUB_MIGRATE_RUNNING: running,
      STUB_MIGRATE_STUCK: '1',
    });
    await waitFor(join(block, 'reached'));
    r.child.kill('SIGTERM');
    const code = await r.exited;
    assert.notEqual(code, 0);
    assert.ok(existsSync(join(r.lock, 'owner')), 'lock KEPT');
    assert.match(r.state.stderr, /the migrate container is still running/);
    assert.match(r.state.stderr, /lock is KEPT/);
    assert.match(
      r.state.stderr,
      /docker ps --filter label=com\.docker\.compose\.project=platform-api/,
    );
  });

  test('backup.sh: SIGTERM during the capture waits for it, restarts the backend, then releases (standalone)', async () => {
    const dump = tmp();
    const maint = tmp();
    const probe = join(tmp(), 'lock-at-start.log');
    const r = start(BACKUP, [], {
      STUB_BLOCK_DUMP_DIR: dump,
      STUB_LOCK_OWNER: join(maint, 'platform-api.lock', 'owner'),
      STUB_LOCK_LOG: probe,
      BACKUP_MAINTENANCE_DIR: maint,
    });
    await waitFor(join(dump, 'reached'));
    r.child.kill('SIGTERM');
    await sleep(500);
    assert.ok(
      existsSync(join(maint, 'platform-api.lock', 'owner')),
      'lock held during the capture',
    );
    writeFileSync(join(dump, 'release'), '');
    const code = await r.exited;
    assert.equal(code, 143, r.state.stderr);
    assert.ok(
      calls(r).some((c) => / start backend$/.test(c)),
      'the backend was started again',
    );
    assert.equal(readFileSync(probe, 'utf8').trim(), 'held', 'restart ran while the lock was held');
    assert.deepEqual(readdirSync(maint), []);
  });
});

describe('b10b F2 signal inside the backend stop (stub docker)', () => {
  test('backup.sh: SIGTERM delivered while docker stops the backend restarts it, then releases', async () => {
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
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
    const child = spawn('bash', [BACKUP, '--env-file', envFile, '--compose-file', COMPOSE], {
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
    const end = Date.now() + 20000;
    while (!existsSync(join(block, 'reached'))) {
      if (Date.now() > end) throw new Error('the stop call was never reached');
      await sleep(25);
    }
    child.kill('SIGTERM');
    await sleep(300);
    writeFileSync(join(block, 'release'), '');
    const code = await exited;
    assert.equal(code, 143, stderr);
    assert.ok(
      readCalls(log).some((c) => / start backend$/.test(c)),
      'the backend was started again',
    );
    assert.equal(readFileSync(probe, 'utf8').trim(), 'held', 'restart ran while the lock was held');
    assert.deepEqual(readdirSync(maint), [], 'lock released');
  });
});

describe('b10b restore: web image, verification isolation, --replace-live lock (stub docker)', () => {
  function restoreRun(
    extraEnv = {},
    { backupOpts = {}, args = [], project = 'restored', composeDir: givenComposeDir } = {},
  ) {
    const bin = tmp();
    const log = join(tmp(), 'calls.log');
    writeRestoreStubFile(bin, log);
    const envFile = join(tmp(), 'env');
    writeFileSync(
      envFile,
      'MINIO_IMAGE=site/minio:test\nPOSTGRES_PASSWORD=x\nNOTIFICATION_EMAIL_CHANNEL=smtp\nSMTP_HOST=relay.example\n',
    );
    const dir = makeBackup(tmp(), undefined, backupOpts);
    const composeDir = givenComposeDir ?? tmp();
    const compose = join(composeDir, 'docker-compose.production.yml');
    copyFileSync(COMPOSE, compose);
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
        PATH: `${bin}:${process.env.PATH}`,
        STUB_BACKUP_DIR: dir,
        STUB_CAPTURE_DIR: capture,
        BACKUP_MAINTENANCE_DIR: tmp(),
        ...extraEnv,
      },
    );
    const read = (f) =>
      existsSync(join(capture, f)) ? readFileSync(join(capture, f), 'utf8') : '';
    return {
      ...r,
      calls: readCalls(log),
      pinsKept: existsSync(join(composeDir, `docker-compose.restore-${project}.yml`)),
      pins: read('pins.yml'),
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
});

// Every test above writes under a temp directory. The repository directory must look exactly as it did when the suite
// started (no pin files, no .maintenance lock directory, no stray backup).
describe('b10b FIX3 upgrade owns the restore pin file (stub docker)', () => {
  const OLD_PINS =
    '# old pins\nservices:\n  backend:\n    image: sha256:old\n  minio-bootstrap:\n    image: sha256:old\n';
  function pinned(target, { pins = true, extraEnv = {}, extraBin = '' } = {}) {
    const bin = tmp();
    const log = join(tmp(), 'calls.log');
    writeStub(bin, log);
    const envFile = join(tmp(), 'env');
    writeFileSync(
      envFile,
      'MINIO_IMAGE=site/minio:test\nPOSTGRES_PASSWORD=x\nNOTIFICATION_EMAIL_CHANNEL=mock\n',
    );
    const dir = tmp();
    const compose = join(dir, 'docker-compose.production.yml');
    writeFileSync(compose, 'services: {}\n');
    const pinFile = join(dir, 'docker-compose.restore-platform-api.yml');
    if (pins) writeFileSync(pinFile, OLD_PINS);
    const r = run('bash', [UPGRADE, target, '--env-file', envFile, '--compose-file', compose], {
      PATH: `${extraBin ? `${extraBin}:` : ''}${bin}:${process.env.PATH}`,
      STUB_DISTINCT_IDS: '1',
      BACKUP_ROOT: tmp(),
      ...extraEnv,
    });
    const calls = readCalls(log);
    const files = readdirSync(dir);
    return {
      ...r,
      calls,
      log: calls.join('\n'),
      pinFile,
      files,
      pins: existsSync(pinFile) ? readFileSync(pinFile, 'utf8') : null,
      pre: files.filter((f) => f.includes('.yml.pre-')),
    };
  }
  const withPins = (c) => / -f \S*docker-compose\.restore-platform-api\.yml\.new-\S+ /.test(c);

  test('pin file present: migrate and the final up use the target ids; the pin file is rewritten and the old one kept', () => {
    const r = pinned('v2');
    assert.equal(r.code, 0, r.err);
    const migrate = r.calls.find((c) => /run --rm --no-deps migrate/.test(c));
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
    assert.doesNotMatch(r.pins, /sha256:old/);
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
      const starts = r.calls.filter((c) => / up /.test(c) && !/--no-deps/.test(c));
      assert.equal(starts.length, 1, r.log);
      assert.match(starts[0], / up -d --no-build$/);
      assert.equal(withPins(starts[0]), pins, starts[0]);
    }
  });

  test('failing migrate: the pin file is unchanged, no copy, no leftover; the rollback names it', () => {
    const r = pinned('v2', { extraEnv: { STUB_MIGRATE_RC: '1' } });
    assert.equal(r.code, 1);
    assert.ok(withPins(r.calls.find((c) => /run --rm --no-deps migrate/.test(c))));
    assert.equal(r.pins, OLD_PINS);
    assert.deepEqual(r.pre, []);
    assert.ok(!r.files.some((f) => f.includes('.new-')), r.files.join(','));
    assert.match(r.err, /restore pin file \S+ is unchanged/);
  });

  const upgradeRollbackLines = (err) =>
    err.split('\n').filter((l) => /Rollback|image rollback|restore.sh/.test(l));

  test('up -d failing: nonzero, the pin is unchanged, and the output names the pin, the restore and the image rollback once', () => {
    const r = pinned('v2', { extraEnv: { STUB_UP_RC: '1' } });
    assert.notEqual(r.code, 0);
    assert.equal(r.pins, OLD_PINS);
    assert.deepEqual(r.pre, []);
    assert.ok(!r.files.some((f) => f.includes('.new-')), r.files.join(','));
    assert.match(r.err, /restore pin file \S+ is unchanged/);
    assert.match(r.err, /restore\.sh/);
    assert.match(r.err, /image rollback: docker tag \S+pre-/);
    assert.equal(r.err.split('Rollback: restore').length, 2, 'printed exactly once');
    assert.equal(upgradeRollbackLines(r.err).filter((l) => /image rollback/.test(l)).length, 1);
  });

  test('a failure after a migration was applied never tells the operator to start the previous images from the pin file', () => {
    const r = pinned('v2', { extraEnv: { STUB_UP_RC: '1' } });
    assert.notEqual(r.code, 0);
    assert.match(
      r.err,
      /pending in the target image: [1-9]/,
      'fixture must have a pending migration',
    );
    assert.doesNotMatch(r.err, /start the previous release with it/);
    assert.match(r.err, /Do NOT start \S+ with it: its database is already migrated/);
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

test('the suite left the repository directory unchanged', () => {
  assert.deepEqual(repoSnapshot(), REPO_BEFORE);
});
