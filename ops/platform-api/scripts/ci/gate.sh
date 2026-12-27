#!/usr/bin/env bash
#
# The CI gate (#794): root AGENTS.md → Verification, split into three stages any
# CI can call. `.github/workflows/ci.yml` (repo root) runs them on GitHub Actions; another CI
# runs the same three commands after `pnpm install --frozen-lockfile` at the repo root (Node 26.7, root .nvmrc).
# Run it from anywhere; it works from the repository root. Paths come from ops/platform-api/paths.sh.
#
#   bash ops/platform-api/scripts/ci/gate.sh static [--base <ref>]
#       root typecheck, boundaries (+ its fixture test), the
#       integration runner's dev-database guard test, migration drift, FE
#       typecheck, design lint, and — with --base — the FE Biome gate on the
#       files changed since merge-base(HEAD, <ref>). The Biome gate diffs
#       committed history, so the checkout needs full history and <ref>.
#   bash ops/platform-api/scripts/ci/gate.sh unit
#       vitest for @ap/feature-screens and @ap/feature-shared. The backend
#       suite runs in `integration`, where its DB-backed suites are live.
#   bash ops/platform-api/scripts/ci/gate.sh integration
#       bootstraps a throwaway Postgres from ops/platform-api/scripts/db/init.sql, migrates it, and
#       runs `pnpm --filter @ap/platform-api test:integration`, which truncates and re-seeds.
#       Needs CI_PG_ADMIN_URL: a superuser URL for an EMPTY, disposable Postgres 16
#       server with pgvector, e.g. postgres://postgres:postgres@localhost:5432/postgres.
#       Optional --shard=<i>/<n> runs that vitest shard of the files (#1680); each shard needs its own server.

set -euo pipefail

ops_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck disable=SC1091
. "$ops_root/paths.sh"
cd "$FEATURE_REPO_ROOT"

# Root scripts of the @ap/platform-api-ops package (ops/platform-api/package.json); pnpm runs them from that directory.
feature_ops() { pnpm -s --filter @ap/platform-api-ops run "$@"; }

step() {
  printf '\n==> %s\n' "$*"
  "$@"
}

# A step whose command carries a credential (the admin connection URL): the log names the stage, never the command.
quiet_step() {
  local label=$1
  shift
  printf '\n==> %s\n' "$label"
  "$@"
}

stage_static() {
  local base=""
  if [ "${1:-}" = "--base" ]; then
    base="${2:?--base needs a ref}"
  elif [ -n "${1:-}" ]; then
    echo "gate.sh static: unknown argument $1" >&2
    exit 2
  fi
  step feature_ops feature:typecheck
  step node "$FEATURE_REPO_ROOT/tooling/architecture/check-boundaries.test.mjs"
  (step stage_static_extra) # in its own shell: what it unsets stays set for the lint below
  step env FEATURE_LINT_BASE="${base:-${FEATURE_LINT_BASE:-origin/main}}" pnpm --filter @ap/platform-api-ops lint
}

