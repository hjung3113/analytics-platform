#!/usr/bin/env bash
#
# Upgrade entry point of the production stack (#1266 b6, OPS-05).
#
#   BACKUP_ROOT=/srv/platform-backups bash scripts/release/upgrade.sh <local | new-image-tag> [--project NAME]
#                                                                    [--env-file FILE] [--compose-file FILE]
#
# The new images must already exist on this host (build or `docker load` them first; the web image comes from
# scripts/release/build-web-image.sh run at the same commit, then `docker tag platform-release-web:local platform-release-web:<tag>`):
#   local        they are already tagged platform-release-{backend,migrate,web}:local (warns when the web image is older
#                than the backend image)
#   <tag>        platform-release-{backend,migrate,web}:<tag> exist (all three, or nothing is stopped); they are retagged
#                to :local together
#
# Steps (stops at the first failure; the backend is NOT started again until the migration succeeded):
#   0. the immutable ids of the three target images are read once; the check, the :local tags and the pins below all use them.
#      A one-off container of the backend service on the target image judges the menu bundle and snapshot (lib.sh bk_menu_check;
#      it ends at once when MENU_DECLARATIONS_FILE is unset). What the new server would refuse, a check that cannot run, or a
#      compose file that starts another backend image than :local (without a restore pin file) stops here
#   1. data services started when they are down (an existing container as it is). Refuses when postgres or minio would get another data
#      volume than they use now: an upgrade never moves data. Supported identity (platform, v0.24.0 or later), current journal vs the target migrate image's
#      journal (read-only compare of applied migration hashes with the hashes of the image's migrations; refuses on divergence);
#      the job queue schema version of the database must be the one the installed backend image needs (refuses, naming the way out);
#      several containers of the backend or the edge are refused too
#   2. images of the installed containers (backend, migrate, edge; running or stopped; never a one-off `run`) tagged :pre-<UTC timestamp>
#      (the rollback set); when one gives no image the script says why and goes on without that tag
#   3. stop the backend (writers and jobs), backup.sh --keep-stopped (under this script's maintenance lock), verify-backup.sh; either failing
#      (or an interruption) = stop here. When the backend was running at the start and the lock is not kept, it prints the safe restart
#      (`docker start` of the container; with `local`, `up -d` would run the new migrate image)
#      Then the data settings are compared again (changed since step 1 = stop here, nothing started with them) and `up -d` of the data
#      services runs, so that changed images or settings of postgres and minio take effect. A failure = stop here, printing how to start
#      them and only after that the rerun or the start of the backend (that one when it was running at the start), as long as both containers
#      and the configuration still name the checked data. Otherwise, or when postgres or minio then has other data than the checked
#      one or that cannot be read = stop here, printing only the restore
#   4. only now the checked image ids take the :local tags, then the migrate job runs (drizzle-kit migrate, then the job queue schema version, raised only because this script asks for it); a non-zero exit leaves
#      the backend stopped and prints the restore command for the matching backup and the image rollback command
#   5. the data settings are compared once more (changed = the stack is not started), docker compose up -d --no-build, the data of both
#      containers is compared (other data or not readable = stop here, printing `docker stop` of backend and edge and only the restore), then /health/ready must return 200; if it does not, the stack stays up on the new images over the
#      migrated database and the script prints the `stop backend edge` command to run before any restore. If `up -d` itself fails
#      or is interrupted, it prints which of backend and edge run, that stop command when one does, and how to go on with the new release
#      (only the restore when the data of both services is not confirmed then)
# When the backend was not running at the start, a failure from step 3 on prints one block (go on, go back) and no
# start command for the backend. After a failed start of postgres or minio the block has no «go on»: the rerun is named once, after
# their start command. For data that is not confirmed only the restore is printed, whatever ran at the start.
# A restored installation has docker-compose.restore-<project>.yml (restore.sh) pinning the three images by immutable id.
# Then steps 4-5 run with a pin file naming the TARGET image ids (never the old pins); on success it replaces the restore
# pin file atomically and the previous one is kept as docker-compose.restore-<project>.yml.pre-<UTC timestamp>; on failure
# the original pin file is left untouched. Without that file nothing changes.
# The whole run holds the per-installation maintenance lock (ops/platform-api/.maintenance/<project>.lock); a second
# backup/upgrade exits 3 at once. No down migrations. No fixture seed or bootstrap is ever run. A pre-0076 (feedbackops/fops_*) install is refused by the
# backup step: finish the identity cutover first (ops/platform-api/docs/release/backup-restore-upgrade.md).

set -Eeuo pipefail
set +x

BK_TAG=upgrade
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OPS_ROOT="$(cd "$HERE/../.." && pwd)"
BACKUP_SCRIPTS="$OPS_ROOT/scripts/backup"
# shellcheck disable=SC1091
. "$BACKUP_SCRIPTS/lib.sh"

PROJECT="${BACKUP_PROJECT:-platform-api}"
ENV_FILE="${BACKUP_ENV_FILE:-$OPS_ROOT/.env.production}"
COMPOSE_FILE="${BACKUP_COMPOSE_FILE:-$OPS_ROOT/docker-compose.production.yml}"
TARGET=''

usage() { sed -n '3,/^$/p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2; }
while [ "$#" -gt 0 ]; do
  case "$1" in
    --help|-h) usage; exit 0 ;;
    --project) PROJECT="${2:-}"; shift 2 || bk_die '--project needs a value' 2 ;;
    --env-file) ENV_FILE="${2:-}"; shift 2 || bk_die '--env-file needs a value' 2 ;;
    --compose-file) COMPOSE_FILE="${2:-}"; shift 2 || bk_die '--compose-file needs a value' 2 ;;
    -*) bk_die "unknown argument: $1 (see --help)" 2 ;;
    *) [ -z "$TARGET" ] || bk_die 'only one target (local or an image tag) may be given' 2; TARGET="$1"; shift ;;
  esac
done

