// Shared setup of the backup, restore and upgrade script tests: the stub docker, a backup to read, the checks several files use.
// Each *.test.mjs here is one process that runs at the same time as the others, so everything a test writes is under tmp().
// No Docker, no database: the stub `docker` records every call. The live path (real dump, restore, MinIO mirror) is the
// conductor's rehearsal on a disposable compose project.
// Run from the workspace root: pnpm --filter @ap/platform-api-ops test
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import installationFiles from './installation-files.json' with { type: 'json' };

export const SECRET = 'secretpass0123456789';
export const ROLE_SECRET = 'SCRAM-SHA-256:4096:roleSecretSalt:roleSecretHash';
export const SESSION_SECRET = 'sess-token-0123456789abcdef';
const scratch = mkdtempSync(join(tmpdir(), 'backup-test-'));
export const OPS = join(scratch, 'installation');
export function tmp() {
  const dir = mkdtempSync(join(scratch, 'case-'));
  chmodSync(dir, 0o700);
  return dir;
}

// Copy once per test file process. The manifest also includes every tracked
// shell script for the recursive caller scan (checked by check-turbo-cross-reads.mjs).
function copyInstallation() {
  const checkout = fileURLToPath(new URL('../..', import.meta.url));
  try {
    for (const file of installationFiles) {
      const source = join(checkout, file);
      const target = join(OPS, file);
      assert.ok(lstatSync(source).isFile(), `backup test input is not a regular file: ${file}`);
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(source, target);
    }
    return repoSnapshot();
  } catch (error) {
    rmSync(scratch, { recursive: true, force: true });
    throw error;
  }
}

