#!/usr/bin/env bash
#
# Restore a backup into an ISOLATED compose project and verify it (#1266 b6, OPS-04).
#
#   bash scripts/backup/restore.sh <backup-dir> --project <new-project> [--env-file FILE] [--compose-file FILE]
#   RESTORE_CONFIRM=<project> bash scripts/backup/restore.sh <backup-dir> --project <live-project> --replace-live
#
# The target gets NEW volumes `<project>_postgres` and `<project>_minio` (the compose file pins volume names through
# RELEASE_POSTGRES_VOLUME / RELEASE_MINIO_VOLUME, so a different project name alone would not isolate them). The script
# refuses before any start or write if either name equals a source/live volume or already exists, or if the compose file fixes
# the place of one (`device` in `driver_opts`) and RESTORE_FIXED_DEVICE_OK=1 does not say that this place is free. It never touches the
# live volumes: --replace-live (only for the live/source project name, with RESTORE_CONFIRM=<project>) just stops the live
# containers first, because the target uses the same project name; the live volumes stay as the rollback.
#
# Order (the target cluster is created WITHOUT init.sql; compose override needs docker compose >= 2.24.4):
#   verify-backup -> empty postgres -> globals.sql (fail on error; only the bootstrap `postgres` role lines skipped)
#   -> CREATE DATABASE platform OWNER platform_migrate -> CREATE EXTENSION vector, pg_trgm -> pg_restore --exit-on-error
#   (owners and ACLs; the extension entries are skipped, it exists) -> CONNECT grants -> set-role-passwords (passwords
#   from the env file) -> DELETE FROM core.sessions -> checks (row counts == manifest, sessions empty, roles, ownership,
#   extension, grants) -> read active API token count + backup time for the access-reconciliation warning
#   -> minio + bucket, mirror back, object count/bytes/sha256 == manifest -> backend /health/ready
#   under platform_app -> journal digest == manifest. Verification never runs migrate or DB bootstrap; it provisions the storage account. The restored stack
#   is left STOPPED with its data; the switch-over commands are printed. On any failure the script stops and prints the
#   failed-restore branch; the source is untouched and the half-built target is kept for inspection.
#
# Images: the local backend/migrate/web images must be the ones recorded in the manifest; otherwise (or when the manifest
# has images.verified false) the restore is refused unless RESTORE_IMAGE_MISMATCH_OK=1. Either way the read-only journal
# comparison (restored ledger vs the migrate image) ALWAYS runs before any backend starts, and zero pending/divergent
# migrations is required. The checked images are pinned by id in docker-compose.restore-<project>.yml next to the compose
# file (kept; the switch-over command uses it with -f), so the launched images are the checked ones. Until the restore is
# verified they are in <pin file>.new-<UTC timestamp>; one mv at the end is the commit point. A pin file the installation
# already had stays untouched on failure and is kept as <pin file>.pre-<UTC timestamp> on success. Exception: if it cannot
# be read after a failed mv, the script says so and keeps that copy to compare with. If the output was lost or cut off, the
# pin file may already be the new one: see «Way back» in docs/release/backup-restore-upgrade.md.
#
# Verification starts the backend with NOTIFICATION_EMAIL_CHANNEL=mock and blank SMTP_* (temporary override, not the kept
# pin file); the switch-over start uses the operator's real settings. A missing backend/migrate/web image is always refused.
# Every restore holds the target project's maintenance lock from before the first file is written to the end.
#
# Environment: RESTORE_CONFIRM, RESTORE_LIVE_PROJECT (default platform-api), RESTORE_IMAGE_MISMATCH_OK, RESTORE_FIXED_DEVICE_OK, BACKUP_MC_IMAGE,
# BACKUP_BACKEND_IMAGE / BACKUP_MIGRATE_IMAGE / BACKUP_WEB_IMAGE (default platform-release-{backend,migrate,web}:local),
# STORAGE_S3_BUCKET.

set -Eeuo pipefail
set +x

BK_TAG=restore
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OPS_ROOT="$(cd "$HERE/../.." && pwd)"
# shellcheck disable=SC1091
. "$HERE/lib.sh"

BACKUP_DIR=''
PROJECT=''
REPLACE_LIVE=0
ENV_FILE="${BACKUP_ENV_FILE:-$OPS_ROOT/.env.production}"
COMPOSE_FILE="${BACKUP_COMPOSE_FILE:-$OPS_ROOT/docker-compose.production.yml}"