[ -n "$TARGET" ] || bk_die 'usage: upgrade.sh <local | new-image-tag> (see --help)' 2
[[ "$TARGET" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]] || bk_die "invalid image tag '$TARGET'" 2
[[ "$PROJECT" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || bk_die "invalid compose project name '$PROJECT'" 2
bk_check_root
[ -f "$ENV_FILE" ] || bk_die "env file not found: $ENV_FILE (--env-file)" 2
[ -f "$COMPOSE_FILE" ] || bk_die "compose file not found: $COMPOSE_FILE" 2
command -v docker >/dev/null 2>&1 || bk_die 'docker is required' 2

BACKEND_REPO="${BACKUP_BACKEND_IMAGE_REPO:-platform-release-backend}"
MIGRATE_REPO="${BACKUP_MIGRATE_IMAGE_REPO:-platform-release-migrate}"
NEW_MIGRATE="$MIGRATE_REPO:$TARGET"
NEW_BACKEND="$BACKEND_REPO:$TARGET"
WEB_REPO="${BACKUP_WEB_IMAGE_REPO:-platform-release-web}"
NEW_WEB="$WEB_REPO:$TARGET"
docker image inspect "$NEW_MIGRATE" >/dev/null 2>&1 || bk_die "image $NEW_MIGRATE not found on this host; build or load it first"
docker image inspect "$NEW_BACKEND" >/dev/null 2>&1 || bk_die "image $NEW_BACKEND not found on this host; build or load it first"
if [ "$TARGET" != local ]; then
  docker image inspect "$NEW_WEB" >/dev/null 2>&1 || bk_die "image $NEW_WEB not found on this host; nothing was stopped. Build it at the same commit (scripts/release/build-web-image.sh) and tag it: docker tag $WEB_REPO:local $NEW_WEB"
else
  web_created="$(docker image inspect --format '{{.Created}}' "$WEB_REPO:local" 2>/dev/null)" || web_created=''
  backend_created="$(docker image inspect --format '{{.Created}}' "$BACKEND_REPO:local" 2>/dev/null)" || backend_created=''
  if [ -z "$web_created" ]; then
    bk_log "WARNING: $WEB_REPO:local not found; the edge would keep running (or fail to start) with another web build"
  elif [ -n "$backend_created" ] && [[ "${web_created:0:19}" < "${backend_created:0:19}" ]]; then
    bk_log "WARNING: $WEB_REPO:local ($web_created) is older than $BACKEND_REPO:local ($backend_created): the web bundle may not match the new API. Rebuild it with scripts/release/build-web-image.sh from the same commit unless that is intended."
  fi
fi

# Restored installation: the pin file must follow the upgrade (otherwise the next documented start returns the old images).
# Whether it exists, and the target image ids it will name, are decided ONCE below, under the maintenance lock (restore.sh
# writes this file under the same lock); HAS_PINS is the only thing the rest of the run looks at.
PINS_FILE="$(dirname "$COMPOSE_FILE")/docker-compose.restore-$PROJECT.yml"
PINS_NEW=''
PINS_PRE=''
PINS_SWAPPED=0
HAS_PINS=0
IMAGE_IDS=() # backend, migrate, web
BACKUP_DONE=0
ROLLBACK_PRINTED=0
MIGRATE_STARTED=0
MIGRATED=0
QUIESCED=0
STACK_STARTED=0 # 1: the last `up -d` was called
STACK_UP=0      # 1: and it finished without an error or a signal
RESTORE_CMD=''
QUEUE_BEFORE=''
DB_ID=''            # the database cluster that was checked and backed up
DATA_MOUNTS=''      # where postgres and minio kept their data at the check (lines of mounted_data)
DATA_WHY=''         # why the last same_data said no
DATA_STATE=''       # `changed`: the configuration is not shown to keep the data, nothing was started with it; `starting`: an `up` with it was called; `unconfirmed`: postgres or minio may be on other data
BACKEND_ID=''
BACKEND_WAS_RUNNING=0 # 1: the installed images and this database worked together when this run started
EDGE_ID=''      # the image of the edge container (empty: there is none; `unreadable`: it could not be read)
PINS_MATCH=0    # 1 only when the pin file names the images of the installed backend and edge: the one case in which it is a way back
PINS_OTHER=''   # why not: the services for which it names another image, with both ids
PINS_NO_ID=''   # why not: the services for which it names no image id that can be read

tmp="$(mktemp -d)"

# Interruption (INT/TERM/HUP) and every other exit: the lock is released only when nothing of this run can still be
# working. The nested backup (a background child that is waited for) and the migrate job (a background docker client
# plus its container) are told to stop and checked; if one cannot be confirmed stopped the lock stays, with the way to
# check and clear it. SIGKILL cannot be handled: it leaves the lock for the documented stale-lock procedure.
CHILD_PID=''
CHILD_KIND=''
MIGRATE_MAY_RUN=0
SETTLE_SECONDS="${BK_SETTLE_SECONDS:-60}"
run_child() { # run_child <backup|migrate> <command...>; the command's stdout is this function's stdout
  CHILD_KIND="$1"; shift
  "$@" &
  CHILD_PID=$!
  local rc=0
  wait "$CHILD_PID" || rc=$?
  CHILD_PID=''
  return "$rc"
}
migrate_containers() { # ids of running migrate containers of this project (one-off runs included); fails when docker cannot answer
  docker ps -q --filter "label=com.docker.compose.project=$PROJECT" --filter 'label=com.docker.compose.service=migrate'
}
settle_children() { # 0 = nothing started by this run can still be working
  local waited=0 ids
  if [ -n "$CHILD_PID" ] && kill -0 "$CHILD_PID" 2>/dev/null; then
    bk_log "interrupted: stopping the active $CHILD_KIND (waiting up to ${SETTLE_SECONDS}s)"
    while kill -0 "$CHILD_PID" 2>/dev/null; do
      # Repeated: a child that is busy in a foreground command acts on the signal only after that command.
      [ "$CHILD_KIND" != migrate ] || pkill -TERM -P "$CHILD_PID" 2>/dev/null || true
      kill -TERM "$CHILD_PID" 2>/dev/null || true
      [ "$waited" -lt "$SETTLE_SECONDS" ] || { bk_log "the $CHILD_KIND (pid $CHILD_PID) is still running"; return 1; }
      sleep 1
      waited=$((waited + 1))
    done
    wait "$CHILD_PID" 2>/dev/null || true
  fi
  CHILD_PID=''
  if [ "$MIGRATE_MAY_RUN" -eq 1 ]; then
    ids="$(migrate_containers 2>/dev/null)" || { bk_log 'could not ask docker whether the migrate job is still running'; return 1; }
    if [ -n "$ids" ]; then
      bk_log 'stopping the migrate container'
      # shellcheck disable=SC2086
      docker stop $ids >/dev/null 2>&1 || true
      ids="$(migrate_containers 2>/dev/null)" || ids='unknown'
      [ -z "$ids" ] || { bk_log 'the migrate container is still running'; return 1; }
    fi
  fi
  return 0
}
dc_hint() { # the operator's compose command for this project (with the files bk_dc gives compose: the override and the restore pin file, when there is one)
  local pins=''
  [ "$HAS_PINS" -eq 0 ] || pins="$PINS_FILE"
  bk_dc_hint "${BK_COMPOSE_OVERRIDE:-}" "$pins"
}
stop_stack_cmd() { # what stops backend and edge before a restore. Data not confirmed: by container name, because compose reads its files again, and they may be the cause
  local svc rc names=''
  [ "$DATA_STATE" = unconfirmed ] || { printf '%s stop backend edge' "$(dc_hint)"; return 0; }
  for svc in backend edge; do
    rc=0
    bk_service_container "$svc" 2>/dev/null || rc=$?
    [ "$rc" -ne 3 ] || { names=''; break; }
    [ -z "$SVC_NAMES" ] || names="${names:+$names }${SVC_NAMES//, / }"
  done
  if [ -n "$names" ]; then printf 'docker stop %s' "$names"
  else printf "docker stop <their names>. To find them: docker ps -a --filter label=com.docker.compose.project=%s --filter label=com.docker.compose.oneoff=False --format '{{.Label \"com.docker.compose.service\"}} {{.Names}}'" "$PROJECT"; fi
}
image_rollback_cmd() { # the docker tag commands that move :local back to the :pre-<ts> rollback set
  local s=''
  [ -z "$PRE_BACKEND" ] || s="docker tag $PRE_BACKEND $BACKEND_REPO:local"
  [ -z "$PRE_MIGRATE" ] || s="${s:+$s; }docker tag $PRE_MIGRATE $MIGRATE_REPO:local"
  [ -z "$PRE_WEB" ] || s="${s:+$s; }docker tag $PRE_WEB $WEB_REPO:local"
  printf '%s' "$s"
}
print_snapshot_rollback() {
  bk_log "   If using a declaration bundle, before starting or restoring the previous images, set MENU_DECLARATIONS_SNAPSHOT_FILE in $ENV_FILE to the snapshot staged for the previous release (and restore its matching bundle settings if changed)."
  bk_log "   Also clear or restore any exported MENU_DECLARATIONS_SNAPSHOT_FILE to match the previous release."
}
print_pins_unmatched() { # print_pins_unmatched <pin file>: why it is no way back from this run, and what is
  local back='the release it names' why="${PINS_OTHER:+names other images than the installed $PINS_OTHER}"
  [ -z "$PINS_NO_ID" ] || { why="${why:+$why and }names $PINS_NO_ID"; back='an earlier release (choose a backup of it that verify-backup.sh accepts)'; }
  [ "$EDGE_ID" != unreadable ] || why="${why:+$why and }cannot be compared with the installed edge: the image of its container could not be read"
  [ -n "$BACKEND_ID" ] || why='may not fit this database: there is no installed backend container to compare its images with'
  bk_log "   restore pin file $1 $why. Do NOT start $PROJECT with it. To go back to $back, restore a backup taken before the first failed upgrade into a new project (restore.sh writes that project's own pin file)."
}
print_pins_state() {
  if [ "$PINS_SWAPPED" -eq 1 ]; then
    bk_log "   restore pin file $PINS_FILE already names the new images; the earlier one is kept as $PINS_PRE"
  else
    bk_log "   restore pin file $PINS_FILE is unchanged."
  fi
}
print_backend_was_stopped() { # the only way-back text of a failed run that found the backend stopped (#4731): an order to try, restore.sh refuses a wrong choice
  bk_log 'The backend was not running when this run started, so this script cannot tell which release this database fits. It prints no start command for the previous images.'
  # After a failed start of postgres and minio the rerun waits for their start: print_stopped says both, in that order.
  [ "$DATA_STATE" = starting ] || bk_log '   Go on: correct the cause and run upgrade.sh again with the same arguments.'
  bk_log '   Go back: restore a backup of the volumes this project uses now into a new project with the images its manifest.json names, newest first. restore.sh refuses a backup whose database does not fit those images; then take the one before it.'
  if [ "$BACKUP_DONE" -eq 1 ]; then
    bk_log '   The backup of this run:'
    print_snapshot_rollback
    [ -z "$PRE_BACKEND" ] || bk_log "   image rollback: $(image_rollback_cmd)"
    bk_log "   $RESTORE_CMD"
  fi
  [ "$HAS_PINS" -eq 0 ] || print_pins_state
}
print_start_unfinished() { # print_start_unfinished <rc> <restore advice>: the last `up -d` failed or was interrupted (a signal is noted only after it ended, so it may have finished); docker says what runs now
  local names svc up='' down='' state on=', on the new images over the migrated database,' stop='Stop it' go='run upgrade.sh again with the same arguments.'
  # Plain `docker ps`: a restarting container counts too, it can come up and take writes. Never a one-off `run`.
  if names="$(docker ps --filter "label=com.docker.compose.project=$PROJECT" --filter 'label=com.docker.compose.oneoff=False' \
    --format '{{.Label "com.docker.compose.service"}}' 2>/dev/null)"; then
    for svc in backend edge; do
      if grep -qx "$svc" <<<"$names"; then up="${up:+$up, }$svc"; else down="${down:+$down, }$svc"; fi
    done
    state="Running or restarting: ${up:-none}; not running: ${down:-none}."
    [ -n "$up" ] || stop=''
  else
    state='Docker could not be asked whether backend and edge are running.'
    stop='If one is, stop it'
  fi
  # The database that was migrated is the checked one. Which one the stack has now is not known when the data is not confirmed.
  [ "$DATA_STATE" != unconfirmed ] || on=' on the new images'
  bk_log "UPGRADE STOPPED (exit $1). The last \`up -d\`$on failed or was interrupted. $state"
  [ -z "$stop" ] || bk_log "   $stop $2"
  if [ "$DATA_STATE" = unconfirmed ]; then bk_log '   The way on is the restore above.'; return 0; fi
  # The pin file still names the previous images, and a run that found the backend stopped prints no start command (#4731).
  if [ "$HAS_PINS" -eq 0 ] && [ "$BACKEND_WAS_RUNNING" -eq 1 ]; then go="start it: $(dc_hint) up -d --no-build"; fi
  bk_log "   To go on with the new release, correct the cause, then $go"
}
print_stopped() { # the last lines of a failed run whose maintenance work has settled: what state the stack is in now
  local rc="$1" stop
  if [ "$STACK_STARTED" -eq 1 ]; then
    stop="before starting a restore: $(stop_stack_cmd)"
    [ "$STACK_UP" -eq 1 ] || { print_start_unfinished "$rc" "$stop"; return 0; }
    if [ "$DATA_STATE" = unconfirmed ]; then
      bk_log "UPGRADE STOPPED (exit $rc). The stack was started (up -d) on the new images, and the new backend may already write to other data than the one that was checked. Stop it now, $stop"
      bk_log '   The way on is the restore above.'
      return 0
    fi
    bk_log "UPGRADE STOPPED (exit $rc). The stack was started (up -d) on the new images over the migrated database and stays up (restart: unless-stopped). Stop it $stop"
    return 0
  fi
  bk_log "UPGRADE STOPPED (exit $rc). The backend was not started again by this script."
  if [ "$DATA_STATE" = unconfirmed ]; then bk_log 'Nothing was migrated. The way on is the restore above.'; return 0; fi
  if [ "$DATA_STATE" = changed ]; then
    bk_log "No \`up\` for $PROJECT before the compose configuration names the data in use again (${DATA_MOUNTS//$'\n'/, }): it could move the data."
    [ "$MIGRATE_STARTED" -eq 1 ] || [ "$BACKEND_WAS_RUNNING" -eq 0 ] || bk_log "Nothing was migrated. To serve again without upgrading, restart the existing container: $(bk_start_backend_cmd)"
    return 0
  fi
  if [ "$DATA_STATE" = starting ]; then # on_exit read both just now
    bk_log "Nothing was migrated. Postgres or minio may be down or on settings that do not fit; their containers and the configuration still name the data that was checked. Correct the cause without changing that (RELEASE_POSTGRES_VOLUME and RELEASE_MINIO_VOLUME, also in the shell), then start them: $(bk_data_up_cmd)"
    if [ "$BACKEND_WAS_RUNNING" -eq 1 ]; then bk_log "   Only then run upgrade.sh again with the same arguments, or serve again without upgrading: $(bk_start_backend_cmd)"
    else bk_log '   Only then run upgrade.sh again with the same arguments. The other way is to go back as described above.'; fi
    return 0
  fi
  { [ "$QUIESCED" -eq 1 ] && [ "$BACKUP_DONE" -eq 0 ]; } || return 0
  [ "$BACKEND_WAS_RUNNING" -eq 1 ] || { bk_log 'This run migrated nothing. Whether the installation may be started as it was: backup-restore-upgrade.md, «The backend was not running when the script started».'; return 0; }
  # Stopped in step 3: nothing was migrated. Only `docker start` restarts the existing container without a migration.
  bk_log "Nothing was migrated. To serve again without upgrading, restart the existing container: $(bk_start_backend_cmd)"
  # `up -d` runs the images of the pin file, so moving :local back is no way out here.
  if [ "$HAS_PINS" -eq 1 ] && [ "$PINS_MATCH" -eq 0 ]; then print_pins_unmatched "$PINS_FILE"; return 0; fi
  [ "$TARGET" = local ] || return 0
  if [ -n "$PRE_MIGRATE" ]; then
    print_snapshot_rollback
    bk_log "   Target local: the :local tags already hold the new images, so \`up -d\` would first run the NEW migrate image on a database without a verified backup. Use \`$(bk_start_backend_cmd)\` only, or first move :local back: $(image_rollback_cmd)"
  else
    bk_log "   Target local: the :local tags already hold the new images, so \`up -d\` would first run the NEW migrate image on a database without a verified backup (no :pre-$TS migrate tag was taken). Use \`$(bk_start_backend_cmd)\` only."
  fi
}
print_previous_start() { # print_previous_start [unsettled]; last, because the job queue schema version may have to go back first
  local now='' when='' pins_kept="restore pin file $PINS_FILE is unchanged (it still names the previous images)" read_version="$(dc_hint) exec -T postgres psql -U postgres -d platform -c 'select version from pgboss.version'"
  # A failed run that found the backend stopped: print_rollback said it. A successful one ends in the image rollback like any other.
  [ "$BACKEND_WAS_RUNNING" -eq 1 ] || [ "$ROLLBACK_PRINTED" -eq 0 ] || return 0
  [ -z "$DATA_STATE" ] || return 0 # the data comes first: print_stopped says it
  if [ "${1:-}" = unsettled ]; then
    # The migrate job may still commit: no version or journal read now would be final, so no start command either.
    [ "$PINS_MATCH" -eq 0 ] || bk_log "   $pins_kept."
    bk_log "   The job queue schema version is unknown (it was $QUEUE_BEFORE before this upgrade). Do not start the previous release yet: the maintenance work of this run must have ended first (check below). Then read the version: $read_version, and follow backup-restore-upgrade.md, Job queue schema version."
    return 0
  fi
  # With a pin file that is no way back, nothing starts the previous images on this database: the restore printed above needs no
  # change to it, and a rerun of upgrade.sh says itself what to do when the version does not fit (check_installed_backend).
  [ "$HAS_PINS" -eq 0 ] || [ "$PINS_MATCH" -eq 1 ] || return 0
  # pg-boss 12.18 refuses a job queue schema newer than its own.
  if [ "$MIGRATE_STARTED" -eq 1 ]; then
    # Read here and never remembered: a migrate job that failed or was interrupted may have committed.
    now="$(bk_queue_version 2>/dev/null)" || now=''
    if [ -z "$now" ]; then
      when="Only when the job queue schema version is $QUEUE_BEFORE again: "
      bk_log "   The job queue schema version is unknown (it could not be read; it was $QUEUE_BEFORE before this upgrade). Before starting the previous backend image on this database, read it: $read_version. If it is not $QUEUE_BEFORE, follow backup-restore-upgrade.md, Job queue schema version."
    elif [ "$now" != "$QUEUE_BEFORE" ]; then
      when='After that statement: '
      bk_log "   The migrate job moved the job queue schema from version $QUEUE_BEFORE to $now. To start the previous backend image on this database, first run: $(dc_hint) stop backend; $(dc_hint) exec -T postgres psql -U postgres -d platform -c 'update pgboss.version set version = $QUEUE_BEFORE' (backup-restore-upgrade.md, Job queue schema version)"
    fi
  fi
  # A start command only when the pin file still names the images this run found installed and it applied no migration.
  { [ "$PINS_MATCH" -eq 1 ] && [ "$PINS_SWAPPED" -eq 0 ] && [ "$MIGRATED" -eq 0 ]; } || return 0
  if [ "$MIGRATE_STARTED" -eq 1 ] && [ "$pending" != 0 ]; then
    bk_log "   $pins_kept. ${when}Start $PROJECT with it only if the migration journal shows none of the $pending pending migration(s) applied ($(dc_hint) exec -T postgres psql -U postgres -d platform -c 'select id, hash, created_at from drizzle.__drizzle_migrations order by id desc limit 5'): $(dc_hint) up -d; otherwise restore the backup above into a new project."
  else
    bk_log "   $pins_kept${when:+. }${when:-; }start the previous release with it: $(dc_hint) up -d"
  fi
}
print_data_unconfirmed() { # the only way on once postgres or minio may be on other data than the one backed up: no start command and no rerun, for any state of the backend and the pin file
  bk_log "Do NOT start $PROJECT or run upgrade.sh on it again: this run could not confirm that its postgres and minio stay on the data that was backed up. Restore the verified backup of this run into a new project:"
  print_snapshot_rollback
  bk_log "   $RESTORE_CMD"
  [ -z "$PRE_BACKEND" ] || bk_log "   restore.sh needs the images of that backup as :local: $(image_rollback_cmd)"
  [ "$BACKEND_WAS_RUNNING" -eq 1 ] || bk_log '   The backend was not running when this run started: restore.sh refuses the backup if its database does not fit those images. Then take the one before it.'
  [ "$HAS_PINS" -eq 0 ] || bk_log "   restore pin file $PINS_FILE is unchanged. It names images, not data, so it does not make a start safe."
}
print_rollback() { # the one place that tells how to go back after a failure past the backup step (backend stopped at the start: past `stopping backend`); printed once
  [ "$ROLLBACK_PRINTED" -eq 0 ] || return 0
  ROLLBACK_PRINTED=1
  [ "$DATA_STATE" != unconfirmed ] || { print_data_unconfirmed; return 0; }
  [ "$BACKEND_WAS_RUNNING" -eq 1 ] || { print_backend_was_stopped; return 0; }
  bk_log "Rollback: restore the matching data and release inputs:"
  print_snapshot_rollback
  bk_log "   $RESTORE_CMD"
  if [ "$HAS_PINS" -eq 1 ]; then
    if [ "$PINS_MATCH" -eq 0 ]; then
      local pins="$PINS_FILE"
      [ "$PINS_SWAPPED" -eq 0 ] || pins="$PINS_PRE"
      print_pins_state
      [ -z "$PINS_OTHER" ] || bk_log "   The backup above holds the release that was installed when this run started, not the one $pins names."
      print_pins_unmatched "$pins"
    elif [ "$PINS_SWAPPED" -eq 1 ]; then
      bk_log "   restore pin file $PINS_FILE already names the new images; roll back with mv -f '$PINS_PRE' '$PINS_FILE' together with the image rollback"
    elif [ "$MIGRATED" -eq 1 ]; then
      # The database of $PROJECT already has migrations the previous images do not know: starting them on it is the
      # mismatch the pin file exists to prevent.
      bk_log "   restore pin file $PINS_FILE is unchanged (it still names the previous images). Do NOT start $PROJECT with it: its database is already migrated. Go back by restoring the backup above into a new project (restore.sh writes that project's own pin file)."
    elif [ -n "$DATA_STATE" ]; then
      print_pins_state # print_stopped says what to start
    fi # still on the previous images, nothing known to be applied: print_previous_start says whether and how to start them
  fi
  [ -z "$PRE_BACKEND" ] || bk_log "   image rollback: $(image_rollback_cmd)"
}
on_exit() {
  local rc=$? failed_late=0
  trap '' INT TERM HUP
  trap - EXIT
  # Decided before the cleanup below removes .new-<ts>: already gone here means the mv happened (a signal can skip its assignment).
  [ -z "$PINS_PRE" ] || [ -e "$PINS_NEW" ] || PINS_SWAPPED=1
  # An `up` that failed or was interrupted can have recreated a container. What is printed below holds only for data read now.
  if [ "$DATA_STATE" = starting ]; then
    if ! same_data mounted || ! same_data configured; then
      DATA_STATE=unconfirmed
      bk_log "$DATA_WHY"
    elif [ "$STACK_STARTED" -eq 1 ]; then DATA_STATE=''; fi
  fi
  if [ "$rc" -ne 0 ] && { [ "$BACKUP_DONE" -eq 1 ] || { [ "$QUIESCED" -eq 1 ] && [ "$BACKEND_WAS_RUNNING" -eq 0 ]; }; }; then failed_late=1; print_rollback; fi
  [ -z "$PINS_NEW" ] || rm -f -- "$PINS_NEW"
  if settle_children; then
    [ "$failed_late" -eq 0 ] || print_previous_start
    rm -rf -- "${tmp:?}"
    if [ "$BK_LOCK_HELD" -eq 1 ]; then
      bk_lock_release
      [ "$rc" -eq 0 ] || print_stopped "$rc"
    fi
  else
    [ "$failed_late" -eq 0 ] || print_previous_start unsettled
    rm -rf -- "${tmp:?}"
    bk_log "UPGRADE STOPPED (exit $rc) but maintenance work of this run may still be running. The maintenance lock is KEPT: $(bk_lock_path)"
    bk_log "Check: ps -p ${CHILD_PID:-<pid above>}; docker ps --filter label=com.docker.compose.project=$PROJECT --filter label=com.docker.compose.service=migrate"
    bk_log "Only when nothing is running any more, clear the lock: rm -rf '$(bk_lock_path)'"
    [ "$rc" -ne 0 ] || rc=1
  fi
  exit "$rc"
}
# The backup of step 3 pairs this database with the installed backend image, and the way back relies on that pair. An earlier
# upgrade that did not finish, or new images started without this script, leave a pair that cannot start.
refuse_several() { # refuse_several <reason>
  bk_die "$1. Nothing was stopped or migrated. Remove the container that is not in use (docker rm <name>), then run this again."
}
check_installed_edge() { # sets EDGE_ID; refuses only when there are several
  local found=0
  bk_service_image edge || found=$?
  case "$found" in
    0) EDGE_ID="$SVC_IMAGE" ;;
    1) EDGE_ID='' ;;
    2) refuse_several "$SVC_WHY" ;;
    *) EDGE_ID=unreadable ;;
  esac
}
check_installed_backend() { # sets what bk_read_running_backend sets; refuses unless QUEUE_BEFORE is what the installed backend image needs
  local needs override=''
  bk_read_running_backend
  case "$BACKEND_FOUND" in
    1) return 0 ;;
    2) refuse_several "$BACKEND_WHY" ;;
    4) bk_die "$BACKEND_WHY; nothing was stopped" ;;
  esac
  needs="$(bk_image_queue_version "$BACKEND_ID")" || bk_die "could not read the job queue schema version that the installed backend image $BACKEND_ID needs; nothing was stopped"
  [ "$QUEUE_BEFORE" != "$needs" ] || return 0
  bk_log "The job queue schema version of the database is $QUEUE_BEFORE, but the installed backend image $BACKEND_ID needs $needs."
  if [ "$QUEUE_BEFORE" -gt "$needs" ]; then
    bk_log 'An earlier upgrade raised the number and did not finish, or the identity cutover of a newer release applied the migration that raises it. Put it back, then upgrade again (backup-restore-upgrade.md, Job queue schema version):'
    bk_log "   1. $(dc_hint) stop backend"
    bk_log "   2. $(dc_hint) exec -T postgres psql -U postgres -d platform -c 'update pgboss.version set version = $needs'"
    [ -z "${BK_COMPOSE_OVERRIDE:-}" ] || override="BK_COMPOSE_OVERRIDE=$(printf '%q' "$BK_COMPOSE_OVERRIDE") "
    bk_log "   3. $override$(printf 'BACKUP_ROOT=%q bash %q %q --project %q --env-file %q --compose-file %q' "$BACKUP_ROOT" "$HERE/upgrade.sh" "$TARGET" "$PROJECT" "$ENV_FILE" "$COMPOSE_FILE")"
  else
    bk_log 'This backend image cannot start on this database: new images were started without upgrade.sh. Put the previous images back first, then run upgrade.sh again (backup-restore-upgrade.md, Job queue schema version, «Upgrade that database again»).'
  fi
  bk_die 'the database does not match the installed backend. Nothing was stopped or migrated.'
}
db_cluster_id() { bk_psql -d postgres -c 'select system_identifier from pg_control_system()'; }
# Where postgres and minio keep their data by the compose configuration, as an `up -d` called now gets it (a pin file names images
# only). Prints "<service> volume <name>" or "<service> bind <path>" lines; a place that is not read with certainty has no line.
# What is read is a closed set, and everything else is refused:
#   a logical volume key and its reference   [a-zA-Z0-9._-]+ (compose schema)
#   a volume name                            [a-zA-Z0-9][a-zA-Z0-9_.-]* (docker)
#   a bind source                            an absolute path without a line break
# each in the forms compose writes a string in: plain (a leading hyphen too), or in quotes when the plain form would be another type
# or an indicator (`"123"`, `"true"`, `"null"`, `"1.5"`, `'-'`). A key of more than 128 characters stands after `? `, its value after `: `.
# The resolved configuration holds secrets: it only goes through this pipe, and the error text of compose is dropped.
configured_data() {
  bk_dc config 2>/dev/null | awk '
    # The string of one YAML scalar as compose writes it: plain, single-quoted (a quote doubled) or double-quoted, with each dollar
    # sign doubled. Empty for any other form.
    function decode(s,   q, i, c, n, out) {
      if (index(s, "\n")) return ""
      q = substr(s, 1, 1)
      if (q == "\"" || q == "\047") {
        if (length(s) < 2 || substr(s, length(s)) != q) return ""
        s = substr(s, 2, length(s) - 2)
        for (i = 1; i <= length(s); i++) {
          c = substr(s, i, 1)
          if (c == q || (q == "\"" && c == "\\")) {
            n = substr(s, ++i, 1)
            if (c == "\"" || (c == "\047" && n != c)) return ""
            if (c == "\\" && n == "t") n = "\t"
            else if (c == "\\" && n != "\\" && n != "\"") return ""
            c = n
          }
          out = out c
        }
        s = out
      } else if (s !~ /^[-A-Za-z0-9\/_.]/ || s ~ /^-( |$)|: |:$| #| $/) return ""
      out = s
      gsub(/\$\$/, "", out)
      if (index(out, "$")) return ""
      gsub(/\$\$/, "$", s)
      return s
    }
    function volume_key(s) { s = decode(s); return s ~ /^[a-zA-Z0-9._-]+$/ ? s : "" }
    function volume_name(s) { s = decode(s); return s ~ /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/ ? s : "" }
    function bind_source(s) { s = decode(s); return s ~ /^\// ? path(s) : "" }
    function path(s) { if (s != "/") sub(/\/+$/, "", s); return s }
    function take(k) { sub(/^ *[a-z]+: ?/, ""); raw[k] = $0; last = k; depth = indent }
    function item(   place) { # the end of one entry of `volumes:`
      if (entry) {
        place = path(decode(raw["target"]))
        if (place == "") unsure[service] = 1
        if (place == data[service]) { type[service] = raw["type"]; from[service] = raw["source"] }
      }
      entry = 0
      raw["type"] = raw["source"] = raw["target"] = ""
    }
    BEGIN { data["postgres"] = "/var/lib/postgresql/data"; data["minio"] = "/data" }
    { indent = match($0, /[^ ]/) - 1 }
    # A value that goes on over more lines: a line break is one space. An empty line would be a line break of the value.
    last != "" && indent < 0 { raw[last] = raw[last] "\n"; next }
    last != "" && indent > depth { raw[last] = raw[last] " " substr($0, indent + 1); next }
    { last = "" }
    /^[^ ]/ { item(); top = $1; service = section = key = "" }
    top == "services:" && /^  [^ ]/ { item(); service = $1; sub(/:$/, "", service); section = "" }
    top == "services:" && /^    [^ -]/ { item(); section = $1 }
    top == "services:" && section == "volumes:" && (service in data) {
      if ($0 ~ /^ +- /) { item(); sub(/- /, "  "); indent += 2; entry = indent }
      if (entry && indent == entry && $1 ~ /^(type|source|target):$/) take(substr($1, 1, length($1) - 1))
    }
    top == "volumes:" && /^  : / { sub(/:/, " "); indent = 4 }
    top == "volumes:" && /^  [^ ]/ { key = substr($0, 3); if (!sub(/^[?] /, "", key)) sub(/:$/, "", key); key = volume_key(key) }
    top == "volumes:" && /^    name:/ { take("name of " key) }
    END {
      item()
      for (s in data) {
        place = ""
        if (type[s] == "bind") place = bind_source(from[s])
        else if (type[s] == "volume" && volume_key(from[s]) != "") place = volume_name(raw["name of " volume_key(from[s])])
        if (!(s in unsure) && place != "") print s, type[s], place
      }
    }'
}
data_dir() { if [ "$1" = postgres ]; then echo /var/lib/postgresql/data; else echo /data; fi; } # where the service has its data in its container
mounted_data() { # the same lines from the containers as they are now
  local svc mount
  for svc in postgres minio; do
    bk_service_container "$svc" || continue
    # The dot keeps the line breaks at the end, which `$(...)` drops; docker itself adds one. A source with a line break has no line
    # here: what reads these lines would compare a part of it.
    mount="$(docker inspect --format "{{range .Mounts}}{{if eq .Destination \"$(data_dir "$svc")\"}}{{.Type}} {{if eq .Type \"volume\"}}{{.Name}}{{else}}{{.Source}}{{end}}{{end}}{{end}}" "$SVC_ID" 2>/dev/null && printf .)" || continue
    mount="${mount%$'\n'.}"
    if [[ "$mount" =~ ^[a-z]+\ . ]] && [[ "$mount" != *$'\n'* ]]; then printf '%s %s\n' "$svc" "$mount"; fi
  done
}
# The one comparison of the data settings: an upgrade never moves data, so both services keep what DATA_MOUNTS says from the first
# check to the end of the run. The configuration is read again by every `up`, and files and variables can change in between.
same_data() { # same_data <configured|mounted>: is that, read now, what DATA_MOUNTS says for both services? If not, or not readable, DATA_WHY says why
  local lines svc was is moved=''
  DATA_WHY=''
  lines="$("$1_data")" || lines=''
  for svc in postgres minio; do
    was="$(sed -n "s/^$svc //p" <<<"$DATA_MOUNTS")"
    is="$(sed -n "s/^$svc //p" <<<"$lines")"
    if [ -z "$is" ] && [ "$1" = mounted ]; then
      DATA_WHY="could not read where $svc keeps its data now (the mount at $(data_dir "$svc") of its container; a path with a line break is not read)"
      return 1
    elif [ -z "$is" ]; then
      DATA_WHY="could not read where the compose configuration puts the data of $svc (its mount at $(data_dir "$svc"); see why: $(bk_dc_hint "${BK_COMPOSE_OVERRIDE:-}") config --quiet; no message there: it is written in a form this script does not read)"
      return 1
    fi
    [ "$was" = "$is" ] || case "$1" in
      mounted) moved="${moved:+$moved and }$svc (checked $was, now $is)" ;;
      *) moved="${moved:+$moved and }$svc (now $was, configured $is)" ;;
    esac
  done
  [ -n "$moved" ] || return 0
  if [ "$1" = mounted ]; then DATA_WHY="other data than this run checked is in use by $moved"
  else DATA_WHY="the compose configuration would put $moved on other data"; fi
  return 1
}
KEEP_DATA="Name the volumes in use again (RELEASE_POSTGRES_VOLUME, RELEASE_MINIO_VOLUME; an exported value wins over $ENV_FILE), then run this again."
check_data_volumes() { # sets DATA_MOUNTS; refuses when the later `up -d` calls would put postgres or minio on other data
  local rest="Nothing was stopped or migrated. $KEEP_DATA An upgrade never moves data: to move it, take a backup and restore it with restore.sh into a new project."
  DATA_MOUNTS="$(mounted_data)"
  same_data mounted || bk_die "$DATA_WHY. $rest"
  same_data configured || bk_die "$DATA_WHY. $rest"
}
check_data_before_up() { # check_data_before_up <what this run has done>: right before an `up` that reads the configuration again
  DATA_STATE=changed
  same_data configured || bk_die "$DATA_WHY. The backend is stopped$1 $KEEP_DATA"
}
check_data_after_up() { # check_data_after_up <what this run has done>. Until it passed, nothing may lead to a start on this data
  DATA_STATE=unconfirmed
  same_data mounted || bk_die "$DATA_WHY; $1"
}
apply_data_settings() { # recreates postgres and minio when their image or settings changed (step 1 only started them)
  local id stays='nothing was migrated and the backend stays stopped'
  check_data_before_up ' and the backup is done; postgres and minio were not started again and nothing was migrated.'
  DATA_STATE=starting
  bk_log 'applying the current settings of postgres and minio'
  bk_dc up -d --no-deps --wait postgres minio >/dev/null \
    || bk_die "postgres and minio did not start with their current settings; $stays"
  check_data_after_up "$stays"
  id="$(db_cluster_id)" || bk_die "could not read which database postgres runs now; $stays"
  [ "$id" = "$DB_ID" ] || bk_die "with its current settings postgres runs another database than the one this run checked and backed up; $stays"
  DATA_STATE=''
}
compare_pins() { # sets PINS_MATCH, PINS_OTHER and PINS_NO_ID; never refuses, it only chooses what is printed
  local svc installed named
  # Not the migrate image: a pin file may name a newer one next to the previous backend (restore of a rolled back installation).
  for svc in backend edge; do
    installed="$BACKEND_ID"
    [ "$svc" = backend ] || installed="$EDGE_ID"
    [ "$svc" = backend ] || [ -n "$installed" ] || continue
    if ! named="$(bk_pins_image "$PINS_FILE" "$svc")"; then
      PINS_NO_ID="${PINS_NO_ID:+$PINS_NO_ID and }no $svc image id that can be read"
    elif [[ "$installed" == sha256:* ]] && [ "$named" != "$installed" ]; then
      PINS_OTHER="${PINS_OTHER:+$PINS_OTHER and }$svc ($named, installed $installed)"
    fi
  done
  if [ -n "$BACKEND_ID" ] && [ "$EDGE_ID" != unreadable ] && [ -z "$PINS_OTHER$PINS_NO_ID" ]; then PINS_MATCH=1; fi
}
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP
trap on_exit EXIT
bk_lock_acquire upgrade

# Pin decision and target ids under the lock, before anything is stopped. A failure here still says nothing was stopped.
[ ! -f "$PINS_FILE" ] || HAS_PINS=1
for img in "$NEW_BACKEND" "$NEW_MIGRATE" "$NEW_WEB"; do
  img_id="$(docker image inspect --format '{{.Id}}' "$img" 2>/dev/null)" || img_id=''
  if ! [[ "$img_id" =~ ^sha256:[A-Za-z0-9]+$ ]]; then
    # Target local without a web image was only warned about above; a restore pin file must name one.
    { [ "$img" = "$WEB_REPO:local" ] && [ "$HAS_PINS" -eq 0 ]; } || bk_die "cannot read the immutable id of $img; nothing was stopped"
    img_id=''
  fi
  IMAGE_IDS+=("$img_id")
done

# Judge the selected menu bundle and snapshot while the old backend is still serving.
bk_menu_check "${IMAGE_IDS[0]}" "$tmp" || bk_die 'menu bundle and snapshot check failed; nothing was stopped'
if [ "$HAS_PINS" -eq 0 ]; then
  # `config --images backend` also lists the images of its dependencies. The list stays the same when a last file names the
  # expected image for the backend only if the backend already has that name.
  printf 'services:\n  backend:\n    image: %s\n' "$BACKEND_REPO:local" >"$tmp/expected-image.yml" \
    || bk_die "could not write the temporary compose file $tmp/expected-image.yml; nothing was stopped"
  images="$(bk_dc config --images backend 2>/dev/null | sort)" \
    && expected_images="$(BK_COMPOSE_PINS="$tmp/expected-image.yml" bk_dc config --images backend 2>/dev/null | sort)" \
    || bk_die 'could not read the image names of the compose configuration; nothing was stopped'
  [ "$images" = "$expected_images" ] \
    || bk_die "the compose configuration does not start $BACKEND_REPO:local, the image this upgrade checks and tags; nothing was stopped. Name $BACKEND_REPO:local for the backend in $COMPOSE_FILE${BK_COMPOSE_OVERRIDE:+ and $BK_COMPOSE_OVERRIDE}, then run this again."
fi

# 1. Compare journals without changing anything.
bk_log "project $PROJECT: starting postgres and minio if needed"
bk_data_services_up
check_data_volumes
bk_db_hashes >"$tmp/db" || bk_die 'could not read the migration journal of database platform (a pre-0076 feedbackops install must finish the identity cutover first)'
QUEUE_BEFORE="$(bk_queue_version)" || bk_die 'could not read the job queue schema version (pgboss.version) of database platform; nothing was stopped'
DB_ID="$(db_cluster_id)" || bk_die 'could not read the identifier of the database; nothing was stopped'
check_installed_backend
check_installed_edge
if [ "$HAS_PINS" -eq 1 ]; then
  # An earlier upgrade can have started its images without replacing the pin file (it does so only after readiness).
  compare_pins
fi
bk_image_hashes "${IMAGE_IDS[1]}" >"$tmp/img"
pending="$(bk_journal_pending "$tmp/db" "$tmp/img")" || bk_die 'the database journal and the target migrate image diverge; do not upgrade. Use an image built from a descendant of the installed version, or restore a matching backup.'
bk_log "migrations applied: $(grep -c . "$tmp/db"); pending in the target image: $pending"

# 2. Rollback pair: tag what runs now.
TS="$(date -u +%Y%m%dT%H%M%SZ)"
PRE_BACKEND=''
PRE_MIGRATE=''
PRE_WEB=''
if [ -n "$BACKEND_ID" ]; then
  docker tag "$BACKEND_ID" "$BACKEND_REPO:pre-$TS" && PRE_BACKEND="$BACKEND_REPO:pre-$TS"
fi
if ! bk_service_image migrate; then
  bk_log "WARNING: $SVC_WHY; no :pre-$TS rollback tag for the migrate image"
elif docker tag "$SVC_IMAGE" "$MIGRATE_REPO:pre-$TS"; then
  PRE_MIGRATE="$MIGRATE_REPO:pre-$TS"
else
  bk_log "WARNING: docker could not tag $SVC_IMAGE; no :pre-$TS rollback tag for the migrate image"
fi
# The web rollback image is the one of the installed edge container, not the mutable :local tag.
case "$EDGE_ID" in
  '') bk_log "WARNING: no edge container found; no :pre-$TS rollback tag for the web image" ;;
  unreadable) bk_log "WARNING: the image of the edge container could not be read; no :pre-$TS rollback tag for the web image" ;;
  *) docker tag "$EDGE_ID" "$WEB_REPO:pre-$TS" && PRE_WEB="$WEB_REPO:pre-$TS" ;;
