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
from <checkout> (default: this script's checkout). drop removes the env file after the DB drops.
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
  DB_NAME=platform_$suffix
  [[ "$DB_NAME" == platform_* ]] || fail 'refusing database name outside the platform_ prefix' 2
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
# moves it. On failure its own text is printed: it names the problem, never a connection string.
issue_db_grant() {
  local guard="$SCRIPT_DIR/../../scripts/db/test-db-guard.mjs" lines
  [[ -f "$guard" ]] || fail "missing $guard; cannot authorize $1 for a test reset" 2
  if ! lines=$(node "$guard" grant "$DB_HOST" "$DB_PORT" "$1" 2>&1); then
    fail "could not generate the reset grant for $1 on $DB_HOST:$DB_PORT; no database was created (test-db-guard.mjs: ${lines:-no diagnosis})" 2
  fi
  [[ -n "$lines" ]] || fail "test-db-guard.mjs grant printed nothing for $1; no database was created" 2
  printf '%s\n' "$lines"
}

# $3 is the grant from issue_db_grant, only for a database create_db just created. The template written by `up`
# gets none: it is never a reset target. The source .env may carry a copied or stale grant or dev override
# (a developer's own run); those lines are dropped so they can never authorize the generated file.
write_env_file() {
  local suffix=$1 db=$2 grant_lines=${3:-} destination
  destination=$WAVE_STATE/env.verify.$suffix
  [[ -f "$ROOT/$FEATURE_OPS/.env" ]] || fail "$FEATURE_OPS/.env is required to generate $destination" 2
  python3 - "$ROOT/$FEATURE_OPS/.env" "$destination" "$db" "$DB_HOST" "$DB_PORT" "$grant_lines" <<'PY'
import pathlib
import re
import sys

source, destination, database, host, port, grant = sys.argv[1:]
lines = pathlib.Path(source).read_text(encoding="utf-8").splitlines()
key_line = re.compile(
    r"^\s*(?:export\s+)?(?:DATABASE_URL(?:_MIGRATE)?|TEST_DB_ALLOW_RESET|TEST_DB_RESET_TARGET|PLATFORM_API_ALLOW_DEV_DB)\s*="
)
kept = [line for line in lines if not key_line.match(line)]
kept.extend([
    f"DATABASE_URL=postgres://platform_app:platform_app@{host}:{port}/{database}",
    f"DATABASE_URL_MIGRATE=postgres://platform_migrate:platform_migrate@{host}:{port}/{database}",
])
# The env file names one throwaway database on the shared verify container: it authorizes its own target
# (#4382, scripts/db/test-db-guard.mjs). The wrapper and the bootstrap check the grant again.
kept.extend(line for line in grant.splitlines() if line)
target = pathlib.Path(destination)
target.parent.mkdir(parents=True, exist_ok=True)
target.write_text("\n".join(kept) + "\n", encoding="utf-8")
target.chmod(0o600)
PY
  local code=$?
  [[ "$code" == 0 ]] || fail "could not write environment file: $destination" "$code"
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

  env_file=$WAVE_STATE/env.verify.template
  write_env_file template platform
  # Idempotent: replays history and renames roles only while the template is uncut, then runs db:migrate
  # as platform_migrate. The admin URL is used by this script and the cutover only, never written to an env file.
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
  local owner
  owner=$(db_owner "$DB_NAME") || fail "could not inspect database $DB_NAME" 1
  [[ -z "$owner" ]] || fail "database already exists: $DB_NAME" 1
  # Before CREATE DATABASE: a target that cannot be authorized must not leave a database behind to drop.
  local grant_lines
  # fail() exits the command substitution only, so its exit code ends create here.
  grant_lines=$(issue_db_grant "$DB_NAME") || exit $?
  PGPASSWORD=postgres psql -X "$ADMIN_URL" -v ON_ERROR_STOP=1 \
    -c "CREATE DATABASE \"$DB_NAME\" TEMPLATE platform OWNER platform_migrate" || fail "could not create $DB_NAME from template" 1
  write_env_file "$suffix" "$DB_NAME" "$grant_lines"
  local env_file=$WAVE_STATE/env.verify.$suffix
  run_migration "$migration_root" "$env_file" "migration for $DB_NAME" "\"$SCRIPT_DIR/verify-db.sh\" drop \"$suffix\""
  verify_migration_ledger "$migration_root" "$env_file" "$suffix"
  printf 'Created %s on port %s.\n' "$DB_NAME" "$DB_PORT"
  finish true 0
}

drop_db() {
  local suffix=$1 env_file
  check_port
  require_state
  database_for "$suffix"
  PGPASSWORD=postgres psql -X "$ADMIN_URL" -v ON_ERROR_STOP=1 \
    -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='$DB_NAME' AND pid <> pg_backend_pid()" \
    -c "DROP DATABASE IF EXISTS \"$DB_NAME\"" || fail "could not drop $DB_NAME" 1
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