usage() { sed -n '3,41p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2; }
while [ "$#" -gt 0 ]; do
  case "$1" in
    --help|-h) usage; exit 0 ;;
    --project) PROJECT="${2:-}"; shift 2 || bk_die '--project needs a value' 2 ;;
    --env-file) ENV_FILE="${2:-}"; shift 2 || bk_die '--env-file needs a value' 2 ;;
    --compose-file) COMPOSE_FILE="${2:-}"; shift 2 || bk_die '--compose-file needs a value' 2 ;;
    --replace-live) REPLACE_LIVE=1; shift ;;
    -*) bk_die "unknown argument: $1 (see --help)" 2 ;;
    *) [ -z "$BACKUP_DIR" ] || bk_die 'only one backup directory may be given' 2; BACKUP_DIR="$1"; shift ;;
  esac
done

[ -n "$BACKUP_DIR" ] || bk_die 'usage: restore.sh <backup-dir> --project <new-project> (see --help)' 2
[ -n "$PROJECT" ] || bk_die '--project <new compose project name> is required' 2
[[ "$PROJECT" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || bk_die "invalid compose project name '$PROJECT'" 2
[ -d "$BACKUP_DIR" ] || bk_die "backup directory not found: $BACKUP_DIR" 2
BACKUP_DIR="$(cd "$BACKUP_DIR" && pwd)"

# 1. Files first: nothing else runs on a damaged backup.
bk_log "verifying backup files in $BACKUP_DIR"
bk_verify_dir "$BACKUP_DIR" || bk_die "backup $BACKUP_DIR failed verification (see above); restore stopped"
M="$BACKUP_DIR/manifest.json"
[ "$(bk_m_scalar "$M" identity)" = platform ] || bk_die 'this backup is not on the platform identity'
SRC_PROJECT="$(bk_m_scalar "$M" project)"
DB="$(bk_m_scalar "$M" database)"
[[ "$DB" =~ ^[a-z_]+$ ]] || bk_die "invalid database name in the manifest: '$DB'"
BUCKET="$(bk_m_scalar "$M" bucket)"
LIVE_PROJECT="${RESTORE_LIVE_PROJECT:-platform-api}"

# 2. Live-project guard: same name as the running/source stack needs --replace-live AND RESTORE_CONFIRM=<project>.
IS_LIVE=0
if [ "$PROJECT" = "$LIVE_PROJECT" ] || [ "$PROJECT" = "$SRC_PROJECT" ]; then IS_LIVE=1; fi
if [ "$IS_LIVE" -eq 1 ]; then
  [ "$REPLACE_LIVE" -eq 1 ] || bk_die "project '$PROJECT' is the running/source project. Restore into a NEW project name first, or pass --replace-live together with RESTORE_CONFIRM=$PROJECT."
  [ "${RESTORE_CONFIRM:-}" = "$PROJECT" ] || bk_die "--replace-live needs RESTORE_CONFIRM=$PROJECT in the environment (typed deliberately, not defaulted)"
elif [ "$REPLACE_LIVE" -eq 1 ]; then
  bk_die "--replace-live applies only to the live/source project name ('$LIVE_PROJECT'), not '$PROJECT'"
fi

[ -f "$ENV_FILE" ] || bk_die "env file not found: $ENV_FILE (--env-file)" 2
[ -f "$COMPOSE_FILE" ] || bk_die "compose file not found: $COMPOSE_FILE" 2
command -v docker >/dev/null 2>&1 || bk_die 'docker is required' 2
bk_require_compose

# 3. Volume isolation (F1): unique new names, none of them a source volume, none existing.
PG_VOL="${PROJECT}_postgres"
MINIO_VOL="${PROJECT}_minio"
[ "$PG_VOL" != "$MINIO_VOL" ] || bk_die 'target volume names are identical'
# The live names, read before this script exports its own values and puts its own override in the place of the one it got.
LIVE_OVERRIDE="${BK_COMPOSE_OVERRIDE:-}"
src_names="$(bk_data_names)" || src_names='- - -'
read -r src_pg src_minio src_bucket <<<"$src_names"
{ [ "$src_pg" != - ] && [ "$src_minio" != - ]; } || bk_die "could not read the volume names and the attachment bucket of the live stack from docker compose ($COMPOSE_FILE must define the volumes \`release-postgres-data\` and \`release-minio-data\`, and STORAGE_S3_BUCKET of the backend). Nothing was stopped or started. To see the cause: $(bk_dc_hint "$LIVE_OVERRIDE") config --quiet"
[ "$IS_LIVE" -eq 0 ] || bk_check_data_names "$src_names" # only --replace-live prints a command for the live stack
LIVE_VALUES="$(bk_data_values "$src_pg" "$src_minio" "$src_bucket")"
BK_HINT_VALUES="$(bk_data_values "$PG_VOL" "$MINIO_VOL" "$BUCKET")" # the target: the bucket the objects are restored into
live_dc_hint() { # live_dc_hint <pin file or empty>: the command for the live stack
  local BK_HINT_VALUES="$LIVE_VALUES"
  bk_dc_hint "$LIVE_OVERRIDE" "$1"
}
for src in "$src_pg" "$src_minio" feedbackops-release-1060_release-postgres-data feedbackops-release-1060_release-minio-data; do
  [ "$src" != "$PG_VOL" ] && [ "$src" != "$MINIO_VOL" ] || bk_die "target volume '$src' is a source/live volume; choose another --project"
done
for v in "$PG_VOL" "$MINIO_VOL"; do
  if docker volume inspect "$v" >/dev/null 2>&1; then
    bk_die "volume '$v' already exists; restore needs fresh volumes (pick a new --project, or remove the old target yourself after checking it)"
  fi
done

# 3b. Image pair: the images started below must be the build this backup was taken with, or provably
# schema-compatible (journal check below, always). Checked before anything starts; the checked image ids are pinned.
IMG_MISMATCH=0
IMAGES_VERIFIED="$(bk_m_section_value "$M" images verified)"
PIN_BACKEND=''; PIN_MIGRATE=''; PIN_WEB=''
for kind in backend migrate web; do
  want_id="$(bk_m_section_value "$M" images "$kind")"
  case "$kind" in
    backend) ref="${BACKUP_BACKEND_IMAGE:-$BK_IMAGE_BACKEND_DEFAULT}" ;;
    migrate) ref="${BACKUP_MIGRATE_IMAGE:-$BK_IMAGE_MIGRATE_DEFAULT}" ;;
    *) ref="${BACKUP_WEB_IMAGE:-$BK_IMAGE_WEB_DEFAULT}" ;;
  esac
  have_id="$(docker image inspect --format '{{.Id}}' "$ref" 2>/dev/null || echo missing)"
  if [ "$kind" = web ] && { [ -z "$want_id" ] || [ "$want_id" = unknown ]; }; then
    bk_log "the backup records no web image (older backup or edge not running); the local web image $ref is used"
  elif [ -z "$want_id" ] || [ "$want_id" = unknown ] || [ "$have_id" != "$want_id" ] || { [ "$kind" = backend ] && [ "$IMAGES_VERIFIED" = false ]; }; then
    bk_log "$kind image $ref is '$have_id'; the backup was taken with '${want_id:-none}'${IMAGES_VERIFIED:+ (images.verified $IMAGES_VERIFIED)}"
    IMG_MISMATCH=1
  fi
  case "$kind" in
    backend) PIN_BACKEND="$have_id" ;;
    migrate) PIN_MIGRATE="$have_id" ;;
    *) PIN_WEB="$have_id" ;;
  esac