esac
[ -n "$PRE_BACKEND" ] || bk_log "WARNING: no backend container found; no :pre-$TS rollback tag for the backend image"
[ -z "$PRE_BACKEND" ] || bk_log "rollback images: $PRE_BACKEND ${PRE_MIGRATE:-(no migrate image)} ${PRE_WEB:-(no web image)}"

# 3. Quiesce, back up, verify. A failure here leaves the backend stopped.
QUIESCED=1
bk_log 'stopping backend (writers and jobs)'
bk_dc stop backend >/dev/null
run_child backup env BK_LOCK_TOKEN="$BK_LOCK_OWN_TOKEN" BACKUP_PROJECT="$PROJECT" BACKUP_ENV_FILE="$ENV_FILE" BACKUP_COMPOSE_FILE="$COMPOSE_FILE" \
  BACKUP_MIGRATE_IMAGE="${BACKUP_MIGRATE_IMAGE:-${PRE_MIGRATE:-$MIGRATE_REPO:local}}" \
  bash "$BACKUP_SCRIPTS/backup.sh" --keep-stopped >"$tmp/backup.out" || bk_die 'backup failed; nothing was migrated and the backend stays stopped'
BACKUP_DIR="$(tail -n 1 "$tmp/backup.out")"
[ -d "$BACKUP_DIR" ] || bk_die 'backup.sh did not report a backup directory'
bash "$BACKUP_SCRIPTS/verify-backup.sh" "$BACKUP_DIR" || bk_die "verification of $BACKUP_DIR failed; nothing was migrated and the backend stays stopped"
printf -v RESTORE_CMD 'BACKUP_ROOT=%q bash %q %q --project <new-project> --env-file %q --compose-file %q' \
  "$BACKUP_ROOT" "$BACKUP_SCRIPTS/restore.sh" "$BACKUP_DIR" "$ENV_FILE" "$COMPOSE_FILE"
