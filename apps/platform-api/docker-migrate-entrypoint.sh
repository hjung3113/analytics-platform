#!/bin/sh
set -eu

if [ -z "${DATABASE_URL_MIGRATE:-}" ]; then
  echo "DATABASE_URL_MIGRATE is required for migration tools." >&2
  exit 1
fi

# The migrate job has a second step. It is added here and not in the compose files, because a rollback runs an older
# migrate image, which has no such script, with the same compose file.
if [ "$*" = "node_modules/.bin/drizzle-kit migrate" ]; then
  "$@"
  exec node scripts/raise-pgboss-version.mjs
fi

exec "$@"