done
# A missing image is never acknowledged away: without all three there is nothing to pin, and an unpinned edge would start
# whatever :local holds later. Load the image or retag the :pre-<timestamp> one.
[ "$PIN_BACKEND" != missing ] || bk_die "backend image ${BACKUP_BACKEND_IMAGE:-$BK_IMAGE_BACKEND_DEFAULT} is not on this host; load it first (docker load / retag :pre-<timestamp>). Nothing was started."
[ "$PIN_MIGRATE" != missing ] || bk_die "migrate image ${BACKUP_MIGRATE_IMAGE:-$BK_IMAGE_MIGRATE_DEFAULT} is not on this host; load it first (docker load / retag :pre-<timestamp>). Nothing was started."
[ "$PIN_WEB" != missing ] || bk_die "web image ${BACKUP_WEB_IMAGE:-$BK_IMAGE_WEB_DEFAULT} is not on this host; load it first (docker load / retag :pre-<timestamp>): the restored edge is pinned to it and cannot be verified without it. Nothing was started."
if [ "$IMG_MISMATCH" -eq 1 ]; then
  [ "${RESTORE_IMAGE_MISMATCH_OK:-}" = 1 ] || bk_die "the local backend/migrate/web images are not the pair this backup was taken with (or the backup could not identify them). Load the matching images (docker load / retag :pre-<timestamp>), or set RESTORE_IMAGE_MISMATCH_OK=1 to accept a different build: the restored journal is then compared with the local migrate image and any pending or divergent migration still refuses the restore."
  bk_log 'RESTORE_IMAGE_MISMATCH_OK=1: different images accepted only if the restored journal matches the migrate image exactly'