BACKUP_DONE=1
# Here and not earlier: a refusal or a failed backup must leave the data services as they were. Not later: the migrate job needs them.
apply_data_settings

# 4. Migrate with the new images.
# The checked ids, not the names again: a tag moved since then must not decide what starts (target local included).
docker tag "${IMAGE_IDS[0]}" "$BACKEND_REPO:local"
docker tag "${IMAGE_IDS[1]}" "$MIGRATE_REPO:local"
[ -z "${IMAGE_IDS[2]}" ] || docker tag "${IMAGE_IDS[2]}" "$WEB_REPO:local"
if [ "$HAS_PINS" -eq 1 ]; then
  # Replaces legacy minio-bootstrap backend pins with the configured MinIO image.
  # The target ids, for the migrate job and the final start; the restore pin file itself is replaced only after success.
  PINS_NEW="$PINS_FILE.new-$TS"
  bk_write_pins "$PINS_NEW" "${IMAGE_IDS[0]}" "${IMAGE_IDS[1]}" "${IMAGE_IDS[2]}" "Written by upgrade.sh for project $PROJECT (target $TARGET)."
  BK_COMPOSE_PINS="$PINS_NEW"
  bk_log "restore pin file $PINS_FILE exists: migrate and start use the target image ids"
fi
bk_log 'running the migrate job'
MIGRATE_MAY_RUN=1
MIGRATE_STARTED=1
# The only place that asks the job to raise the job queue schema version: every other start may serve an older backend.
if ! run_child migrate bk_dc run --rm --no-deps -e RAISE_JOB_QUEUE_VERSION=1 migrate >&2; then
  bk_log 'MIGRATION FAILED. The backend stays stopped.'
  bk_log "1. Inspect what was applied: $(dc_hint) exec -T postgres psql -U postgres -d platform -c 'select id, hash, created_at from drizzle.__drizzle_migrations order by id desc limit 5'"
  bk_log "2. Forward-fix (new image, rerun this script) or go back:"
  print_rollback
  exit 1
