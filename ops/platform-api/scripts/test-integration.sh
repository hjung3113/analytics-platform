#!/usr/bin/env bash
#
# The integration gate (#204). Exports the `.env` in ops/platform-api/ and runs the backend
# suite, so the 90 `describe.skipIf(!runIntegration)` suites actually execute.
#
# DESTRUCTIVE. The vitest globalSetup truncates every product table in
# DATABASE_URL and re-seeds before the run — that reset is what makes the
# failure count independent of how many runs came before it (#205).
#
# The target must be authorized for the run (#4382, scripts/db/test-db-guard.mjs):
#   TEST_DB_ALLOW_RESET=1  TEST_DB_RESET_TARGET=<host>:<port>/<database>
# Both URLs must resolve to that host, port and database. The issue DB env file
# (conductor/scripts/verify-db.sh create) carries the grant for its own
# database; for any other env file export both for the run. The wrapper checks
# here and the bootstrap checks again, so a reused or overridden URL is refused
# at either point. Port 5434 (the development database) is refused unless
# PLATFORM_API_ALLOW_DEV_DB=1 is set as well.
#
# Usage:
#   pnpm --filter @ap/platform-api test:integration
#   pnpm --filter @ap/platform-api test:integration src/modules/voc      # narrow filter
#   PLATFORM_API_ENV_FILE=.env.verify pnpm --filter @ap/platform-api test:integration

set -euo pipefail

ops_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck disable=SC1091
. "$ops_root/paths.sh"
backend_dir="$FEATURE_REPO_ROOT/$FEATURE_BACKEND"
env_file="${PLATFORM_API_ENV_FILE:-$ops_root/.env}"

if [ ! -f "$env_file" ]; then
  echo "test:integration: no env file at $env_file" >&2
  echo "  copy ops/platform-api/.env.example to ops/platform-api/.env and fill DATABASE_URL, DATABASE_URL_MIGRATE, WORKSPACE_ID" >&2
  exit 1
fi

set -a
# shellcheck disable=SC1090
. "$env_file"
set +a

# Integration must exercise the real gate, regardless of caller or env-file opt-outs.
unset ALLOW_SKIPPED_INTEGRATION

for var in DATABASE_URL DATABASE_URL_MIGRATE WORKSPACE_ID; do
  if [ -z "${!var:-}" ]; then
    echo "test:integration: $env_file does not set $var" >&2
    echo "  all three are required; without them the suites skip and the run proves nothing" >&2
    exit 1
  fi
done

# The same policy the bootstrap and the reset helper apply (scripts/db/test-db-guard.mjs): the grant must
# name the effective host, port and database of both URLs. The policy's text names variables and target
# parts only, never a URL or a password.
if ! guard_diagnosis="$(node "$ops_root/scripts/db/test-db-guard.mjs" check 2>&1 >/dev/null)"; then
  echo "test:integration: refusing to run against $env_file" >&2
  printf '%s\n' "$guard_diagnosis" >&2
  echo "  a reset needs TEST_DB_ALLOW_RESET=1 and TEST_DB_RESET_TARGET=<host>:<port>/<database> for one disposable database" >&2
  exit 1
fi

# TEST_DB_RESET_TARGET passed the policy: it is the effective target and carries no credentials.
echo "test:integration: resetting and running against $TEST_DB_RESET_TARGET" >&2

cd "$backend_dir"
exec pnpm exec vitest run "$@"
