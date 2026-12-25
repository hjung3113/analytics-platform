#!/usr/bin/env bash
[ -n "${BASH_VERSION:-}" ] || exec bash "$0" "$@"  # zsh-invoked runs lost BASH_SOURCE (s61, s70)
# verify-db.sh — provision isolated throwaway databases for wave integration checks.
set -uo pipefail

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
SCRIPT_ROOT=$(cd -- "$SCRIPT_DIR/../../../.." && pwd)
# Feature path map (FEATURE_OPS, FEATURE_BACKEND): where the env file, init.sql and migrations live under a checkout.
# shellcheck disable=SC1091
. "$SCRIPT_DIR/../../paths.sh"
ROOT=${VERIFY_DB_ROOT:-$SCRIPT_ROOT}
CONTAINER=platform-verify
DB_HOST=localhost
DB_PORT=5439
# Memory cap for the throwaway Postgres (global rule: cap every container). An uncapped one helped stall the
# Docker VM during 100k-row previews (2026-10-10).
DB_MEMORY=${VERIFY_DB_MEMORY:-2g}
ADMIN_URL=postgres://postgres:postgres@localhost:5439/postgres
MODE=unknown
# What `cloneName` in apps/platform-api/src/test-support/test-db-clone.ts appends to a database name, and the longest
# name whose clones still fit a Postgres identifier (docs/04-database-and-migrations.md, one clone per file).
CLONE_SUFFIX='_c[0123456789abcdef]{8}_[0123456789]+'
MAX_DB_NAME=35
# psql and the migrations must connect to the server named here, not where the caller's libpq variables point (the
# list of scripts/ci/gate.sh). env_from_dotenv drops the same names from the ordinary .env.
unset PGHOST PGHOSTADDR PGPORT PGUSER PGDATABASE PGSERVICE PGSERVICEFILE PGOPTIONS
# Only this invocation's own staged file is ever removed (fail, EXIT trap): an inherited value must not reach them.
STAGED_ENV=

