#!/usr/bin/env bash
# Shared helpers of the backup scripts (#1266 b6). Sourced, never executed. bash 3.2 compatible (macOS hosts).
# No function here prints a credential; callers keep secrets in exported environment variables only.

BK_IMAGE_BACKEND_DEFAULT='platform-release-backend:local'
BK_IMAGE_MIGRATE_DEFAULT='platform-release-migrate:local'
BK_IMAGE_WEB_DEFAULT='platform-release-web:local'
# mc runs from the stack's own MinIO server image (it ships the mc binary): no extra image to get. The image is the site's
# MINIO_IMAGE (#1617; bk_mc_image). Override with BACKUP_MC_IMAGE only to use another local copy; the entrypoint is always mc.
BK_STAMP_RE='^[0-9]{8}T[0-9]{6}Z$'
# Fixed list of key tables whose row counts the manifest records (a table missing in an older schema is skipped;
# core.workspaces and the drizzle journal are required). core.sessions is deliberately absent (F10).
BK_COUNT_TABLES='core.workspaces core.actors core.audit_log core.entity_links core.notifications core.saved_views voc.vocs voc.voc_attachments voc.voc_internal_comments task.tasks finding.findings knowledge.knowledge_item permission.permission_grants pgboss.job drizzle.__drizzle_migrations'

bk_log() { printf '[%s] %s\n' "${BK_TAG:-backup}" "$*" >&2; }
bk_die() { printf '[%s] REFUSING: %s\n' "${BK_TAG:-backup}" "$1" >&2; exit "${2:-1}"; }

bk_sha256() { # bk_sha256 <file>
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print $1}'; else shasum -a 256 "$1" | awk '{print $1}'; fi
}
bk_sha256_text() { # reads stdin
  if command -v sha256sum >/dev/null 2>&1; then sha256sum | awk '{print $1}'; else shasum -a 256 | awk '{print $1}'; fi
}
bk_size() { wc -c <"$1" | tr -d ' '; }

