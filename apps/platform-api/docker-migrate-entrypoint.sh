#!/bin/sh
set -eu

if [ -z "${DATABASE_URL_MIGRATE:-}" ]; then
  echo "DATABASE_URL_MIGRATE is required for migration tools." >&2
  exit 1
fi

# The migrate job has a second step: raising the job queue schema version (scripts/raise-pgboss-version.mjs), only when
# RAISE_JOB_QUEUE_VERSION=1. upgrade.sh sets it on its one explicit migrate call and nothing else does, compose files
# included: on an installation rolled back to an older backend, `up -d`, `run` and `start backend` run this job too, and
# that backend needs the lower version. Without the variable the job only reports a lower version, and that never fails it.
if [ "$*" = "node_modules/.bin/drizzle-kit migrate" ]; then
  "$@"
  if [ "${RAISE_JOB_QUEUE_VERSION:-}" = 1 ]; then
    exec node scripts/raise-pgboss-version.mjs
  fi
  node scripts/raise-pgboss-version.mjs --report || true
  exit 0
fi

exec "$@"