usage() {
  cat <<'EOF'
Usage:
  verify-db.sh up
  verify-db.sh create <name> [--migrate-from <checkout>]
  verify-db.sh drop <name>
  verify-db.sh down [--force]
  verify-db.sh reset-rate-limits <name>
  verify-db.sh has-preview-fixtures <name>

up provisions platform-verify on localhost:5439 and brings the `platform` template to the final identity (cutover-0076
then db:migrate; idempotent). create clones `platform`, writes $WAVE_STATE/env.verify.<name>, and runs db:migrate
from <checkout> (default: this script's checkout). A new platform_<name> has at most 35 characters and does not
end like a test clone (_c<8 hex>_<number>). drop also drops the clones a killed test run of that database left, except
one killed while it was being made and a clone of a clone; `down` names what is left. It removes the env file after
the DB drops.
drop/reset-rate-limits/has-preview-fixtures use platform_<name>; has-preview-fixtures reports whether the
[preview] fixture cluster exists (one JSON line with a "fixtures" bool).
down removes the shared container; it refuses while any platform_<name> database exists unless --force.
The development database on port 5434 is never used.
EOF
}

finish() {
  local ok=$1 code=$2
  printf '{"ok":%s,"command":"%s"}\n' "$ok" "$MODE"
  exit "$code"
}

fail() {
  printf 'ERROR: %s\n' "$1" >&2
  # An environment file staged but not yet published never outlives its command.
  [[ -z "${STAGED_ENV:-}" ]] || rm -f "$STAGED_ENV"
  finish false "${2:-1}"
}

require_state() {
  [[ -n "${WAVE_STATE:-}" ]] || fail 'set WAVE_STATE to the wave scratch directory' 2
  mkdir -p "$WAVE_STATE" || fail "cannot create WAVE_STATE: $WAVE_STATE" 2
  WAVE_STATE=$(cd -- "$WAVE_STATE" 2>/dev/null && pwd) || fail "cannot resolve WAVE_STATE: $WAVE_STATE" 2
}

check_port() {
  [[ "$DB_PORT" != 5434 ]] || fail 'refusing development Postgres port 5434' 2
}

database_for() {
  local suffix=$1
  [[ "$suffix" =~ ^[A-Za-z0-9][A-Za-z0-9_-]*$ ]] || fail 'database name suffix must use letters, digits, underscore, or hyphen' 2
  # The template env (env.verify.template, written by `up`) is never a reset target: no other command may take its name.
  [[ "$suffix" != template ]] || fail "'template' is reserved for the template environment file (verify-db.sh up)" 2
  DB_NAME=platform_$suffix
  [[ "$DB_NAME" == platform_* ]] || fail 'refusing database name outside the platform_ prefix' 2
}

# For `create` only: `drop` must still take a name made before these rules.
refuse_unclonable_name() {
  (( ${#DB_NAME} <= MAX_DB_NAME )) ||
    fail "$DB_NAME has ${#DB_NAME} characters; use $MAX_DB_NAME characters or fewer, 'platform_' included, so that its test clones fit" 2
  [[ ! "$DB_NAME" =~ $CLONE_SUFFIX$ ]] ||
    fail "$DB_NAME ends like a test clone (_c<8 hex>_<number>), which a cleanup would drop; use another name" 2
}

db_owner() {
  PGPASSWORD=postgres psql -X -h "$DB_HOST" -p "$DB_PORT" -U postgres -d postgres -v ON_ERROR_STOP=1 -tA \
    -c "SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname='$1'" 2>/dev/null
}

assert_container_port() {
  local bindings
  bindings=$(docker inspect --format '{{range .HostConfig.PortBindings}}{{range .}}{{.HostPort}} {{end}}{{end}}' "$CONTAINER" 2>/dev/null) || fail "could not inspect port mapping for $CONTAINER" 1
  [[ " $bindings " != *" 5434 "* ]] || fail "refusing existing $CONTAINER mapped to development port 5434" 2
  [[ " $bindings " == *" $DB_PORT "* ]] || fail "existing $CONTAINER is not mapped to required port $DB_PORT" 2
}

# The two grant lines for one freshly created issue database (#4382, scripts/db/test-db-guard.mjs). Generated
# through the shared CLI, resolved from this script so neither the invocation directory nor VERIFY_DB_ROOT
# moves it. Only stdout is used and it must be exactly the two lines for this target: nothing else the generator
# prints is ever written into a file that a shell sources. Its stderr is shown only when it fails; that text names
# the problem, never a connection string.
issue_db_grant() {
  local guard="$SCRIPT_DIR/../../scripts/db/test-db-guard.mjs" lines diagnosis
  local grant_flag=TEST_DB_ALLOW_RESET grant_target=TEST_DB_RESET_TARGET
  [[ -f "$guard" ]] || fail "missing $guard; cannot authorize $1 for a test reset" 2
  diagnosis=$(mktemp) || fail 'could not create a temporary file' 2
  if ! lines=$(node "$guard" grant "$DB_HOST" "$DB_PORT" "$1" 2>"$diagnosis"); then
    lines=$(cat "$diagnosis")
    rm -f "$diagnosis"
    fail "could not generate the reset grant for $1 on $DB_HOST:$DB_PORT; no database was created (test-db-guard.mjs: ${lines:-no diagnosis})" 2
  fi
  rm -f "$diagnosis"
  [[ "$lines" == "$grant_flag=1"$'\n'"$grant_target=$DB_HOST:$DB_PORT/$1" ]] ||
    fail "test-db-guard.mjs grant did not print exactly the two grant lines for $1 on $DB_HOST:$DB_PORT; no database was created" 2
  printf '%s\n' "$lines"
}

# The ordinary .env is read as data, never evaluated: one `KEY=value` or `export KEY=value` per line. A value is
# unquoted (letters, digits and _ @ % + = : , . / -), 'single-quoted' (anything but a newline) or "double-quoted"
# without $, a backtick or a backslash. Blank lines and comments pass through. Anything else — a multi-key export,
# command or variable expansion, a trailing command — stops the command before any database is created, naming the
# key only. The protected keys (database URLs, the admin URL, the reset grant, the dev override, the repeat-run
# option and the libpq variables unset above) are dropped wherever they appear: the generated issue env authorizes
# exactly its own database and resets by default.
# $1 = check (validate only) | write <destination> <database> <host> <port> <grant lines> <admin URL>
env_from_dotenv() {
  local mode=$1 source=$ROOT/$FEATURE_OPS/.env
  [[ -f "$source" ]] || fail "$FEATURE_OPS/.env is required to generate a test environment file" 2
  shift
  python3 - "$mode" "$source" "$@" <<'PY'
import pathlib
import re
import sys

mode, source, *rest = sys.argv[1:]
PROTECTED = {"DATABASE_URL", "DATABASE_URL_MIGRATE", "CI_PG_ADMIN_URL", "TEST_DB_ALLOW_RESET",
             "TEST_DB_RESET_TARGET", "PLATFORM_API_ALLOW_DEV_DB", "TEST_DB_NO_RESET",
             "PGHOST", "PGHOSTADDR", "PGPORT", "PGUSER", "PGDATABASE", "PGSERVICE", "PGSERVICEFILE", "PGOPTIONS"}
ASSIGNMENT = re.compile(r"""\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)""")
UNQUOTED = re.compile(r"[A-Za-z0-9_@%+=:,./-]*")


def unsupported(number, key):
    print(
        f"unsupported line {number} in {source} (key {key}): env files here hold plain data only — "
        "KEY=value, export KEY=value, with an unquoted, 'single-quoted' or \"double-quoted\" value without "
        "$, a backtick or a backslash. One key per line; no commands or expansion.",
        file=sys.stderr,
    )
    raise SystemExit(2)


kept = []
for number, line in enumerate(pathlib.Path(source).read_text(encoding="utf-8").splitlines(), start=1):
    if line.strip() == "" or line.lstrip().startswith("#"):
        kept.append(line)
        continue
    match = ASSIGNMENT.match(line)
    if not match:
        unsupported(number, "?")
    key, value = match.group(1), match.group(2)
    if value[:1] in ("'", '"'):
        closing = value.find(value[0], 1)
        if closing < 0 or value[closing + 1 :].strip() != "":
            unsupported(number, key)
        if value[0] == '"' and re.search(r"[$`\\]", value[1:closing]):
            unsupported(number, key)
    elif not UNQUOTED.fullmatch(value):
        unsupported(number, key)
    if key not in PROTECTED:
        kept.append(line)

if mode == "check":
    raise SystemExit(0)
destination, database, host, port, grant, admin_url = rest
kept.extend([
    f"DATABASE_URL=postgres://platform_app:platform_app@{host}:{port}/{database}",
    f"DATABASE_URL_MIGRATE=postgres://platform_migrate:platform_migrate@{host}:{port}/{database}",
    # Already checked by issue_db_grant to be exactly the two grant lines for this database (#4382). The wrapper
    # and the bootstrap check the grant again.
    grant,
])
if grant:
    # Only beside a grant (#4771): the integration suites clone the reset target through it. The template env has none.
    kept.append(f"CI_PG_ADMIN_URL={admin_url}")
target = pathlib.Path(destination)
target.parent.mkdir(parents=True, exist_ok=True)
target.write_text("\n".join(kept) + "\n", encoding="utf-8")
target.chmod(0o600)
PY
  local code=$?
  [[ "$code" == 0 ]] || fail "could not build the test environment from $FEATURE_OPS/.env" "$code"
}

# The generated environment is staged before any database work and published as those exact bytes after it:
# the ordinary .env is read once, so it cannot be changed during provisioning into a publication that fails
# after a database was created. $3 is the grant from issue_db_grant, only for a database create_db is about to
# create. The template staged by `up` gets none: it is never a reset target. The ordinary .env is read by
# env_from_dotenv (data only, protected keys dropped), so a copied or stale grant there can never authorize a
# generated file. The staged file is a unique mktemp file (mode 600 from creation), so parallel invocations
# cannot overwrite or remove each other's; fail() and the EXIT trap remove one that was not published, and only
# the file this invocation's own mktemp returned (STAGED_ENV starts empty and is cleared again when mktemp fails).
stage_env_file() {
  local db=$1 grant_lines=${2:-}
  STAGED_ENV=$(mktemp "$WAVE_STATE/staged-env.XXXXXXXX") || { STAGED_ENV=; fail 'could not create a temporary file' 2; }
  env_from_dotenv write "$STAGED_ENV" "$db" "$DB_HOST" "$DB_PORT" "$grant_lines" "$ADMIN_URL"
}

# The environment is published at exactly $WAVE_STATE/env.verify.<suffix>. An existing regular file is replaced;
# a directory, a symbolic link or any other non-regular file is refused before any database work (the callers);
# publication itself checks again (below), because `mv` would otherwise move the staged file into a directory
# and leave the command to run on an environment that was never published.
refuse_env_destination() {
  local destination=$1
  [[ ! -e "$destination" && ! -L "$destination" || ( -f "$destination" && ! -L "$destination" ) ]] && return 0
  fail "refusing to publish the test environment to $destination: it exists and is not a regular file" 1
}

publish_env_file() {
  local suffix=$1 destination
  destination=$WAVE_STATE/env.verify.$suffix
  # The lstat check refuses what is not a regular file when publication starts; os.replace then publishes the
  # staged file to this exact path and never into a directory, and fails if a directory stands there at the
  # rename. A non-regular file that appears between the two is not refused: rename replaces a non-directory.
  # The reason is not printed: the path above is the only thing named.
  python3 - "$STAGED_ENV" "$destination" <<'PY' || fail "could not publish the test environment to $destination" 1
import os
import stat
import sys

staged, destination = sys.argv[1], sys.argv[2]
try:
    if os.path.lexists(destination) and not stat.S_ISREG(os.lstat(destination).st_mode):
        raise OSError
    os.replace(staged, destination)
except OSError:
    raise SystemExit(1)
PY
  STAGED_ENV=
  printf 'Environment: %s\n' "$destination"
}

run_migration() {
  local migration_root=$1 env_file=$2 description=$3 cleanup_hint=${4:-} log failure_message
  log=$(mktemp) || fail 'could not create migration log' 2
  (
    cd "$migration_root" || exit 2
    set -a
    . "$env_file"
    set +a
    pnpm --filter @ap/platform-api db:migrate
  ) >"$log" 2>&1
  local code=$?
  cat "$log"
  rm -f "$log"
  if [[ "$code" != 0 ]]; then
    failure_message="$description failed (exit $code)"
    [[ -z "$cleanup_hint" ]] || failure_message+="; clean up with: $cleanup_hint"
    fail "$failure_message" "$code"
  fi
}

migration_journal_hashes() {
  python3 - "$1" "$FEATURE_BACKEND" <<'PY'
import hashlib
import json
import pathlib
import re
import sys

root = pathlib.Path(sys.argv[1])
backend = sys.argv[2]
journal_path = root / backend / "migrations/meta/_journal.json"
try:
    journal = json.loads(journal_path.read_text(encoding="utf-8"))
    entries = journal["entries"]
except (OSError, json.JSONDecodeError, KeyError, TypeError) as error:
    print(f"cannot read migration journal {journal_path}: {error}", file=sys.stderr)
    raise SystemExit(1)

migrations = root / backend / "migrations"
for entry in entries:
    tag = entry.get("tag") if isinstance(entry, dict) else None
    if not isinstance(tag, str) or not re.fullmatch(r"[A-Za-z0-9_-]+", tag):
        print(f"invalid migration tag in {journal_path}: {tag!r}", file=sys.stderr)
        raise SystemExit(1)
    path = migrations / f"{tag}.sql"
    try:
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
    except OSError as error:
        print(f"cannot hash migration {path}: {error}", file=sys.stderr)
        raise SystemExit(1)
    print(digest)
PY
}

verify_migration_ledger() {
  local migration_root=$1 env_file=$2 suffix=$3 expected actual code cleanup_hint
  cleanup_hint="\"$SCRIPT_DIR/verify-db.sh\" drop \"$suffix\""
  expected=$(migration_journal_hashes "$migration_root")
  code=$?
  [[ "$code" == 0 ]] || fail "could not hash migration journal from $migration_root; clean up with: $cleanup_hint" "$code"
  actual=$(
    (
      set -a
      . "$env_file"
      set +a
      psql -X "$DATABASE_URL_MIGRATE" -v ON_ERROR_STOP=1 -tA \
        -c 'SELECT hash FROM drizzle.__drizzle_migrations ORDER BY id'
    )
  )
  code=$?
  [[ "$code" == 0 ]] || fail "could not read migration ledger from $DB_NAME; clean up with: $cleanup_hint" "$code"
  if ! python3 - "$expected" "$actual" <<'PY'
import collections
import sys

expected = sys.argv[1].splitlines()
actual = sys.argv[2].splitlines()
missing = collections.Counter(expected) - collections.Counter(actual)
extra = collections.Counter(actual) - collections.Counter(expected)
if expected == actual:
    raise SystemExit(0)
if not missing and not extra:
    print("migration hashes are present but ordered differently", file=sys.stderr)
else:
    print(
        "missing hashes: " + ", ".join(sorted(missing))
        + "; extra hashes: " + ", ".join(sorted(extra)),
        file=sys.stderr,
    )
raise SystemExit(1)
PY
  then
    fail "template ahead of this checkout; run verify-db.sh down && up from a checkout at or behind this one; clean up with: $cleanup_hint" 1
  fi
}

up() {
  check_port
  require_state
  # Before any container or database work: an ordinary .env that cannot be read as data must not leave a
  # started server or a provisioned template behind. The staged file is published after the template exists.
  stage_env_file platform
  refuse_env_destination "$WAVE_STATE/env.verify.template"
  local running owner env_file
  if docker inspect "$CONTAINER" >/dev/null 2>&1; then
    assert_container_port
    running=$(docker inspect --format '{{.State.Running}}' "$CONTAINER" 2>/dev/null) || fail "could not inspect $CONTAINER" 1
    if [[ "$running" != true ]]; then
      docker start "$CONTAINER" >/dev/null || fail "could not start existing container $CONTAINER" 1
    fi
  else
    [[ -f "$ROOT/$FEATURE_OPS/scripts/db/init.sql" ]] || fail "missing $ROOT/$FEATURE_OPS/scripts/db/init.sql (wrong ROOT?)" 1
    docker run -d --name "$CONTAINER" --memory "$DB_MEMORY" -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD=postgres \
      -p "$DB_PORT:5432" -v "$ROOT/$FEATURE_OPS/scripts/db/init.sql:/docker-entrypoint-initdb.d/init.sql:ro" \
      pgvector/pgvector:pg16 || fail "could not start $CONTAINER" 1
  fi

  local ready=0 attempt
  for ((attempt = 1; attempt <= 90; attempt++)); do
    if PGPASSWORD=postgres pg_isready -h "$DB_HOST" -p "$DB_PORT" -U postgres -d postgres >/dev/null 2>&1; then
      ready=1
      break
    fi
    sleep 1
  done
  [[ "$ready" == 1 ]] || fail "Postgres did not become ready on $DB_HOST:$DB_PORT" 1

  owner=$(db_owner platform) || fail 'could not inspect template database owner' 1
  if [[ -z "$owner" ]]; then
    local migrate_role
    migrate_role=$(PGPASSWORD=postgres psql -X -h "$DB_HOST" -p "$DB_PORT" -U postgres -d postgres -v ON_ERROR_STOP=1 -tA \
      -c "SELECT rolname FROM pg_roles WHERE rolname IN ('platform_migrate','fops_migrate') ORDER BY rolname DESC LIMIT 1") || fail 'could not inspect migrate role' 1
    [[ -n "$migrate_role" ]] || fail 'neither platform_migrate nor fops_migrate exists; the container was not initialised by init.sql' 1
    PGPASSWORD=postgres psql -X "$ADMIN_URL" -v ON_ERROR_STOP=1 -c "CREATE DATABASE platform OWNER $migrate_role" || fail 'could not create template database platform' 1
    PGPASSWORD=postgres psql -X -h "$DB_HOST" -p "$DB_PORT" -U postgres -d platform -v ON_ERROR_STOP=1 \
      -c 'CREATE EXTENSION IF NOT EXISTS vector' -c 'CREATE EXTENSION IF NOT EXISTS pg_trgm' -c "GRANT CONNECT ON DATABASE platform TO ${migrate_role/migrate/app}, $migrate_role" || fail 'could not initialize template database extensions and grants' 1
    owner=$migrate_role
  fi
  [[ "$owner" == platform_migrate || "$owner" == fops_migrate ]] || fail "template platform is owned by $owner, expected the migrate role" 1

  publish_env_file template
  env_file=$WAVE_STATE/env.verify.template
  # Idempotent: replays history and renames roles only while the template is uncut, then runs db:migrate
  # as platform_migrate. The template env file carries no admin URL, so it is passed here.
  (
    cd "$ROOT" || exit 2
    set -a
    . "$env_file"
    set +a
    CUTOVER_ADMIN_URL=$ADMIN_URL bash "$FEATURE_OPS/scripts/db/cutover-0076-platform-identity.sh" all
  ) || fail 'template cutover failed' 1
  printf 'Template database platform is at the final identity.\n'
  finish true 0
}

create_db() {
  local suffix=${1:-} migration_root=$ROOT
  shift || true
  while (( $# )); do
    case "$1" in
      --migrate-from)
        (( $# >= 2 )) || fail 'create --migrate-from needs a checkout path' 2
        migration_root=$(cd -- "$2" 2>/dev/null && pwd) || fail "migration checkout does not exist: $2" 2
        shift 2
        ;;
      *) fail 'usage: verify-db.sh create <name> [--migrate-from <checkout>]' 2 ;;
    esac
  done
  check_port
  require_state
  database_for "$suffix"
  refuse_unclonable_name
  # Before CREATE DATABASE: an ordinary .env that cannot be read as data, or a target that cannot be authorized,
  # must not leave a database behind to drop.
  env_from_dotenv check
  local owner
  owner=$(db_owner "$DB_NAME") || fail "could not inspect database $DB_NAME" 1
  [[ -z "$owner" ]] || fail "database already exists: $DB_NAME" 1
  # Before CREATE DATABASE: a target that cannot be authorized must not leave a database behind to drop.
  local grant_lines
  # fail() exits the command substitution only, so its exit code ends create here.
  grant_lines=$(issue_db_grant "$DB_NAME") || exit $?
  # Staged before CREATE DATABASE: the grant is fixed and the .env snapshot validated, so the published file
  # is exactly what was checked.
  stage_env_file "$DB_NAME" "$grant_lines"
  refuse_env_destination "$WAVE_STATE/env.verify.$suffix"
  PGPASSWORD=postgres psql -X "$ADMIN_URL" -v ON_ERROR_STOP=1 \
    -c "CREATE DATABASE \"$DB_NAME\" TEMPLATE platform OWNER platform_migrate" || fail "could not create $DB_NAME from template" 1
  publish_env_file "$suffix"
  local env_file=$WAVE_STATE/env.verify.$suffix
  run_migration "$migration_root" "$env_file" "migration for $DB_NAME" "\"$SCRIPT_DIR/verify-db.sh\" drop \"$suffix\""
  verify_migration_ledger "$migration_root" "$env_file" "$suffix"
  printf 'Created %s on port %s.\n' "$DB_NAME" "$DB_PORT"
  finish true 0
}

# The databases on stdin named $DB_NAME plus one clone ending. Among clones that proves the owner: `cloneName` adds one
# ending to its template. A clone of a clone (the isolation test makes one) is left, because its name could also belong
# to another database; `down` names it.
own_clones() {
  local name
  while IFS= read -r name; do
    [[ "$name" == "$DB_NAME"* && "${name#"$DB_NAME"}" =~ ^$CLONE_SUFFIX$ ]] && printf '%s\n' "$name"
  done
  return 0
}

drop_db() {
  local suffix=$1 env_file databases name
  check_port
  require_state
  database_for "$suffix"
  # A name alone does not prove a clone. `freshClone` (test-db-clone.ts) also sets synchronous_commit = off on every
  # clone; a database `create` made has no such setting, and CREATE DATABASE ... TEMPLATE does not copy it.
  databases=$(PGPASSWORD=postgres psql -X "$ADMIN_URL" -v ON_ERROR_STOP=1 -tA \
    -c "SELECT datname FROM pg_database d JOIN pg_db_role_setting s ON s.setdatabase = d.oid AND s.setrole = 0 WHERE 'synchronous_commit=off' = ANY (s.setconfig) ORDER BY datname") || fail "could not list the clones of $DB_NAME" 1
  for name in $(own_clones <<<"$databases") "$DB_NAME"; do
    PGPASSWORD=postgres psql -X "$ADMIN_URL" -v ON_ERROR_STOP=1 \
      -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='$name' AND pid <> pg_backend_pid()" \
      -c "DROP DATABASE IF EXISTS \"$name\"" || fail "could not drop $name" 1
  done
  env_file=$WAVE_STATE/env.verify.$suffix
  if [[ -f "$env_file" ]]; then
    if command -v trash >/dev/null 2>&1; then
      trash "$env_file" || fail "could not move verification env file to Trash: $env_file" 1
    else
      rm -f "$env_file" || fail "could not remove verification env file: $env_file" 1
    fi
  fi
  printf 'Dropped %s if it existed.\n' "$DB_NAME"
  finish true 0
}

reset_rate_limits() {
  check_port
  require_state
  database_for "$1"
  local env_file=$WAVE_STATE/env.verify.$1
  [[ -f "$env_file" ]] || fail "environment file not found: $env_file" 2
  (
    set -a
    . "$env_file"
    set +a
    case "${DATABASE_URL_MIGRATE:-}" in
      "postgres://platform_migrate:platform_migrate@$DB_HOST:$DB_PORT/$DB_NAME") ;;
      *) printf 'refusing migrate URL that does not target %s on port %s\n' "$DB_NAME" "$DB_PORT" >&2; exit 2 ;;
    esac
    psql -X "$DATABASE_URL_MIGRATE" -v ON_ERROR_STOP=1 -c 'DELETE FROM core.rate_limits'
  ) || fail "could not reset rate limits for $DB_NAME" "$?"
  printf 'Reset rate limits in %s through DATABASE_URL_MIGRATE.\n' "$DB_NAME"
  finish true 0
}

has_preview_fixtures() {
  check_port
  require_state
  database_for "$1"
  local env_file=$WAVE_STATE/env.verify.$1
  [[ -f "$env_file" ]] || fail "environment file not found: $env_file" 2
  (
    set -a
    . "$env_file"
    set +a
    case "${DATABASE_URL_MIGRATE:-}" in
      "postgres://platform_migrate:platform_migrate@$DB_HOST:$DB_PORT/$DB_NAME") ;;
      *) printf 'refusing migrate URL that does not target %s on port %s\n' "$DB_NAME" "$DB_PORT" >&2; exit 2 ;;
    esac
    fixtures=$(psql -X "$DATABASE_URL_MIGRATE" -v ON_ERROR_STOP=1 -tA \
      -c "SELECT EXISTS (SELECT 1 FROM voc_cluster.voc_clusters WHERE title = '[preview] VOC Cluster')") || exit $?
    fixtures=${fixtures//[[:space:]]/}
    case "$fixtures" in
      t) fixtures=true ;;
      f) fixtures=false ;;
      *) printf 'unexpected psql output for %s: %s\n' "$DB_NAME" "$fixtures" >&2; exit 1 ;;
    esac
    printf 'Preview fixtures in %s: %s.\n' "$DB_NAME" "$fixtures"
    printf '{"ok":true,"command":"has-preview-fixtures","fixtures":%s}\n' "$fixtures"
  ) || fail "could not check preview fixtures for $DB_NAME" "$?"
}