# BACKUP_ROOT: required, absolute, not "/", owned by the operator, not world-writable. Created 0700 when missing.
bk_check_root_value() { # the setting alone: nothing is read or created
  local root="${BACKUP_ROOT:-}"
  [ -n "$root" ] || bk_die 'set BACKUP_ROOT to the directory that holds the backups (absolute path, operator-owned)' 2
  case "$root" in /*) ;; *) bk_die "BACKUP_ROOT must be an absolute path, not '$root'" 2 ;; esac
  case "$root" in */..|*/../*|*/.|*/./*) bk_die 'BACKUP_ROOT must not contain . or .. segments' 2 ;; esac
  [ "$root" != / ] || bk_die 'BACKUP_ROOT must not be /' 2
}
bk_check_root() { # creates a missing BACKUP_ROOT
  local root="${BACKUP_ROOT:-}"
  bk_check_root_value
  if [ ! -e "$root" ]; then
    mkdir -p "$root" && chmod 700 "$root" || bk_die "could not create BACKUP_ROOT $root"
  fi
  { [ -d "$root" ] && [ ! -L "$root" ]; } || bk_die "BACKUP_ROOT $root must be a real directory (not a symlink)" 2
  [ -O "$root" ] || bk_die "BACKUP_ROOT $root must be owned by the user running the backup" 2
  [ -z "$(find "$root" -maxdepth 0 -perm -0002 2>/dev/null)" ] || bk_die "BACKUP_ROOT $root must not be world-writable" 2
}

bk_check_keep() { # BACKUP_KEEP: positive integer, default 7
  BACKUP_KEEP="${BACKUP_KEEP:-7}"
  [[ "$BACKUP_KEEP" =~ ^[1-9][0-9]{0,3}$ ]] || bk_die "BACKUP_KEEP must be a positive integer, not '$BACKUP_KEEP'" 2
}

# Retention: keep the newest $2 backup directories under $1; never delete $3 (the one just written), anything that is
# not a timestamp-named real directory, or anything outside the root. Prints the names it removes.
bk_retention() { # bk_retention <root> <keep> <just-written-name>
  local root="$1" keep="$2" newest="$3" names name total=0 i=0 drop
  { [ -n "$root" ] && [ "$root" != / ] && [ -d "$root" ]; } || bk_die 'retention: invalid root' 2
  [[ "$newest" =~ $BK_STAMP_RE ]] || bk_die 'retention: the just-written backup name is not a timestamp' 2
  names="$(ls -1 "$root" 2>/dev/null | LC_ALL=C sort)"
  while IFS= read -r name; do
    [[ "$name" =~ $BK_STAMP_RE ]] || continue
    { [ -d "$root/$name" ] && [ ! -L "$root/$name" ]; } || continue
    total=$((total + 1))
  done <<<"$names"
  drop=$((total - keep))
  [ "$drop" -gt 0 ] || return 0
  while IFS= read -r name; do
    [ "$i" -lt "$drop" ] || break
    [[ "$name" =~ $BK_STAMP_RE ]] || continue
    { [ -d "$root/$name" ] && [ ! -L "$root/$name" ]; } || continue
    i=$((i + 1))
    [ "$name" != "$newest" ] || continue
    rm -rf -- "${root:?}/${name:?}"
    printf '%s\n' "$name"
  done <<<"$names"
}

# --- inventory of a directory tree: "<sha256>  ./<relative path>" sorted by path ---
bk_inventory() { # bk_inventory <dir>
  ( cd "$1" && LC_ALL=C find . -type f | LC_ALL=C sort | while IFS= read -r f; do
      printf '%s  %s\n' "$(bk_sha256 "$f")" "$f"
    done )
}
bk_tree_stats() { # bk_tree_stats <dir>  -> "<count> <bytes>"
  local n=0 b=0 f s
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    s="$(bk_size "$1/$f")"; n=$((n + 1)); b=$((b + s))
  done <<<"$(cd "$1" && LC_ALL=C find . -type f | LC_ALL=C sort)"
  printf '%s %s\n' "$n" "$b"
}

# --- manifest.json readers (the writer emits one `"key": value` per line, two-space indent per level) ---
bk_m_scalar() { # bk_m_scalar <manifest> <key>
  sed -n -E 's/^  "'"$2"'": "?([^",]*)"?,?$/\1/p' "$1" | head -1
}
bk_m_section() { # bk_m_section <manifest> <section>  -> "<key> <value>" lines
  sed -n -E '/^  "'"$2"'": \{/,/^  \}/p' "$1" | sed -n -E 's/^    "([^"]+)": "?([^",]*)"?,?$/\1 \2/p'
}
bk_m_section_value() { # bk_m_section_value <manifest> <section> <key>
  bk_m_section "$1" "$2" | awk -v k="$3" '$1 == k {print $2; exit}'
}

# verify-backup core: files, checksums, inventory, counts. No database, no docker. Returns 1 and prints each problem.
# The manifest does not checksum itself (F10); it is read as the reference.
bk_verify_dir() { # bk_verify_dir <backup-dir>
  local dir="$1" m bad=0 name want got entry stats cnt bytes
  m="$dir/manifest.json"
  { [ -d "$dir" ] && [ ! -L "$dir" ]; } || { bk_log "not a backup directory: $dir"; return 1; }
  [ -f "$m" ] || { bk_log "missing manifest.json in $dir"; return 1; }
  [ "$(bk_m_scalar "$m" format)" = 1 ] || { bk_log 'manifest format is not 1'; return 1; }
  for entry in "$dir"/* "$dir"/.[!.]*; do
    [ -e "$entry" ] || continue
    case "$(basename "$entry")" in
      manifest.json|platform.dump|globals.sql|objects.sha256|objects) ;;
      *) bk_log "unexpected entry in backup: $(basename "$entry")"; bad=1 ;;
    esac
  done
  [ -d "$dir/objects" ] || { bk_log 'missing objects/'; bad=1; }
  for name in platform.dump globals.sql objects.sha256; do
    want="$(bk_m_section_value "$m" files "$name")"
    if [ -z "$want" ]; then bk_log "manifest lists no checksum for $name"; bad=1; continue; fi
    if [ ! -f "$dir/$name" ]; then bk_log "missing file: $name"; bad=1; continue; fi
    got="$(bk_sha256 "$dir/$name")"
    [ "$got" = "$want" ] || { bk_log "checksum mismatch: $name"; bad=1; }
  done
  if [ -d "$dir/objects" ] && [ -f "$dir/objects.sha256" ]; then
    if ! bk_inventory "$dir/objects" | cmp -s - "$dir/objects.sha256"; then
      bk_log 'objects/ does not match objects.sha256 (changed, missing or extra object)'; bad=1
    fi
    stats="$(bk_tree_stats "$dir/objects")"; cnt="${stats% *}"; bytes="${stats#* }"
    [ "$cnt" = "$(bk_m_section_value "$m" objects count)" ] || { bk_log "object count $cnt differs from the manifest"; bad=1; }
    [ "$bytes" = "$(bk_m_section_value "$m" objects bytes)" ] || { bk_log "object bytes $bytes differ from the manifest"; bad=1; }
  fi
  [ "$bad" -eq 0 ]
}

# --- migration journal comparison (non-mutating; F6) ---
# Both inputs are files with one migration hash per line, in apply order. The database list must be a prefix of the
# image list. Prints the number of pending migrations; returns 1 (printing why) on divergence.
bk_journal_pending() { # bk_journal_pending <db-hashes-file> <image-hashes-file>
  local db_n img_n i=0 a b
  db_n="$(grep -c . "$1" || true)"; img_n="$(grep -c . "$2" || true)"
  if [ "$db_n" -gt "$img_n" ]; then
    bk_log "database has $db_n applied migrations, the target image only knows $img_n (older image than data)"; return 1
  fi
  if [ "$db_n" -gt 0 ]; then
    while IFS= read -r a && IFS= read -r b <&3; do
      i=$((i + 1))
      [ "$a" = "$b" ] || { bk_log "migration #$i differs between the database journal and the image"; return 1; }
      [ "$i" -lt "$db_n" ] || break
    done <"$1" 3<"$2"
  fi
  printf '%s\n' "$((img_n - db_n))"
}

# --- the minimum Docker Compose version (#4792), for restore.sh and upgrade.sh before their first use of docker ---
# An older one can ignore `!override`, and 2.24.0 turns an unquoted number of `environment` into other text when a second
# compose file adds to it, both without an error. backup.sh does not ask: a backup must go on working on an older version.
BK_COMPOSE_MIN='2.24.4'
bk_require_compose() {
  local found re='^v?([0-9]{1,9})\.([0-9]{1,9})\.([0-9]{1,9})([-+][0-9A-Za-z.+~-]*)?$' major minor patch min_major min_minor min_patch
  found="$(docker compose version --short 2>/dev/null)" || found=''
  [[ "$found" =~ $re ]] \
    || bk_die "Docker Compose $BK_COMPOSE_MIN or later is required, and the version could not be read from \`docker compose version --short\` (found '$found'). Nothing was changed in the installation."
  major="${BASH_REMATCH[1]}"; minor="${BASH_REMATCH[2]}"; patch="${BASH_REMATCH[3]}"
  IFS=. read -r min_major min_minor min_patch <<<"$BK_COMPOSE_MIN"
  if [ "$major" -ne "$min_major" ]; then [ "$major" -gt "$min_major" ]
  elif [ "$minor" -ne "$min_minor" ]; then [ "$minor" -gt "$min_minor" ]
  else [ "$patch" -ge "$min_patch" ]; fi \
    || bk_die "Docker Compose $BK_COMPOSE_MIN or later is required, found $found. Nothing was changed in the installation. Update the Compose plugin, then run this again."
}

# --- docker helpers shared by backup.sh, restore.sh and upgrade.sh (callers set PROJECT, ENV_FILE, COMPOSE_FILE) ---
bk_dc() { # compose with the production file; BK_COMPOSE_OVERRIDE (temporary) and BK_COMPOSE_PINS (image pins) add files when set
  local -a files=(-f "$COMPOSE_FILE")
  [ -z "${BK_COMPOSE_OVERRIDE:-}" ] || files+=(-f "$BK_COMPOSE_OVERRIDE")
  [ -z "${BK_COMPOSE_PINS:-}" ] || files+=(-f "$BK_COMPOSE_PINS")
  docker compose --env-file "$ENV_FILE" "${files[@]}" -p "$PROJECT" "$@"
}
bk_dc_hint() { # bk_dc_hint [compose file...]: the compose command an operator runs for this installation, with this run's values; more files (override, pin file) in the order given, empty ones left out
  local cmd file
  cmd="docker compose -p $(printf '%q' "$PROJECT") --env-file $(printf '%q' "$ENV_FILE") -f $(printf '%q' "$COMPOSE_FILE")"
  for file in "$@"; do [ -z "$file" ] || cmd="$cmd -f $(printf '%q' "$file")"; done
  printf '%s\n' "$cmd"
}
# The one rule for the container of an installed service, stopped ones included, for every caller. By label: `compose ps -a` also
# names a one-off `run` container, which can hold another image.
bk_service_container() { # bk_service_container <service>: 0 one container, 1 none, 2 several, 3 docker cannot answer. Sets SVC_ID (one container only), SVC_NAMES, and SVC_RUNNING (the names of those that run)
  local rows
  SVC_ID=''; SVC_NAMES=''; SVC_RUNNING=''
  rows="$(docker ps -a --filter "label=com.docker.compose.project=$PROJECT" --filter "label=com.docker.compose.service=$1" \
    --filter 'label=com.docker.compose.oneoff=False' --format '{{.ID}} {{.Names}} {{.State}}')" || return 3
  [ -n "$rows" ] || return 1
  SVC_NAMES="$(awk '{printf "%s%s", sep, $2; sep = ", "}' <<<"$rows")"
  SVC_RUNNING="$(awk '$3 == "running" {printf "%s%s", sep, $2; sep = ", "}' <<<"$rows")"
  case "$rows" in *$'\n'*) return 2 ;; esac
  SVC_ID="${rows%% *}"
}
bk_container_image() { # bk_container_image <container id>: its image id (sha256:...)
  local id
  id="$(docker inspect --format '{{.Image}}' "$1" 2>/dev/null)" || return 1
  [[ "$id" =~ ^sha256:[A-Za-z0-9]+$ ]] || return 1
  printf '%s\n' "$id"
}
bk_service_image() { # bk_service_image <service>: the answers of bk_service_container, and 4: its image cannot be read. Sets SVC_IMAGE (0 only) and SVC_WHY (why there is none)
  local rc=0
  SVC_IMAGE=''; SVC_WHY=''
  bk_service_container "$1" || rc=$?
  case "$rc" in
    0) SVC_IMAGE="$(bk_container_image "$SVC_ID")" || { SVC_WHY="the image of the $1 container $SVC_NAMES could not be read"; rc=4; } ;;
    1) SVC_WHY="there is no installed $1 container" ;;
    2) SVC_WHY="there are several $1 containers ($SVC_NAMES), and nothing tells which one is installed" ;;
    *) SVC_WHY="could not ask docker for the $1 container" ;;
  esac
  return "$rc"
}
# Every printed `up` closes stdin: Compose 5.8.0 asks there whether to delete a volume whose definition changed.
bk_data_up_cmd() { # bk_data_up_cmd [--force-recreate]: starts postgres and minio and applies their settings. Without the restore pin file, which names neither
  # The flag is for a way back to other volumes: before 2.32.0 compose does not see a changed volume `name:` as a change (restore.sh).
  printf '%s up -d %s--no-deps --wait postgres minio </dev/null\n' "$(bk_dc_hint "${BK_COMPOSE_OVERRIDE:-}")" "${1:+$1 }"
}
bk_refuse_several_data() { # bk_refuse_several_data <service> <names>
  bk_die "there are several $1 containers ($2). Nothing was stopped or recreated. An interrupted \`up\` can leave two: find the one that is in use, remove the other (docker rm <name>, without -v), then run this again."
}
# For the reads before a refusal and for a backup: starts postgres and minio when they are down. A container that exists is started
# as it is; compose (which can restart it for a changed network, also with --no-recreate) is asked only for a missing one.
bk_data_services_up() {
  local kept='Nothing was stopped or recreated.' svc rc state end fix missing='' started=() item
  # Without --force-recreate: these containers are on the right volumes, and compose recreates for a changed image or setting by itself.
  fix="After correcting the cause, run this again. A corrected image or setting reaches an existing container only with the command below; the volume settings (RELEASE_POSTGRES_VOLUME, RELEASE_MINIO_VOLUME, compose files and overrides) must name the volumes these containers use now: $(bk_data_up_cmd)"
  end=$((SECONDS + ${BK_DATA_WAIT_SECONDS:-120}))
  for svc in postgres minio; do
    rc=0
    bk_service_container "$svc" || rc=$?
    case "$rc" in
      0) [ -n "$SVC_RUNNING" ] || docker start "$SVC_ID" >/dev/null \
           || bk_die "the container $SVC_NAMES could not be started (the message of docker is above). $kept $fix"
         started+=("$SVC_ID $SVC_NAMES") ;;
      1) missing="$missing $svc" ;;
      2) bk_refuse_several_data "$svc" "$SVC_NAMES" ;;
      *) bk_die "could not ask docker for the $svc container. $kept" ;;
    esac
  done
  if [ -n "$missing" ]; then
    # shellcheck disable=SC2086 # one or two service names
    COMPOSE_REMOVE_ORPHANS=false bk_dc up -d --no-deps --no-recreate --wait $missing </dev/null >/dev/null \
      || bk_die "there was no container of${missing/postgres minio/postgres and minio}, and compose could not create and start it (its message is above). $kept Correct the cause, load a missing image (docker load or docker pull), then run this again."
  fi
  for item in ${started[@]+"${started[@]}"}; do
    while :; do
      state="$(docker inspect --format '{{.State.Status}}{{if .State.Health}} {{.State.Health.Status}}{{end}}' "${item%% *}" 2>/dev/null)" || state='not readable'
      case "$state" in
        running | 'running none' | 'running healthy') break ;; # without a health check, running is all there is to know
        exited* | dead*) bk_die "the container ${item#* } stopped again after its start (docker logs ${item#* } shows why). $kept $fix" ;;
      esac
      [ "$SECONDS" -lt "$end" ] || bk_die "the container ${item#* } did not become healthy within ${BK_DATA_WAIT_SECONDS:-120} s (state: $state; docker logs ${item#* } can show why). $kept $fix"
      sleep 1
    done
  done
}
# Judges the menu declaration bundle and snapshot of the backend service in the target image, with the code its server starts
# with (#4655). Silent success when the service has no bundle; 1 with the reason on stderr otherwise.
# Compose starts it as a one-off container of the `backend` service, so the environment, volumes, user and working directory
# are the ones the new backend gets. A last compose file gives the image by immutable id and takes the service's own networks
# away (`!reset`; upgrade.sh has checked BK_COMPOSE_MIN): a fixed address there is still in use by the running backend, which is not touched. The
# command opens the two files and connects to nothing. Other containers of the project stay, also when the host sets
# COMPOSE_REMOVE_ORPHANS.
bk_menu_check() { # bk_menu_check <backend image id> <private directory for a temporary compose file>
  local cannot='the menu check could not run' rc=0
  local BK_COMPOSE_PINS="$2/menu-check-image.yml" # bk_dc puts it last
  if ! printf 'services:\n  backend:\n    image: %s\n    pull_policy: never\n    networks: !reset {}\n' "$1" >"$BK_COMPOSE_PINS"; then
    bk_log "$cannot: could not write its temporary compose file $BK_COMPOSE_PINS"
    return 1
  fi
  # Compose can quote a line of the env file in its error: that text is dropped, and nothing runs after it.
  if ! bk_dc config --quiet >/dev/null 2>&1; then
    bk_log "$cannot: docker compose could not resolve the configuration. See why with: $(bk_dc_hint "${BK_COMPOSE_OVERRIDE:-}") config --quiet"
    return 1
  fi
  # shellcheck disable=SC2016  # the container's shell expands these
  COMPOSE_REMOVE_ORPHANS=false bk_dc --progress quiet run --rm -T --no-deps --entrypoint sh backend -c \
    '[ -n "${MENU_DECLARATIONS_FILE:-}" ] || exit 0; exec node /app/dist/cli/menu-declarations-check.js "$MENU_DECLARATIONS_FILE" "${MENU_DECLARATIONS_SNAPSHOT_FILE:-}"' \
    </dev/null >&2 || rc=$?
  case "$rc" in
    0) return 0 ;;
    3) bk_log "the target backend image refuses this menu bundle and snapshot and would not start with them (its message is above). When it refuses the snapshot, rebuild and stage the snapshot of the target release (MENU_DECLARATIONS_SNAPSHOT_FILE)." ;;
    *) bk_log "$cannot in the target backend image (exit $rc): the bundle and its endpoints were not judged" ;;
  esac
  return 1
}
# Data volume identity check before anything is stopped (#4787). One node script in the target backend image reads both
# the installed containers' JSON and Compose's resolved JSON over stdin; bash compares each source pair read-only via stat.
bk_mount_csv_kv() { local q='"' v="$2"; case "$v" in *[,[:space:]]*|*"$q"*) printf '"%s=%s"' "$1" "${v//$q/$q$q}" ;; *) printf '%s=%s' "$1" "$v" ;; esac; }
bk_mount_desc() {
  case "$1" in
    volume) [ -n "${4:-}" ] && printf 'volume %s (subpath %s, %s)' "$3" "$4" "$2" || printf 'volume %s (%s)' "$3" "$2" ;;
    unnamed) printf 'unnamed volume at %s' "$2" ;;
    bind) printf 'folder %s (%s)' "$3" "$2" ;;
    none) printf 'no mounted volume or folder at %s' "$2" ;;
    *) printf '%s mount at %s' "$1" "$2" ;;
  esac
}
BK_VOLCHECK_CTR='' # the container of the check that runs now; --rm does not remove one that failed to start or was signalled
BK_VOLCHECK_N=0
bk_volcheck_name() { BK_VOLCHECK_N=$((BK_VOLCHECK_N + 1)); BK_VOLCHECK_CTR="$PROJECT-volcheck-$$-$BK_VOLCHECK_N"; }
bk_volcheck_cleanup() { # bk_volcheck_cleanup [exit-code]: removes a check container that may still exist; never changes exit code
  local rc="${1:-0}" max=1 try=1 removed=0 out listed
  [ -n "$BK_VOLCHECK_CTR" ] || return 0
  case "$rc" in 129|130|143) max=4 ;; esac
  while [ "$try" -le "$max" ]; do
    if out="$(docker rm -f "$BK_VOLCHECK_CTR" 2>/dev/null)" && [ -n "$out" ]; then
      removed=1
      break
    fi
    [ "$try" -eq "$max" ] || sleep 1
    try=$((try + 1))
  done
  if [ "$removed" -eq 0 ]; then
    if ! listed="$(docker ps -a -q --filter "name=^/${BK_VOLCHECK_CTR}$" 2>/dev/null)" || [ -n "$listed" ]; then
      bk_log "WARNING: check container $BK_VOLCHECK_CTR may still exist (could not confirm removal); remove it with: docker rm -f $BK_VOLCHECK_CTR"
    fi
  fi
  return 0
}
bk_volume_listed() { # <svc> <target> <vols-file>: lists volumes right before mounting, because docker creates a missing volume on mount
  docker volume ls --format '{{.Name}}' >"$3" 2>/dev/null \
    || bk_die "could not check $1 ($2): could not list docker volumes. Nothing was stopped or recreated. Check that docker is reachable, then run this again."
}
bk_volcheck_compare() { # <img-id> <svc> <target> <i-kind> <i-src> <i-sub> <w-kind> <w-src> <w-sub> <vols-file> <out-file>
  local img="$1" svc="$2" target="$3" ik="$4" is="$5" isub="$6" wk="$7" ws="$8" wsub="$9" vols_file="${10}" out_file="${11}"
  local i_desc w_desc m_inst m_want id_inst='' id_want='' extra=''
  local settings="${VOLUME_SETTINGS:-RELEASE_POSTGRES_VOLUME and RELEASE_MINIO_VOLUME, or the volumes of a compose file or an override}"
  i_desc="$(bk_mount_desc "$ik" "$target" "$is" "$isub")"
  w_desc="$(bk_mount_desc "$wk" "$target" "$ws" "$wsub")"
  if [ "$ik" = volume ] || [ "$wk" = volume ]; then
    bk_volume_listed "$svc" "$target" "$vols_file"
    if [ "$ik" = volume ] && ! grep -Fxq -- "$is" "$vols_file"; then
      bk_die "could not check $svc ($target): installed volume $is does not exist on this host. Nothing was stopped or recreated."
    fi
    if [ "$wk" = volume ] && ! grep -Fxq -- "$ws" "$vols_file"; then
      bk_log "Data volume check for $svc ($target): configured volume $ws does not exist on this host."
      bk_log "   Configured target: $w_desc."
      bk_log "   Installed $svc container currently uses: $i_desc."
      bk_log "   The volume settings ($settings) must name the volumes that were in use before this run."
      bk_die "configured volume $ws for $svc ($target) does not exist. Nothing was stopped or recreated. Fix the volume settings and run this again."
    fi
  fi
  m_inst="type=$ik,$(bk_mount_csv_kv source "$is"),target=/mnt/a,readonly"
  [ -z "$isub" ] || m_inst="$m_inst,$(bk_mount_csv_kv volume-subpath "$isub")"
  m_want="type=$wk,$(bk_mount_csv_kv source "$ws"),target=/mnt/b,readonly"
  [ -z "$wsub" ] || m_want="$m_want,$(bk_mount_csv_kv volume-subpath "$wsub")"
  bk_volcheck_name
  if ! docker run --rm --name "$BK_VOLCHECK_CTR" --pull never --network none --userns host --security-opt label=disable --memory 64m --user 0:0 \
    --mount "$m_inst" --mount "$m_want" --entrypoint stat "$img" -L -c '%d:%i' /mnt/a /mnt/b </dev/null >"$out_file" 2>/dev/null; then
    bk_die "could not check $svc ($target): could not compare $w_desc with $i_desc (a folder may not exist or a mount could not be read). Nothing was stopped or recreated. Check that both exist and are readable, then run this again."
  fi
  BK_VOLCHECK_CTR=''
  {
    IFS= read -r id_inst || true
    IFS= read -r id_want || true
    if IFS= read -r extra || [ -n "$extra" ]; then id_inst=''; fi
  } <"$out_file"
  if ! [[ "$id_inst" =~ ^[0-9]+:[0-9]+$ ]] || ! [[ "$id_want" =~ ^[0-9]+:[0-9]+$ ]]; then
    bk_die "could not check $svc ($target): unexpected identity answer when comparing $w_desc with $i_desc. Nothing was stopped or recreated."
  fi
  if [ "$id_inst" != "$id_want" ]; then
    bk_log "Data volume check for $svc ($target): configured target and installed mount do not point to the same data."
    bk_log "   Configured target: $w_desc."
    bk_log "   Installed $svc container currently uses: $i_desc."
    bk_log "   The volume settings ($settings) must name the volumes that were in use before this run."
    bk_die "the configured target for $svc ($target) differs from the installed data mount. Nothing was stopped or recreated. Fix the volume settings and run this again."
  fi
}
bk_check_data_volumes() { # <backend-image-id> <private-tmp-dir>: refuses before any stop unless every data mount matches the installed one
  local img="$1" tmp_dir="$2" svc rc rc_prod rc_node
  local -a ps=()
  local pg_id='' pg_name='' minio_id='' minio_name='' pg_inst='null' minio_inst='null'
  local plan_file="$tmp_dir/volcheck-plan" vols_file="$tmp_dir/volcheck-volumes" out_file="$tmp_dir/volcheck-out"
  local settings="${VOLUME_SETTINGS:-RELEASE_POSTGRES_VOLUME and RELEASE_MINIO_VOLUME, or the volumes of a compose file or an override}"
  local rec r_svc f1 f2 f3 f4 f5 f6 f7 _pad
  local no_started='' pg_ok=0 minio_ok=0 vols_listed=0 installed_name has_ctr has_inst note desc
  local inspect_fmt='{"status":{{json .State.Status}},"startedAt":{{json .State.StartedAt}},"mounts":{{json .Mounts}},"hostMounts":{{json .HostConfig.Mounts}},"tmpfs":{{json .HostConfig.Tmpfs}},"configVolumes":{{json .Config.Volumes}}}'
  local node_script='
const fs = require("fs");
const path = require("path");
const bad = (s) => /[\r\n\x1f]/.test(s);
const norm = (p) => path.posix.resolve("/", String(p));
const clean = (p) => {
  if (typeof p !== "string" || !p || bad(p)) process.exit(2);
  return norm(p);
};
const chk = (s) => {
  if (typeof s !== "string" || bad(s)) process.exit(2);
  return s;
};
const cover = (parent, loc) => {
  if (loc === parent) return "";
  if (parent === "/") return loc.slice(1);
  if (loc.startsWith(parent + "/")) return loc.slice(parent.length + 1);
  return null;
};
const instDesc = (m) =>
  m.type === "volume"
    ? (m.sub ? `volume ${m.src} (subpath ${m.sub}, ${m.dest})` : `volume ${m.src} (${m.dest})`)
    : `folder ${m.src} (${m.dest})`;
const doc = JSON.parse(fs.readFileSync(0, "utf8"));
const cfg = doc.config || {};
const topVols = cfg.volumes || {};
const defaults = { postgres: "/var/lib/postgresql/data", minio: "/data" };
const emit = (fields) => process.stdout.write(fields.join("\x1f") + "\x1f_\n");
for (const svc of ["postgres", "minio"]) {
  const defTarget = defaults[svc];
  const inst = (doc.installed && doc.installed[svc]) || null;
  const hasContainer = Boolean(inst);
  const wasStarted = Boolean(
    inst && inst.status !== "created" && inst.startedAt && inst.startedAt !== "0001-01-01T00:00:00Z"
  );
  const svcCfg = (cfg.services && cfg.services[svc]) || {};
  const hostSubs = new Map();
  for (const hm of (inst && Array.isArray(inst.hostMounts) ? inst.hostMounts : [])) {
    if (!hm || !hm.Target) continue;
    const sub = hm.VolumeOptions && hm.VolumeOptions.Subpath ? String(hm.VolumeOptions.Subpath) : "";
    if (sub) hostSubs.set(norm(hm.Target), sub);
  }
  if (!wasStarted) {
    emit(["N", svc, hasContainer ? "1" : "0"]);
    let wroteCfg = false;
    for (const v of (Array.isArray(svcCfg.volumes) ? svcCfg.volumes : [])) {
      if (!v || v.read_only) continue;
      const type = String(v.type || "");
      if (type !== "volume" && type !== "bind") continue;
      const target = clean(v.target);
      if (type === "volume" && v.source) {
        const d = topVols[v.source] || {};
        const src = chk(d.name || v.source);
        const sub = v.volume && v.volume.subpath ? chk(String(v.volume.subpath)) : "";
        emit(["NC", svc, target, "volume", src, sub]);
      } else if (type === "volume") {
        emit(["NC", svc, target, "unnamed", "", ""]);
      } else {
        emit(["NC", svc, target, "bind", v.source ? clean(v.source) : "", ""]);
      }
      wroteCfg = true;
    }
    if (!wroteCfg) emit(["NC", svc, defTarget, "none", "", ""]);
    if (hasContainer) {
      for (const m of (Array.isArray(inst.mounts) ? inst.mounts : [])) {
        if (!m || !m.Destination || !m.RW) continue;
        const type = String(m.Type || "");
        if (type !== "volume" && type !== "bind") continue;
        const dest = clean(m.Destination);
        const src = type === "volume" ? chk(String(m.Name || "")) : clean(m.Source);
        const sub = type === "volume" ? chk(hostSubs.get(dest) || "") : "";
        emit(["NI", svc, dest, type, src, sub]);
      }
    }
    emit(["OK", svc]);
    continue;
  }
  if (Array.isArray(svcCfg.volumes_from) && svcCfg.volumes_from.length > 0) {
    emit(["R", svc, defTarget, "volumes_from", "volumes_from is configured", ""]);
    emit(["OK", svc]);
    continue;
  }
  const imgVols = new Set(Object.keys(inst.configVolumes || {}).map(norm));
  const instTargets = new Set();
  for (const m of (Array.isArray(inst.mounts) ? inst.mounts : [])) {
    if (m && m.Destination) instTargets.add(norm(m.Destination));
  }
  for (const t of Object.keys(inst.tmpfs || {})) instTargets.add(norm(t));
  const cfgVols = [];
  const cfgVolByTarget = new Map();
  for (const v of (Array.isArray(svcCfg.volumes) ? svcCfg.volumes : [])) {
    if (!v) continue;
    const target = clean(v.target);
    const rawTarget = chk(String(v.target));
    const entry = { target, rawTarget, type: String(v.type || ""), ro: Boolean(v.read_only), raw: v };
    cfgVols.push(entry);
    cfgVolByTarget.set(target, entry);
  }
  const cfgTmpfs = [].concat(svcCfg.tmpfs || []).map((t) => clean(String(t).split(":")[0]));
  const dataMounts = [];
  for (const m of (Array.isArray(inst.mounts) ? inst.mounts : [])) {
    if (!m || !m.Destination || !m.RW) continue;
    const type = String(m.Type || "");
    if (type !== "volume" && type !== "bind") continue;
    const dest = norm(m.Destination);
    const touchesDefault = cover(defTarget, dest) !== null || cover(dest, defTarget) !== null;
    if (!cfgVolByTarget.has(dest) && imgVols.has(dest) && !touchesDefault) continue;
    clean(m.Destination);
    const rawDest = chk(String(m.Destination));
    const src = type === "volume" ? (m.Name ? chk(String(m.Name)) : "") : clean(m.Source);
    if (!src) process.exit(2);
    const sub = type === "volume" ? chk(hostSubs.get(dest) || "") : "";
    dataMounts.push({ type, dest, rawDest, src, sub });
  }
  if (dataMounts.length === 0) {
    emit(["R", svc, defTarget, "no_data_mount", "no writable volume or bind mount", ""]);
    emit(["OK", svc]);
    continue;
  }
  for (const dm of dataMounts) {
    const D = dm.dest;
    for (const T of cfgTmpfs) {
      if (T === D) emit(["R", svc, D, "tmpfs_at_data", "tmpfs mount at " + D, instDesc(dm)]);
      else if (cover(D, T) !== null && !instTargets.has(T))
        emit(["R", svc, T, "new_mount_below", "tmpfs mount at " + T, instDesc(dm)]);
    }
    for (const v of cfgVols) {
      if (v.target !== D && cover(D, v.target) !== null && !instTargets.has(v.target))
        emit(["R", svc, v.target, "new_mount_below", (v.type || "other") + " mount at " + v.target, instDesc(dm)]);
    }
    const v = cfgVolByTarget.get(D);
    if (!v) {
      emit(["R", svc, D, imgVols.has(D) ? "image_only_volume" : "missing_entry", "no mounted volume or folder at " + D, instDesc(dm)]);
    } else if (v.ro) {
      emit(["R", svc, D, "readonly_entry", "read-only " + (v.type || "other") + " mount at " + D, instDesc(dm)]);
    } else if (v.type === "volume" && !v.raw.source) {
      if (v.rawTarget !== dm.rawDest)
        emit(["R", svc, D, "unnamed_raw_target", "unnamed volume with target " + v.rawTarget, instDesc(dm)]);
      else if (dm.sub)
        emit(["R", svc, D, "unnamed_subpath", "unnamed volume at " + D, instDesc(dm)]);
    } else if ((v.type === "volume" && v.raw.source) || (v.type === "bind" && v.raw.source)) {
      if (v.type === "volume") {
        const d = topVols[v.raw.source] || {};
        const wSrc = chk(d.name || v.raw.source);
        if (!wSrc) process.exit(2);
        const wSub = v.raw.volume && v.raw.volume.subpath ? chk(String(v.raw.volume.subpath)) : "";
        emit(["C", svc, D, dm.type, dm.src, dm.sub, "volume", wSrc, wSub]);
      } else {
        emit(["C", svc, D, dm.type, dm.src, dm.sub, "bind", clean(v.raw.source), ""]);
      }
    } else {
      emit(["R", svc, D, "non_data_entry", (v.type || "other") + " mount at " + D, instDesc(dm)]);
    }
  }
  emit(["OK", svc]);
}
'

  for svc in postgres minio; do
    rc=0; bk_service_container "$svc" 2>/dev/null || rc=$?
    case "$rc" in
      0) if [ "$svc" = postgres ]; then pg_id="$SVC_ID"; pg_name="$SVC_NAMES"; else minio_id="$SVC_ID"; minio_name="$SVC_NAMES"; fi ;;
      1) ;;
      2) bk_refuse_several_data "$svc" "$SVC_NAMES" ;;
      *) bk_die "could not ask docker for the $svc container. Nothing was stopped or recreated." ;;
    esac
  done

  if [ -n "$pg_id" ]; then
    pg_inst="$(docker inspect --format "$inspect_fmt" "$pg_id" 2>/dev/null)" \
      || bk_die "could not check the postgres container $pg_name. Nothing was stopped or recreated. Check that docker is reachable, then run this again."
  fi
  if [ -n "$minio_id" ]; then
    minio_inst="$(docker inspect --format "$inspect_fmt" "$minio_id" 2>/dev/null)" \
      || bk_die "could not check the minio container $minio_name. Nothing was stopped or recreated. Check that docker is reachable, then run this again."
  fi

  # Pipe both installed containers' JSON and Compose's JSON into node so secrets never touch disk, args or output.
  bk_volcheck_name
  {
    printf '{"installed":{"postgres":%s,"minio":%s},"config":' "$pg_inst" "$minio_inst" \
      && bk_dc config --format json 2>/dev/null \
      && printf '}\n'
  } | docker run --rm -i --name "$BK_VOLCHECK_CTR" --pull never --network none --memory 128m --entrypoint node "$img" -e "$node_script" \
    >"$plan_file" 2>/dev/null || ps=("${PIPESTATUS[@]}")
  rc_prod="${ps[0]:-0}"; rc_node="${ps[1]:-0}"
  if [ "$rc_prod" -eq 0 ] && [ "$rc_node" -eq 0 ]; then
    BK_VOLCHECK_CTR=''
  elif [ "$rc_node" -eq 2 ]; then
    bk_die 'could not check the data volumes: a mount path, volume name or subpath contains a line break or unsupported character. Nothing was stopped or recreated. Fix the volume setting and run this again.'
  elif [ "$rc_prod" -ne 0 ] && [ "$rc_prod" -ne 141 ]; then
    bk_die "could not check the data volumes: docker compose could not resolve the configuration. Nothing was stopped or recreated. See why with: $(bk_dc_hint "${BK_COMPOSE_OVERRIDE:-}") config --quiet"
  else
    bk_die 'could not check the data volumes: docker could not run the volume check in the target backend image. Nothing was stopped or recreated. Check that docker is reachable, then run this again.'
  fi

  while IFS=$'\x1f' read -r rec r_svc f1 _pad <&3; do
    case "$rec" in
      N) no_started="${no_started:+$no_started }$r_svc" ;;
      OK) [ "$r_svc" = postgres ] && pg_ok=1 || minio_ok=1 ;;
    esac
  done 3<"$plan_file"
  [ "$pg_ok" -eq 1 ] && [ "$minio_ok" -eq 1 ] \
    || bk_die 'could not check the data volumes: incomplete plan. Nothing was stopped or recreated.'

  if [ -n "$no_started" ]; then
    if docker volume ls --format '{{.Name}}' >"$vols_file" 2>/dev/null; then vols_listed=1; fi
    for svc in $no_started; do
      installed_name="$minio_name"; [ "$svc" = postgres ] && installed_name="$pg_name"
      has_ctr=0
      while IFS=$'\x1f' read -r rec r_svc f1 _pad <&3; do
        [ "$rec" = N ] && [ "$r_svc" = "$svc" ] && { has_ctr="$f1"; break; }
      done 3<"$plan_file"
      if [ "$has_ctr" -eq 1 ]; then
        bk_log "Data volume check for $svc: container $installed_name was never started; nothing proves which volume holds the data."
      else
        bk_log "Data volume check for $svc: no installed $svc container; nothing proves which volume holds the data."
      fi
      while IFS=$'\x1f' read -r rec r_svc f1 f2 f3 f4 _pad <&3; do
        [ "$rec" = NC ] && [ "$r_svc" = "$svc" ] || continue
        desc="$(bk_mount_desc "$f2" "$f1" "$f3" "$f4")"
        note=''
        if [ "$f2" = volume ]; then
          if [ "$vols_listed" -eq 0 ]; then note=' (could not check whether it exists on this host)'
          elif grep -Fxq -- "$f3" "$vols_file"; then note=' (exists on this host)'
          else note=' (does not exist: a start creates it empty)'; fi
        fi
        bk_log "   The settings of this run would attach: $desc$note."
      done 3<"$plan_file"
      if [ "$has_ctr" -eq 1 ]; then
        has_inst=0
        while IFS=$'\x1f' read -r rec r_svc f1 f2 f3 f4 _pad <&3; do
          [ "$rec" = NI ] && [ "$r_svc" = "$svc" ] || continue
          bk_log "   The never-started container $installed_name currently has mounted: $(bk_mount_desc "$f2" "$f1" "$f3" "$f4")."
          has_inst=1
        done 3<"$plan_file"
        [ "$has_inst" -eq 1 ] || bk_log "   The never-started container $installed_name has no mounted volume or folder."
      fi
    done
    bk_log 'Start it with the volume settings, compose file and override of the installed version, not with changed ones:'
    bk_log "   RELEASE_POSTGRES_VOLUME=<volume used before> RELEASE_MINIO_VOLUME=<volume used before> $(bk_dc_hint "${BK_COMPOSE_OVERRIDE:-}") up -d --force-recreate --no-deps --wait $no_started </dev/null"
    bk_log 'Look at the data before running this again: a start on a wrong volume makes that volume the installed one, and this check cannot tell.'
    bk_log 'After `docker compose down`, an unnamed volume is not found again.'
    bk_die "no started container for ${no_started/ / and }; nothing proves which volume holds the data. Nothing was stopped or recreated."
  fi

  while IFS=$'\x1f' read -r rec r_svc f1 f2 f3 f4 _pad <&3; do
    [ "$rec" = R ] || continue
    case "$f2" in
      volumes_from)
        bk_die "data volume check for $r_svc: volumes_from is not supported. Nothing was stopped or recreated. Name the data volume directly in volumes, then run this again." ;;
      no_data_mount)
        bk_die "data volume check for $r_svc: installed container has no data mount (data may be in the container layer or tmpfs). Nothing was stopped or recreated. Move the data to a named volume through backup and restore." ;;
      image_only_volume)
        bk_log "Data volume check for $r_svc ($f1): nothing is configured at $f1 (kept only by the image's VOLUME)."
        bk_log "   Installed $r_svc container currently uses: $f4."
        bk_log "   Add \`- $f1\` to the service's \`volumes\` (or name the volume in use), then run this again."
        bk_die "no configured volume entry for $r_svc at $f1. Nothing was stopped or recreated." ;;
      missing_entry)
        bk_log "Data volume check for $r_svc ($f1): installed writable mount at $f1 is not configured."
        bk_log "   Installed $r_svc container currently uses: $f4."
        bk_log "   The volume settings ($settings) must name the volumes that were in use before this run."
        bk_die "missing configured volume entry for $r_svc at $f1. Nothing was stopped or recreated." ;;
      readonly_entry)
        bk_log "Data volume check for $r_svc ($f1): configured entry is read-only ($f3)."
        bk_log "   Installed $r_svc container currently uses: $f4."
        bk_die "read-only entry configured for $r_svc at $f1. Nothing was stopped or recreated." ;;
      unnamed_raw_target)
        bk_log "Data volume check for $r_svc ($f1): $f3 does not match $f1 exactly (Compose 2.24.4 compares raw text and would attach a new empty volume)."
        bk_log "   Installed $r_svc container currently uses: $f4."
        bk_die "unnamed volume target for $r_svc ($f3) does not match $f1. Nothing was stopped or recreated. Remove the trailing slash or extra segments, then run this again." ;;
      unnamed_subpath)
        bk_log "Data volume check for $r_svc ($f1): $f3 would drop the subpath of the installed mount."
        bk_log "   Installed $r_svc container currently uses: $f4."
        bk_die "unnamed volume for $r_svc at $f1 would drop its subpath. Nothing was stopped or recreated. Name the volume and subpath in volumes, then run this again." ;;
      tmpfs_at_data)
        bk_log "Data volume check for $r_svc ($f1): $f3 would mask the installed data mount."
        bk_log "   Installed $r_svc container currently uses: $f4."
        bk_die "tmpfs is configured at data mount $f1 for $r_svc. Nothing was stopped or recreated." ;;
      new_mount_below)
        bk_log "Data volume check for $r_svc ($f1): new $f3 lies below an installed data mount where the installed container has no mount."
        bk_log "   Installed $r_svc container currently uses: $f4."
        bk_die "new mount at $f1 below data mount of $r_svc. Nothing was stopped or recreated. Upgrade first, then change extra mounts." ;;
      *)
        bk_log "Data volume check for $r_svc ($f1): configured entry ($f3) is not a writable volume or folder."
        bk_log "   Installed $r_svc container currently uses: $f4."
        bk_die "unsupported mount configured for $r_svc at $f1. Nothing was stopped or recreated." ;;
    esac
  done 3<"$plan_file"

  while IFS=$'\x1f' read -r rec r_svc f1 f2 f3 f4 f5 f6 f7 _pad <&3; do
    [ "$rec" = C ] || continue
    bk_volcheck_compare "$img" "$r_svc" "$f1" "$f2" "$f3" "$f4" "$f5" "$f6" "$f7" "$vols_file" "$out_file"
  done 3<"$plan_file"
}
# Read under the lock, before the stop. One question for the state, the name and the image, so the container that is started again and
# the one whose image is compared or recorded cannot differ. The name is docker's (compatibility mode: <project>_backend_1).
bk_read_running_backend() { # sets BACKEND_WAS_RUNNING, BACKEND_NAME (the running one), BACKEND_ID (the image; empty with the reason in BACKEND_WHY) and BACKEND_FOUND (the answer of bk_service_image); refuses on a docker error (that is not "stopped") or two running ones
  BACKEND_WAS_RUNNING=0
  BACKEND_FOUND=0
  bk_service_image backend || BACKEND_FOUND=$?
  BACKEND_ID="$SVC_IMAGE"
  BACKEND_WHY="$SVC_WHY"
  BACKEND_NAME="$SVC_RUNNING"
  [ "$BACKEND_FOUND" -ne 3 ] || bk_die 'could not read the backend state (docker ps failed); nothing was stopped by this script'
  [ -n "$BACKEND_NAME" ] || return 0
  [[ "$BACKEND_NAME" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]*$ ]] \
    || bk_die "expected one running backend container of project $PROJECT, found: $BACKEND_NAME; nothing was stopped by this script"
  BACKEND_WAS_RUNNING=1
}
# The one command that starts the stopped backend container again, for a script to run and to print. By name, because
# `compose start backend` also starts the existing one-shot containers (migrate, minio-bootstrap) with the environment they were
# created with, and does not start the backend when one of them fails, for example on an old root password (#4737).
bk_start_backend_cmd() { printf 'docker start %s\n' "$BACKEND_NAME"; }
# Image pin file (restore.sh writes it, upgrade.sh keeps it current): immutable ids for every service that runs one of the three images.
bk_write_pins() { # bk_write_pins <file> <backend-id> <migrate-id> <web-id> <origin comment>
  local file="$1" svc
  {
    printf '# %s\n' "$5"
    printf '# Pins the images that were checked against the restored data (immutable ids). KEEP this file: every start of this\n'
    printf '# project must use it: docker compose -f docker-compose.production.yml -f %s ...\n' "$(basename "${file%%.new-*}")"
    printf 'services:\n'
    for svc in backend; do printf '  %s:\n    image: %s\n    pull_policy: never\n' "$svc" "$2"; done
    for svc in migrate cutover set-role-passwords bootstrap set-actor-role; do printf '  %s:\n    image: %s\n    pull_policy: never\n' "$svc" "$3"; done
    # Override legacy restore pins that assigned the backend image to this job.
    printf '  minio-bootstrap:\n    image: ${MINIO_IMAGE:?set MINIO_IMAGE in .env.production}\n'
    printf '  edge:\n    image: %s\n    pull_policy: never\n' "$4"
  } >"$file"
}
bk_pins_image() { # bk_pins_image <pin file> <service>: the image id it names for that service; fails unless that is one immutable id
  local id
  id="$(awk -v key="  $2:" '/^[^ #]/ {svc = 0} /^  [^ #]/ {svc = ($0 == key)} svc && /^    image: / {print $2; exit}' "$1" 2>/dev/null)" || return 1
  [[ "$id" =~ ^sha256:[A-Za-z0-9]+$ ]] || return 1
  printf '%s\n' "$id"
}
bk_migrate_image() { # the image id of the installed migrate container; fails unless there is one, it can be read, and it ran and exited 0 (one that never ran has the code 0 too)
  local ended
  bk_service_image migrate || return 1
  ended="$(docker inspect --format '{{.State.Status}} {{.State.ExitCode}}' "$SVC_ID" 2>/dev/null)" || return 1
  [ "$ended" = 'exited 0' ] || return 1
  printf '%s\n' "$SVC_IMAGE"
}

# --- one maintenance lock per installation (OPS-05) ---
# backup.sh and upgrade.sh hold ops/platform-api/.maintenance/<project>.lock (a directory; mkdir is atomic and works on
# every host, bash 3.2 included) from before they look at the backend until their final restart or failure exit. A second
# operation exits at once. The lock is never taken over automatically.
# Nested use: upgrade.sh runs backup.sh as its own child and hands it the token in that one command's environment
# (BK_LOCK_TOKEN="$BK_LOCK_OWN_TOKEN" bash backup.sh; the owner keeps the token in an unexported shell variable). The
# child accepts it only if the owner file names an `upgrade` operation whose pid is an ancestor of the child; a token
# copied into any other process is refused like no token. Callers set OPS_ROOT and PROJECT.
BK_LOCK_HELD=0
BK_LOCK_OWN_TOKEN=''
bk_lock_path() { printf '%s/%s.lock\n' "${BACKUP_MAINTENANCE_DIR:-$OPS_ROOT/.maintenance}" "$PROJECT"; }
bk_is_ancestor() { # bk_is_ancestor <pid>: is it a parent, grandparent, ... of this shell?
  local want="$1" p="$$" i=0
  [[ "$want" =~ ^[0-9]+$ ]] || return 1
  while [ "$i" -lt 32 ]; do
    p="$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ')" || return 1
    { [[ "$p" =~ ^[0-9]+$ ]] && [ "$p" -gt 1 ]; } || return 1
    [ "$p" = "$want" ] && return 0
    i=$((i + 1))
  done
  return 1
}
bk_lock_acquire() { # bk_lock_acquire <operation name>
  local path holder_pid holder_op holder_since state old_umask
  path="$(bk_lock_path)"
  mkdir -p -- "$(dirname "$path")" || bk_die "could not create the maintenance directory $(dirname "$path")" 2
  if [ -n "${BK_LOCK_TOKEN:-}" ] && [ -f "$path/owner" ] && [ "$(sed -n 's/^token=//p' "$path/owner")" = "$BK_LOCK_TOKEN" ] \
    && [ "$(sed -n 's/^operation=//p' "$path/owner")" = upgrade ] && bk_is_ancestor "$(sed -n 's/^pid=//p' "$path/owner")"; then
    unset BK_LOCK_TOKEN
    bk_log 'maintenance lock owned by the calling upgrade; continuing under it'
    return 0
  fi
  unset BK_LOCK_TOKEN
  old_umask="$(umask)"
  umask 077
  if mkdir -- "$path" 2>/dev/null; then
    BK_LOCK_OWN_TOKEN="$$.$(date +%s).$RANDOM$RANDOM"
    printf 'pid=%s\ntoken=%s\noperation=%s\nsince=%s\n' "$$" "$BK_LOCK_OWN_TOKEN" "$1" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >"$path/owner"
    umask "$old_umask"
    BK_LOCK_HELD=1
    return 0
  fi
  umask "$old_umask"
  holder_pid="$(sed -n 's/^pid=//p' "$path/owner" 2>/dev/null | head -n 1)"
  holder_op="$(sed -n 's/^operation=//p' "$path/owner" 2>/dev/null | head -n 1)"
  holder_since="$(sed -n 's/^since=//p' "$path/owner" 2>/dev/null | head -n 1)"
  state='holder unknown (the lock is just being taken, or its owner file is gone)'
  if [[ "$holder_pid" =~ ^[0-9]+$ ]]; then
    if kill -0 "$holder_pid" 2>/dev/null; then state="holder pid $holder_pid is running"; else state="holder pid $holder_pid is NOT running (stale lock?)"; fi
  fi
  bk_log "another maintenance operation holds $path: ${holder_op:-unknown operation} since ${holder_since:-unknown}; $state."
  bk_log 'Nothing was stopped or started. Wait for it to finish. A lock is never taken over automatically: only if you checked that no backup or upgrade is running, remove it with: rm -rf '"'$path'"
  exit 3
}
bk_lock_release() {
  local path
  [ "$BK_LOCK_HELD" -eq 1 ] || return 0
  BK_LOCK_HELD=0
  path="$(bk_lock_path)"
  rm -f -- "$path/owner"
  rmdir -- "$path" 2>/dev/null || true
}
bk_psql() { # superuser psql through the socket inside the postgres container (trust auth; no password anywhere)
  bk_dc exec -T postgres psql -X -v ON_ERROR_STOP=1 -U postgres -tA -F '|' "$@"
}
bk_env_value() { # bk_env_value <env-file> <KEY>  (plain KEY=value / quoted; empty when absent)
  sed -n -E "s/^$2=//p" "$1" | head -1 | sed -E "s/^[\"']//; s/[\"']\$//"
}
bk_bucket() { # the attachment bucket the backend uses
  local b="${STORAGE_S3_BUCKET:-}"
  [ -n "$b" ] || b="$(bk_env_value "$ENV_FILE" STORAGE_S3_BUCKET)"
  b="${b:-platform-attachments}"
  [[ "$b" =~ ^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$ ]] || bk_die "unsafe bucket name '$b'" 2
  printf '%s\n' "$b"
}
# Export MC_HOST_bk for the running project's minio (credentials read inside the container; never in argv or files).
bk_mc_env() {
  local u p
  u="$(bk_dc exec -T minio printenv MINIO_ROOT_USER)" || bk_die 'could not read the MinIO user from the minio container'
  p="$(bk_dc exec -T minio printenv MINIO_ROOT_PASSWORD)" || bk_die 'could not read the MinIO password from the minio container'
  u="${u%$'\r'}"; p="${p%$'\r'}"
  [[ "$u$p" =~ ^[A-Za-z0-9_.-]+$ ]] || bk_die 'MinIO credentials with characters outside [A-Za-z0-9_.-] are not supported by the backup scripts'
  export MC_HOST_bk="http://$u:$p@minio:9000"
}
bk_mc_image() { # the mc image: BACKUP_MC_IMAGE, else MINIO_IMAGE from the environment or the stack env file; refuses when none is set
  local img="${BACKUP_MC_IMAGE:-${MINIO_IMAGE:-}}"
  [ -n "$img" ] || img="$(bk_env_value "$ENV_FILE" MINIO_IMAGE)"
  if [ -z "$img" ] || [ "$img" = CHANGE_ME ]; then
    bk_die "no MinIO image to run mc from: set MINIO_IMAGE in $ENV_FILE (or BACKUP_MC_IMAGE)"
  fi
  printf '%s' "$img"
}
bk_require_mc_image() { # refuse before anything is stopped when the mc image is unset or not on this host (mc runs with --pull never)
  local img
  img="$(bk_mc_image)" || exit $?
  docker image inspect "$img" >/dev/null 2>&1 || bk_die "image $img is not on this host and is never pulled by the backup scripts; get it first: docker pull $img (or docker load -i <tar>), see docs/release/run-guide.md"
}
bk_mc() { # bk_mc <host-dir-or-empty> <mc args...> ; the compose network of $PROJECT; credentials via -e MC_HOST_bk (no value in argv)
  local dir="$1" img; shift
  img="$(bk_mc_image)" || exit $?
  if [ -n "$dir" ]; then
    docker run --rm --pull never --network "${PROJECT}_default" -e MC_HOST_bk -e HOME=/tmp --user "$(id -u):$(id -g)" --entrypoint mc \
      -v "$dir:/data" "$img" --quiet "$@"
  else
    docker run --rm --pull never --network "${PROJECT}_default" -e MC_HOST_bk -e HOME=/tmp --user "$(id -u):$(id -g)" --entrypoint mc \
      "$img" --quiet "$@"
  fi
}
bk_bucket_stats() { # bk_bucket_stats <bucket> -> "<count> <bytes>" from a recursive listing of bk/<bucket>
  local out
  out="$(bk_mc '' ls --recursive --json "bk/$1")" || bk_die "could not list bucket $1"
  printf '%s\n' "$out" | { grep '"type":"file"' || true; } | { grep -o '"size":[0-9]*' || true; } | cut -d: -f2 \
    | awk '{n++; s+=$1} END {printf "%d %d\n", n+0, s+0}'
}
# Hashes of the migrations a migrate image would apply, in journal order (read-only: cat/sha256sum in a throwaway container).
bk_image_hashes() { # bk_image_hashes <image>
  local tags sums tag
  tags="$(docker run --rm --entrypoint cat "$1" migrations/meta/_journal.json | grep -o '"tag": *"[^"]*"' | sed -E 's/.*"([^"]*)"$/\1/')" \
    || bk_die "could not read the migration journal of image $1"
  sums="$(docker run --rm --entrypoint sh "$1" -c 'cd migrations && sha256sum *.sql')" || bk_die "could not hash migrations of image $1"
  while IFS= read -r tag; do
    [ -n "$tag" ] || continue
    printf '%s\n' "$sums" | awk -v f="$tag.sql" '$2 == f {print $1; found=1} END {exit found ? 0 : 1}' \
      || bk_die "image $1 lists migration $tag but ships no $tag.sql"
  done <<<"$tags"
}
bk_db_hashes() { bk_psql -d platform -c 'select hash from drizzle.__drizzle_migrations order by id'; }
bk_queue_version() { # the job queue schema version; fails unless the answer is one whole number
  local v
  # An interrupted migration may still hold the table for a moment: wait for it, but not for ever.
  v="$(bk_psql -q -d platform -c "set lock_timeout = '10s'" -c 'select version from pgboss.version')" || return 1
  [[ "$v" =~ ^[0-9]+$ ]] || return 1
  printf '%s\n' "$v"
}
bk_image_queue_version() { # bk_image_queue_version <backend image>: the job queue schema version its pg-boss needs; fails unless it names one whole number
  local v
  v="$(docker run --rm --pull never --network none --memory 128m --entrypoint node "$1" --input-type=module \
    -e 'import { readFileSync } from "node:fs"; console.log(JSON.parse(readFileSync("node_modules/pg-boss/package.json", "utf8")).pgboss.schema);')" || return 1
  [[ "$v" =~ ^[0-9]+$ ]] || return 1
  printf '%s\n' "$v"
}