fi

LIVE_STOP_TRIED=0
TARGET_STARTED=0
PINS_FILE="$(dirname "$COMPOSE_FILE")/docker-compose.restore-$PROJECT.yml"
HAS_PINS=0
PINS_NEW=''
PINS_PRE=''
PINS_UNREAD=''
LOCAL_IMAGES_NOTE='There was no pin file before, so the platform-release-{backend,migrate,web}:local tags must name the images that ran before: retag them first if they were changed for this restore.'
fail_hint() {
  local rc=$? live_pins='' target_stopped=1 f
  # A signal does not end the cleanup, but it does end a hung child: a handler, unlike '', is not inherited.
  trap : INT TERM HUP
  trap - EXIT ERR
  trap '' PIPE XFSZ # a message that cannot be written must not end the cleanup before the lock release
  set +e # every step below is tried, whatever happened to the one before
  if [ "$rc" -ne 0 ]; then
    if [ "$TARGET_STARTED" -eq 1 ]; then
      # Stop (never remove) the target before the override file goes away: no mutable service keeps running on
      # unverified data; the data stays in the volumes for inspection.
      if bk_dc stop >/dev/null 2>&1; then bk_log "target project '$PROJECT' stopped (data stays in its volumes)"
      else
        target_stopped=0
        bk_log "WARNING: could not stop the target project '$PROJECT'; stop it yourself: $(bk_dc_hint) stop"
      fi
    fi
    # Only files of this run: this trap never runs after a confirmed swap, so the pin file itself is still the earlier one
    # (or none). Exception: if it could not be read after a failed mv it may be the new one, so the copy is kept (PINS_UNREAD).
    for f in "$PINS_NEW" "$PINS_PRE"; do
      [ -z "$f" ] || rm -f -- "$f" || bk_log "WARNING: could not remove $f"
    done
    bk_log "RESTORE FAILED (exit $rc). The source backup and the live volumes were not modified."
    if [ "$HAS_PINS" -eq 1 ]; then
      live_pins="$PINS_FILE"
      if [ -z "$PINS_UNREAD" ]; then bk_log "The pin file $PINS_FILE is unchanged (it still names the images from before this restore)."
      else bk_log "WARNING: the pin file $PINS_FILE could not be read after the failed mv. Before you use it, make sure it has the content of $PINS_UNREAD (the copy from before this restore)."; fi
    fi
    { [ "$LIVE_STOP_TRIED" -eq 0 ] && [ "$TARGET_STARTED" -eq 0 ]; } || bk_shell_note
    if [ "$LIVE_STOP_TRIED" -eq 1 ]; then
      [ "$target_stopped" -eq 1 ] || bk_log 'Before you start the live stack, make sure the target is stopped (see the WARNING above).'
      [ "$HAS_PINS" -eq 1 ] || bk_log "$LOCAL_IMAGES_NOTE"
      bk_log "A stop of the live project '$PROJECT' was tried for --replace-live: some or all of its containers may be stopped; its volumes are unchanged. Start it again on them with:"
      bk_log "  $(live_dc_hint "$live_pins") up -d --force-recreate </dev/null"
    fi
    if [ "$TARGET_STARTED" -eq 1 ]; then
      bk_log "Target project '$PROJECT' keeps its half-built volumes for inspection: $PG_VOL, $MINIO_VOL."
      bk_log "Failed-restore branch: read the error above, fix the cause, then restore into a NEW --project name; remove the failed target only after inspecting it:"
      # With --replace-live a `down` of this project name would take the restarted live stack down.
      if [ "$IS_LIVE" -eq 1 ]; then bk_log "  once the live stack runs again: docker volume rm $PG_VOL $MINIO_VOL"
      else bk_log "  $(bk_dc_hint) down && docker volume rm $PG_VOL $MINIO_VOL"; fi
    else
      bk_log 'This run did not start the target and created no volumes. Read the error above, fix the cause, then run the restore again.'
    fi
  fi
  [ -z "${TMP:-}" ] || rm -rf -- "${TMP:?}" || bk_log "WARNING: could not remove $TMP"
  bk_lock_release
  exit "$rc"
}
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP
trap fail_hint EXIT
# The maintenance lock of the TARGET project is taken for every restore (not only --replace-live): the pin file
# docker-compose.restore-<project>.yml is shared state with upgrade.sh, which decides on it under the same lock. A refused
# concurrent run exits here (3) before any file naming the project is written, so it cannot touch the holder's pin or
# override files. The cleanup trap above removes only files this invocation wrote (their names are set after the lock).
# For --replace-live the live stack is replaced: no backup or upgrade may run (or start) on it until this restore has finished.
bk_lock_acquire restore
if [ -e "$PINS_FILE" ] || [ -L "$PINS_FILE" ]; then
  [ -f "$PINS_FILE" ] || bk_die "$PINS_FILE exists and is not a regular file; the pin file of this project belongs there. Nothing was stopped or started."