# The container is shared by every lane and preview on this host; `down` while another session's platform_<name>
# database exists kills that session's server mid-check. Lanes drop their own database; down runs only when none is left.
refuse_down_while_in_use() {
  local in_use
  in_use=$(PGPASSWORD=postgres psql -X "$ADMIN_URL" -v ON_ERROR_STOP=1 -tA \
    -c "SELECT string_agg(datname, ' ' ORDER BY datname) FROM pg_database WHERE datname LIKE 'platform\\_%'" 2>/dev/null) ||
    fail "could not list databases in $CONTAINER; rerun with --force only if no other session uses it" 1
  in_use=${in_use//[[:space:]]/ }
  in_use=${in_use# }
  [[ -z "${in_use// /}" ]] ||
    fail "refusing down: $CONTAINER still holds $in_use (other sessions may be using them); drop your own with 'verify-db.sh drop <name>', or pass --force once every listed database is known to be unused" 2
}

main() {
  if (( $# == 0 )) || [[ "$1" == --help || "$1" == -h ]]; then
    MODE=help
    usage
    finish true 0
  fi
  MODE=$1
  shift
  [[ -d "$ROOT" ]] || fail "repository root does not exist: $ROOT" 2
  # Also on a signal: a staged environment file never outlives its command. fail() keeps the JSON failure line.
  trap '[[ -z "${STAGED_ENV:-}" ]] || rm -f "$STAGED_ENV"' EXIT
  case "$MODE" in
    up)
      (( $# == 0 )) || fail 'usage: verify-db.sh up' 2
      up
      ;;
    create)
      (( $# >= 1 )) || fail 'usage: verify-db.sh create <name> [--migrate-from <checkout>]' 2
      create_db "$@"
      ;;
    drop|reset-rate-limits|has-preview-fixtures)
      (( $# == 1 )) || fail "usage: verify-db.sh $MODE <name>" 2
      case "$MODE" in
        drop) drop_db "$1" ;;
        reset-rate-limits) reset_rate_limits "$1" ;;
        has-preview-fixtures) has_preview_fixtures "$1" ;;
      esac
      ;;
    down)
      local force=0
      if (( $# == 1 )) && [[ "$1" == --force ]]; then force=1; shift; fi
      (( $# == 0 )) || fail 'usage: verify-db.sh down [--force]' 2
      check_port
      if docker inspect "$CONTAINER" >/dev/null 2>&1; then
        assert_container_port
        (( force )) || refuse_down_while_in_use
      fi
      docker rm -f "$CONTAINER" || fail "could not remove $CONTAINER" 1
      printf 'Stopped and removed %s.\n' "$CONTAINER"
      finish true 0
      ;;
    *)
      usage >&2
      fail "unknown command: $MODE" 2
      ;;
  esac
}

main "$@"
