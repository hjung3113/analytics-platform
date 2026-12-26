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
bk_data_up_cmd() { # bk_data_up_cmd [--force-recreate]: starts postgres and minio and applies their settings. Without the restore pin file, which names neither
  # The flag is for a way back to other volumes: before 2.32.0 compose does not see a changed volume `name:` as a change (restore.sh).
  printf '%s up -d %s--no-deps --wait postgres minio\n' "$(bk_dc_hint "${BK_COMPOSE_OVERRIDE:-}")" "${1:+$1 }"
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
    COMPOSE_REMOVE_ORPHANS=false bk_dc up -d --no-deps --no-recreate --wait $missing >/dev/null \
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
# Empty data volume check before anything is stopped (#4787). One node script in the target backend image reads both
# the installed containers' JSON and Compose's resolved JSON over stdin; bash reads each selected mount read-only.
bk_mount_csv_kv() { local q='"' v="$2"; case "$v" in *[,[:space:]]*|*"$q"*) printf '"%s=%s"' "$1" "${v//$q/$q$q}" ;; *) printf '%s=%s' "$1" "$v" ;; esac; }
bk_mount_desc() {
  case "$1" in
    volume) [ -n "${4:-}" ] && printf 'volume %s (subpath %s, %s)' "$3" "$4" "$2" || printf 'volume %s (%s)' "$3" "$2" ;;
    unnamed) printf 'unnamed volume at %s' "$2" ;;
    bind) printf 'folder %s (%s)' "$3" "$2" ;;
    nosub) printf 'the volume the installed container has at %s, but without its subpath: compose drops it' "$2" ;;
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
bk_volume_listed() { # <svc> <target> <volume> <vols-file>: asked right before each mount, because docker creates a volume that is missing then
  docker volume ls --format '{{.Name}}' >"$4" 2>/dev/null \
    || bk_die "could not check $1 ($2): could not list docker volumes; nothing was stopped. Check that docker is reachable, then run this again."
  grep -Fxq -- "$3" "$4"
}
BK_MOUNT_STATE=''
bk_read_mount() { # <img-id> <svc> <volume|bind> <target> <source> <subpath> <rel> <ext> <drv> <vols-file> <out-file> -> BK_MOUNT_STATE=data|empty|file
  local img="$1" svc="$2" kind="$3" target="$4" source="$5" subpath="$6" rel="$7" ext="$8" drv="$9" vols_file="${10}" out_file="${11}"
  local mount_arg desc ans owner
  # shellcheck disable=SC2016
  local root_sh='base="$1"; rel="$2"; p="$base${rel:+/$rel}"; if ft="$(LC_ALL=C stat -L -c "%F" "$p" 2>&1)"; then case "$ft" in directory) ;; *) printf "file\n"; exit 0 ;; esac; if list="$(ls -A "$p" 2>/dev/null)"; then [ -z "$list" ] || [ "$list" = "lost+found" ] && printf "empty\n" || printf "data\n"; exit 0; fi; owner="$(stat -L -c "%u:%g" "$p" 2>/dev/null)" || exit 1; case "$owner" in [0-9]*:[0-9]*) [ "$owner" != "0:0" ] && printf "owner %s\n" "$owner" && exit 0 ;; esac; exit 1; fi; if LC_ALL=C stat -c "%F" "$p" >/dev/null 2>&1; then printf "file\n"; exit 0; fi; if [ -n "$rel" ]; then case "$ft" in *"No such file or directory"*|*"Not a directory"*) printf "empty\n"; exit 0 ;; *"Permission denied"*) owner="$(stat -L -c "%u:%g" "$base" 2>/dev/null)" || exit 1; case "$owner" in [0-9]*:[0-9]*) [ "$owner" != "0:0" ] && printf "owner %s\n" "$owner" && exit 0 ;; esac ;; esac; fi; exit 1'
  # shellcheck disable=SC2016
  local owner_sh='base="$1"; rel="$2"; p="$base${rel:+/$rel}"; if ft="$(LC_ALL=C stat -L -c "%F" "$p" 2>&1)"; then case "$ft" in directory) ;; *) printf "file\n"; exit 0 ;; esac; list="$(ls -A "$p" 2>/dev/null)" || exit 1; [ -z "$list" ] || [ "$list" = "lost+found" ] && printf "empty\n" || printf "data\n"; exit 0; fi; if LC_ALL=C stat -c "%F" "$p" >/dev/null 2>&1; then printf "file\n"; exit 0; fi; if [ -n "$rel" ]; then case "$ft" in *"No such file or directory"*|*"Not a directory"*) printf "empty\n"; exit 0 ;; esac; fi; exit 1'
  BK_MOUNT_STATE=''
  desc="$(bk_mount_desc "$kind" "$target" "$source" "$subpath")"
  if [ "$kind" = volume ]; then
    if ! bk_volume_listed "$svc" "$target" "$source" "$vols_file"; then
      [ "$ext" != 1 ] || bk_die "could not check $svc ($target): external volume $source is missing on this host; nothing was stopped. Create or name an existing external volume, then run this again."
      [ "$drv" != 1 ] || bk_die "could not check $svc ($target): volume $source uses a driver or driver_opts and does not exist yet; nothing was stopped. A volume with a driver or driver_opts must exist before the upgrade: create it or name the existing volume, then run this again."
      BK_MOUNT_STATE=empty; return 0
    fi
  fi
  mount_arg="type=$kind,$(bk_mount_csv_kv source "$source"),target=/mnt/volcheck,readonly"
  [ -z "$subpath" ] || mount_arg="$mount_arg,$(bk_mount_csv_kv volume-subpath "$subpath")"
  bk_volcheck_name
  if ! docker run --rm --name "$BK_VOLCHECK_CTR" --pull never --network none --userns host --security-opt label=disable --memory 64m --user 0:0 \
    --mount "$mount_arg" --entrypoint sh "$img" -c "$root_sh" _ /mnt/volcheck "$rel" </dev/null >"$out_file" 2>/dev/null; then
    [ "$kind" = bind ] && bk_die "could not check $svc ($target): folder $source could not be read (it may not exist or its permissions do not allow reading); nothing was stopped. Check that the folder exists and is readable, then run this again."
    bk_die "could not check $svc ($target): $desc could not be read; nothing was stopped. Check that the volume exists and its permissions allow reading, then run this again."
  fi
  BK_VOLCHECK_CTR=''
  ans="$(cat "$out_file")"
  case "$ans" in
    owner\ [0-9]*:[0-9]*)
      owner="${ans#owner }"
      [ "$kind" != volume ] || bk_volume_listed "$svc" "$target" "$source" "$vols_file" \
        || bk_die "could not check $svc ($target): volume $source was removed during the check; nothing was stopped. Run this again when nothing else changes docker volumes."
      bk_volcheck_name
      docker run --rm --name "$BK_VOLCHECK_CTR" --pull never --network none --userns host --security-opt label=disable --memory 64m --user "$owner" \
        --mount "$mount_arg" --entrypoint sh "$img" -c "$owner_sh" _ /mnt/volcheck "$rel" </dev/null >"$out_file" 2>/dev/null \
        || bk_die "could not check $svc ($target): $desc could not be read as root or as its owner ($owner); nothing was stopped. Check its permissions, then run this again."
      BK_VOLCHECK_CTR=''
      ans="$(cat "$out_file")" ;;
  esac
  case "$ans" in
    data|empty|file) BK_MOUNT_STATE="$ans" ;;
    *) bk_die "could not check $svc ($target): $desc gave an unexpected answer; nothing was stopped." ;;
  esac
}
bk_image_declares_volume() { # <svc> <target> <image> <pull-policy> <out-file> -> 0 if declared, 1 if not; dies if image missing or unreadable
  local svc="$1" target="$2" svc_img="$3" out_file="$5"
  [ -n "$svc_img" ] \
    || bk_die "could not check $svc ($target): compose configuration names no image for $svc; nothing was stopped. Fix the compose configuration and run this again."
  case "$4" in # with another policy compose can start another image than the one read here
    ''|missing|if_not_present|never) ;;
    *) bk_die "could not check $svc ($target): only the image keeps the volume there, and pull_policy $4 can bring another image; nothing was stopped. Pull $svc_img and set pull_policy to missing for $svc, then run this again." ;;
  esac
  docker image inspect --format '{{range $k, $_ := .Config.Volumes}}{{$k}}{{"\n"}}{{end}}' "$svc_img" >"$out_file" 2>/dev/null \
    || bk_die "could not check $svc ($target): image $svc_img is not on this host (or could not be inspected); nothing was stopped. Pull or load $svc_img, then run this again."
  grep -Fxq -- "$target" "$out_file"
}
bk_volcheck_refuse_empty() { # <svc> <target> <wanted-desc> <installed-desc> <detail>
  local settings="${VOLUME_SETTINGS:-RELEASE_POSTGRES_VOLUME and RELEASE_MINIO_VOLUME, or the volumes of a compose file or an override}"
  bk_log "Data volume check for $1 ($2): $5"
  bk_log "   Configured target: $3."
  bk_log "   Installed $1 container currently uses: $4."
  bk_log "   The volume settings ($settings) must name the volumes that were in use before this run."
  bk_die "the target data volume for $1 ($2) is empty; nothing was stopped. Fix the volume settings and run this again."
}
bk_check_data_volumes() { # <backend-image-id> <private-tmp-dir>: refuses before any stop when postgres or minio would get an empty volume
  local img="$1" tmp_dir="$2" svc rc rc_prod rc_node
  local -a ps=()
  local pg_id='' pg_name='' minio_id='' minio_name='' pg_inst='null' minio_inst='null'
  local plan_file="$tmp_dir/volcheck-plan" vols_file="$tmp_dir/volcheck-volumes" out_file="$tmp_dir/volcheck-out"
  local installed_name default_target rule has_container svc_img svc_pull
  local rec r_svc loc i_kind i_src i_sub i_rel w_kind w_src w_sub w_rel w_ext w_drv w_dt w_dtgt _pad
  local has_data first_target first_desc first_inst w_desc
  local inspect_fmt='{"status":{{json .State.Status}},"startedAt":{{json .State.StartedAt}},"mounts":{{json .Mounts}},"hostMounts":{{json .HostConfig.Mounts}},"tmpfs":{{json .HostConfig.Tmpfs}}}'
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
const deepest = (list, key, loc) => {
  let best = null, bestRel = null;
  for (const item of list) {
    const rel = cover(item[key], loc);
    if (rel !== null && (!best || item[key].length >= best[key].length)) {
      best = item;
      bestRel = rel;
    }
  }
  return best ? { item: best, rel: bestRel } : null;
};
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
  const svcImage = svcCfg.image ? chk(String(svcCfg.image)) : "";
  const hostSubs = new Map();
  for (const hm of (inst && Array.isArray(inst.hostMounts) ? inst.hostMounts : [])) {
    if (!hm || !hm.Target) continue;
    const t = norm(hm.Target);
    const sub = hm.VolumeOptions && hm.VolumeOptions.Subpath ? String(hm.VolumeOptions.Subpath) : "";
    if (sub) hostSubs.set(t, sub);
  }
  const instMounts = [];
  for (const m of (inst && Array.isArray(inst.mounts) ? inst.mounts : [])) {
    if (!m || !m.Destination) continue;
    const dest = norm(m.Destination); // a line break here matters only at a compared location, and those are checked
    const type = String(m.Type || "");
    const writableData = Boolean(m.RW) && (type === "volume" || type === "bind");
    instMounts.push({
      type, dest, writableData,
      rawSrc: type === "volume" ? m.Name : m.Source,
      rawSub: type === "volume" ? (hostSubs.get(dest) || "") : ""
    });
  }
  // The service key tmpfs is neither in the volumes of Compose nor in .Mounts of docker.
  for (const t of Object.keys((inst && inst.tmpfs) || {}))
    instMounts.push({ type: "tmpfs", dest: norm(t), writableData: false, rawSrc: "", rawSub: "" });
  const resolveInst = (m) => {
    const src = m.type === "volume" ? (m.rawSrc ? chk(m.rawSrc) : "") : clean(m.rawSrc);
    if (!src) process.exit(2);
    return { type: m.type, src, sub: chk(m.rawSub) };
  };
  const cfgMounts = [];
  for (const v of (Array.isArray(svcCfg.volumes) ? svcCfg.volumes : [])) {
    if (!v) continue;
    const target = clean(v.target);
    const type = String(v.type || "");
    const ro = Boolean(v.read_only);
    let kind = "empty", descType = type || "other";
    if (type === "volume") { kind = v.source ? "volume" : "unnamed"; descType = v.source ? "volume" : "unnamed"; }
    else if (type === "bind") { kind = "bind"; }
    cfgMounts.push({ target, type, ro, kind, descType, raw: v });
  }
  for (const t of [].concat(svcCfg.tmpfs || []))
    cfgMounts.push({ target: clean(String(t).split(":")[0]), type: "tmpfs", ro: false, kind: "empty", descType: "tmpfs", raw: {} });
  const resolveCfg = (wm) => {
    if (wm.kind === "volume") {
      const d = topVols[wm.raw.source] || {};
      const src = chk(d.name || wm.raw.source);
      if (!src) process.exit(2);
      const ext = d.external ? 1 : 0;
      const drv = d.driver || (d.driver_opts && Object.keys(d.driver_opts).length > 0) ? 1 : 0;
      const sub = wm.raw.volume && wm.raw.volume.subpath ? chk(wm.raw.volume.subpath) : "";
      return { kind: "volume", src, sub, ext, drv };
    }
    return { kind: "bind", src: clean(wm.raw.source), sub: "", ext: 0, drv: 0 };
  };
  const exactInst = (t) => instMounts.find((m) => m.dest === t && m.writableData) || null;
  emit(["S", svc, wasStarted ? "A" : "B", hasContainer ? "1" : "0", svcImage, chk(String(svcCfg.pull_policy || ""))]);
  if (wasStarted) {
    const locs = [], seen = new Set();
    for (const v of cfgMounts) { if (!seen.has(v.target)) { seen.add(v.target); locs.push(v.target); } }
    if (!seen.has(defTarget)) locs.push(defTarget);
    for (const loc of locs) {
      const iv = deepest(instMounts, "dest", loc);
      if (!iv || !iv.item.writableData) continue;
      const im = resolveInst(iv.item);
      const wv = deepest(cfgMounts, "target", loc);
      let wk = "empty", ws = "", wsub = "", wrel = "", wext = 0, wdrv = 0, wdt = "none", wdtgt = loc;
      if (wv) {
        const wm = wv.item;
        wdt = wm.descType; wdtgt = wm.target;
        if (wm.kind === "volume" || wm.kind === "bind") {
          const r = resolveCfg(wm);
          wk = r.kind; ws = r.src; wsub = r.sub; wrel = wv.rel; wext = r.ext; wdrv = r.drv;
        } else if (wm.kind === "unnamed") {
          const em = exactInst(wm.target);
          if (em && em.rawSub) wdt = "nosub";
          else if (em) { const r = resolveInst(em); wk = r.type; ws = r.src; wrel = wv.rel; }
        }
      } else if (exactInst(loc)) {
        if (exactInst(loc).rawSub) wdt = "nosub"; else wk = "inherit";
      }
      emit(["A", svc, loc, im.type, im.src, im.sub, iv.rel, wk, ws, wsub, wrel, String(wext), String(wdrv), wdt, wdtgt]);
    }
  } else {
    const locs = new Map();
    for (const v of cfgMounts) {
      if (v.ro || (v.type !== "volume" && v.type !== "bind")) continue;
      locs.set(v.target, v);
    }
    for (const [loc, wm] of locs.entries()) {
      const emRaw = exactInst(loc);
      const em = emRaw ? resolveInst(emRaw) : null;
      let wk = "empty", ws = "", wsub = "", wext = 0, wdrv = 0, wdt = wm.descType;
      if (wm.kind === "volume" || wm.kind === "bind") {
        const r = resolveCfg(wm);
        wk = r.kind; ws = r.src; wsub = r.sub; wext = r.ext; wdrv = r.drv;
      } else if (wm.kind === "unnamed" && em) {
        if (em.sub) wdt = "nosub"; else { wk = em.type; ws = em.src; }
      }
      emit(["B", svc, loc, wk, ws, wsub, "", String(wext), String(wdrv), em ? em.type : "", em ? em.src : "", em ? em.sub : "", wdt, wm.target]);
    }
    if (!deepest(cfgMounts, "target", defTarget)) {
      const emRaw = exactInst(defTarget);
      if (emRaw) {
        const em = resolveInst(emRaw);
        emit(["B", svc, defTarget, em.sub ? "empty" : "inherit", "", "", "", "0", "0", em.type, em.src, em.sub, em.sub ? "nosub" : "none", defTarget]);
      }
    }
  }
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
      || bk_die "could not check the postgres container $pg_name; nothing was stopped. Check that docker is reachable, then run this again."
  fi
  if [ -n "$minio_id" ]; then
    minio_inst="$(docker inspect --format "$inspect_fmt" "$minio_id" 2>/dev/null)" \
      || bk_die "could not check the minio container $minio_name; nothing was stopped. Check that docker is reachable, then run this again."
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
    bk_die 'could not check the data volumes: a mount path, volume name or subpath contains a line break or unsupported character; nothing was stopped. Fix the volume setting and run this again.'
  elif [ "$rc_prod" -ne 0 ] && [ "$rc_prod" -ne 141 ]; then
    bk_die "could not check the data volumes: docker compose could not resolve the configuration; nothing was stopped. See why with: $(bk_dc_hint "${BK_COMPOSE_OVERRIDE:-}") config --quiet"
  else
    bk_die 'could not check the data volumes: docker could not run the volume check in the target backend image; nothing was stopped. Check that docker is reachable, then run this again.'
  fi

  for svc in postgres minio; do
    if [ "$svc" = postgres ]; then installed_name="$pg_name"; default_target='/var/lib/postgresql/data'
    else installed_name="$minio_name"; default_target='/data'; fi
    rule=''; has_container=0; svc_img=''; svc_pull=''
    while IFS=$'\x1f' read -r rec r_svc loc i_kind i_src i_sub _pad <&3; do
      [ "$rec" = S ] && [ "$r_svc" = "$svc" ] || continue
      rule="$loc"; has_container="$i_kind"; svc_img="$i_src"; svc_pull="$i_sub"; break
    done 3<"$plan_file"
    [ -n "$rule" ] || bk_die "could not check the data volumes for $svc: incomplete plan; nothing was stopped."

    if [ "$rule" = A ]; then
      while IFS=$'\x1f' read -r rec r_svc loc i_kind i_src i_sub i_rel w_kind w_src w_sub w_rel w_ext w_drv w_dt w_dtgt _pad <&3; do
        [ "$rec" = A ] && [ "$r_svc" = "$svc" ] || continue
        bk_read_mount "$img" "$svc" "$i_kind" "$loc" "$i_src" "$i_sub" "$i_rel" 0 0 "$vols_file" "$out_file"
        [ "$BK_MOUNT_STATE" = data ] || continue
        case "$w_kind" in
          volume|bind)
            bk_read_mount "$img" "$svc" "$w_kind" "$loc" "$w_src" "$w_sub" "$w_rel" "$w_ext" "$w_drv" "$vols_file" "$out_file"
            [ "$BK_MOUNT_STATE" = data ] || bk_volcheck_refuse_empty "$svc" "$loc" \
              "$(bk_mount_desc "$w_kind" "$loc" "$w_src" "$w_sub")" "$(bk_mount_desc "$i_kind" "$loc" "$i_src" "$i_sub")" \
              "The installed $svc container has data at $loc, but the configured target is empty." ;;
          inherit)
            bk_image_declares_volume "$svc" "$loc" "$svc_img" "$svc_pull" "$out_file" || bk_volcheck_refuse_empty "$svc" "$loc" \
              "no mounted volume or folder at $loc" "$(bk_mount_desc "$i_kind" "$loc" "$i_src" "$i_sub")" \
              "The installed $svc container has data at $loc, but nothing is configured to mount there and image $svc_img does not declare a volume there." ;;
          *)
            bk_volcheck_refuse_empty "$svc" "$loc" \
              "$(bk_mount_desc "$w_dt" "$w_dtgt")" "$(bk_mount_desc "$i_kind" "$loc" "$i_src" "$i_sub")" \
              "The installed $svc container has data at $loc, but the configured target is empty." ;;
        esac
      done 3<"$plan_file"
    else
      # Rule B: read ALL targets so an unreadable target always refuses regardless of order (R5).
      has_data=0; first_target=''; first_desc=''; first_inst=''
      while IFS=$'\x1f' read -r rec r_svc loc w_kind w_src w_sub w_rel w_ext w_drv i_kind i_src i_sub w_dt w_dtgt _pad <&3; do
        [ "$rec" = B ] && [ "$r_svc" = "$svc" ] || continue
        case "$w_kind" in
          volume|bind)
            bk_read_mount "$img" "$svc" "$w_kind" "$loc" "$w_src" "$w_sub" "$w_rel" "$w_ext" "$w_drv" "$vols_file" "$out_file"
            w_desc="$(bk_mount_desc "$w_kind" "$loc" "$w_src" "$w_sub")" ;;
          inherit)
            if bk_image_declares_volume "$svc" "$loc" "$svc_img" "$svc_pull" "$out_file"; then
              bk_read_mount "$img" "$svc" "$i_kind" "$loc" "$i_src" "$i_sub" '' 0 0 "$vols_file" "$out_file"
            else
              BK_MOUNT_STATE=empty
            fi
            w_desc="no mounted volume or folder at $loc" ;;
          *)
            BK_MOUNT_STATE=empty
            w_desc="$(bk_mount_desc "$w_dt" "$w_dtgt")" ;;
        esac
        if [ "$BK_MOUNT_STATE" = data ]; then
          has_data=1
        elif [ "$BK_MOUNT_STATE" = empty ] && [ -z "$first_target" ]; then
          first_target="$loc"; first_desc="$w_desc"
          [ -z "$i_kind" ] || first_inst="$(bk_mount_desc "$i_kind" "$loc" "$i_src" "$i_sub")"
        fi
      done 3<"$plan_file"
      if [ "$has_data" -eq 0 ]; then
        [ -n "$first_target" ] || { first_target="$default_target"; first_desc="no mounted volume or folder at $default_target"; }
        if [ "$has_container" -eq 0 ]; then
          bk_volcheck_refuse_empty "$svc" "$first_target" "$first_desc" "none (no installed $svc container)" \
            "There is no installed $svc container and the configured target is empty."
        else
          bk_volcheck_refuse_empty "$svc" "$first_target" "$first_desc" "${first_inst:-no mounted volume or folder}" \
            "The installed $svc container $installed_name was never started and the configured target is empty."
        fi
      fi
    fi
  done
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