# Unified root typecheck/lint/test already cover package suites and production boundaries.
# This stage contains only additional gates required by CI.
stage_static_extra() {
  unset NODE_OPTIONS # an inherited value such as --test-shard would leave tests out without a failure
  step node "$FEATURE_OPS/scripts/test-integration.test.mjs"
  step node "$FEATURE_OPS/scripts/release/release-identity.test.mjs"
  step node "$FEATURE_OPS/scripts/release/production-preflight.test.mjs"
  step node --test "$FEATURE_OPS/scripts/release/slow-query.test.mjs"
  step node --test "$FEATURE_OPS/scripts/release/menu-assembly.test.mjs"
  step node --test "$FEATURE_OPS/scripts/release/storage-account.test.mjs"
  step node --test "$FEATURE_OPS/scripts/release/build-web-image.test.mjs"
  step node --test "$FEATURE_OPS/scripts/release/pack-images.test.mjs"
  step node --test "$FEATURE_OPS/scripts/release/offline-start-check.test.mjs"
  step node --test "$FEATURE_OPS/scripts/release/rollback-round-trip-check.test.mjs"
  step node --test "$FEATURE_OPS/scripts/release/migration-additive-check.test.mjs"
  step node --test "$FEATURE_OPS/scripts/release/web-image-output-check.test.mjs"
  step node "$FEATURE_OPS/edge/nginx.test.mjs"
  step node --test "$FEATURE_OPS/edge/precompress-brotli.test.mjs"
  step node --test "$FEATURE_OPS/edge/brotli-image-check.test.mjs"
  step node --test "$FEATURE_OPS/edge/brotli-docs.test.mjs"
  step node "$FEATURE_OPS/scripts/db/cutover-0076.test.mjs"
  step node "$FEATURE_OPS/scripts/db/set-role-passwords.test.mjs"
  step node "$FEATURE_OPS/scripts/db/test-db-guard.test.mjs"
  # One process a file, as many at a time as this process has CPUs: in one file these tests run one after another (#4905).
  step node --test --test-concurrency="$(node -p 'os.availableParallelism()')" \
    "$FEATURE_OPS/scripts/backup/backup.test.mjs" \
    "$FEATURE_OPS/scripts/backup/maintenance-lock.test.mjs" \
    "$FEATURE_OPS/scripts/backup/restore.test.mjs" \
    "$FEATURE_OPS/scripts/backup/upgrade-data-settings-stops.test.mjs" \
    "$FEATURE_OPS/scripts/backup/upgrade-data-settings.test.mjs" \
    "$FEATURE_OPS/scripts/backup/upgrade-data-volume-moves.test.mjs" \
    "$FEATURE_OPS/scripts/backup/upgrade-data-volumes.test.mjs" \
    "$FEATURE_OPS/scripts/backup/upgrade-installed-images.test.mjs" \
    "$FEATURE_OPS/scripts/backup/upgrade-ordering.test.mjs" \
    "$FEATURE_OPS/scripts/backup/upgrade-pins-edge.test.mjs" \
    "$FEATURE_OPS/scripts/backup/upgrade-pins.test.mjs" \
    "$FEATURE_OPS/scripts/backup/upgrade-stopped-backend.test.mjs"
  step node --test "$FEATURE_OPS/conductor/scripts/preview-fixtures.test.mjs"
  step node --test "$FEATURE_OPS/conductor/scripts/app-preview.test.mjs"
  step node apps/platform-e2e/tests-real/database-safety.test.ts
  step node apps/platform-e2e/tests-real/token-evidence-config.test.ts
  step node apps/platform-e2e/tests-real/token-evidence-safety.test.ts
  step node apps/platform-e2e/tests-real/port.test.ts
  step node "$FEATURE_OPS/scripts/gates/changed-files.test.mjs"
  step feature_ops gate:db-migration-drift
  step feature_ops gate:fe-typecheck
}

stage_unit() {
  step pnpm --filter @ap/feature-screens exec vitest run
  step pnpm --filter @ap/feature-shared exec vitest run
}

