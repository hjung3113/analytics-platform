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
  printedStarts(r.stderr);
  return { code: r.status, out: r.stdout, err: r.stderr };
}
// Shell text for a stub tool: hangs until a signal ends it, and sends Ctrl-C to the whole process group as a terminal does.
// The script must run in its own group (`detached`). A tool that ignores the signal goes on after 5 s.
const HANG_UNTIL_CTRL_C = '(sleep 0.3; kill -INT 0) & exec sleep 5';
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
  { project = 'platform-api', images = 'new', bucket = 'platform-attachments' } = {},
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
  "bucket": "${bucket}",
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

// The minimum Compose version (#4792): [what `docker compose version --short` prints, what the refusal says of it].
const COMPOSE_REFUSED = [
  ['2.24.0', 'found 2.24.0'],
  ['2.24.3', 'found 2.24.3'],
  ['2.24', "found '2.24'"],
  ['', "found ''"],
];
const COMPOSE_TAKEN = ['2.24.4', 'v2.24.4-desktop.1'];
// Refused before any other docker call, so nothing was created, started, stopped or tagged.
const assertComposeRefused = (r, says) => {
  assert.equal(r.code, 1, r.err);
  assert.deepEqual(r.calls, ['compose version --short']);
  assert.match(r.err, /REFUSING: Docker Compose 2\.24\.4 or later is required/);
  assert.ok(r.err.includes(says), r.err);
  assert.match(r.err, /Nothing was changed/);
};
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

// `docker compose config` for the restore stubs. It never reads the shell or the env file for the volume names: a test names
// what compose would report (STUB_LIVE_PG, STUB_LIVE_MINIO, as YAML scalars). It records the shell values it was given.
const DEFAULT_PG = 'feedbackops-release-1060_release-postgres-data';
const DEFAULT_MINIO = 'feedbackops-release-1060_release-minio-data';
const CONFIG_SECRET = 'config-secret-0123456789';
const CONFIG_STUB = `case "$*" in *no-init.override.yml*" config" | *" config postgres minio minio-bootstrap backend")
  # The target: the files take the values of the call as they are. STUB_TARGET_<PG|BUCKET|ACCOUNT> stands for one that does not,
  # STUB_TARGET_BY_PORT for a bucket named after the port, STUB_TARGET_PROFILE for a storage account that only a call by its name shows.
  [ -z "\${STUB_TARGET_BY_PORT:-}" ] || STUB_TARGET_BUCKET="site-\${BACKEND_PORT:-3001}" STUB_TARGET_ACCOUNT="site-\${BACKEND_PORT:-3001}"
  case "\${STUB_TARGET_PROFILE:-} $*" in "1 "*" config") STUB_TARGET_ACCOUNT='' ;; esac
  cat <<YAML
services:
  minio-bootstrap:
    environment:
      STORAGE_S3_BUCKET: \${STUB_TARGET_ACCOUNT-\${STORAGE_S3_BUCKET:-}}
  backend:
    environment:
      STORAGE_S3_BUCKET: \${STUB_TARGET_BUCKET-\${STORAGE_S3_BUCKET:-}}
volumes:
  release-minio-data:
    name: \${RELEASE_MINIO_VOLUME:-}
  release-postgres-data:
    name: \${STUB_TARGET_PG-\${RELEASE_POSTGRES_VOLUME:-}}
YAML
  exit 0 ;;
*" config")
  printf 'pg=%s minio=%s\\n' "\${RELEASE_POSTGRES_VOLUME-unset}" "\${RELEASE_MINIO_VOLUME-unset}" >>"\${STUB_CONFIG_LOG:-/dev/null}"
  cat <<YAML
name: any
services:
  postgres:
    environment:
      POSTGRES_PASSWORD: ${CONFIG_SECRET}
    volumes:
      - type: volume
        source: release-postgres-data
  backend:
    environment:
      STORAGE_S3_BUCKET: \${STUB_LIVE_BUCKET-platform-attachments}
networks:
  default:
    name: any_default
volumes:
  release-minio-data:
    name: \${STUB_LIVE_MINIO-${DEFAULT_MINIO}}
    labels:
      platform.release.owner: operator
  release-postgres-data:
    name: \${STUB_PG_SUFFIX:+\${RELEASE_POSTGRES_VOLUME:-}}\${STUB_PG_SUFFIX:-\${STUB_LIVE_PG-${DEFAULT_PG}}}
    labels:
      platform.release.owner: operator
x-logging:
  name: not-a-volume
YAML
  echo "config problem ${CONFIG_SECRET}" >&2
  exit "\${STUB_CONFIG_RC:-0}" ;;
esac`;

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