fi
MIGRATE_MAY_RUN=0
[ "$pending" = 0 ] || MIGRATED=1
# The job queue schema version is not checked here: this migrate call fails when it cannot raise it to the one the new backend
# needs, and readiness below decides the rest. It is only read for the going-back text (print_previous_start).

# 5. Start and check readiness.
bk_log 'starting the stack'
check_data_before_up ', the backup is done and the migrate job has finished; the stack was not started.'
DATA_STATE=starting STACK_STARTED=1 # one command: no signal in between
# --no-build: with `pull_policy: build` on the service, Compose would replace the checked image by a new build here.
bk_dc up -d --no-build >/dev/null # in the foreground, never in a subshell: a signal to the group must wait here before on_exit removes the pins and the lock
STACK_UP=1
check_data_after_up 'the stack was started on it'
DATA_STATE=''
ready=0
i=0
while [ "$i" -lt 60 ]; do
  if bk_dc exec -T backend node -e "fetch('http://127.0.0.1:3001/health/ready').then((r) => process.exit(r.status === 200 ? 0 : 1)).catch(() => process.exit(1))" >/dev/null 2>&1; then ready=1; break; fi
  i=$((i + 1)); sleep 2
done
if [ "$ready" -ne 1 ]; then
  bk_log "backend not ready (200 /health/ready) within 120 s after the upgrade. Read: $(dc_hint) logs backend"
  print_rollback
  exit 1
fi
if [ "$HAS_PINS" -eq 1 ]; then
  PINS_PRE="$PINS_FILE.pre-$TS"
  cp -p -- "$PINS_FILE" "$PINS_PRE"
  # Commit point: after this mv a failure or signal reports the pin as already on the new images (on_exit).
  mv -f -- "$PINS_NEW" "$PINS_FILE"
  PINS_SWAPPED=1
fi
trap '' INT TERM HUP # the upgrade is done: what follows only prints
if [ "$HAS_PINS" -eq 1 ]; then
  bk_log "restore pin file updated to the new images: $PINS_FILE"
  if [ "$PINS_MATCH" -eq 1 ]; then
    bk_log "   to roll the pins back: mv -f '$PINS_PRE' '$PINS_FILE' (together with the image rollback)"
  else
    bk_log "   the earlier one is kept as $PINS_PRE"
    print_pins_unmatched "$PINS_PRE"
  fi
fi
print_snapshot_rollback
print_previous_start
bk_log "UPGRADE OK. Backup taken first: $BACKUP_DIR"