fi
bk_require_mc_image
umask 077
TMP="$BACKUP_DIR/../.restore-tmp-$PROJECT-$$"
mkdir -p "$TMP" && chmod 700 "$TMP"
[ ! -f "$PINS_FILE" ] || HAS_PINS=1
TS="$(date -u +%Y%m%dT%H%M%SZ)"
PINS_NEW="$PINS_FILE.new-$TS"
bk_write_pins "$PINS_NEW" "$PIN_BACKEND" "$PIN_MIGRATE" "$PIN_WEB" "Written by restore.sh for project $PROJECT from $BACKUP_DIR."
BK_COMPOSE_PINS="$PINS_NEW"
BK_COMPOSE_OVERRIDE="$TMP/no-init.override.yml"
cat >"$BK_COMPOSE_OVERRIDE" <<'YAML'
# Restore target: the cluster is built from globals.sql + pg_restore, so init.sql must NOT be mounted.
services:
  postgres:
    volumes: !override
      - release-postgres-data:/var/lib/postgresql/data
  # Verification only (this file lives in the temp dir and is deleted; the kept switch-over file does not contain it): the
  # copied pg-boss jobs must neither run nor send mail while the restored data is checked, so the backend starts with
  # JOBS_DISABLED (no worker, no cron; pending jobs and sent timestamps stay as copied) and the mock channel, no relay.
  # The switch-over start uses the operator's real settings from .env.production.
  backend:
    environment:
      JOBS_DISABLED: "true"
      NOTIFICATION_EMAIL_CHANNEL: mock
      SMTP_HOST: ""
      SMTP_PORT: ""
      SMTP_USERNAME: ""
      SMTP_PASSWORD: ""
      SMTP_FROM: ""
YAML



# Free port for the verification backend: never the live one.
free_port() {
  local p=13001
  while [ "$p" -lt 13200 ]; do
    if ! (exec 3<>"/dev/tcp/127.0.0.1/$p") 2>/dev/null; then printf '%s\n' "$p"; return 0; fi
    p=$((p + 1))
  done
  return 1
}
# A compose file can make another name out of a variable. The checks below would then pass on an empty bucket or volume. Asked
# for both starts of the target, each with its own files and port: the switch-over, then the verification.
BK_COMPOSE_OVERRIDE='' bk_check_target_names "$PG_VOL" "$MINIO_VOL" "$BUCKET"
BK_COMPOSE_OVERRIDE='' bk_check_fixed_devices "$PG_VOL" "$MINIO_VOL" # once: a value can change with the port, that there is a `device` cannot
CHECK_PORT="$(free_port)" || bk_die 'no free port for the verification backend'
BACKEND_PORT="$CHECK_PORT" BACKEND_BIND=127.0.0.1 bk_check_target_names "$PG_VOL" "$MINIO_VOL" "$BUCKET"
if [ "$IS_LIVE" -eq 1 ]; then
  bk_log "--replace-live confirmed: stopping the running '$PROJECT' stack (volumes stay untouched)"
  LIVE_STOP_TRIED=1 # before the stop: one that fails or is interrupted may have stopped some containers already
  # With the operator's files and values: a service that only the override defines must stop too.
  BK_COMPOSE_OVERRIDE="$LIVE_OVERRIDE" bk_dc stop >/dev/null