stage_integration() {
  # Checked before any database step: at most one argument, two positive integers, index ≤ count.
  local shard_args=()
  if [ "$#" -gt 1 ]; then
    echo "gate.sh integration: takes at most one argument (--shard=<i>/<n>), got $#" >&2
    exit 2
  fi
  if [ "$#" -eq 1 ]; then
    if [[ "$1" =~ ^--shard=([1-9][0-9]*)/([1-9][0-9]*)$ ]] && [ "${BASH_REMATCH[1]}" -le "${BASH_REMATCH[2]}" ]; then
      shard_args=("$1")
    else
      echo "gate.sh integration: unknown argument $1 (expected --shard=<i>/<n> with 1 ≤ i ≤ n)" >&2
      exit 2
    fi
  fi
  local raw_admin_url="${CI_PG_ADMIN_URL:?set CI_PG_ADMIN_URL to a disposable Postgres superuser URL}"
  local admin_url host port
  # Validate the EFFECTIVE target before any connection (scripts/db/pg-target.mjs): query overrides, PGPORT defaults
  # and zero-padded ports must not hide the development database from the check below.
  admin_url="$(PG_TARGET_URL="$raw_admin_url" node "$FEATURE_OPS/scripts/db/pg-target.mjs" canonical PG_TARGET_URL)" || {
    echo "gate.sh integration: refusing CI_PG_ADMIN_URL (see the diagnosis above)" >&2
    exit 2
  }
  host="$(PG_TARGET_URL="$admin_url" node "$FEATURE_OPS/scripts/db/pg-target.mjs" part PG_TARGET_URL host)"
  port="$(PG_TARGET_URL="$admin_url" node "$FEATURE_OPS/scripts/db/pg-target.mjs" part PG_TARGET_URL port)"
  # 5434 is the development database (docker-compose.dev.yml); this stage truncates.
  if [ "$port" = "5434" ]; then
    echo "gate.sh integration: refusing port 5434 (the development database)" >&2
    exit 2
  fi
  # psql and the cutover must connect where the check above looked.
  unset PGHOST PGHOSTADDR PGPORT PGUSER PGDATABASE PGSERVICE PGSERVICEFILE PGOPTIONS

  quiet_step 'psql: initialising the disposable server (init.sql)' psql "$admin_url" -X -q -v ON_ERROR_STOP=1 -f "$FEATURE_OPS/scripts/db/init.sql"

  # #1227: a Survey case once stalled 15 s with a silent server log. In GitHub Actions the Postgres is the
  # job-local service container (.github/workflows/ci.yml), so a server-wide setting is safe there; the URL
  # checks above cannot prove disposability anywhere else, so a local run never gets ALTER SYSTEM.
  # The settings expose server-side evidence only: lock waits, statements over 1 s, and connection arrival
  # times. A pause in the test client before it queries over a reused pooled connection stays invisible here.
  if [ "${GITHUB_ACTIONS:-}" = "true" ]; then
    quiet_step 'psql: server-side diagnostics settings' psql "$admin_url" -X -q -v ON_ERROR_STOP=1 \
      -c "alter system set log_lock_waits = on" \
      -c "alter system set log_min_duration_statement = 1000" \
      -c "alter system set log_connections = on" \
      -c "select pg_reload_conf()"
  fi

  local env_file
  env_file="$(mktemp)"
  # Expanded now: the EXIT trap runs after this function's locals are gone.
  trap "rm -f '$env_file' '$env_file.grant-error'" EXIT
  grep -Ev '^DATABASE_URL(_MIGRATE)?=' "$FEATURE_OPS/.env.example" > "$env_file"
  # This stage created the server's `platform` database from init.sql for this run alone: it authorizes its own
  # target (#4382, scripts/db/test-db-guard.mjs). Only the grant generator's stdout is used and it must be exactly
  # the two lines for this target: the file is sourced as shell. The wrapper and the bootstrap check it again.
  local grant_lines
  if ! grant_lines=$(node "$FEATURE_OPS/scripts/db/test-db-guard.mjs" grant "$host" "$port" platform 2>"$env_file.grant-error"); then
    cat "$env_file.grant-error" >&2
    echo "gate.sh integration: could not generate the reset grant; no suite ran" >&2
    exit 2
  fi
  rm -f "$env_file.grant-error"
  if [ "$grant_lines" != "TEST_DB_ALLOW_RESET=1"$'\n'"TEST_DB_RESET_TARGET=$host:$port/platform" ]; then
    echo "gate.sh integration: the reset grant generator did not print exactly the two grant lines; no suite ran" >&2
    exit 2
  fi
  {
    echo "DATABASE_URL=postgres://platform_app:platform_app@$host:$port/platform"
    echo "DATABASE_URL_MIGRATE=postgres://platform_migrate:platform_migrate@$host:$port/platform"
    printf '%s\n' "$grant_lines"
  } >> "$env_file"

  # Fresh provisioning: init.sql created the replay roles and database `platform`; the cutover replays
  # history through 0075, renames the roles to the final identity, then runs db:migrate as platform_migrate.
  (
    set -a
    # shellcheck disable=SC1090
    . "$env_file"
    set +a
    quiet_step 'cutover-0076: replay, rename, migrate (admin connection)' env CUTOVER_ADMIN_URL="$admin_url" bash "$FEATURE_OPS/scripts/db/cutover-0076-platform-identity.sh" all
  )
  step env PLATFORM_API_ENV_FILE="$env_file" pnpm --filter @ap/platform-api test:integration ${shard_args[@]+"${shard_args[@]}"}
}

case "${1:-}" in
  static) shift; stage_static "$@" ;;
  static-extra) stage_static_extra ;;
  unit) stage_unit ;;
  integration) shift; stage_integration "$@" ;;
  *)
    echo "usage: ops/platform-api/scripts/ci/gate.sh static [--base <ref>] | unit | integration [--shard=<i>/<n>]" >&2
    exit 2
    ;;
esac