// Like Compose: a call with a `-f` file that is not there fails before it does anything. Only `exec` with -p goes on: it needs the
// project name and does not read the files.
const MISSING_FILE_STUB = `if [ "$1" = compose ]; then
  prev=''; gone=''; project=''; for arg in "$@"; do
    if [ -n "\$project" ]; then [ "\$arg" != exec ] || gone=''; break; fi
    if [ "\$prev" = -p ]; then project="\$arg"; fi
    if [ "\$prev" = -f ] && [ ! -e "\$arg" ]; then gone="\$arg"; fi
    prev="\$arg"
  done
  [ -z "\$gone" ] || { echo "open \$gone: no such file or directory" >&2; exit 14; }
fi`;
// Stub `docker` for the backup/upgrade flows: records every call and answers the queries the scripts make.
function writeStub(bin, logFile) {
  writeFileSync(
    join(bin, 'docker'),
    `#!/usr/bin/env bash
case "$*" in *"\${STUB_ON:-@@none@@}"*) eval "\$STUB_DO" ;; esac # STUB_DO runs at the call that STUB_ON names
# Two calls of one pipe run at the same time. bash writes each line on its own, so a call with line breaks goes through cat, which appends it at once.
case "$*" in
  *$'\\n'*) printf '%s\\n' "$*" >"${logFile}.$$"; cat "${logFile}.$$" >>"${logFile}"
    printf '%s\\0' "$#" "$@" >"${logFile}.$$"; cat "${logFile}.$$" >>"${logFile}.argv"; rm -f "${logFile}.$$" ;;
  *) printf '%s\\n' "$*" >>"${logFile}"; printf '%s\\0' "$#" "$@" >>"${logFile}.argv" ;;
esac
printf '%s\\n' "\${COMPOSE_REMOVE_ORPHANS-unset}" >>"${logFile}.orphans"
${MISSING_FILE_STUB}
# STUB_GONE_FILE: this file cannot be read any more once the last \`up\` has read it.
case "$*" in *" up -d --no-build") [ -z "\${STUB_GONE_FILE:-}" ] || rm -f "\$STUB_GONE_FILE" ;; esac
# The \`up\` of step 3 has been called: from then on the STUB_..._AFTER answers hold.
data_applied() { grep -Eq ' up -d (--no-deps )?--wait postgres minio$' "${logFile}"; }
# postgres and minio, each with its own state (STUB_POSTGRES, STUB_MINIO: running, exited, missing or unhealthy), which changes with the calls.
data_state() { cat "${logFile}.\$1" 2>/dev/null && return; case "\$1" in postgres) echo "\${STUB_POSTGRES:-running}" ;; *) echo "\${STUB_MINIO:-running}" ;; esac; }
data_runs() { case " \${STUB_NEVER_HEALTHY:-} " in *" \$1 "*) echo unhealthy ;; *) echo running ;; esac >"${logFile}.\$1"; }
# The names as Compose resolves them: the shell over the env file (its last line, which can name another shell variable), an empty value
# is the default, and a later compose file that writes the name of a volume itself wins.
resolve() { # resolve <variable> <default> <volume key or -> <compose arguments...>
  local var="\$1" default="\$2" key="\$3" prev='' arg envf='' own value; shift 3
  for arg in "$@"; do [ "\$prev" != --env-file ] || envf="\$arg"; prev="\$arg"; done
  if [ -n "\${!var+x}" ]; then value="\${!var}"; else eval "value=\"\$(sed -n "s/^\$var=//p" "\$envf" | tail -n 1)\""; fi
  value="\${value:-\$default}"; prev=''
  for arg in "$@"; do
    [ "\$prev" != -f ] || own="\$(sed -n "s/^  \$key: {name: \\(.*\\)}$/\\1/p" "\$arg" 2>/dev/null)"
    [ "\$prev" != -f ] || [ -z "\$own" ] || value="\$(declare "\$var=\$value"; eval "echo \"\$own\"")"
    prev="\$arg"
  done
  printf '%s' "\$value"
}
names() {
  v_pg="\$(resolve RELEASE_POSTGRES_VOLUME ${DEFAULT_PG} release-postgres-data "$@")"
  v_minio="\$(resolve RELEASE_MINIO_VOLUME ${DEFAULT_MINIO} release-minio-data "$@")"
  v_bucket="\$(resolve STORAGE_S3_BUCKET platform-attachments - "$@")"
}
# STUB_ENV_LINE_BEFORE: the operator adds this line to the env file right before the \`up\` of step 3.
case "$*" in *" up -d --wait postgres minio") prev=''
  for arg in "$@"; do [ "\$prev" != --env-file ] || [ -z "\${STUB_ENV_LINE_BEFORE:-}" ] || echo "\$STUB_ENV_LINE_BEFORE" >>"\$arg"; prev="\$arg"; done ;; esac
# The volume a container was created with is in <log>.<service>.volume.
data_created() { data_runs "\$1"; case "\$1" in postgres) echo "\$v_pg" ;; *) echo "\$v_minio" ;; esac >"${logFile}.\$1.volume"; }
# Like Compose: \`up\` creates a missing container, starts a stopped one, recreates one whose settings changed
# (STUB_DATA_CHANGED) unless --no-recreate, or any with --force-recreate, and restarts both for a changed network (STUB_NETWORK_CHANGED) also with --no-recreate.
case "$*" in "compose "*" up -d"*)
  names "$@"
  printf 'pg=%s minio=%s bucket=%s\\n' "\$v_pg" "\$v_minio" "\$v_bucket" >>"${logFile}.up-volumes"
  [ -z "\${STUB_UP_STDIN_LOG:-}" ] || printf 'UP:%s\\n' "\$(cat)" >>"\$STUB_UP_STDIN_LOG"
  wanted=''; for svc in postgres minio; do case " $* " in *" \$svc "*) wanted="\$wanted \$svc" ;; esac; done
  case "$*" in *" -d --no-build") wanted=' postgres minio' ;; esac
  recreated=''; restarted=''; failed=''
  for svc in \$wanted; do
    state="\$(data_state "\$svc")"; changed=''
    { [ -z "\${STUB_DATA_CHANGED:-}" ] || grep -q '^recreated ' "${logFile}"; } || changed=1
    # A volume name alone is no change, as before Compose 2.32.
    case "$*" in *" --force-recreate "*) changed=1 ;; esac
    if [ "\$state" = missing ]; then
      [ -z "\${STUB_CREATE_RC:-}" ] || { echo "Error response from daemon: No such image" >&2; exit "\$STUB_CREATE_RC"; }
      data_created "\$svc"
    elif [ -n "\$changed" ] && case "$*" in *--no-recreate*) false ;; esac; then
      recreated="\$recreated \$svc"; data_created "\$svc"
    elif [ -n "\${STUB_NETWORK_CHANGED:-}" ] && ! grep -q '^restarted ' "${logFile}"; then restarted="\$restarted \$svc"; data_runs "\$svc"
    elif [ "\$state" = exited ]; then data_runs "\$svc"; fi
    [ "\$(data_state "\$svc")" != unhealthy ] || failed=1
  done
  [ -z "\$recreated" ] || echo "recreated\$recreated" >>"${logFile}"
  [ -z "\$restarted" ] || echo "restarted\$restarted" >>"${logFile}"
  case "$*" in *" --wait "*) [ -z "\$failed" ] || { echo 'container is unhealthy' >&2; exit 1; } ;; esac ;;
esac
# \`exec\` needs a running container; \`docker start\` keeps the container as it is.
case "$*" in "compose "*" exec -T postgres "* | "compose "*" exec -T minio "*)
  svc=postgres; case "$*" in *" exec -T minio "*) svc=minio ;; esac
  case "\$(data_state "\$svc")" in exited | missing) echo "service \\"\$svc\\" is not running" >&2; exit 1 ;; esac ;;
esac
# \`docker ps\` with the filters the call has. A service can have several containers (STUB_EXTRA: "<service>:<state> ..."), next to
# one-off \`run\` ones (backend: STUB_ONEOFF_RUNNING, STUB_ONEOFF_EXITED, edge: STUB_EDGE_ONEOFF, migrate: STUB_MIGRATE_ONEOFF). Newest first. The backend
# (STUB_BACKEND_NAMES, empty: none) runs until \`compose stop backend\`, which leaves a one-off running.
if [ "$1" = ps ]; then
  # From the last \`up\` on: more containers (STUB_LATE_EXTRA, like STUB_EXTRA), or no answer (STUB_LATE_PS_RC).
  if grep -q ' up -d --no-build$' "${logFile}"; then STUB_EXTRA="\${STUB_LATE_EXTRA:-\${STUB_EXTRA:-}}"; [ -z "\${STUB_LATE_PS_RC:-}" ] || exit "\$STUB_LATE_PS_RC"; fi
  all=''; ids=''; project=''; service=''; oneoffs=1; status=''; format=''; prev=''
  for arg in "$@"; do
    case "\$arg" in
      -a) all=1 ;; -q) ids=1 ;; status=*) status="\${arg#status=}" ;; label=com.docker.compose.oneoff=False) oneoffs='' ;;
      label=com.docker.compose.project=*) project="\${arg##*=}" ;; label=com.docker.compose.service=*) service="\${arg##*=}" ;;
    esac
    [ "\$prev" != --format ] || format="\$arg"; prev="\$arg"
  done
  row() { # row <id> <name> <state>
    if grep -qx -- "\$2" "${logFile}.stopped" 2>/dev/null; then set -- "\$1" "\$2" exited; fi
    [ -n "\$all" ] || [ "\$3" = running ] || return 0
    [ -z "\$status" ] || [ "\$3" = "\$status" ] || return 0
    [ -z "\$ids" ] || { echo "\$1"; return 0; }
    local out="\${format//'{{.ID}}'/\$1}"; out="\${out//'{{.Names}}'/\$2}"; printf '%s\\n' "\${out//'{{.State}}'/\$3}"
  }
  case "\$service\$all" in backend* | edge* | postgres* | minio* | migrate1)
    [ -n "\$project" ] || row "cid-other\$service" "other-\$service-1" running
    state=running; name="\$project-\$service-1"
    case "\$service" in
      backend) [ -z "\${STUB_PS_RC:-}" ] || exit "\$STUB_PS_RC"
        case "\$(grep -E ' stop backend$| up -d --no-build$' "${logFile}" | tail -n 1)" in *' stop backend') state=exited ;; '') [ -z "\${STUB_BACKEND_STOPPED:-}" ] || state=exited ;; esac
        if [ -n "\$oneoffs" ]; then [ -z "\${STUB_ONEOFF_RUNNING:-}" ] || row cid-backendrun backend-run-1 running; [ -z "\${STUB_ONEOFF_EXITED:-}" ] || row cid-backendrun backend-run-1 exited; fi
        name="\${STUB_BACKEND_NAMES-\$name}" ;;
      edge) [ -z "\${STUB_EDGE_PS_RC:-}" ] || exit "\$STUB_EDGE_PS_RC"
        [ -z "\${STUB_EDGE_STOPPED:-}" ] || state=exited
        [ -z "\$oneoffs" ] || [ -z "\${STUB_EDGE_ONEOFF:-}" ] || row cid-edgerun edge-run-1 exited ;;
      migrate) [ -z "\${STUB_MIGRATE_PS_RC:-}" ] || exit "\$STUB_MIGRATE_PS_RC"
        state="\${STUB_MIGRATE_STATE:-exited 0}"; state="\${state% *}"
        [ -z "\$oneoffs" ] || [ -z "\${STUB_MIGRATE_ONEOFF:-}" ] || row cid-migraterun "\$project-a" exited ;;
      *) [ -z "\${STUB_DATA_PS_RC:-}" ] || exit "\$STUB_DATA_PS_RC"
        state="\$(data_state "\$service")"; [ "\$state" != missing ] || exit 0; [ "\$state" != unhealthy ] || state=running ;;
    esac
    for extra in \${STUB_EXTRA:-}; do [ "\${extra%%:*}" != "\$service" ] || row "cid-\${service}2" "\$project-\$service-2" "\${extra#*:}"; done
    case " \${STUB_NO_CID:-} " in *" \$service "*) exit 0 ;; esac
    n=''; while IFS= read -r one; do [ -z "\$one" ] || row "cid-\$service\$n" "\$one" "\$state"; n=2; done <<<"\$(printf '%b' "\$name")"
    exit 0 ;;
  esac
fi
case "$*" in
*" up -d --no-build --wait postgres minio") [ -z "\${STUB_LAST_SIGNAL:-}" ] || kill -s "\$STUB_LAST_SIGNAL" "\$PPID"; exit "\${STUB_DATA_LAST_RC:-0}" ;;
*" up -d --no-deps --wait postgres minio" | *" up -d --wait postgres minio")
  # STUB_ENV_LINE_AFTER: the operator adds this line to the env file now.
  prev=''; for arg in "$@"; do [ "\$prev" != --env-file ] || [ -z "\${STUB_ENV_LINE_AFTER:-}" ] || echo "\$STUB_ENV_LINE_AFTER" >>"\$arg"; prev="\$arg"; done
  # STUB_BREAK_REC: "<service> <gone|empty|cut|endfirst>", what happens to the record of the step 0 check before the containers are compared with it.
  if [ -n "\${STUB_BREAK_REC:-}" ]; then rec="\$(echo "\$TMPDIR"/tmp.*/rec-"\${STUB_BREAK_REC% *}")"
    case "\$STUB_BREAK_REC" in *gone) mv "\$rec" "\$rec.gone" ;; *empty) : >"\$rec" ;; *cut) head -n 1 "\$rec" >"\$rec.1"; mv "\$rec.1" "\$rec" ;; *endfirst) { echo END; grep -v '^END' "\$rec"; } >"\$rec.1"; mv "\$rec.1" "\$rec" ;; esac; fi
  [ -z "\${STUB_DATA_SIGNAL:-}" ] || kill -s "\$STUB_DATA_SIGNAL" "\$PPID"; exit "\${STUB_DATA_RC:-0}" ;;
"start cid-postgres" | "start cid-minio") [ -z "\${STUB_DATA_START_RC:-}" ] || { echo 'Error response from daemon: cannot start' >&2; exit "\$STUB_DATA_START_RC"; }
  data_runs "\${2#cid-}"; echo "\$2"; exit 0 ;;
"inspect --format "*"{{range .Mounts}}"*)
  ctr="\$4"; svc="\${ctr#cid-}"; SVC="\$(printf '%s' "\$svc" | tr 'a-z' 'A-Z')"
  rc_var="STUB_\${SVC}_INSPECT_RC"
  [ -z "\${!rc_var:-}" ] || exit "\${!rc_var}"
  ns_var="STUB_\${SVC}_NEVER_STARTED"
  if [ -n "\${!ns_var:-}" ]; then st=created; sa=0001-01-01T00:00:00Z; run=false; else st="\$(data_state "\$svc")"; sa=2026-01-01T00:00:00Z; [ "\$st" = exited ] && run=false || run=true; fi
  img_var="STUB_\${SVC}_IMAGE"; img="\${!img_var:-sha256:c\$svc}"
  m_var="STUB_\${SVC}_MOUNTS_JSON"; cv_var="STUB_\${SVC}_CONFIG_VOLUMES_JSON"
  if [ "\$svc" = postgres ]; then def_m='[{"Type":"volume","Name":"platform-api_postgres","Source":"/var/lib/docker/volumes/platform-api_postgres/_data","Destination":"/var/lib/postgresql/data","RW":true}]'
  else def_m='[{"Type":"volume","Name":"platform-api_minio","Source":"/var/lib/docker/volumes/platform-api_minio/_data","Destination":"/data","RW":true}]'; fi
  "${process.execPath}" -e '
    const [st, sa, run, img, mJson, cvJson] = process.argv.slice(1);
    const mounts = JSON.parse(mJson);
    const cvs = cvJson ? JSON.parse(cvJson) : {};
    let out = [st, sa, run, img].join("\\x1f") + "\\x1e";
    for (const m of mounts) {
      if (m && m.RW && (m.Type === "volume" || m.Type === "bind")) {
        out += ["M", m.Type, m.Type === "volume" ? (m.Name || "") : (m.Source || ""), m.Destination || ""].join("\\x1f") + "\\x1e";
      }
    }
    for (const k of (process.env.STUB_TMPFS || "").split(" ").filter(Boolean)) out += ["T", k].join("\\x1f") + "\\x1e";
    for (const k of Object.keys(cvs || {})) out += ["V", k].join("\\x1f") + "\\x1e";
    process.stdout.write(out);
  ' "\$st" "\$sa" "\$run" "\$img" "\${!m_var:-\$def_m}" "\${!cv_var:-}"
  exit 0 ;;
"inspect --format {{.State.Status}}"*" cid-postgres" | "inspect --format {{.State.Status}}"*" cid-minio")
  case "\$(data_state "\${4#cid-}")" in running) echo 'running healthy' ;; unhealthy) echo 'running unhealthy' ;; *) echo 'exited unhealthy' ;; esac; exit 0 ;;
"volume ls -q --filter label=com.docker.compose.project="*)
  cnt="\$(wc -l <"${logFile}.vls" 2>/dev/null || echo 0)"
  echo 1 >>"${logFile}.vls"
  if [ -n "\${STUB_VOLUME_LS_RC:-}" ]; then printf '%s\\n' "\${STUB_VOLUME_LS_ERR:-Error response from daemon: volume list failed}" >&2; exit "\$STUB_VOLUME_LS_RC"; fi
  if [ "\$((cnt % 2))" -eq 1 ] && [ -n "\${STUB_VOLUME_LS_AFTER_RC:-}" ]; then exit "\$STUB_VOLUME_LS_AFTER_RC"; fi
  if [ "\$((cnt % 2))" -eq 1 ] && [ -n "\${STUB_VOLUMES_AFTER+x}" ]; then
    for v in \$STUB_VOLUMES_AFTER; do printf '%s\\n' "\$v"; done
  else
    for v in \${STUB_VOLUMES_BEFORE-platform-api_postgres platform-api_minio}; do printf '%s\\n' "\$v"; done
  fi
  exit 0 ;;
"exec -u 0 cid-"*" sh -c "* | "run --rm --name "*-volcheck-*" --volumes-from cid-"*)
  svc=minio; case "$*" in *cid-postgres*) svc=postgres ;; esac
  SVC="\$(printf '%s' "\$svc" | tr 'a-z' 'A-Z')"
  # What the real container has after a start: STUB_<SVC>_AT_DATA from step 3 on, _AT_LAST from the data services of step 5 on, _AT_END after the last \`up\`.
  for at in "END: up -d --no-build$" "LAST: up -d --no-build --wait postgres minio$" "DATA: up -d (--no-deps )?--wait postgres minio$"; do
    if [ "\${at%%:*}" = "\${STUB_VERIFY_SIGNAL:-}" ] && [ ! -e "${logFile}.signalled" ] && grep -Eq "\${at#*:}" "${logFile}"; then : >"${logFile}.signalled"; kill -s TERM "\$PPID"; fi
    at_var="STUB_\${SVC}_AT_\${at%%:*}"
    [ -n "\${!at_var+x}" ] && grep -Eq "\${at#*:}" "${logFile}" || continue
    # STUB_REC_WHILE_READ: "<gone|empty>", what happens to the record of this service while the mounts of its container are read.
    case "\${STUB_REC_WHILE_READ:-}" in gone) mv "\$TMPDIR"/tmp.*/rec-"\$svc" "\$TMPDIR/gone-\$svc" ;; empty) for rec in "\$TMPDIR"/tmp.*/rec-"\$svc"; do : >"\$rec"; done ;; esac
    [ "\${!at_var}" != unreadable ] || exit 1
    printf '%s' "\${!at_var}"; exit 0
  done
  if [ "\${STUB_VOLCHECK_SIGNAL:-}" = inst ]; then
    sig="\${STUB_VOLCHECK_SIGNAL_KIND:-TERM}"
    kill -s "\$sig" "\$PPID"
    [ "\$sig" = INT ] && exit 130 || exit 143
  fi
  rc_var="STUB_\${SVC}_INST_RC"; err_var="STUB_\${SVC}_INST_ERR"; out_var="STUB_\${SVC}_INST_OUT"
  if [ -n "\${!rc_var:-\${STUB_VOLCHECK_INST_RC:-}}" ]; then
    [ -z "\${!err_var:-\${STUB_VOLCHECK_INST_ERR:-}}" ] || printf '%s\\n' "\${!err_var:-\${STUB_VOLCHECK_INST_ERR:-}}" >&2
    exit "\${!rc_var:-\${STUB_VOLCHECK_INST_RC:-}}"
  fi
  if [ -n "\${!out_var+x}" ]; then printf '%s' "\${!out_var}"; exit 0; fi
  if [ -n "\${STUB_VOLCHECK_INST_OUT+x}" ]; then printf '%s' "\$STUB_VOLCHECK_INST_OUT"; exit 0; fi
  "${process.execPath}" -e '
    const args = process.argv.slice(1);
    const i = args.indexOf("/proc/self/mountinfo");
    const ds = i >= 0 ? args.slice(i + 1) : [];
    const esc = (s) => s.replace(/\\\\/g, "\\\\134").replace(/ /g, "\\\\040").replace(/\\t/g, "\\\\011");
    let out = "";
    ds.forEach((d, idx) => { out += "S\\t" + d + "\\t10:" + (100 + idx) + "\\t1000\\t0\\n"; });
    out += "M\\n21 1 8:1 / / rw,relatime - ext4 /dev/sda1 rw\\n";
    ds.forEach((d, idx) => { out += (22 + idx) + " 21 8:2 /vol/" + idx + " " + esc(d) + " rw,relatime - ext4 /dev/sda2 rw\\n"; });
    out += "END\\n";
    process.stdout.write(out);
  ' "$@"
  exit 0 ;;
"compose "*"--progress quiet run --rm --name "*-volcheck-*" -T --no-deps --user 0:0 --entrypoint sh "*)
  prev=''; last=''; svc=''; for arg in "$@"; do
    if [ "\$prev" = -f ]; then last="\$arg"; fi
    if [ "\$prev" = sh ] && [ -z "\$svc" ]; then svc="\$arg"; fi
    prev="\$arg"
  done
  [ -z "\$last" ] || cat "\$last" >"${logFile}.probe.\$svc"
  [ -z "\${STUB_PROBE_STDIN_LOG:-}" ] || printf 'PROBE:%s:%s\\n' "\$svc" "\$(cat)" >>"\$STUB_PROBE_STDIN_LOG"
  SVC="\$(printf '%s' "\$svc" | tr 'a-z' 'A-Z')"
  if [ "\${STUB_VOLCHECK_SIGNAL:-}" = cand ]; then
    sig="\${STUB_VOLCHECK_SIGNAL_KIND:-TERM}"
    kill -s "\$sig" "\$PPID"
    [ "\$sig" = INT ] && exit 130 || exit 143
  fi
  rc_var="STUB_\${SVC}_CAND_RC"; err_var="STUB_\${SVC}_CAND_ERR"; out_var="STUB_\${SVC}_CAND_OUT"
  if [ -n "\${!rc_var:-\${STUB_VOLCHECK_CAND_RC:-}}" ]; then
    [ -z "\${!err_var:-\${STUB_VOLCHECK_CAND_ERR:-}}" ] || printf '%s\\n' "\${!err_var:-\${STUB_VOLCHECK_CAND_ERR:-}}" >&2
    exit "\${!rc_var:-\${STUB_VOLCHECK_CAND_RC:-}}"
  fi
  if [ -n "\${!out_var+x}" ]; then printf '%s' "\${!out_var}"; exit 0; fi
  if [ -n "\${STUB_VOLCHECK_CAND_OUT+x}" ]; then printf '%s' "\$STUB_VOLCHECK_CAND_OUT"; exit 0; fi
  if [ -n "\${STUB_UNNAMED_VOL:-}" ] && [ "\$svc" = "\${STUB_UNNAMED_SVC:-minio}" ]; then
    var="RELEASE_\${SVC}_VOLUME"
    if [ "\${!var:-}" != "\$STUB_UNNAMED_VOL" ]; then
      "${process.execPath}" -e '
        const args = process.argv.slice(1);
        const i = args.indexOf("/proc/self/mountinfo");
        const ds = i >= 0 ? args.slice(i + 1) : [];
        const esc = (s) => s.replace(/\\\\/g, "\\\\134").replace(/ /g, "\\\\040").replace(/\\t/g, "\\\\011");
        let out = "";
        ds.forEach((d, idx) => { out += "S\\t" + d + "\\t10:" + (900 + idx) + "\\t1000\\t1\\n"; });
        out += "M\\n21 1 8:1 / / rw,relatime - ext4 /dev/sda1 rw\\n";
        ds.forEach((d, idx) => { out += (22 + idx) + " 21 8:2 /new-anon/" + idx + " " + esc(d) + " rw,relatime - ext4 /dev/sda2 rw\\n"; });
        out += "END\\n";
        process.stdout.write(out);
      ' "$@"
      exit 0
    fi
  fi
  "${process.execPath}" -e '
    const args = process.argv.slice(1);
    const i = args.indexOf("/proc/self/mountinfo");
    const ds = i >= 0 ? args.slice(i + 1) : [];
    const esc = (s) => s.replace(/\\\\/g, "\\\\134").replace(/ /g, "\\\\040").replace(/\\t/g, "\\\\011");
    let out = "";
    ds.forEach((d, idx) => { out += "S\\t" + d + "\\t10:" + (100 + idx) + "\\t1000\\t0\\n"; });
    out += "M\\n21 1 8:1 / / rw,relatime - ext4 /dev/sda1 rw\\n";
    ds.forEach((d, idx) => { out += (22 + idx) + " 21 8:2 /vol/" + idx + " " + esc(d) + " rw,relatime - ext4 /dev/sda2 rw\\n"; });
    out += "END\\n";
    process.stdout.write(out);
  ' "$@"
  exit 0 ;;
*pg_control_system*) id=7001
  if data_applied; then [ -z "\${STUB_ID_AFTER_RC:-}" ] || exit "\$STUB_ID_AFTER_RC"; [ -z "\${STUB_OTHER_DATA:-}" ] || id=7002; fi
  echo "\$id"; exit 0 ;;
"compose version --short") echo "\${STUB_COMPOSE_VERSION-2.29.1}"; exit 0 ;;
"image inspect --format {{.Id}}"*)
  if [ -n "\${STUB_TAG_MOVES:-}" ] && [ -e "${logFile}.check" ]; then echo sha256:moved; exit 0; fi
  [ -n "\${STUB_DISTINCT_IDS:-}" ] || { echo sha256:imageid; exit 0; }; echo "sha256:id\$(printf %s "\${5%%:*}" | tr -d -)"; exit 0 ;;
"image inspect --format {{.Created}}"*platform-release-web*) echo "\${STUB_WEB_CREATED:-2026-01-02T00:00:00Z}"; exit 0 ;;
"image inspect --format {{.Created}}"*platform-release-backend*) echo 2026-01-01T00:00:00Z; exit 0 ;;
"image inspect --format"*platform-release-backend:local) echo "\${STUB_LOCAL_BACKEND_ID:-sha256:imageid}"; exit 0 ;;
"image inspect --format"*) echo sha256:imageid; exit 0 ;;
"image inspect"*) case "$*" in *"\${STUB_MISSING_IMAGE:-@@none@@}"*) exit 1 ;; esac; exit 0 ;;
*" --entrypoint sh backend -c "*)
  [ -z "\${STUB_MENU_CHECK_SIGNAL:-}" ] || { kill -s "\$STUB_MENU_CHECK_SIGNAL" "\$PPID"; exit 137; }
  prev=''; for arg in "$@"; do [ "\$prev" != -f ] || last="\$arg"; prev="\$arg"; done
  cat "\$last" >"${logFile}.check"
  [ -z "\${STUB_MENU_CHECK_ERR:-}" ] || printf '%s\\n' "\$STUB_MENU_CHECK_ERR" >&2
  exit "\${STUB_MENU_CHECK_RC:-0}" ;;
# STUB_NAMES_RC, STUB_NO_NAME ("postgres", "minio", "bucket"): Compose cannot resolve the configuration, or it lacks that name.
*" config") names "$@"
  printf 'pg=%s minio=%s bucket=%s\\n' "\$v_pg" "\$v_minio" "\$v_bucket" >>"${logFile}.config-names"
  case "\${STUB_NO_NAME:-}" in postgres) v_pg='' ;; minio) v_minio='' ;; bucket) v_bucket='' ;; esac
  printf 'name: any\\nservices:\\n  backend:\\n    environment:\\n      SMTP_PASSWORD: ${CONFIG_SECRET}\\n      STORAGE_S3_BUCKET: %s\\n' "\$v_bucket"
  printf '  minio-bootstrap:\\n    environment:\\n      STORAGE_S3_BUCKET: another-service\\nvolumes:\\n'
  [ -n "\${STUB_MINIO_UNUSED:-}" ] || printf '  release-minio-data:\\n    name: %s\\n    labels:\\n      a: b\\n' "\$v_minio"
  printf '  release-postgres-data:\\n    name: %s\\nx-logging:\\n  name: not-a-volume\\n' "\$v_pg"
  echo "config problem ${CONFIG_SECRET}" >&2
  exit "\${STUB_NAMES_RC:-0}" ;;
*" config --hash postgres" | *" config --hash minio")
  # STUB_<SVC>_SETS: which of post_start and configs the service has. The hash changes when the last file takes one away.
  [ -z "\${STUB_HASH_RC:-}" ] || { echo "\$STUB_CONFIG_ERR" >&2; exit "\$STUB_HASH_RC"; }
  prev=''; last=''; svc=''; for arg in "$@"; do [ "\$prev" != -f ] || last="\$arg"; prev="\$arg"; svc="\$arg"; done
  sets_var="STUB_\$(printf '%s' "\$svc" | tr 'a-z' 'A-Z')_SETS"; hash=h
  for set in \${!sets_var:-}; do grep -q "    \$set: !reset" "\$last" || hash="\$hash-\$set"; done
  echo "\$svc \$hash"; exit 0 ;;
# What Compose starts with the two: STUB_WITH_DATA_YAML replaces the services besides them.
*" config postgres minio") [ -z "\${STUB_HASH_RC:-}" ] || exit "\$STUB_HASH_RC"
  printf 'name: platform-api\nservices:\n%b  postgres:\n    image: p\nvolumes:\n  data: {}\n' "\${STUB_WITH_DATA_YAML-  minio:\n    image: m\n}"; exit 0 ;;
*" config postgres" | *" config minio") printf '%s' "\${STUB_CONFIG_YAML:-}"; exit 0 ;;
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
*"--entrypoint node sha256:cbackendrun "*pg-boss*) echo "\${STUB_ONEOFF_QUEUE:-49}"; exit 0 ;;
*"--entrypoint node sha256:cbackend "*pg-boss*) echo "\${STUB_BACKEND_QUEUE-30}"; exit "\${STUB_BACKEND_QUEUE_RC:-0}" ;;
"tag "*) exit 0 ;;
*" up -d --no-build") [ -z "\${STUB_UP_SIGNAL:-}" ] || kill -s "\$STUB_UP_SIGNAL" "\$PPID"; exit "\${STUB_UP_RC:-0}" ;;
*"exec -T backend node -e "*"/health/ready"*) exit "\${STUB_READY_RC:-0}" ;;
# STUB_MIGRATE_STATE: "<state> <exit code>" of the installed migrate container; a one-off exited with 0.
"inspect --format "*"{{.State.ExitCode}} cid-migrate"*) state='exited 0'; [ "$4" != cid-migrate ] || state="\${STUB_MIGRATE_STATE:-\$state}"
  out="\${3//'{{.State.Status}}'/\${state% *}}"; echo "\${out//'{{.State.ExitCode}}'/\${state#* }}"; exit 0 ;;
"inspect --format {{.Image}} cid-migrate") [ -z "\${STUB_MIGRATE_INSPECT_RC:-}" ] || exit "\$STUB_MIGRATE_INSPECT_RC"; echo sha256:cmigrate; exit 0 ;;
"inspect --format {{.Image}} cid-edge") [ -z "\${STUB_EDGE_INSPECT_RC:-}" ] || { echo; exit "\$STUB_EDGE_INSPECT_RC"; }; echo "\${STUB_EDGE_ID-sha256:cedge}"; exit 0 ;;
"inspect --format {{.Image}} cid-"*$'\\n'*) exit 1 ;;
"inspect --format {{.Image}} cid-"*) echo "sha256:c\${4#cid-}"; exit 0 ;;
"inspect --format"*) echo sha256:oldimage; exit 0 ;;
# compose start also runs the existing one-shot containers again: here minio-bootstrap still holds an old root password (#4737).
*" start backend") echo 'service "minio-bootstrap" did not complete successfully: exit 1' >&2; exit 1 ;;
# Compose names the containers in the order of their names, one-off ones too: <project>-a comes before <project>-migrate-1.
*" ps -a -q migrate") [ -z "\${STUB_MIGRATE_ONEOFF:-}" ] || echo cid-migraterun
  case " \${STUB_NO_CID:-} " in *" migrate "*) ;; *) echo cid-migrate ;; esac; exit 0 ;;
# The services by label after \`up -d\`: a created or exited container shows with \`-a\` only, a restarting one not under status=running.
# Only the project of this run has them: STUB_OTHER_RUNNING are the services of another one, which docker names unless this one is asked for.
"ps "*"{{.Label "*) [ -z "\${STUB_SERVICES_RC:-}" ] || exit "\$STUB_SERVICES_RC"
  case "$*" in *"compose.project=\${BACKUP_PROJECT:-platform-api} "*) ;; *) printf '%s\\n' \${STUB_OTHER_RUNNING:-}; case "$*" in *compose.project=*) exit 0 ;; esac ;; esac
  printf '%s\\n' postgres minio \${STUB_UP_RUNNING:-}
  case "$*" in *status=running*) ;; *) printf '%s\\n' \${STUB_UP_RESTARTING:-} ;; esac; case "$*" in "ps -a "*) printf 'backend\\nedge\\n' ;; esac
  case "$*" in *oneoff=False*) ;; *) [ -z "\${STUB_ONEOFF_RUNNING:-}" ] || echo backend ;; esac; exit 0 ;;
"start "*backend*) [ "\$2" = "\${STUB_BACKEND_NAMES-\${2%-backend-1}-backend-1}" ] || { echo "No such container: \$2" >&2; exit 1; }
  if [ -n "\${STUB_LOCK_OWNER:-}" ]; then if [ -f "\$STUB_LOCK_OWNER" ]; then echo held; else echo free; fi >>"\${STUB_LOCK_LOG:?}"; fi; exit "\${STUB_START_RC:-0}" ;;
*" stop backend"*) if [ -n "\${STUB_BLOCK_DIR:-}" ]; then : >"\$STUB_BLOCK_DIR/reached"; while [ ! -e "\$STUB_BLOCK_DIR/release" ]; do sleep 0.05; done; fi; exit 0 ;;
# minio has one bucket, without an object. STUB_BUCKET_ERR_BEFORE / STUB_BUCKET_ERR_AFTER: mc failure before/after step 3 up.
*" --entrypoint mc "*" bk/"*)
  [ -z "\${STUB_BUCKET_ERR_BEFORE:-}" ] || data_applied || { echo "mc: <ERROR> \$STUB_BUCKET_ERR_BEFORE" >&2; exit 1; }
  [ -z "\${STUB_BUCKET_ERR_AFTER:-}" ] || ! data_applied || { echo "mc: <ERROR> \$STUB_BUCKET_ERR_AFTER" >&2; exit 1; }
  case "$* " in *" bk/\${STUB_BUCKET:-platform-attachments} "*) exit 0 ;; esac; echo 'mc: <ERROR> Bucket does not exist.' >&2; exit 1 ;;
*"exec -T minio printenv "*) [ -z "\${STUB_MINIO_ENV_AFTER_RC:-}" ] || ! data_applied || exit "\$STUB_MINIO_ENV_AFTER_RC"
  case "$*" in *MINIO_ROOT_USER) echo minioadmin ;; *) echo ${SECRET} ;; esac; exit 0 ;;
*"select version from pgboss.version"*) if grep -q 'run --rm --no-deps .*migrate' "${logFile}"; then echo "\${STUB_QUEUE_AFTER-30}"; exit "\${STUB_QUEUE_AFTER_RC:-0}"; else echo "\${STUB_QUEUE_BEFORE:-30}"; fi; exit 0 ;;
*"datname='platform'"*) echo '1 0 2 0'; exit 0 ;;
*to_regclass*) printf 'core.workspaces\\ndrizzle.__drizzle_migrations\\n'; exit 0 ;;
*"union all"*) printf 'core.workspaces|1\\ndrizzle.__drizzle_migrations|2\\n'; exit 0 ;;
*"__drizzle_migrations order by id"*) [ -z "\${STUB_DB_HASHES_RC:-}" ] || exit "\$STUB_DB_HASHES_RC"; [ -z "\${STUB_DIVERGED:-}" ] || { printf 'h1\\nother\\n'; exit 0; }; printf 'h1\\nh2\\n'; exit 0 ;;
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
*"ps -a -q --filter name=^/"*-volcheck-* | *"ps -a -q --filter name=^/"*-menucheck-*)
  [ -z "\${STUB_VOLCHECK_PS_RC:-}" ] || exit "\$STUB_VOLCHECK_PS_RC"
  [ -z "\${STUB_VOLCHECK_STILL_LISTED:-}" ] || echo cid-volcheck
  exit 0 ;;
*"ps -q --filter label=com.docker.compose.project="*"service=migrate"*) [ -e "\${STUB_MIGRATE_RUNNING:-@@none@@}" ] && echo cid-migrate-run; exit 0 ;;
"stop platform-api-"*) shift; printf '%s\\n' "$@" >>"${logFile}.stopped"; exit 0 ;;
"rm -fv "*-volcheck-* | "rm -fv "*-menucheck-*) # docker can finish creating the container after its client was killed: the first try finds nothing
  if [ -n "\${STUB_VOLCHECK_RM_RC:-}" ]; then exit "\$STUB_VOLCHECK_RM_RC"; fi
  if [ -n "\${STUB_VOLCHECK_RM_EMPTY:-}" ]; then exit 0; fi
  if [ -e "${logFile}.late" ]; then echo "\$3"; else : >"${logFile}.late"; fi; exit 0 ;;
"stop cid-migrate-run"*) [ -n "\${STUB_MIGRATE_STUCK:-}" ] || rm -f "\${STUB_MIGRATE_RUNNING:-@@none@@}"; exit 0 ;;
*"run --rm --no-deps "*migrate*)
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
// Every printed command names the data itself: the env file and the shell can say something else where it is run (#4787).
const values = (pg = DEFAULT_PG, minio = DEFAULT_MINIO, bucket = 'platform-attachments') =>
  `RELEASE_POSTGRES_VOLUME=${pg} RELEASE_MINIO_VOLUME=${minio} STORAGE_S3_BUCKET=${bucket} `;
// Every compose start command in a script's output; its paths can be shell-escaped (`/a\;b/env`). Compose 5.8.0 asks on
// stdin whether to delete a volume with a changed definition, so each one must close it (#4787); returned without that ending.
const STDIN_CLOSED = ' </dev/null';
const printedStarts = (err) =>
  [
    ...err.matchAll(
      /docker compose -p ((?!docker compose)(\\.|[^\\;&\n]))* up -d(\\.|[^\\;&\n])*/g,
    ),
  ].map(({ 0: command, index }) => {
    assert.match(
      err.slice(0, index),
      command.includes('--env-file <')
        ? /RELEASE_POSTGRES_VOLUME=<volume used before> RELEASE_MINIO_VOLUME=<volume used before> STORAGE_S3_BUCKET=<bucket used before> $/
        : / STORAGE_S3_BUCKET=\S+ $/,
    );
    assert.ok(
      command
        .replace(/\.$| $/, '')
        .endsWith(STDIN_CLOSED), // a blank when `&&` follows
      `stdin stays open: ${command}`,
    );
    return command.replace(STDIN_CLOSED, '').trimEnd();
  });
// What an operator pastes: a printed line from the names of the data to its end, `&&` part and stdin included.
const printedLines = (err) =>
  (err.match(/RELEASE_POSTGRES_VOLUME=.*$/gm) ?? []).filter((line) => / up -d |\bbash /.test(line));
const SHELL_NOTE =
  'Any other value that you gave only in the shell (a password, a port) must be given again when you run them in another shell.';
// How to stop backend and edge before a restore: never through compose, which reads its files again.
const STOP_BY_NAME = 'docker stop platform-api-backend-1 platform-api-edge-1';
const STOP_FIND =
  'docker stop <the names of the backend and edge containers, no others>. To find them: docker ps -a --filter label=com.docker.compose.project=platform-api --filter label=com.docker.compose.oneoff=False --format \'{{.Label "com.docker.compose.service"}} {{.Names}}\'';
// A failed upgrade that found the backend stopped (#4731) prints one block, and nothing that leads to the previous images
// on this database: no command, and no sentence or runbook section that gives one.
const STOPPED = { STUB_BACKEND_STOPPED: '1' };
// `backup`: the backup of this run was done. `settled`: false when the lock is kept, because its work may still run.
const HEADING = 'The backend was not running when the script started';
const POINTER = `This run migrated nothing. Whether the installation may be started as it was: backup-restore-upgrade.md, «${HEADING}».\n`;
const GO_BACK =
  'Go back: restore a backup of the volumes this project uses now into a new project with the images its manifest.json names, newest first. restore.sh refuses a backup whose database does not fit those images; then take the one before it.\n';
// `start`: the migrate job had finished, so the way on is the start of the new release, in the last line, and no rerun.
const assertStoppedBlock = (output, { backup, settled = true, start = false }) => {
  const way =
    /^\[upgrade\] {4}To go on with the new release, correct the cause, then start it: .*\n/m;
  assert.equal(way.test(output), start, output);
  if (start) assert.match(printedStarts(output).join('\n'), /^\S.* up -d --no-build$/, output);
  const err = output.replace(way, '');
  assert.deepEqual(printedStarts(err), []);
  for (const lead of [
    /To start the previous backend image|start the previous release|start backend|docker start|To serve again/,
    /follow backup-restore-upgrade\.md, Job queue schema version|update pgboss\.version/,
    /mv -f|move :local back|Rollback: restore|Do NOT start/,
  ])
    assert.doesNotMatch(err, lead);
  const ts = err.match(/rollback images: platform-release-backend:pre-(\S+) /)?.[1];
  assert.equal(ts === undefined, err.includes('WARNING: no backend container found'), err);
  const tags = ['backend', 'migrate', 'web']
    .map((n) => `docker tag platform-release-${n}:pre-${ts} platform-release-${n}:local`)
    .join('; ');
  const [, root, dir] = err.match(/BACKUP_ROOT=(\S+) bash \S+\/restore\.sh (\S+) --project /) ?? [];
  if (backup) assert.equal(dir, join(root, readdirSync(root).sort().at(-1)), err);
  const at = [
    'The backend was not running when this run started',
    ...(start ? [] : ['Go on: ']),
    GO_BACK,
    ...(backup ? ['   The backup of this run:\n', 'If using a decl', 'Also clear or'] : []),
    ...(backup && ts ? [`image rollback: ${tags}\n`] : []),
    ...(backup ? ['scripts/backup/restore.sh '] : []),
    ...(settled ? ['UPGRADE STOPPED (exit '] : []),
    ...(settled && !backup ? [POINTER] : []),
  ].map((text) => {
    assert.equal(err.split(text).length, 2, `once: ${text}\n${err}`);
    return err.indexOf(text);
  });
  const sorted = at.toSorted((a, b) => a - b);
  assert.deepEqual(at, sorted, err);
  assert.equal(err.includes('scripts/backup/restore.sh '), backup, err);
  assert.equal(err.split('Go back: ').length, 2, err);
  assert.equal(/upgrade\.sh again/.test(err), !start, err);
  assert.equal(err.split('This run migrated nothing.').length, settled && !backup ? 2 : 1, err);
  assert.equal(err.includes('image rollback: docker tag'), backup && ts !== undefined, err);
};
// The one way to start the stopped backend container alone (#4737): `compose start backend` runs the one-shot containers too.
const START_BACKEND = /^start platform-api-backend-1$/;
const assertStartsContainer = (err) => {
  assert.match(err, /restart the existing container: docker start platform-api-backend-1$/m);
  assert.doesNotMatch(err, /start backend/);
};
// A project in compose compatibility mode: docker names its container with underscores.
const COMPAT = { BACKUP_PROJECT: 'review_stack', STUB_BACKEND_NAMES: 'review_stack_backend_1' };
const NAME_QUERY =
  'ps -a --filter label=com.docker.compose.project=review_stack --filter label=com.docker.compose.service=backend --filter label=com.docker.compose.oneoff=False --format {{.ID}} {{.Names}} {{.State}}';
// A one-off `run` container of the backend that keeps running.
const ONEOFF = { ...COMPAT, STUB_ONEOFF_RUNNING: '1' };
// One that is left over next to (or without) the service container, still running or exited.
const ONEOFFS = [
  ['running', { STUB_ONEOFF_RUNNING: '1' }],
  ['exited', { STUB_ONEOFF_EXITED: '1' }],
];
// Which image the installed migrate container gives. A one-off `run` container never gives one: it can come first by name, exit
// with 0 and hold an image that migrated nothing. [name, env, tagged by the upgrade, recorded as it is, why there is no tag]
const MIGRATE_ONEOFF = { STUB_MIGRATE_ONEOFF: '1' };
const MIGRATES = [
  ['a one-off next to the installed one', MIGRATE_ONEOFF, true, true],
  [
    'only a one-off',
    { ...MIGRATE_ONEOFF, STUB_NO_CID: 'migrate' },
    false,
    false,
    'there is no installed migrate container',
  ],
  ['none', { STUB_NO_CID: 'migrate' }, false, false, 'there is no installed migrate container'],
  [
    'several',
    { ...MIGRATE_ONEOFF, STUB_EXTRA: 'migrate:exited' },
    false,
    false,
    'there are several migrate containers (platform-api-migrate-2, platform-api-migrate-1), and nothing tells which one is installed',
  ],
  [
    'docker cannot answer',
    { ...MIGRATE_ONEOFF, STUB_MIGRATE_PS_RC: '1' },
    false,
    false,
    'could not ask docker for the migrate container',
  ],
  [
    'its image cannot be read',
    { ...MIGRATE_ONEOFF, STUB_MIGRATE_INSPECT_RC: '1' },
    false,
    false,
    'the image of the migrate container platform-api-migrate-1 could not be read',
  ],
  [
    'the installed one exited with 1',
    { ...MIGRATE_ONEOFF, STUB_MIGRATE_STATE: 'exited 1' },
    true,
    false,
  ],
  [
    'the installed one never ran',
    { ...MIGRATE_ONEOFF, STUB_MIGRATE_STATE: 'created 0' },
    true,
    false,
  ],
];
const assertNamedBeforeStop = (calls) => {
  const reads = calls.filter((c) => /^ps .*service=backend/.test(c));
  // The nested backup of an upgrade asks again after the stop, and finds nothing running.
  assert.deepEqual([...new Set(reads)], [NAME_QUERY], calls.join('\n'));
  const stop = calls.findIndex((c) => / stop backend$/.test(c));
  assert.ok(calls.indexOf(NAME_QUERY) < stop, calls.join('\n'));
};
const assertUnnamedRefused = (go) => {
  for (const [env, says] of [
    [
      { STUB_BACKEND_NAMES: 'review_stack_backend_1\\nreview_stack_backend_2' },
      /found: review_stack_backend_1, review_stack_backend_2; nothing was stopped by this script/,
    ],
    [
      { STUB_PS_RC: '1' },
      /could not read the backend state .*; nothing was stopped by this script/,
    ],
  ]) {
    const r = go({ ...COMPAT, ...env });
    assert.equal(r.code, 1, r.err);
    assert.match(r.err, says);
    assert.doesNotMatch(r.err, /docker start/);
    assert.ok(!r.calls.some((c) => / stop |^start |^tag |pg_dump/.test(c)), r.log);
    assert.deepEqual(readdirSync(r.root), []);
  }
};
// The explicit migrate job. Only upgrade.sh asks it to raise the job queue schema version (docker-migrate-entrypoint.sh).
const MIGRATE_RUN = /run --rm --no-deps (-e \S+ )?migrate/;
const RAISE = 'RAISE_JOB_QUEUE_VERSION';

describe('upgrade.sh ordering (stub docker)', () => {
  function go(
    extraEnv = {},
    { envName = 'env', composeFile = COMPOSE, secretEnv = '', trace = false, input } = {},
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
      input !== undefined ? { input } : {},
    );
    const calls = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
    const checkImage = existsSync(`${log}.check`) ? readFileSync(`${log}.check`, 'utf8') : null;
    return {
      ...r,
      calls,
      argv: existsSync(log) ? readArgv(log) : [],
      orphans: existsSync(log) ? readFileSync(`${log}.orphans`, 'utf8').trim().split('\n') : [],
      checkImage,
      probeFile: (svc) =>
        existsSync(`${log}.probe.${svc}`) ? readFileSync(`${log}.probe.${svc}`, 'utf8') : null,
      bin,
      root,
      envFile,
      // The names that Compose resolved for each `up`, and for each reading of the configuration.
      upVolumes: () => readFileSync(`${log}.up-volumes`, 'utf8').trimEnd().split('\n'),
      configNames: () => readFileSync(`${log}.config-names`, 'utf8').trimEnd().split('\n'),
      volumes: () =>
        ['postgres', 'minio'].map((svc) => readFileSync(`${log}.${svc}.volume`, 'utf8').trim()),
      log: calls.join('\n'),
    };
  }
  // Runs a printed line as it is, in a shell that has nothing of the run but the stub tools. Only the project name to choose is filled in.
  const inNewShell = (r, line) =>
    run('bash', ['-c', line.replace('<new-project>', 'restored')], {
      PATH: `${r.bin}:${process.env.PATH}`,
      STUB_BUCKET: 'in-use-bucket',
    });
  // The compose command the operator is told to run, with the values of this run (CI--16).
  const dcCmd = (envFile, rest) =>
    `${values()}docker compose -p platform-api --env-file ${envFile} -f ${COMPOSE} ${rest}`;
  const idx = (calls, re) => calls.findIndex((c) => re.test(c));
  // Any way to start the backend: `docker start` of its container, `compose start backend`, or `up -d` that names backend (with or without --no-deps) or names nothing. Not the one of the data services.
  const startsBackend = (c) =>
    /(^| )start (backend|\S+[-_]backend[-_]1)$/.test(c) ||
    (/ up -d/.test(c) &&
      !/ --wait postgres minio$/.test(c) &&
      (/(^| )backend( |$)/.test(c) || !/--no-deps/.test(c)));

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
  for (const [state, env] of [
    ['absent', { STUB_BACKEND_NAMES: '' }],
    ['stopped from the start', STOPPED],
    ['running', {}],
  ])
    test(`#4737: a running one-off container, service container ${state}: the upgrade and its nested backup finish`, () => {
      const r = go({ ...ONEOFF, ...env });
      assert.equal(r.code, 0, r.err);
      assert.ok(!r.calls.some((c) => c.startsWith('start ')), r.log);
      // Only the upgrade stops it: its nested backup finds nothing running.
      assert.equal(r.calls.filter((c) => / stop backend$/.test(c)).length, 1, r.log);
      const failed = go({ ...ONEOFF, ...env, STUB_DUMP_RC: '3' });
      assert.equal(failed.code, 1, failed.err);
      if (state === 'running') assert.match(failed.err, /: docker start review_stack_backend_1$/m);
      else assertStoppedBlock(failed.err, { backup: false });
    });
  test('a failed migrate job that moved the job queue schema: the version is read again, not remembered', () => {
    const r = go({ STUB_MIGRATE_RC: '1', STUB_QUEUE_AFTER: '49' });
    assert.equal(r.code, 1, r.err);
    assert.match(r.err, /from version 30 to 49/);
    assert.equal(r.err.split('update pgboss.version set version = 30').length - 1, 1, r.err);
  });
  describe('the job queue schema version of the database against the installed backend image', () => {
    const readsBackend = (c) => /^run .*--entrypoint node sha256:cbackend .*pg-boss/.test(c);
    const assertUntouched = (r) => {
      assert.equal(r.code, 1, r.err);
      assert.match(r.err, /REFUSING: .*[Nn]othing was stopped/s);
      assert.equal(idx(r.calls, / stop |^tag |pg_dump|(^| )start \S*backend/), -1, r.log);
      assert.equal(idx(r.calls, MIGRATE_RUN), -1, r.log);
      assert.equal(r.calls.findIndex(startsBackend), -1, r.log);
      assert.deepEqual(readdirSync(r.root), []);
      assert.deepEqual(printedStarts(r.err), []);
    };
    for (const pins of [false, true]) {
      test(`database newer (${pins ? 'pin file' : 'no pin file'}): refused, with the commands that put the number back`, () => {
        const dir = tmp();
        const composeFile = join(dir, 'docker-compose.production.yml');
        copyFileSync(COMPOSE, composeFile);
        const pinFile = join(dir, 'docker-compose.restore-platform-api.yml');
        if (pins) writeFileSync(pinFile, 'services: {}\n');
        const r = go({ STUB_QUEUE_BEFORE: '49', STUB_BACKEND_QUEUE: '30' }, { composeFile });
        assertUntouched(r);
        const dc = `${values()}docker compose -p platform-api --env-file ${r.envFile} -f ${composeFile}${pins ? ` -f ${pinFile}` : ''}`;
        const steps = [
          `${dc} stop backend\n`,
          `${dc} exec -T postgres psql -U postgres -d platform -c 'update pgboss.version set version = 30'\n`,
          `upgrade.sh local --project platform-api --env-file ${r.envFile} --compose-file ${composeFile}\n`,
        ].map((text) => r.err.indexOf(text));
        assert.ok(steps[0] >= 0 && steps[0] < steps[1] && steps[1] < steps[2], r.err);
      });
    }
    test('database newer, with an override file: every printed command keeps it, the rerun too', () => {
      const override = join(tmp(), 'site override.yml');
      writeFileSync(override, 'services: {}\n');
      const r = go({
        STUB_QUEUE_BEFORE: '49',
        STUB_BACKEND_QUEUE: '30',
        BK_COMPOSE_OVERRIDE: override,
      });
      assertUntouched(r);
      const quoted = override.replace(' ', '\\ ');
      const steps = r.err.split('\n').filter((line) => /^\S* *[123]\. /.test(line));
      assert.equal(steps.length, 3, r.err);
      for (const line of steps.slice(0, 2)) assert.ok(line.includes(` -f ${quoted} `), line);
      assert.ok(steps[2].includes(` BK_COMPOSE_OVERRIDE=${quoted} BACKUP_ROOT=`), steps[2]);
    });
    test('database older: refused, previous images first, no statement', () => {
      const r = go({ STUB_QUEUE_BEFORE: '30', STUB_BACKEND_QUEUE: '49' });
      assertUntouched(r);
      assert.match(r.err, /cannot start on this database/);
      assert.match(r.err, /Put the previous images back first/);
      assert.match(r.err, /backup-restore-upgrade\.md, Job queue schema version/);
      assert.doesNotMatch(r.err, /update pgboss/);
    });
    test('equal: read without a network from the image of the container, before the stop, and the upgrade goes on', () => {
      for (const version of ['30', '49']) {
        const r = go({
          STUB_QUEUE_BEFORE: version,
          STUB_BACKEND_QUEUE: version,
          STUB_QUEUE_AFTER: '49',
        });
        assert.equal(r.code, 0, r.err);
        const read = r.calls.findIndex(readsBackend);
        assert.ok(read >= 0 && read < idx(r.calls, /^tag /), r.log);
        assert.match(r.calls[read], /--pull never --network none /);
      }
    });
    for (const [name, env] of [
      ['the image cannot be run', { STUB_BACKEND_QUEUE_RC: '1' }],
      ['the image names no version', { STUB_BACKEND_QUEUE: '' }],
      ['the answer is no whole number', { STUB_BACKEND_QUEUE: 'undefined' }],
    ]) {
      test(`unreadable (${name}): refused`, () => {
        const r = go(env);
        assertUntouched(r);
        assert.match(r.err, /could not read the job queue schema version .*backend image/);
      });
    }
    test('no backend container: nothing to compare, the upgrade goes on', () => {
      const r = go({ STUB_NO_CID: 'backend', STUB_QUEUE_BEFORE: '49', STUB_QUEUE_AFTER: '49' });
      assert.equal(r.code, 0, r.err);
      assert.equal(r.calls.findIndex(readsBackend), -1, r.log);
    });
  });
  for (const [name, env] of [
    ['the read fails', { STUB_QUEUE_AFTER_RC: '1' }],
    ['the read returns nothing', { STUB_QUEUE_AFTER: '' }],
    ['the read returns no whole number', { STUB_QUEUE_AFTER: '4x' }],
  ]) {
    test(`job queue schema version unknown after the migration (${name}): said so, and it stops nothing`, () => {
      for (const migrateRc of ['0', '1']) {
        const r = go({ ...env, STUB_MIGRATE_RC: migrateRc });
        assert.equal(String(r.code), migrateRc, r.err);
        assert.equal(r.calls.some(startsBackend), migrateRc === '0', r.log);
        assert.match(r.err, /job queue schema version is unknown .*it was 30 before/);
        assert.ok(
          r.err.includes(
            dcCmd(
              r.envFile,
              "exec -T postgres psql -U postgres -d platform -c 'select version from pgboss.version'",
            ),
          ),
          r.err,
        );
        assert.match(r.err, /backup-restore-upgrade\.md, Job queue schema version/);
        assert.doesNotMatch(r.err, /set version =|from version 30 to/);
      }
    });
  }
  // A one-off `run` container that is left over: newest, so docker names it first, and it runs another image.
  for (const [oneoff, left] of ONEOFFS)
    for (const [service, env] of [
      ['running', {}],
      ['stopped', STOPPED],
      ['absent', { STUB_BACKEND_NAMES: '' }],
    ])
      test(`one-off backend ${oneoff}, service container ${service}: compared, tagged and recorded is the service image (#4759)`, () => {
        const installed = service !== 'absent';
        const r = go({ ...left, ...env });
        assert.equal(r.code, 0, r.err);
        assert.doesNotMatch(r.log, /cbackendrun/);
        const tags = r.calls.filter((c) => c.includes(' platform-release-backend:pre-'));
        assert.equal(tags.length, installed ? 1 : 0, r.log);
        if (installed) assert.match(tags[0], /^tag sha256:cbackend /);
        assert.ok(
          manifestOf(r.root).includes(`"backend": "${installed ? 'sha256:cbackend' : ''}"`),
          manifestOf(r.root),
        );
        // The database fits only the one-off container: that is no installed pair.
        const other = go({ ...left, ...env, STUB_QUEUE_BEFORE: '49', STUB_QUEUE_AFTER: '49' });
        assert.equal(other.code, installed ? 1 : 0, other.err);
        if (installed)
          assert.match(other.err, /is 49, but the installed .* sha256:cbackend needs 30/);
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
  for (const [name, env, names] of [
    [
      'a running and a stopped backend',
      { STUB_EXTRA: 'backend:exited' },
      'platform-api-backend-2, platform-api-backend-1',
    ],
    [
      'two stopped backends',
      { ...STOPPED, STUB_EXTRA: 'backend:exited' },
      'platform-api-backend-2, platform-api-backend-1',
    ],
    ['two edges', { STUB_EXTRA: 'edge:running' }, 'platform-api-edge-2, platform-api-edge-1'],
    [
      'a running and a stopped edge',
      { STUB_EXTRA: 'edge:exited' },
      'platform-api-edge-2, platform-api-edge-1',
    ],
  ])
    test(`${name}: refused before any stop, with their names (#4759)`, () => {
      const r = go(env);
      assert.equal(r.code, 1, r.err);
      assert.ok(r.err.includes(`containers (${names})`), r.err);
      assert.match(r.err, /REFUSING: .*Nothing was stopped/);
      assert.equal(idx(r.calls, / stop |^tag |pg_dump/), -1, r.log);
      assert.deepEqual(readdirSync(r.root), []);
    });
  for (const [name, env] of [
    ['docker fails', { STUB_EDGE_PS_RC: '1' }],
    ['its image cannot be read', { STUB_EDGE_INSPECT_RC: '1' }],
  ])
    test(`an edge that cannot be read (${name}) is not reported as absent (#4759)`, () => {
      const r = go(env);
      assert.equal(r.code, 0, r.err);
      assert.doesNotMatch(r.err, /no edge container/);
      assert.match(r.err, /WARNING: .*edge.* could not be read; no :pre-\S+ rollback tag/);
    });

  for (const [name, env, tagged, asItIs, why] of MIGRATES)
    for (const fits of [false, true])
      test(`migrate container, ${name}; the compared image ${fits ? 'fits' : 'does not fit'} the journal: rollback tag and nested backup (#4759)`, () => {
        const r = go({ ...env, ...(fits ? { STUB_TWO_TAGS: '1' } : {}) });
        assert.equal(r.code, 0, r.err);
        assert.doesNotMatch(r.log, /cmigraterun/);
        const tags = r.calls.filter((c) => /^tag \S+ platform-release-migrate:pre-/.test(c));
        assert.deepEqual(
          tags.map((c) => c.split(' ')[1]),
          tagged ? ['sha256:cmigrate'] : [],
        );
        const warned = r.err.split('\n').filter((l) => /WARNING: .*the migrate image/.test(l));
        assert.equal(warned.length, tagged ? 0 : 1, r.err);
        if (why) assert.ok(warned[0].includes(`WARNING: ${why}; no :pre-`), r.err);
        assert.equal(r.err.includes('(no migrate image)'), !tagged, r.err);
        const id = asItIs ? 'sha256:cmigrate' : fits ? 'sha256:imageid' : '';
        const m = manifestOf(r.root);
        assert.ok(m.includes(`"migrate": "${id}"`), m);
        // The nested backup compares the rollback tag, or without one the name that was installed.
        const compared = r.calls.filter((c) =>
          /--entrypoint cat platform-release-migrate:/.test(c),
        );
        assert.equal(compared.length, asItIs ? 0 : 1, r.log);
        if (!asItIs) assert.equal(compared[0].includes('migrate:pre-'), tagged, compared[0]);
      });

  // Changed settings of postgres or minio: `up` recreates their containers unless it is told not to.
  describe('data services whose settings changed (#4759)', () => {
    const CHANGED = { STUB_DATA_CHANGED: '1' };
    const recreated = (r) => r.calls.filter((c) => c.startsWith('recreated ')).length;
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
      dcCmd(r.envFile, 'up -d --no-deps --wait postgres minio').replace(values(), ''); // as printedStarts gives it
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

  describe('data volume identity check before stop (#4787)', () => {
    const ENV_SECRET = 'env-secret-sentinel-4787';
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
    const escM = (s) => s.replace(/\\/g, '\\134').replace(/ /g, '\\040').replace(/\t/g, '\\011');
    const probeOut = (entries, mounts, { end = true } = {}) => {
      const sLines = entries.map(
        ({ d, id = '10:100', birth = 1000, empty = 0 }) => `S\t${d}\t${id}\t${birth}\t${empty}`,
      );
      const mLines = [
        '21 1 8:1 / / rw,relatime - ext4 /dev/sda1 rw',
        ...mounts.map(
          ({ m, dev = '8:2', root = '/vol/0', opts = 'rw,relatime', fs = 'ext4' }, i) =>
            `${22 + i} 21 ${dev} ${escM(root)} ${escM(m)} ${opts} - ${fs} /dev/sda2 rw`,
        ),
      ];
      return `${sLines.join('\n')}\nM\n${mLines.join('\n')}\n${end ? 'END\n' : ''}`;
    };

    const assertRefusedUntouched = (r) => {
      assert.notEqual(r.code, 0, r.err);
      assert.equal(
        idx(r.calls, / stop | up -d|(^| )start |^tag |pg_dump|volume create/),
        -1,
        r.log,
      );
      assert.equal(idx(r.calls, MIGRATE_RUN), -1, r.log);
      assert.equal(idx(r.calls, / run .*--entrypoint sh backend -c /), -1, r.log);
      assert.equal(r.calls.findIndex(startsBackend), -1, r.log);
      assert.deepEqual(readdirSync(r.root), []);
      assert.doesNotMatch(r.out + r.err, new RegExp(ENV_SECRET));
      assert.doesNotMatch(r.log, new RegExp(ENV_SECRET));
    };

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

    // The real containers after each start, against what was recorded before the stop: `volumes_from` can attach other data
    // than the check container had. AT_DATA: step 3; AT_LAST: the data services of step 5; AT_END: after the last `up`.
    const AT = { minio: '/data', postgres: '/var/lib/postgresql/data' };
    const attached = (svc, root) =>
      probeOut([{ d: AT[svc], id: '10:999' }], [{ m: AT[svc], root }]);
    const UP_DATA = / up -d --wait postgres minio$/;
    const UP_LAST_DATA = / up -d --no-build --wait postgres minio$/;
    const UP_LAST = / up -d --no-build$/;
    const assertMoved = (r, svc, code = 1) => {
      assert.equal(r.code, code, r.err);
      assert.doesNotMatch(r.err, /UPGRADE OK/);
      assert.match(
        r.err,
        new RegExp(`${svc} after its start: ${AT[svc]} is not what was attached`),
      );
      assert.match(
        r.err,
        new RegExp(`Recorded before the stop: volume platform-api_${svc} .*mounted from /vol/0`),
      );
      assert.match(r.err, /Attached now: mounted from \/old-copy/);
      assert.doesNotMatch(r.log + r.err, /volume rm|rm -v/);
      const at = [
        'Do NOT start platform-api',
        '   1. Name the volumes',
        '   2. Recreate postgres and minio',
        '   3. Only when that command has succeeded',
        'restore the verified backup of this run',
      ].map((text) => r.err.indexOf(text));
      assert.ok(at[0] >= 0, r.err);
      assert.deepEqual(
        at,
        at.toSorted((a, b) => a - b),
        r.err,
      );
      assert.match(
        printedStarts(r.err)[0],
        / up -d --force-recreate --always-recreate-deps --wait postgres minio$/,
      );
    };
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
    for (const svc of ['postgres', 'minio']) {
      const SVC = svc.toUpperCase();
      test(`${svc} on other data after the start of step 3 (volumes_from): stops before the migration`, () => {
        const r = go({ [`STUB_${SVC}_AT_DATA`]: attached(svc, '/old-copy') });
        assertMoved(r, svc);
        assert.ok(idx(r.calls, UP_DATA) >= 0, r.log);
        assert.equal(idx(r.calls, MIGRATE_RUN), -1, r.log);
        assert.equal(r.calls.findIndex(startsBackend), -1, r.log);
        assert.match(r.err, /did not change or remove the volumes that were in use before/);
      });
      test(`${svc} on other data after the data services of step 5: the backend is not started`, () => {
        const r = go({ [`STUB_${SVC}_AT_LAST`]: attached(svc, '/old-copy') });
        assertMoved(r, svc);
        assert.ok(idx(r.calls, UP_LAST_DATA) > idx(r.calls, MIGRATE_RUN), r.log);
        assert.equal(r.calls.findIndex(startsBackend), -1, r.log);
        assert.match(r.err, /The migrate job of this run finished on the recorded data/);
        assert.doesNotMatch(r.err, /serve again without upgrading|docker start /);
        assert.match(printedStarts(r.err)[1], UP_LAST);
        // Files of another name in step 2 have to be named in step 3 too: its command holds those of this run.
        assert.match(
          r.err,
          /The commands of steps 2 and 3 hold the -f files .* name that one in both\./,
        );
      });
      test(`${svc} on other data after the last up: the backend is stopped and the run fails`, () => {
        const r = go({ [`STUB_${SVC}_AT_END`]: attached(svc, '/old-copy') });
        assertMoved(r, svc);
        assert.ok(idx(r.calls, /^stop cid-backend$/) > idx(r.calls, UP_LAST), r.log);
        assert.equal(idx(r.calls, /health\/ready/), -1, r.log);
        assert.match(r.err, /The backend is stopped\. What it wrote after a start of this run/);
      });
      // An `up` that fails or is interrupted can have moved the data as well as a finished one.
      for (const [name, code, env] of [
        [
          'fails',
          1,
          {
            DATA: { STUB_DATA_RC: '1' },
            LAST: { STUB_DATA_LAST_RC: '1' },
            END: { STUB_UP_RC: '1' },
          },
        ],
        [
          'is interrupted',
          143,
          {
            DATA: { STUB_DATA_SIGNAL: 'TERM' },
            LAST: { STUB_LAST_SIGNAL: 'TERM' },
            END: { STUB_UP_SIGNAL: 'TERM' },
          },
        ],
        [
          'is compared when a signal comes',
          143,
          {
            DATA: { STUB_VERIFY_SIGNAL: 'DATA' },
            LAST: { STUB_VERIFY_SIGNAL: 'LAST' },
            END: { STUB_VERIFY_SIGNAL: 'END' },
          },
        ],
      ])
        for (const at of ['DATA', 'LAST', 'END'])
          for (const start of [{}, STOPPED])
            test(`${svc} on other data after an up that ${name} (${at}, backend ${start === STOPPED ? 'stopped' : 'running'} at the start): the same comparison and way back`, () => {
              const r = go({
                ...env[at],
                ...start,
                [`STUB_${SVC}_AT_${at}`]: attached(svc, '/old-copy'),
              });
              assertMoved(r, svc, code);
              assert.match(r.err, /or the start of postgres or minio failed, in this order/);
              assert.equal(idx(r.calls, MIGRATE_RUN) >= 0, at !== 'DATA', r.log);
              assert.equal(r.calls.findIndex(startsBackend) >= 0, at === 'END', r.log);
              if (at !== 'DATA')
                assert.ok(idx(r.calls, /^stop cid-backend$/) > idx(r.calls, UP_LAST), r.log);
              // The way on comes after the way back only.
              assert.equal(printedStarts(r.err).length, at === 'DATA' ? 1 : 2, r.err);
              assert.doesNotMatch(r.err, /To go on with the new release|stays up/);
            });
      test(`${svc}: without a whole record of what was attached no start counts as confirmed`, () => {
        for (const how of ['gone', 'empty', 'cut', 'endfirst']) {
          // Other data after that start: nothing to compare it with must not read as the same.
          const r = go({
            TMPDIR: tmp(),
            STUB_BREAK_REC: `${svc} ${how}`,
            [`STUB_${SVC}_AT_DATA`]: attached(svc, '/old-copy'),
          });
          assert.equal(r.code, 1, `${how}\n${r.err}`);
          assert.match(
            r.err,
            new RegExp(`${svc} after its start: the record of what was attached`),
          );
          assert.equal(idx(r.calls, MIGRATE_RUN), -1, r.log);
          assert.match(r.err, /Do NOT start platform-api/);
        }
      });
      test(`${svc}: a record that goes away while the mounts are read does not make other data pass`, () => {
        for (const how of ['gone', 'empty'])
          for (const at of ['DATA', 'LAST', 'END'])
            assertMoved(
              go({
                TMPDIR: tmp(),
                STUB_REC_WHILE_READ: how,
                [`STUB_${SVC}_AT_${at}`]: attached(svc, '/old-copy'),
              }),
              svc,
            );
      });
      test(`${svc} on other data after a last up that made several backends: all of them are stopped`, () => {
        const r = go({
          STUB_LATE_EXTRA: 'backend:running',
          [`STUB_${SVC}_AT_END`]: attached(svc, '/old-copy'),
        });
        assertMoved(r, svc);
        const stop = r.calls.find((c) => /^stop /.test(c)) ?? '';
        assert.deepEqual(stop.split(' ').slice(1).sort(), [
          'platform-api-backend-1',
          'platform-api-backend-2',
        ]);
        assert.match(r.err, /The backend is stopped\. What it wrote after a start of this run/);
      });
      test(`${svc}: mounts that cannot be read after a start stop the run`, () => {
        for (const at of ['DATA', 'LAST', 'END']) {
          const r = go({ [`STUB_${SVC}_AT_${at}`]: 'unreadable' });
          assert.equal(r.code, 1, r.err);
          assert.match(r.err, new RegExp(`${svc} after its start: could not read the mounts`));
          assert.doesNotMatch(r.err, /UPGRADE OK/);
          assert.equal(idx(r.calls, MIGRATE_RUN) >= 0, at !== 'DATA', r.log);
        }
      });
      test(`${svc}: a post_start hook, or a config inside the data, is refused before a check container starts`, () => {
        const probes = (r) =>
          r.calls.filter((c) => new RegExp(`-volcheck-.* sh ${svc} -c `).test(c));
        const yaml = (target) =>
          `services:\n  other:\n    configs:\n      - source: x\n        target: ${AT[svc]}/x\n  ${svc}:\n    configs:\n      - source: k\n${target ? `        target: ${target}\n` : ''}    image: i\n`;
        const hook = go({ [`STUB_${SVC}_SETS`]: 'post_start' });
        assertRefusedUntouched(hook);
        assert.match(hook.err, new RegExp(`${svc} has a post_start hook`));
        assert.deepEqual(probes(hook), []);
        for (const target of [
          `${AT[svc]}/app.conf`,
          AT[svc],
          `'${AT[svc]}/a: b'`,
          `/x/..${AT[svc]}/y`,
        ]) {
          const r = go({ [`STUB_${SVC}_SETS`]: 'configs', STUB_CONFIG_YAML: yaml(target) });
          assertRefusedUntouched(r);
          assert.match(
            r.err,
            new RegExp(`${svc} has a config or secret inside a data volume`),
            target,
          );
          assert.deepEqual(probes(r), [], target);
        }
        for (const text of ['', 'services:\n  other: {}\n'])
          assertRefusedUntouched(go({ [`STUB_${SVC}_SETS`]: 'configs', STUB_CONFIG_YAML: text }));
        for (const target of ['/etc/app.conf', '']) {
          const r = go({ [`STUB_${SVC}_SETS`]: 'configs', STUB_CONFIG_YAML: yaml(target) });
          assert.equal(r.code, 0, r.err);
          assert.equal(probes(r).length, 1, r.log);
        }
      });
      test(`${svc}: a stopped container is read with the tmpfs mounts it has below its data`, () => {
        const r = go({
          [`STUB_${SVC}`]: 'exited',
          STUB_TMPFS: `${AT[svc]}/cache /run/other`,
        });
        assert.equal(r.code, 0, r.err);
        const read = r.calls.find((c) => c.includes(`--volumes-from cid-${svc} `));
        assert.ok(read.includes(` --tmpfs ${AT[svc]}/cache --entrypoint sh `), read);
        assert.ok(read.includes(' --no-healthcheck '), read);
      });
    }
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

function writeRestoreStubFile(bin, logFile) {
  writeFileSync(
    join(bin, 'docker'),
    `#!/usr/bin/env bash
case "$*" in *"\${STUB_ON:-@@none@@}"*) eval "\$STUB_DO" ;; esac # STUB_DO runs at the call that STUB_ON names
printf '%s\\n' "$*" >>"${logFile}"
for a in "$@"; do case "$a" in *docker-compose.restore-*.yml|*docker-compose.restore-*.yml.new-*) if [ -f "$a" ]; then cp "$a" "\${STUB_CAPTURE_DIR:?}/pins.yml"; fi ;; *no-init.override.yml) [ -f "$a" ] && cp "$a" "\${STUB_CAPTURE_DIR:?}/verify.yml" ;; esac; done
case "$*" in "compose "*" -p "*)
  pins=none # did this call get the new pin file, and did the file exist?
  for a in "$@"; do case "$a" in *docker-compose.restore-*.yml.new-*) if [ -f "$a" ]; then pins=new; else pins=gone; fi ;; esac; done
  printf '%s %s\\n' "$pins" "$*" >>"\${STUB_CAPTURE_DIR:?}/compose-calls" ;;
esac
${MISSING_FILE_STUB}
case "$*" in *"run --rm --no-deps minio-bootstrap" | *" up -d --force-recreate --no-deps backend")
  echo "\${!#} \${STORAGE_S3_BUCKET-unset}" >>"\${STUB_CAPTURE_DIR:?}/buckets" ;; esac
case "$*" in *" -p "*" stop") if [ -n "\${STUB_LOCK_OWNER:-}" ]; then if [ -f "\$STUB_LOCK_OWNER" ]; then echo "stop held"; else echo "stop free"; fi >>"\${STUB_LOCK_LOG:?}"; fi ;; esac
${CONFIG_STUB}
case "$*" in *"\${STUB_TERM_ON:-@@none@@}") kill -TERM "\$PPID" ;; esac
case "$*" in *" -p "*" stop") if [ -n "\${STUB_HANG_CLEANUP_STOP:-}" ] && grep -q ' up -d' "${logFile}"; then ${HANG_UNTIL_CTRL_C}; fi ;; esac
case "$*" in
  *" stop") [ -z "\${STUB_STOP_SIGNAL:-}" ] || kill -s "\$STUB_STOP_SIGNAL" "\$PPID"; exit "\${STUB_STOP_RC:-0}" ;;
  "volume inspect "*) exit 1 ;;
  "compose version --short") echo "\${STUB_COMPOSE_VERSION-2.29.1}"; exit 0 ;;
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
    const child = spawn(
      'bash',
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
    assertStartsContainer(r.state.stderr);
    assert.match(r.state.stderr, /`up -d` would first run the NEW migrate image/);
    assert.equal(
      calls(r).findIndex((c) => MIGRATE_RUN.test(c)),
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
      STUB_QUEUE_AFTER: '49',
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
    test(`upgrade: a migrate container that cannot be stopped keeps the lock, and no start command is printed (${name})`, async () => {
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
      await waitFor(join(block, 'reached'));
      r.child.kill('SIGTERM');
      const code = await r.exited;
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
    test(`upgrade that found the backend stopped: a ${phase} that cannot be stopped keeps the lock and prints only the block (#4731)`, async () => {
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
      await waitFor(join(block, 'reached'));
      r.child.kill('SIGTERM');
      const code = await r.exited;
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
      calls(r).some((c) => START_BACKEND.test(c)),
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
      readCalls(log).some((c) => START_BACKEND.test(c)),
      'the backend was started again',
    );
    assert.equal(readFileSync(probe, 'utf8').trim(), 'held', 'restart ran while the lock was held');
    assert.deepEqual(readdirSync(maint), [], 'lock released');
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
      // reported, before the live stack stops.
      const configs = ok.calls.filter((c) => /(?<!no-init\.override\.yml .*) config$/.test(c));
      const config = `compose --env-file ${ok.envFile} -f ${ok.compose} -p platform-api config`;
      assert.deepEqual(configs, [config, config]);
      assert.ok(
        ok.calls.lastIndexOf(config) < ok.calls.findIndex((c) => c.endsWith(' stop')),
        ok.calls.join('\n'),
      );
      const { RELEASE_POSTGRES_VOLUME = 'unset', RELEASE_MINIO_VOLUME = 'unset' } = env;
      assert.equal(
        ok.configEnv,
        `pg=${RELEASE_POSTGRES_VOLUME} minio=${RELEASE_MINIO_VOLUME}\npg=${pg} minio=${minio}\n`,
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

  test('a storage account behind a profile that is off is found: the restore runs it by name (#4896)', () => {
    const r = restoreRun({ STUB_TARGET_PROFILE: '1' });
    assert.equal(r.code, 0, r.err);
  });

  for (const [name, env] of [
    ['the backend on another bucket', { STUB_TARGET_BUCKET: 'platform-attachments-site' }],
    ['the storage account on another bucket', { STUB_TARGET_ACCOUNT: 'other-bucket' }],
    ['postgres on another volume', { STUB_TARGET_PG: 'site-postgres' }],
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

// Every test above writes under a temp directory. The repository directory must look exactly as it did when the suite
// started (no pin files, no .maintenance lock directory, no stray backup).
describe('b10b FIX3 upgrade owns the restore pin file (stub docker)', () => {
  // The stub's installed containers run sha256:cbackend and sha256:cedge.
  const pinsNaming = (backend, edge = 'sha256:cedge') =>
    `# old pins\nservices:\n  backend:\n    image: ${backend}\n  minio-bootstrap:\n    image: sha256:old\n  edge:\n    image: ${edge}\n`;
  const OLD_PINS = pinsNaming('sha256:cbackend');
  function pinned(
    target,
    {
      pins = true,
      pinText = OLD_PINS,
      extraEnv = {},
      extraBin = '',
      dir = tmp(),
      envName = 'env',
      detached = false,
    } = {},
  ) {
    const bin = tmp();
    const log = join(tmp(), 'calls.log');
    writeStub(bin, log);
    const envFile = join(tmp(), envName);
    writeFileSync(
      envFile,
      'MINIO_IMAGE=site/minio:test\nPOSTGRES_PASSWORD=x\nNOTIFICATION_EMAIL_CHANNEL=mock\n',
    );
    const compose = join(dir, 'docker-compose.production.yml');
    writeFileSync(compose, 'services: {}\n');
    const pinFile = join(dir, 'docker-compose.restore-platform-api.yml');
    if (pins && !existsSync(pinFile)) writeFileSync(pinFile, pinText);
    const env = {
      PATH: `${extraBin ? `${extraBin}:` : ''}${bin}:${process.env.PATH}`,
      STUB_DISTINCT_IDS: '1',
      BACKUP_ROOT: tmp(),
      ...extraEnv,
    };
    const args = [UPGRADE, target, '--env-file', envFile, '--compose-file', compose];
    const r = run('bash', args, env, { detached });
    const calls = readCalls(log);
    const files = readdirSync(dir);
    return {
      ...r,
      calls,
      log: calls.join('\n'),
      dc: `${values()}docker compose -p platform-api --env-file ${envFile} -f ${compose} -f ${pinFile}`,
      pinFile,
      path: env.PATH,
      files,
      pins: existsSync(pinFile) ? readFileSync(pinFile, 'utf8') : null,
      pre: files.filter((f) => f.includes('.yml.pre-')),
    };
  }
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

  // A web-only rebuild whose first upgrade was interrupted after `up -d`: same backend, the edge runs another web image (#4751).
  describe('the pin file and the installed edge image (#4751)', () => {
    // A failure in step 3, one after the backup with nothing pending, and a finished upgrade.
    const threeRuns = (pinText, env) => {
      const at = (target, extraEnv) =>
        pinned(target, { pinText, extraEnv: { ...env, ...extraEnv } });
      const step3 = at('local', { STUB_DUMP_RC: '3' });
      const late = at('v2', { STUB_MIGRATE_RC: '1', STUB_TWO_TAGS: '1' });
      const done = at('v2', {});
      assert.deepEqual(
        [step3.code, late.code, done.code],
        [1, 1, 0],
        step3.err + late.err + done.err,
      );
      assertStartsContainer(step3.err);
      return { step3, late, done };
    };
    const OTHER_EDGE = { STUB_EDGE_ID: 'sha256:web2' };
    const EDGE_ONEOFF = { STUB_EDGE_ONEOFF: '1' }; // it runs sha256:cedgerun
    const NAMED = 'the release it names';
    const EARLIER = 'an earlier release (choose a backup of it that verify-backup.sh accepts)';
    const BACKEND_DIFFERS = 'the installed backend (sha256:older, installed sha256:cbackend)';
    const UNREAD =
      'cannot be compared with the installed edge: the image of its container could not be read';
    for (const [name, pinText, env, why, back, differs] of [
      [
        'only edge differs',
        OLD_PINS,
        OTHER_EDGE,
        'names other images than the installed edge (sha256:cedge, installed sha256:web2)',
        NAMED,
        true,
      ],
      [
        'backend and edge differ',
        pinsNaming('sha256:older'),
        OTHER_EDGE,
        `names other images than ${BACKEND_DIFFERS} and edge (sha256:cedge, installed sha256:web2)`,
        NAMED,
        true,
      ],
      [
        'the edge id in the pin file cannot be read',
        pinsNaming('sha256:cbackend', 'platform-release-web:local'),
        {},
        'names no edge image id that can be read',
        EARLIER,
        false,
      ],
      [
        'backend differs, the edge id in the pin file cannot be read',
        pinsNaming('sha256:older', ''),
        {},
        `names other images than ${BACKEND_DIFFERS} and names no edge image id that can be read`,
        EARLIER,
        true,
      ],
      ['the edge image cannot be read', OLD_PINS, { STUB_EDGE_ID: '' }, UNREAD, NAMED, false],
      ['docker fails on edge', OLD_PINS, { STUB_EDGE_PS_RC: '1' }, UNREAD, NAMED, false],
      ['docker inspect fails', OLD_PINS, { STUB_EDGE_INSPECT_RC: '1' }, UNREAD, NAMED, false],
      [
        'the edge container is stopped',
        OLD_PINS,
        { ...OTHER_EDGE, STUB_EDGE_STOPPED: '1' },
        'names other images than the installed edge (sha256:cedge, installed sha256:web2)',
        NAMED,
        true,
      ],
      [
        'the pin file names the image of a one-off edge container only',
        pinsNaming('sha256:cbackend', 'sha256:cedgerun'),
        { ...OTHER_EDGE, ...EDGE_ONEOFF },
        'names other images than the installed edge (sha256:cedgerun, installed sha256:web2)',
        NAMED,
        true,
      ],
    ]) {
      test(`${name}: the reason, no way back by the pin file, and a way that keeps the installed release`, () => {
        const { step3, late, done } = threeRuns(pinText, env);
        for (const [r, file] of [
          [step3, step3.pinFile],
          [late, late.pinFile],
          [done, join(dirname(done.pinFile), done.pre[0])],
        ]) {
          const line = `   restore pin file ${file} ${why}. Do NOT start platform-api with it. To go back to ${back}, restore a backup`;
          assert.equal(r.err.split(line).length, 2, `${line}\n${r.err}`);
          assert.deepEqual(printedStarts(r.err), []);
          assert.doesNotMatch(r.err, /still names the previous images|mv -f|move :local back/);
        }
        assert.match(late.err, /scripts\/backup\/restore\.sh \S+ --project <new-project>/);
        assert.equal(
          /The backup above holds the release that was/.test(late.err),
          differs,
          late.err,
        );
      });
    }
    for (const [name, pinText, env] of [
      ['both are the installed images', OLD_PINS, {}],
      ['no edge container', pinsNaming('sha256:cbackend', 'sha256:other'), { STUB_NO_CID: 'edge' }],
      ['no edge container or edge id', pinsNaming('sha256:cbackend', ''), { STUB_NO_CID: 'edge' }],
      ['only a one-off edge container', OLD_PINS, { STUB_NO_CID: 'edge', ...EDGE_ONEOFF }],
      ['a one-off edge container with another image too', OLD_PINS, EDGE_ONEOFF],
    ]) {
      test(`${name}: the pin file is a way back`, () => {
        const { step3, late, done } = threeRuns(pinText, env);
        assert.match(step3.err, /or first move :local back: docker tag /);
        assert.deepEqual(printedStarts(late.err), [`${late.dc} up -d`.replace(values(), '')]);
        assert.match(done.err, /to roll the pins back: mv -f /);
        for (const r of [step3, late, done]) assert.doesNotMatch(r.err, /Do NOT start/);
      });
    }
    // The statement serves only a start of the previous backend on this database: a pin file that is no way back leaves none.
    const queueLine = (dc, version) =>
      version
        ? `The migrate job moved the job queue schema from version 30 to 49. To start the previous backend image on this database, first run: ${dc} stop backend; ${dc} exec -T postgres psql -U postgres -d platform -c 'update pgboss.version set version = 30' (backup-restore-upgrade.md, Job queue schema version)\n`
        : `The job queue schema version is unknown (it could not be read; it was 30 before this upgrade). Before starting the previous backend image on this database, read it: ${dc} exec -T postgres psql -U postgres -d platform -c 'select version from pgboss.version'. If it is not 30, follow backup-restore-upgrade.md, Job queue schema version.\n`;
    for (const version of ['49', '']) {
      for (const [name, options, printed] of [
        ['only edge differs', { extraEnv: OTHER_EDGE }, false],
        ['backend differs', { pinText: pinsNaming('sha256:older') }, false],
        ['matching pin file', {}, true],
        ['no pin file', { pins: false, extraEnv: OTHER_EDGE }, true],
      ]) {
        test(`${name}, job queue schema 30 -> '${version}': ${printed ? 'what to do before the previous backend starts' : 'nothing about starting the previous backend'}`, () => {
          for (const [code, env] of [
            [1, { STUB_MIGRATE_RC: '1', STUB_TWO_TAGS: '1' }],
            [0, {}],
          ]) {
            const extraEnv = { ...options.extraEnv, ...env, STUB_QUEUE_AFTER: version };
            const r = pinned('v2', { ...options, extraEnv });
            assert.equal(r.code, code, r.err);
            const dc = options.pins === false ? r.dc.replace(` -f ${r.pinFile}`, '') : r.dc;
            assert.equal(r.err.split(queueLine(dc, version)).length, printed ? 2 : 1, r.err);
            if (printed) continue;
            assert.doesNotMatch(r.err, /pgboss|stop backend|job queue|previous backend image/i);
            assert.match(r.err, /Do NOT start platform-api with it\. To go back to /);
          }
        });
      }
    }
    test('only edge differs, the migrate job may still run: the version is unknown and nothing may start yet', () => {
      const running = join(tmp(), 'running');
      writeFileSync(running, '');
      const r = pinned('v2', {
        extraEnv: {
          ...OTHER_EDGE,
          STUB_MIGRATE_RC: '1',
          STUB_MIGRATE_RUNNING: running,
          STUB_MIGRATE_STUCK: '1',
          BACKUP_MAINTENANCE_DIR: tmp(), // the lock stays
        },
      });
      assert.equal(r.code, 1, r.err);
      assert.match(r.err, /is unknown \(it was 30 before this upgrade\)\. Do not start the prev/);
      assert.match(r.err, /The maintenance lock is KEPT/);
      assert.doesNotMatch(r.err, /still names the previous images|update pgboss/);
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

  // An earlier upgrade can have applied its migrations and stopped before it created the new backend container: the installed
  // backend and the pin file still name the previous release, the database is on the newer one (#4731).
  describe('the backend was not running when the upgrade started (#4731)', () => {
    const mvBin = (body) => {
      const bin = tmp();
      writeFileSync(join(bin, 'mv'), `#!/usr/bin/env bash\n${body}\n`);
      chmodSync(join(bin, 'mv'), 0o755);
      return bin;
    };
    const failingMv = () => mvBin('case "$*" in *.yml.new-*) exit 1 ;; esac\nexec /bin/mv "$@"');
    for (const [failure, env, failMv] of [
      ['migrate', { STUB_MIGRATE_RC: '1' }],
      ['up -d', { STUB_UP_RC: '1' }],
      ['mv of the pin file', {}, true],
    ]) {
      for (const pending of [0, 1]) {
        for (const version of ['30', '49', '']) {
          for (const pins of failMv ? [true] : [true, false]) {
            test(`${failure} failing, ${pending} pending, job queue schema '${version}', ${pins ? 'pin file' : 'no pin file'}: only the block`, () => {
              const r = pinned('v2', {
                pins,
                extraBin: failMv ? failingMv() : '',
                extraEnv: {
                  ...STOPPED,
                  ...env,
                  STUB_QUEUE_AFTER: version,
                  ...(pending === 0 ? { STUB_TWO_TAGS: '1' } : {}),
                },
              });
              assert.notEqual(r.code, 0, r.err);
              assert.match(r.err, new RegExp(`pending in the target image: ${pending}\\b`));
              assertStoppedBlock(r.err, { backup: true, start: failure === 'up -d' });
              assert.equal(/restore pin file \S+ is unchanged/.test(r.err), pins, r.err);
            });
          }
        }
      }
    }
    for (const target of ['local', 'v2']) {
      for (const pins of [true, false]) {
        for (const [container, env] of [
          ['a stopped backend container', {}],
          ['no backend container', { STUB_NO_CID: 'backend' }],
        ]) {
          test(`backup failure (${target}, ${pins ? 'pin file' : 'no pin file'}, ${container}): only the block`, () => {
            const r = pinned(target, { pins, extraEnv: { ...STOPPED, ...env, STUB_DUMP_RC: '3' } });
            assert.equal(r.code, 1, r.err);
            assertStoppedBlock(r.err, { backup: false });
            assert.match(r.err, /UPGRADE STOPPED \(exit 1\)/);
          });
        }
      }
    }
    for (const pins of [true, false]) {
      test(`no backend container, failure after the backup (${pins ? 'pin file' : 'no pin file'}): the block without image rollback tags`, () => {
        const r = pinned('v2', {
          pins,
          extraEnv: { ...STOPPED, STUB_NO_CID: 'backend', STUB_MIGRATE_RC: '1' },
        });
        assert.equal(r.code, 1, r.err);
        assertStoppedBlock(r.err, { backup: true });
      });
    }
    // The new release is ready and the pin file is replaced: a signal while the result is printed changes nothing (#4731).
    for (const [state, env] of [
      ['stopped', STOPPED],
      ['running', {}],
    ]) {
      for (const pins of [true, false]) {
        test(`TERM during the last version read of a successful run (backend ${state} at the start, ${pins ? 'pin file' : 'no pin file'}): still a success`, () => {
          const bin = tmp();
          const maint = tmp();
          const sent = join(bin, 'sent');
          writeFileSync(
            join(bin, 'docker'),
            `#!/usr/bin/env bash
case "$*" in
*"run --rm --no-deps "*migrate*) : >"${bin}/migrated" ;;
*"select version from pgboss.version"*)
  [ ! -e "${bin}/migrated" ] || { kill -TERM "$(sed -n 's/^pid=//p' "${maint}/platform-api.lock/owner")" && : >"${sent}"; } ;;
esac
PATH="\${PATH#*:}" exec docker "$@"
`,
          );
          chmodSync(join(bin, 'docker'), 0o755);
          const r = pinned('v2', {
            pins,
            extraBin: bin,
            extraEnv: { ...env, STUB_QUEUE_AFTER: '49', BACKUP_MAINTENANCE_DIR: maint },
          });
          assert.ok(existsSync(sent), 'the signal was sent');
          assert.equal(r.code, 0, r.err);
          assert.match(r.err, /set version = 30'[^\n]*\n.*UPGRADE OK\. Backup taken first: /);
          assert.doesNotMatch(r.err, /was not running|Rollback: restore|UPGRADE STOPPED/);
          assert.deepEqual(readdirSync(maint), [], 'the lock is released');
        });
      }
    }
    for (const [name, pinText] of [
      ['matching', OLD_PINS],
      ['other', pinsNaming('sha256:older')],
    ]) {
      test(`a signal right after the pin swap (${name} pin file): the block, with the place of the earlier pin file`, () => {
        const r = pinned('v2', {
          pinText,
          extraEnv: STOPPED,
          extraBin: mvBin(
            '/bin/mv "$@" || exit $?\ncase "$*" in *.yml.new-*) kill -TERM "$PPID" ;; esac',
          ),
        });
        assert.equal(r.code, 143, r.err);
        assertStoppedBlock(r.err, { backup: true });
        assert.ok(
          r.err.includes(
            `${r.pinFile} already names the new images; the earlier one is kept as ${join(dirname(r.pinFile), r.pre[0])}`,
          ),
          r.err,
        );
      });
    }
    test('one installation from run to run: a failed upgrade, then reruns that are refused or fail with the backend stopped', () => {
      const dir = tmp();
      const root = tmp();
      let queue = '30'; // pgboss.version, as the run before left it
      const upgrade = (extraEnv) => {
        run('sleep', ['1']); // a backup is named by the second
        const r = pinned('v2', {
          dir,
          extraEnv: {
            ...extraEnv,
            BACKUP_ROOT: root,
            STUB_QUEUE_BEFORE: queue,
            STUB_QUEUE_AFTER: '49',
          },
        });
        if (r.calls.some((c) => MIGRATE_RUN.test(c))) queue = '49';
        return { ...r, backups: readdirSync(root).sort() };
      };
      // The first run applied the migration.
      const rerun = (extraEnv = {}) => upgrade({ ...STOPPED, STUB_TWO_TAGS: '1', ...extraEnv });
      const refusedThenPutBack = (backups) => {
        const r = rerun();
        assert.equal(r.code, 1, r.err);
        const printed = r.err.match(
          /1\. .* stop backend\n.*2\. .*set version = (\d+)'\n.*3\. .*upgrade\.sh v2 /,
        );
        assert.ok(printed, r.err);
        assert.doesNotMatch(r.log, / stop backend/);
        assert.deepEqual(r.backups, backups);
        queue = printed[1];
        assert.equal(queue, '30');
      };

      const first = upgrade({ STUB_UP_RC: '1' });
      assert.notEqual(first.code, 0, first.err);
      assert.match(first.err, /pending in the target image: 1\b/);
      assert.match(first.err, /from version 30 to 49/);
      assert.equal(first.backups.length, 1);
      refusedThenPutBack(first.backups);

      const migrate = rerun({ STUB_MIGRATE_RC: '1' });
      assert.equal(migrate.code, 1, migrate.err);
      assert.match(migrate.err, /MIGRATION FAILED/);
      assertStoppedBlock(migrate.err, { backup: true });
      assert.equal(migrate.backups.length, 2);
      assert.equal(migrate.backups[0], first.backups[0]);
      assert.ok(migrate.err.includes(`restore.sh ${join(root, migrate.backups[1])} `), migrate.err);
      refusedThenPutBack(migrate.backups);

      const backup = rerun({ STUB_DUMP_RC: '3' });
      assert.equal(backup.code, 1, backup.err);
      assertStoppedBlock(backup.err, { backup: false });
      assert.deepEqual(backup.backups, migrate.backups);
      assert.equal(backup.pins, OLD_PINS);
    });
    test('the runbook has the heading that the pointer line names', () => {
      const runbook = readFileSync(join(OPS, 'docs/release/backup-restore-upgrade.md'), 'utf8');
      assert.ok(runbook.includes(`\n### ${HEADING}\n`));
    });
    test('the check for start commands sees one whose paths are shell-escaped', () => {
      const r = pinned('v2', {
        envName: 'a;b & c',
        extraEnv: { STUB_MIGRATE_RC: '1', STUB_TWO_TAGS: '1' },
      });
      assert.equal(printedStarts(r.err).length, 1, r.err);
      assert.ok(printedStarts(r.err)[0].includes('a\\;b\\ \\&\\ c'), r.err);
    });
    test('an unreadable backend state is refused before any stop, tag or backup', () => {
      const r = pinned('v2', { extraEnv: { STUB_PS_RC: '1' } });
      assert.equal(r.code, 1, r.err);
      assert.match(r.err, /REFUSING: could not read the backend state .*nothing was stopped/);
      assert.equal(
        r.calls.findIndex((c) => / stop |^tag |pg_dump/.test(c)),
        -1,
        r.log,
      );
    });
    test('the state is read before the stop; a successful run prints what it prints for a running backend', () => {
      const r = pinned('v2', { extraEnv: { ...STOPPED, STUB_QUEUE_AFTER: '49' } });
      assert.equal(r.code, 0, r.err);
      const read = r.calls.findIndex((c) => /^ps .*service=backend /.test(c));
      const stop = r.calls.findIndex((c) => / stop backend$/.test(c));
      assert.ok(read >= 0 && read < stop, r.log);
      assert.doesNotMatch(r.err, /was not running/);
      assert.match(r.err, /to roll the pins back: mv -f/);
      assert.match(r.err, /set version = 30'/);
    });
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