fi
export BACKEND_PORT="$CHECK_PORT" BACKEND_BIND=127.0.0.1
export RELEASE_POSTGRES_VOLUME="$PG_VOL" RELEASE_MINIO_VOLUME="$MINIO_VOL"
export STORAGE_S3_BUCKET="$BUCKET" # the check must read the bucket the objects are restored into, not the one of this shell or env file
bk_log "target project $PROJECT, volumes $PG_VOL and $MINIO_VOL, verification backend on 127.0.0.1:$BACKEND_PORT"

# 4. Empty cluster.
# --force-recreate on every target start: before 2.32.0 compose does not see a changed volume `name:` as a change, so with
# --replace-live it would start the existing live container, still on the LIVE volume (#4712).
TARGET_STARTED=1
bk_dc up -d --force-recreate --no-deps --wait postgres >/dev/null
leftover="$(bk_psql -d postgres -c "select count(*) from pg_roles where rolname !~ '^pg_' and rolname <> 'postgres'")"
nodb="$(bk_psql -d postgres -c "select count(*) from pg_database where datname not in ('postgres','template0','template1')")"
{ [ "$leftover" = 0 ] && [ "$nodb" = 0 ]; } || bk_die 'the target cluster is not empty (roles or databases already exist)'

# 5. Globals (fail on error), database, extension, data.
bk_log 'applying globals.sql'
grep -vE '^(CREATE|ALTER) ROLE postgres( |;)' "$BACKUP_DIR/globals.sql" | bk_dc exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -U postgres -d postgres -f - >/dev/null
bk_psql -d postgres -c "CREATE DATABASE $DB OWNER platform_migrate" >/dev/null
# The listing below skips extension entries, so every extension of scripts/db/init.sql must exist first (restore.test.mjs pins this).
for ext in vector pg_trgm; do bk_psql -d "$DB" -c "CREATE EXTENSION $ext" >/dev/null; done
bk_log 'pg_restore (owners and ACLs, exit on first error)'
bk_dc cp "$BACKUP_DIR/platform.dump" postgres:/tmp/platform.dump
bk_dc exec -T postgres sh -c "pg_restore -l /tmp/platform.dump | grep -vE ' EXTENSION - | COMMENT - EXTENSION ' > /tmp/restore.list"
bk_dc exec -T postgres pg_restore --exit-on-error -U postgres -d "$DB" -L /tmp/restore.list /tmp/platform.dump
bk_dc exec -T postgres rm -f /tmp/platform.dump /tmp/restore.list
bk_psql -d postgres -c "GRANT CONNECT ON DATABASE $DB TO platform_app, platform_migrate" >/dev/null

# 6. Role passwords from the operator env (roles now exist under their final names).
bk_log 'set-role-passwords'
bk_dc run --rm --no-deps set-role-passwords >&2

# 7. Sessions: nobody stays logged in.
bk_psql -d "$DB" -c 'DELETE FROM core.sessions' >/dev/null

# 8. Database checks, before any mutable service starts.
check() { # check <label> <sql> <expected>
  local got
  got="$(bk_psql -d "$DB" -c "$2")"
  [ "$got" = "$3" ] || bk_die "check failed: $1 (got '$got', expected '$3')"
  bk_log "ok: $1"
}
bad_tables=0
while read -r t want; do
  [ -n "$t" ] || continue
  [[ "$t" =~ ^[a-z0-9_]+\.[a-z0-9_]+$ ]] || bk_die "invalid table name in the manifest: $t"
  got="$(bk_psql -d "$DB" -c "select count(*) from $t")"
  if [ "$got" != "$want" ]; then bk_log "row count differs: $t restored=$got manifest=$want"; bad_tables=1; fi