// Installation contents before the tests run (names, sizes and mtimes).
export function repoSnapshot() {
  return readdirSync(OPS, { recursive: true })
    .sort()
    .map((f) => {
      const st = statSync(join(OPS, f));
      return `${f}:${st.isDirectory() ? 'dir' : `${st.size}:${st.mtimeMs}`}`;
    });
}
export const REPO_BEFORE = copyInstallation();
after(() => {
  // Pin-writing cases create their own Compose directory. The shared installation
  // must still have no new pins, maintenance directory or backup at the end.
  try {
    assert.deepEqual(repoSnapshot(), REPO_BEFORE);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

function installationPath(file) {
  assert.ok(
    installationFiles.includes(file),
    `backup test input missing from installation-files.json: ${file}`,
  );
  return join(OPS, file);
}

export const BACKUP = installationPath('scripts/backup/backup.sh');
export const RESTORE = installationPath('scripts/backup/restore.sh');
export const VERIFY = installationPath('scripts/backup/verify-backup.sh');
export const LIB = installationPath('scripts/backup/lib.sh');
export const UPGRADE = installationPath('scripts/release/upgrade.sh');
export const COMPOSE = installationPath('docker-compose.production.yml');
export const RELEASE_COMPOSE = installationPath('docker-compose.release.yml');
export const INIT_SQL = installationPath('scripts/db/init.sql');
export const BACKUP_RUNBOOK = installationPath('docs/release/backup-restore-upgrade.md');
export const RUN_GUIDE = installationPath('docs/release/run-guide.md');

// Default maintenance directory of every script run (never the repository's ops/.maintenance); tests that look at the
// lock pass their own.
export const MAINT = tmp();
export const sha = (s) => createHash('sha256').update(s).digest('hex');

export function run(cmd, args, env = {}, extra = {}) {
  const r = spawnSync(cmd, args, {
    encoding: 'utf8',
    cwd: OPS,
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
export const HANG_UNTIL_CTRL_C = '(sleep 0.3; kill -INT 0) & exec sleep 5';
export const bash = (script, args, env) => run('bash', [script, ...args], env);

// A hand-built backup directory in the exact manifest layout backup.sh writes.
export const IMAGE_BLOCKS = {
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
export function makeBackup(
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

export function lib(snippet, env = {}) {
  return run('bash', ['-c', `set -Eeuo pipefail; BK_TAG=t; . "${LIB}"; ${snippet}`], env);
}

// The minimum Compose version (#4792): [what `docker compose version --short` prints, what the refusal says of it].
export const COMPOSE_REFUSED = [
  ['2.24.0', 'found 2.24.0'],
  ['2.24.3', 'found 2.24.3'],
  ['2.24', "found '2.24'"],
  ['', "found ''"],
];
export const COMPOSE_TAKEN = ['2.24.4', 'v2.24.4-desktop.1'];
// Refused before any other docker call, so nothing was created, started, stopped or tagged.
export const assertComposeRefused = (r, says) => {
  assert.equal(r.code, 1, r.err);
  assert.deepEqual(r.calls, ['compose version --short']);
  assert.match(r.err, /REFUSING: Docker Compose 2\.24\.4 or later is required/);
  assert.ok(r.err.includes(says), r.err);
  assert.match(r.err, /Nothing was changed/);
};

// `docker compose config` for the restore stubs. It never reads the shell or the env file for the volume names: a test names
// what compose would report (STUB_LIVE_PG, STUB_LIVE_MINIO, as YAML scalars). It records the shell values it was given.
export const DEFAULT_PG = 'feedbackops-release-1060_release-postgres-data';
export const DEFAULT_MINIO = 'feedbackops-release-1060_release-minio-data';
export const CONFIG_SECRET = 'config-secret-0123456789';
export const CONFIG_STUB = `case "$*" in *no-init.override.yml*" config" | *" config postgres minio minio-bootstrap backend")
  # The target: the files take the values of the call as they are. STUB_TARGET_<PG|BUCKET|ACCOUNT> stands for one that does not,
  # STUB_TARGET_<PG|MINIO>_MOUNT for the volume at the data path, STUB_TARGET_MINIO_PATH for another data path
  # (STUB_TARGET_MINIO_OPTION for the option before it, STUB_TARGET_MINIO_AT for only the mount of it, STUB_TARGET_PGDATA for the one of postgres), STUB_TARGET_ASIDE for a
  # volume that minio has at a second path (STUB_TARGET_ASIDE_PATH; read-only unless STUB_TARGET_ASIDE_RO says false),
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
  minio:
    command:
      - server
      - \${STUB_TARGET_MINIO_OPTION:---quiet}
      - \${STUB_TARGET_MINIO_PATH:-/data}
\${STUB_TARGET_MINIO_LINES:-}
    volumes:
      - type: volume
        source: \${STUB_TARGET_MINIO_MOUNT:-release-minio-data}
        target: \${STUB_TARGET_MINIO_AT:-\${STUB_TARGET_MINIO_PATH:-/data}}
        volume: {}
      - type: volume
        source: \${STUB_TARGET_ASIDE:-other}
        target: \${STUB_TARGET_ASIDE_PATH:-/reference}
        read_only: \${STUB_TARGET_ASIDE_RO:-true}
        volume: {}
  postgres:
    environment:
      PGDATA: \${STUB_TARGET_PGDATA:-/var/lib/postgresql/data/pgdata}
    volumes:
      - type: volume
        source: \${STUB_TARGET_PG_MOUNT:-release-postgres-data}
        target: /var/lib/postgresql/data
        volume: {}
\${STUB_TARGET_LINES:-}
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

// Like Compose: a call with a `-f` file that is not there fails before it does anything. Only `exec` with -p goes on: it needs the
// project name and does not read the files.
export const MISSING_FILE_STUB = `if [ "$1" = compose ]; then
  prev=''; gone=''; project=''; for arg in "$@"; do
    if [ -n "\$project" ]; then [ "\$arg" != exec ] || gone=''; break; fi
    if [ "\$prev" = -p ]; then project="\$arg"; fi
    if [ "\$prev" = -f ] && [ ! -e "\$arg" ]; then gone="\$arg"; fi
    prev="\$arg"
  done
  [ -z "\$gone" ] || { echo "open \$gone: no such file or directory" >&2; exit 14; }
fi`;
// Stub `docker` for the backup/upgrade flows: records every call and answers the queries the scripts make.
export function writeStub(bin, logFile) {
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
export function readArgv(logFile) {
  const words = readFileSync(`${logFile}.argv`, 'utf8').split('\0');
  const calls = [];
  for (let i = 0; i < words.length - 1; i += Number(words[i]) + 1)
    calls.push(words.slice(i + 1, i + 1 + Number(words[i])));
  return calls;
}
// Every printed command names the data itself: the env file and the shell can say something else where it is run (#4787).
export const values = (pg = DEFAULT_PG, minio = DEFAULT_MINIO, bucket = 'platform-attachments') =>
  `RELEASE_POSTGRES_VOLUME=${pg} RELEASE_MINIO_VOLUME=${minio} STORAGE_S3_BUCKET=${bucket} `;
// Every compose start command in a script's output; its paths can be shell-escaped (`/a\;b/env`). Compose 5.8.0 asks on
// stdin whether to delete a volume with a changed definition, so each one must close it (#4787); returned without that ending.
export const STDIN_CLOSED = ' </dev/null';
export const printedStarts = (err) =>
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
export const printedLines = (err) =>
  (err.match(/RELEASE_POSTGRES_VOLUME=.*$/gm) ?? []).filter((line) => / up -d |\bbash /.test(line));
export const SHELL_NOTE =
  'Any other value that you gave only in the shell (a password, a port) must be given again when you run them in another shell.';
// How to stop backend and edge before a restore: never through compose, which reads its files again.
export const STOP_BY_NAME = 'docker stop platform-api-backend-1 platform-api-edge-1';
export const STOP_FIND =
  'docker stop <the names of the backend and edge containers, no others>. To find them: docker ps -a --filter label=com.docker.compose.project=platform-api --filter label=com.docker.compose.oneoff=False --format \'{{.Label "com.docker.compose.service"}} {{.Names}}\'';
// A failed upgrade that found the backend stopped (#4731) prints one block, and nothing that leads to the previous images
// on this database: no command, and no sentence or runbook section that gives one.
export const STOPPED = { STUB_BACKEND_STOPPED: '1' };
// `backup`: the backup of this run was done. `settled`: false when the lock is kept, because its work may still run.
export const HEADING = 'The backend was not running when the script started';
export const POINTER = `This run migrated nothing. Whether the installation may be started as it was: backup-restore-upgrade.md, «${HEADING}».\n`;
export const GO_BACK =
  'Go back: restore a backup of the volumes this project uses now into a new project with the images its manifest.json names, newest first. restore.sh refuses a backup whose database does not fit those images; then take the one before it.\n';
// `start`: the migrate job had finished, so the way on is the start of the new release, in the last line, and no rerun.
export const assertStoppedBlock = (output, { backup, settled = true, start = false }) => {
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
export const START_BACKEND = /^start platform-api-backend-1$/;
export const assertStartsContainer = (err) => {
  assert.match(err, /restart the existing container: docker start platform-api-backend-1$/m);
  assert.doesNotMatch(err, /start backend/);
};
// A project in compose compatibility mode: docker names its container with underscores.
export const COMPAT = {
  BACKUP_PROJECT: 'review_stack',
  STUB_BACKEND_NAMES: 'review_stack_backend_1',
};
export const NAME_QUERY =
  'ps -a --filter label=com.docker.compose.project=review_stack --filter label=com.docker.compose.service=backend --filter label=com.docker.compose.oneoff=False --format {{.ID}} {{.Names}} {{.State}}';
// A one-off `run` container of the backend that keeps running.
export const ONEOFF = { ...COMPAT, STUB_ONEOFF_RUNNING: '1' };
// One that is left over next to (or without) the service container, still running or exited.
export const ONEOFFS = [
  ['running', { STUB_ONEOFF_RUNNING: '1' }],
  ['exited', { STUB_ONEOFF_EXITED: '1' }],
];
// Which image the installed migrate container gives. A one-off `run` container never gives one: it can come first by name, exit
// with 0 and hold an image that migrated nothing. [name, env, tagged by the upgrade, recorded as it is, why there is no tag]
export const MIGRATE_ONEOFF = { STUB_MIGRATE_ONEOFF: '1' };
export const MIGRATES = [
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
export const assertNamedBeforeStop = (calls) => {
  const reads = calls.filter((c) => /^ps .*service=backend/.test(c));
  // The nested backup of an upgrade asks again after the stop, and finds nothing running.
  assert.deepEqual([...new Set(reads)], [NAME_QUERY], calls.join('\n'));
  const stop = calls.findIndex((c) => / stop backend$/.test(c));
  assert.ok(calls.indexOf(NAME_QUERY) < stop, calls.join('\n'));
};
export const assertUnnamedRefused = (go) => {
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
export const MIGRATE_RUN = /run --rm --no-deps (-e \S+ )?migrate/;
export const RAISE = 'RAISE_JOB_QUEUE_VERSION';
export function go(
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
// The compose command the operator is told to run, with the values of this run (CI--16).
export const dcCmd = (envFile, rest) =>
  `${values()}docker compose -p platform-api --env-file ${envFile} -f ${COMPOSE} ${rest}`;
export const idx = (calls, re) => calls.findIndex((c) => re.test(c));
// Any way to start the backend: `docker start` of its container, `compose start backend`, or `up -d` that names backend (with or without --no-deps) or names nothing. Not the one of the data services.
export const startsBackend = (c) =>
  /(^| )start (backend|\S+[-_]backend[-_]1)$/.test(c) ||
  (/ up -d/.test(c) &&
    !/ --wait postgres minio$/.test(c) &&
    (/(^| )backend( |$)/.test(c) || !/--no-deps/.test(c)));
export const CHANGED = { STUB_DATA_CHANGED: '1' };
export const recreated = (r) => r.calls.filter((c) => c.startsWith('recreated ')).length;
export const ENV_SECRET = 'env-secret-sentinel-4787';
export const escM = (s) => s.replace(/\\/g, '\\134').replace(/ /g, '\\040').replace(/\t/g, '\\011');
export const probeOut = (entries, mounts, { end = true } = {}) => {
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

export const assertRefusedUntouched = (r) => {
  assert.notEqual(r.code, 0, r.err);
  assert.equal(idx(r.calls, / stop | up -d|(^| )start |^tag |pg_dump|volume create/), -1, r.log);
  assert.equal(idx(r.calls, MIGRATE_RUN), -1, r.log);
  assert.equal(idx(r.calls, / run .*--entrypoint sh backend -c /), -1, r.log);
  assert.equal(r.calls.findIndex(startsBackend), -1, r.log);
  assert.deepEqual(readdirSync(r.root), []);
  assert.doesNotMatch(r.out + r.err, new RegExp(ENV_SECRET));
  assert.doesNotMatch(r.log, new RegExp(ENV_SECRET));
};
export const UP_DATA = / up -d --wait postgres minio$/;
export const UP_LAST_DATA = / up -d --no-build --wait postgres minio$/;
export const UP_LAST = / up -d --no-build$/;

export function writeRestoreStubFile(bin, logFile) {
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

export const readCalls = (log) =>
  existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
export const manifestOf = (root) => {
  const name = readdirSync(root).find((n) => /^\d{8}T\d{6}Z$/.test(n));
  assert.ok(name, 'a backup directory exists');
  return readFileSync(join(root, name, 'manifest.json'), 'utf8');
};
export function backupRun(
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
// The stub's installed containers run sha256:cbackend and sha256:cedge.
export const pinsNaming = (backend, edge = 'sha256:cedge') =>
  `# old pins\nservices:\n  backend:\n    image: ${backend}\n  minio-bootstrap:\n    image: sha256:old\n  edge:\n    image: ${edge}\n`;
export const OLD_PINS = pinsNaming('sha256:cbackend');
export function pinned(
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