done <<<"$(bk_m_section "$M" rowCounts)"
[ "$bad_tables" -eq 0 ] || bk_die 'row counts differ from the manifest'
bk_log 'ok: row counts equal the manifest'
check 'core.sessions is empty' 'select count(*) from core.sessions' 0
check 'login roles and attributes' "select string_agg(rolname || ':' || rolcanlogin::text || ':' || (rolpassword is not null)::text, ',' order by rolname) from pg_authid where rolname in ('platform_app','platform_migrate')" 'platform_app:true:true,platform_migrate:true:true'
check 'no fops_ roles' "select count(*) from pg_roles where rolname like 'fops\\_%'" 0
check 'owner roles are NOLOGIN' "select count(*) from pg_roles where rolname like 'platform\\_%\\_owner' and rolcanlogin" 0
check 'owner role memberships' "select count(*) from pg_auth_members m join pg_roles r on r.oid = m.roleid join pg_roles g on g.oid = m.member where g.rolname = 'platform_migrate' and r.rolname like 'platform\\_%\\_owner'" 7
check 'database owner' "select pg_catalog.pg_get_userbyid(datdba) from pg_database where datname = '$DB'" platform_migrate
check 'extension vector' "select count(*) from pg_extension where extname = 'vector'" 1
check 'extension pg_trgm' "select count(*) from pg_extension where extname = 'pg_trgm'" 1
check 'no product table owned by the superuser' "select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname not in ('pg_catalog','information_schema','public') and n.nspname !~ '^pg_' and c.relkind in ('r','p') and c.relowner = (select oid from pg_roles where rolname = 'postgres')" 0
check 'runtime grants (platform_app)' "select has_database_privilege('platform_app','$DB','CONNECT') and has_schema_privilege('platform_app','core','USAGE') and has_table_privilege('platform_app','core.actors','SELECT')" t
check 'journal digest' "select encode(sha256(convert_to(string_agg(hash, E'\\n' order by id) || E'\\n', 'UTF8')), 'hex') from drizzle.__drizzle_migrations" "$(bk_m_section_value "$M" journal digest)"

# 8b. Journal check, ALWAYS (an image id match is not enough): the restored ledger must equal what the migrate image
# expects. Read-only, never migrate; no backend has started yet.
bk_db_hashes >"$TMP/db-hashes" || bk_die 'could not read the restored migration journal'
bk_image_hashes "$PIN_MIGRATE" >"$TMP/img-hashes"
pend="$(bk_journal_pending "$TMP/db-hashes" "$TMP/img-hashes")" || bk_die 'the restored journal and the migrate image diverge; no backend was started'
[ "$pend" = 0 ] || bk_die "the migrate image would apply $pend pending migration(s) to the restored data; restore refuses (a backend on an older schema is not verified). Use the matching images; no backend was started."
bk_log 'ok: restored journal equals the migrate image (0 pending)'

# 8c. Read while Postgres is running; keep these for the warning before traffic instructions.
ACTIVE_API_TOKENS="$(bk_psql -d "$DB" -c 'select count(*) from core.api_tokens where revoked_at is null and (expires_at is null or expires_at > now())')"
BACKUP_CREATED_AT="$(bk_m_scalar "$M" createdAt)"

# 9. Objects: bucket first, mirror back, compare keys/bytes/sha256 through a second export.
bk_log "restoring bucket $BUCKET"
bk_dc up -d --force-recreate --no-deps --wait minio >/dev/null
bk_mc_env
bk_mc '' mb --ignore-existing "bk/$BUCKET" >&2 || bk_die "could not create bucket $BUCKET"
bk_mc "$BACKUP_DIR/objects" mirror /data "bk/$BUCKET" >&2 || bk_die 'mirror into the target bucket failed'
want_stats="$(bk_m_section_value "$M" objects count) $(bk_m_section_value "$M" objects bytes)"
got_stats="$(bk_bucket_stats "$BUCKET")"
[ "$got_stats" = "$want_stats" ] || bk_die "restored bucket has '$got_stats' (count bytes), manifest has '$want_stats'"
mkdir -p "$TMP/export" && chmod 700 "$TMP/export"
bk_mc "$TMP/export" mirror "bk/$BUCKET" /data >&2 || bk_die 'could not export the restored bucket for checking'
bk_inventory "$TMP/export" | cmp -s - "$BACKUP_DIR/objects.sha256" || bk_die 'restored object checksums differ from objects.sha256'
unset MC_HOST_bk
bk_log "ok: $want_stats objects (count bytes) and sha256 inventory equal the backup"

# 10. Provision the storage account on the fresh MinIO volume before readiness. No DB bootstrap or migrate.
bk_dc run --rm --no-deps minio-bootstrap >/dev/null || bk_die 'storage account provisioning failed; no backend was started'
bk_log 'starting backend (platform_app) and waiting for /health/ready'
bk_dc up -d --force-recreate --no-deps backend >/dev/null
ready=0
i=0
while [ "$i" -lt 60 ]; do
  if bk_dc exec -T backend node -e "fetch('http://127.0.0.1:3001/health/ready').then((r) => process.exit(r.status === 200 ? 0 : 1)).catch(() => process.exit(1))" >/dev/null 2>&1; then ready=1; break; fi
  i=$((i + 1)); sleep 2
done
[ "$ready" -eq 1 ] || bk_die 'backend did not become ready (200 /health/ready) within 120 s on the restored data'
bk_log 'ok: /health/ready 200'

# 11. Leave the restored stack stopped, with its data.
bk_dc stop >/dev/null

# 12. Switch the pin file, last. INT/TERM/HUP are held off until it is known whether the swap happened, so the output always
# matches the file: a failed cp or mv ends in fail_hint with the earlier pin file in place, except that a pin file that
# cannot be read after a failed mv may be the new one (fail_hint then says to compare it with the kept copy). After a
# confirmed swap nothing reports a failed restore: the result is printed first, then the cleanup only warns, and a signal
# only ends a hung child. Only a result that could not be written still makes the exit code 1 (see the cleanup).
pins_text="$(cat -- "$PINS_NEW")" || bk_die "could not read the new pin file $PINS_NEW"
trap '' INT TERM HUP
if [ "$HAS_PINS" -eq 1 ]; then
  PINS_PRE="$PINS_FILE.pre-$TS"
  cp -p -- "$PINS_FILE" "$PINS_PRE" || bk_die "could not keep a copy of the pin file $PINS_FILE"
fi
if ! mv -f -- "$PINS_NEW" "$PINS_FILE"; then
  # mv can fail after the rename: only the content at the destination tells. A path that cannot be read is no proof.
  if ! pins_now="$(cat -- "$PINS_FILE" 2>/dev/null)"; then
    PINS_UNREAD="$PINS_PRE" # empty without an earlier pin file
    PINS_PRE=''
    bk_die "could not put the new pin file in place: $PINS_FILE"
  fi
  [ "$pins_now" = "$pins_text" ] || bk_die "could not put the new pin file in place: $PINS_FILE"
fi
trap - EXIT
trap : INT TERM HUP
# By default a write to a closed pipe (PIPE) or to a log at its size limit (XFSZ) ends the script here, before the cleanup and
# the lock release. Ignored, the write returns an error instead.
trap '' PIPE XFSZ
set +e # the restore is done: every step below is tried, whatever happened to the one before
bk_log "RESTORE VERIFIED into project '$PROJECT' (volumes $PG_VOL, $MINIO_VOL). Stack is stopped."
bk_log "WARNING: this restore brings back the state of $BACKUP_CREATED_AT. $ACTIVE_API_TOKENS API token(s) are active in it. Before switching traffic, re-apply every API token revocation, capability grant/deny change and role change made after $BACKUP_CREATED_AT (restore never revokes anything itself)."
bk_shell_note
bk_log "Switch traffic: stop the old stack's edge/backend, then start this one with the SAME env plus"
bk_log "  $BK_HINT_VALUES(put each of them on its own line in $ENV_FILE; values exported in the shell win over that file: change or unset them too),"
bk_log "  and run (keep $PINS_FILE: it pins the verified images; use it on every start of this project; upgrade.sh keeps it current):"
bk_log "  $(bk_dc_hint "$PINS_FILE") up -d --force-recreate </dev/null"
[ "$HAS_PINS" -eq 0 ] || bk_log "The earlier pin file is kept: $PINS_PRE"
if [ "$IS_LIVE" -eq 1 ]; then
  bk_log 'Way back to the old volumes: first stop this stack, then'
  back_pins=''
  if [ "$HAS_PINS" -eq 1 ]; then
    back_pins="$PINS_FILE"
    bk_log '  put the earlier pin file back:'
    bk_log "  mv -f $(printf '%q' "$PINS_PRE") $(printf '%q' "$PINS_FILE")"
  else
    bk_log "  move the pin file $PINS_FILE away. $LOCAL_IMAGES_NOTE"
  fi
  bk_log '  and start the old one:'
  bk_log "  $(live_dc_hint "$back_pins") up -d --force-recreate </dev/null"
fi
# Exit 1 reports that this last line could not be written. It stands for the result above, whose lines are not checked one by
# one. The cleanup and the lock release still run; the new pin file and the copy of the earlier one stay.
result_rc=0
bk_log 'Cleaning up.' || result_rc=1
# Cleanup, after the whole result: an error here is a warning and does not change the exit code. The temporary pin file is
# only left if mv failed after all.
for f in "$PINS_NEW" "$TMP"; do
  rm -rf -- "${f:?}" || bk_log "WARNING: could not remove $f"
done
bk_lock_release
exit "$result_rc"
