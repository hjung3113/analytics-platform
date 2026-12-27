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
# Three values decide where an installation writes its data: the two volume names and the attachment bucket. Compose takes them from the
# shell, the env file (which can itself name a shell variable), a compose file or an override, so only its resolved configuration says what
# they are. That holds secrets: it goes through this pipe only, and its errors, which can quote a line of the env file, are not shown.
BK_VOLUME_RE='(-|[A-Za-z0-9][A-Za-z0-9_.-]*)'
BK_DATA_NAMES_RE="^$BK_VOLUME_RE $BK_VOLUME_RE [a-z0-9][a-z0-9.-]{1,61}[a-z0-9]\$"
# A value as `docker compose config` prints it: only quotes on both sides are YAML, one at the end alone is part of the value.
BK_AWK_SCALAR='function scalar(s) {
    if (s ~ /^".*"$/) return substr(s, 2, length(s) - 2)
    if (s ~ /^\047.*\047$/) { s = substr(s, 2, length(s) - 2); gsub(/\047\047/, "\047", s) }
    return s
  }
  '
bk_data_names() { # "<postgres volume> <minio volume> <bucket>"; `-` for a volume that no service uses. 1 when one cannot be read
  # With `target` the services that a restore starts are named, so one behind a profile is read too, the storage account must agree, and
  # the data must go into the two volumes: each is the only writable volume or bind mount of its service, and the
  # data path (PGDATA; the path of `minio server`; without one the default of the image) lies on it, not on another mount in between.
  # A path that is not written plainly (`..`, `//`, an escape, a quote, no leading /) is refused, not guessed.
  local names account services=()
  [ "${1:-}" != target ] || services=(postgres minio minio-bootstrap backend)
  names="$(bk_dc config ${services[@]+"${services[@]}"} 2>/dev/null | awk -v target="${1:-}" "$BK_AWK_SCALAR"'
    function trim(s) { if (s != "/" && s !~ /\/\/$/) sub(/\/$/, "", s); return s } # one / at the end; a second one stays for unclear()
    function value(line) { sub(/^ *(- |[A-Za-z_]+: *)/, "", line); return trim(scalar(line)) } # all of it: a path can hold a blank
    function unclear(path) { return path !~ /^\// || path ~ /\/\.\.?(\/|$)|\/\/|["\047\\]/ }
    function mount_end() {
      if (type != "") {
        n = ++mounts[service]; at[service, n] = target_path; mine[service, n] = (type == "volume" && source == own[service] && ro != "true")
        if ((type == "volume" || type == "bind") && ro != "true" && !mine[service, n]) other[service] = 1
        if (unclear(target_path)) other[service] = 1
      }
      type = source = target_path = ro = ""
    }
    function on_own_volume(service, path,   i, dir, best, ok) { # the innermost mount that holds the path decides
      if (unclear(path)) return 0
      for (i = 1; i <= mounts[service]; i++) {
        dir = at[service, i]
        if (dir != "/" && index(path "/", dir "/") != 1) continue
        if (length(dir) > length(best)) { best = dir; ok = mine[service, i] } else if (dir == best) ok = ok && mine[service, i]
      }
      return ok
    }
    function volume(key) { return key in name ? (name[key] == "" ? "?" : name[key]) : "-" }
    BEGIN { own["postgres:"] = "release-postgres-data"; own["minio:"] = "release-minio-data"; data["postgres:"] = "/var/lib/postgresql/data"; data["minio:"] = "/data" }
    /^ ? ? ? ?[^ ]/ { mount_end() }
    /^[^ ]/ { top = $1; service = ""; part = "" }
    top == "volumes:" && /^  [^ ]/ { key = $1; name[key] = "" }
    top == "volumes:" && /^    name:/ { sub(/^    name: */, ""); name[key] = $0 }
    top == "services:" && /^  [^ ]/ { service = $1; part = "" }
    top == "services:" && /^    [^ ]/ { part = $1 }
    service == "backend:" && part == "environment:" && $1 == "STORAGE_S3_BUCKET:" { bucket = $2 }
    service == "minio-bootstrap:" && part == "environment:" && $1 == "STORAGE_S3_BUCKET:" { account = $2 }
    service == "postgres:" && part == "environment:" && $1 == "PGDATA:" { data[service] = value($0) }
    service == "minio:" && part == "command:" && $1 == "-" { # a word after `server` is a data path, unless it can be the value of the option before it
      word = value($0)
      option = before ~ /^-/ && before !~ /=|^(--quiet|--json|--anonymous|--no-compat)$/
      if (serving && word !~ /^-/ && (!option || (word ~ /^[\/.]/ && before !~ /^(--certs-dir|-S|--config-dir|-C|--config)$/))) { words[++count] = data[service] = word }
      if (word == "server") serving = 1
      before = word
    }
    service in own && part == "tmpfs:" && $1 == "-" { mount_end(); type = "tmpfs"; target_path = value($0); sub(/:.*/, "", target_path); target_path = trim(target_path); mount_end() }
    service in own && part == "volumes_from:" { other[service] = 1 }
    service in own && part == "volumes:" && /^      - / { mount_end(); type = $3 }
    service in own && part == "volumes:" && /^        source:/ { source = value($0) }
    service in own && part == "volumes:" && /^        target:/ { target_path = value($0) }
    service in own && part == "volumes:" && /^        read_only:/ { ro = $2 }
    END {
      mount_end()
      if (target == "target") {
        for (service in own) if (other[service] || !on_own_volume(service, data[service])) exit 1
        for (i = 1; i <= count; i++) if (!on_own_volume("minio:", words[i])) exit 1 # `server` can have several paths
      }
      names = volume("release-postgres-data:") " " volume("release-minio-data:") " " bucket " " account; gsub(/["\047]/, "", names); print names
    }')" || return 1
  account="${names##* }" # the bucket that minio-bootstrap creates and gives the backend's storage account
  names="${names% *}"
  [[ "$names" =~ $BK_DATA_NAMES_RE ]] || return 1
  [ "${1:-}" != target ] || [ "$account" = "${names##* }" ] || return 1
  printf '%s\n' "$names"
}
bk_check_target_names() { # bk_check_target_names <postgres volume> <minio volume> <bucket>: refuses a restore target that would use others
  local got
  got="$(
    export RELEASE_POSTGRES_VOLUME="$1" RELEASE_MINIO_VOLUME="$2" STORAGE_S3_BUCKET="$3"
    bk_data_names target
  )" || got=''
  [ "$got" = "$1 $2 $3" ] \
    || bk_die "with this compose file the target would not use the volumes $1 and $2 and the bucket $3 (for the backend and for minio-bootstrap), so it would run without the restored data. Nothing was stopped or started. Make the file use RELEASE_POSTGRES_VOLUME, RELEASE_MINIO_VOLUME and STORAGE_S3_BUCKET as they are, and keep the data of postgres and minio on \`release-postgres-data\` and \`release-minio-data\`, without another writable mount or volumes_from, then run this again."
}
# A new volume name is no new place when the compose file gives the volume a fixed `device` in `driver_opts` (#4914).
bk_data_devices() { # bk_data_devices [service...]: "<service> <device>" of each data volume that has one. Goes through the pipe like bk_data_names
  bk_dc config "$@" 2>/dev/null | awk "$BK_AWK_SCALAR"'
    /^[^ ]/ { top = $1 }
    /^  [^ ]/ { volume = $1 }
    /^    [^ ]/ { part = $1 }
    top == "volumes:" && part == "driver_opts:" && volume ~ /^release-(postgres|minio)-data:$/ && sub(/^      device: */, "") {
      print (volume ~ /postgres/ ? "postgres " : "minio ") scalar($0)
    }'
}
bk_live_devices() { # bk_live_devices <postgres volume> <minio volume>: the devices of the installation, one a line, from its files and from its volumes
  local name
  bk_data_devices | sed 's/^[a-z]* //'
  for name in "$1" "$2"; do
    docker volume inspect --format '{{index .Options "device"}}' "$name" 2>/dev/null || : # a new server has none
  done
}
bk_check_target_devices() { # bk_check_target_devices <postgres volume> <minio volume> <what bk_live_devices gave>: refuses a target on data of the installation
  local devices service device used entries
  devices="$(
    export RELEASE_POSTGRES_VOLUME="$1" RELEASE_MINIO_VOLUME="$2"
    bk_data_devices postgres minio minio-bootstrap backend
  )"
  while read -r service device; do
    [ -n "$device" ] || continue
    while IFS= read -r used; do
      [ -n "$used" ] || continue
      [ "${device%/}" = "${used%/}" ] || [ "$device" -ef "$used" ] || continue
      # Only a folder that this host can list and that holds nothing is known to be free, as on a new server.
      case "$device" in /*) if [ -d "$device" ] && entries="$(ls -A "$device" 2>/dev/null)" && [ -z "$entries" ]; then continue; fi ;; esac
      bk_die "the new $service volume would be the place $device, which this installation uses too: the compose file fixes it as \`device\` in the \`driver_opts\` of the volume, so a new volume name does not separate them. It holds data, or this host cannot show that it is empty. Nothing was stopped or started. Give the target a copy of the compose file (--compose-file) whose \`device\` names an empty folder, then run this again."
    done <<<"$3"
  done <<<"$devices"
}
bk_data_values() { # bk_data_values <postgres volume> <minio volume> <bucket>: the start of a printed command, with a blank at the end
  [ "$1" = - ] || printf 'RELEASE_POSTGRES_VOLUME=%q ' "$1"
  [ "$2" = - ] || printf 'RELEASE_MINIO_VOLUME=%q ' "$2"
  printf 'STORAGE_S3_BUCKET=%q ' "$3"
}
BK_HINT_VALUES='' # bk_data_values of the installation: in front of every printed command, which can be run in another shell and after a change of the env file
bk_check_data_names() { # bk_check_data_names <what bk_data_names gave>: refuses when a command that holds these names would reach others
  local again pg minio bucket
  read -r pg minio bucket <<<"$1"
  # A compose file can make another name out of a variable (`name: ${RELEASE_POSTGRES_VOLUME}-x`): the resolved name in it would then give a third one.
  again="$(
    [ "$pg" = - ] || export RELEASE_POSTGRES_VOLUME="$pg"
    [ "$minio" = - ] || export RELEASE_MINIO_VOLUME="$minio"
    export STORAGE_S3_BUCKET="$bucket"
    bk_data_names
  )" || again=''
  [ "$again" = "$1" ] \
    || bk_die "a compose file or an override makes the name of a data volume or of the attachment bucket out of RELEASE_POSTGRES_VOLUME, RELEASE_MINIO_VOLUME or STORAGE_S3_BUCKET instead of using the value as it is, so no command could name the data of this installation. Nothing was stopped or started. Write the resolved name there, then run this again."
}
bk_read_hint_values() { # sets BK_HINT_VALUES, once and before anything stops; refuses when a printed command could not name the data
  local names pg minio bucket see
  see="$(bk_dc_hint "${BK_COMPOSE_OVERRIDE:-}") config --quiet"
  names="$(bk_data_names)" \
    || bk_die "could not read from docker compose which volumes and which attachment bucket this installation uses (the volumes \`release-postgres-data\` and \`release-minio-data\`, and STORAGE_S3_BUCKET of the backend). Nothing was stopped or started. To see the cause: $see"
  bk_check_data_names "$names"
  read -r pg minio bucket <<<"$names"
  BK_HINT_VALUES="$(bk_data_values "$pg" "$minio" "$bucket")"
}
bk_dc_hint() { # bk_dc_hint [compose file...]: the compose command an operator runs for this installation, with this run's values; more files (override, pin file) in the order given, empty ones left out
  local cmd file
  cmd="${BK_HINT_VALUES}docker compose -p $(printf '%q' "$PROJECT") --env-file $(printf '%q' "$ENV_FILE") -f $(printf '%q' "$COMPOSE_FILE")"
  for file in "$@"; do [ -z "$file" ] || cmd="$cmd -f $(printf '%q' "$file")"; done
  printf '%s\n' "$cmd"
}
bk_script_hint() { # bk_script_hint <script>: the start of a printed call of upgrade.sh or restore.sh for this installation
  printf '%s' "$BK_HINT_VALUES"
  [ -z "${BK_COMPOSE_OVERRIDE:-}" ] || printf 'BK_COMPOSE_OVERRIDE=%q ' "$BK_COMPOSE_OVERRIDE"
  printf 'BACKUP_ROOT=%q bash %q' "$BACKUP_ROOT" "$1"
}
bk_shell_note() { # once per run, before its commands: the other values can be secrets, and move no data
  bk_log 'The commands printed here name the data volumes and the attachment bucket themselves. Any other value that you gave only in the shell (a password, a port) must be given again when you run them in another shell.'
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
  # It takes a service whose volumes they use (`volumes_from`) along: with --no-deps they would come back on its present ones.
  local how=--no-deps
  [ -z "${1:-}" ] || how="$1 --always-recreate-deps"
  printf '%s up -d %s --wait postgres minio </dev/null\n' "$(bk_dc_hint "${BK_COMPOSE_OVERRIDE:-}")" "$how"
}
bk_refuse_several_data() { # bk_refuse_several_data <service> <names>
  bk_die "there are several $1 containers ($2). Nothing was stopped or recreated. An interrupted \`up\` can leave two: find the one that is in use, remove the other (docker rm <name>, without -v), then run this again."
}
# For the reads before a refusal and for a backup: starts postgres and minio when they are down. A container that exists is started
# as it is; compose (which can restart it for a changed network, also with --no-recreate) is asked only for a missing one.
bk_data_services_up() {
  local kept='Nothing was stopped or recreated.' svc rc state end fix missing='' started=() item
  # Without --force-recreate: these containers are on the right volumes, and compose recreates for a changed image or setting by itself.
  fix="After correcting the cause, run this again. A corrected image or setting reaches an existing container only with the command below; the volume settings (RELEASE_POSTGRES_VOLUME, RELEASE_MINIO_VOLUME, compose files and overrides) must name the volumes these containers use now, also where the command starts with them: $(bk_data_up_cmd)"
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
  bk_volcheck_name menucheck
  COMPOSE_REMOVE_ORPHANS=false bk_dc --progress quiet run --rm --name "$BK_VOLCHECK_CTR" -T --no-deps --entrypoint sh backend -c \
    '[ -n "${MENU_DECLARATIONS_FILE:-}" ] || exit 0; exec node /app/dist/cli/menu-declarations-check.js "$MENU_DECLARATIONS_FILE" "${MENU_DECLARATIONS_SNAPSHOT_FILE:-}"' \
    </dev/null >&2 || rc=$?
  case "$rc" in 0 | 3) BK_VOLCHECK_CTR='' ;; esac # the check itself ended, so --rm has removed its container
  case "$rc" in
    0) return 0 ;;
    3) bk_log "the target backend image refuses this menu bundle and snapshot and would not start with them (its message is above). When it refuses the snapshot, rebuild and stage the snapshot of the target release (MENU_DECLARATIONS_SNAPSHOT_FILE)." ;;
    *) bk_log "$cannot in the target backend image (exit $rc): the bundle and its endpoints were not judged" ;;
  esac
  return 1
}
# Data volume identity (#4787). Before anything is stopped, Compose builds a one-off candidate container per service with
# --entrypoint sh, and its real stat identity and /proc/self/mountinfo are compared with the installed container: an early
# refusal. A later `up` can still attach something else (`volumes_from`), so the same comparison runs again on the real
# containers after each start (bk_verify_data_mounts), against what this check recorded in <private-tmp-dir>.
bk_mount_desc() {
  case "$1" in
    volume) [[ "$3" =~ ^[0-9a-f]{64}$ ]] && printf 'unnamed volume %s (%s)' "$3" "$2" || printf 'volume %s (%s)' "$3" "$2" ;;
    bind) printf 'folder %s (%s)' "$3" "$2" ;;
    *) printf '%s mount at %s' "$1" "$2" ;;
  esac
}
BK_VOLCHECK_CTR='' # the check container running now; TERM leaves a one-off container running even with --rm
BK_VOLCHECK_N=0
bk_volcheck_name() { # bk_volcheck_name [word]: names the check container about to run
  BK_VOLCHECK_N=$((BK_VOLCHECK_N + 1)); BK_VOLCHECK_CTR="$PROJECT-${1:-volcheck}-$$-$RANDOM$RANDOM-$BK_VOLCHECK_N" # random: a process id can come back, and cleanup removes by this name
}
bk_volcheck_cleanup() { # bk_volcheck_cleanup [exit-code]: removes a check container that may still exist; never changes exit code
  local rc="${1:-0}" max=1 try=1 removed=0 out listed
  [ -n "$BK_VOLCHECK_CTR" ] || return 0
  case "$rc" in 129|130|143) max=4 ;; esac
  while [ "$try" -le "$max" ]; do
    if out="$(docker rm -fv "$BK_VOLCHECK_CTR" 2>/dev/null)" && [ -n "$out" ]; then removed=1; break; fi
    [ "$try" -eq "$max" ] || sleep 1
    try=$((try + 1))
  done
  if [ "$removed" -eq 0 ]; then
    # After a signal docker may still finish creating it, so an empty list is no proof then.
    if ! listed="$(docker ps -a -q --filter "name=^/${BK_VOLCHECK_CTR}$" 2>/dev/null)" || [ -n "$listed" ] || [ "$max" -gt 1 ]; then
      bk_log "WARNING: check container $BK_VOLCHECK_CTR may still exist (could not confirm removal); remove it with: docker rm -fv $BK_VOLCHECK_CTR"
    fi
  fi
  return 0
}
BK_VOLCHECK_SCRIPT='M=$1; shift
for d in "$@"; do
  id=$(stat -L -c "%d:%i" "$d" 2>/dev/null) || id=none
  b=$(stat -c "%W" "$d" 2>/dev/null) || b=0
  e=0
  if [ -d "$d" ]; then
    e=1
    ls -A "$d" >/dev/null 2>&1 || e=0
    for x in "$d"/* "$d"/.[!.]* "$d"/..?*; do [ -e "$x" ] || [ -L "$x" ] && { e=0; break; }; done
  fi
  printf "S\t%s\t%s\t%s\t%s\n" "$d" "$id" "$b" "$e"
done
printf "M\n"
cat "$M" || exit 1
printf "END\n"'
bk_path_touches() { # 0 when $1 is at, above or below $2
  [ "$1" = "$2" ] || [ "$1" = / ] || [ "$2" = / ] && return 0
  case "$1" in "$2"/*) return 0 ;; esac
  case "$2" in "$1"/*) return 0 ;; esac
  return 1
}
bk_mount_root() { # bk_mount_root <d> <probe output>: what is mounted at <d>, as its path on the file system it comes from
  BK_D="$1" awk '
    function esc(s) { gsub(/\\/, "\\134", s); gsub(/ /, "\\040", s); gsub(/\t/, "\\011", s); return s }
    $0 == "M" { m = 1; next }
    m && $5 == esc(ENVIRON["BK_D"]) { r = $4 }
    END { print (r == "" ? "nothing" : r) }
  ' "$2"
}
bk_volcheck_report_created() { # <v_before> <v_after> <v_ok> <t0> [<d> <birth> <empty>]; birth 0: no folder that can be new. Names only, never a command that deletes: another process can have made it, or use it by now
  local vb="$1" va="$2" vok="$3" t0="$4" d="${5:-}" birth="${6:-0}" empty="${7:-0}" new_vols='' nv
  if [ "$vok" -eq 0 ]; then
    bk_log '   Could not tell whether this check created a new Docker volume (could not list project volumes).'
    return 0
  fi
  while IFS= read -r nv; do
    [ -n "$nv" ] || continue
    [[ "$nv" =~ ^[0-9a-f]{64}$ ]] && continue
    new_vols=1
    bk_log "   Volume $nv appeared during this check, which may have created it. Look at what it holds and who uses it before you remove it."
  done < <(LC_ALL=C comm -13 "$vb" "$va")
  if [ -z "$new_vols" ] && [ -n "$d" ] && [[ "$birth" =~ ^[1-9][0-9]*$ ]] && [ "$birth" -ge "$t0" ] && [ "$empty" = 1 ]; then
    bk_log "   The folder the settings name for $d is empty and new; this check may have created it. Make sure that nothing else needs it before you remove it."
  fi
}
bk_volcheck_cmp() { # <d> <inst_out> <cand_out>: prints OK, INST_BAD, CAND_BAD, or <KIND>\t<path>\t<birth>\t<empty>
  BK_D="$1" awk '
    function esc(s) { gsub(/\\/, "\\134", s); gsub(/ /, "\\040", s); gsub(/\t/, "\\011", s); return s }
    BEGIN { d = ENVIRON["BK_D"]; ed = esc(d) } # -v would read a backslash in the path as an escape
    FNR == 1 { side = (NR == FNR ? "I" : "C"); mode = "S" }
    $0 == "END" { end[side] = 1; next }
    mode == "S" && $0 == "M" { mode = "M"; next }
    mode == "S" {
      if (split($0, f, "\t") != 5 || f[1] != "S") { bad[side] = 1; next }
      if (f[2] == d) { id[side] = f[3]; birth[side] = f[4]; emp[side] = f[5]; seen_d[side] = 1 }
      next
    }
    {
      if (NF < 6 || $1 !~ /^[0-9]+$/ || $2 !~ /^[0-9]+$/ || $3 !~ /^[0-9]+:[0-9]+$/ || $4 !~ /^\// || $5 !~ /^\//) { bad[side] = 1; next }
      split($6, o, ",")
      if (o[1] != "rw" && o[1] != "ro") { bad[side] = 1; next }
      mc[side]++
      fs = ""; for (i = 7; i < NF; i++) if ($i == "-") { fs = $(i + 1); break }
      if ($5 == ed) { at_seen[side] = 1; at_rw[side] = o[1]; at_all[side] = at_all[side] "\n" $3 " " $4 " " o[1]
        # A tmpfs and an unnamed volume (.../<64 hex>/_data) are new in each container: no folder on the host.
        n = split($4, q, "/"); if (fs == "tmpfs" || (q[n] == "_data" && length(q[n - 1]) == 64 && q[n - 1] !~ /[^0-9a-f]/)) birth[side] = 0
      }
      else if (ed == "/" ? substr($5, 1, 1) == "/" : index($5, ed "/") == 1) {
        sub_pts[$5] = 1; sub_seen[side, $5] = 1; sub_rw[side, $5] = o[1]; sub_all[side, $5] = sub_all[side, $5] "\n" (fs == "tmpfs" && $4 == "/" ? "tmpfs" : $3 " " $4) " " o[1] # a tmpfs has another device in each container
      }
    }
    END {
      if (!end["I"] || bad["I"] || !seen_d["I"] || mc["I"] < 1 || !at_seen["I"] || id["I"] !~ /^[0-9]+:[0-9]+$/) { print "INST_BAD"; exit }
      if (!end["C"] || bad["C"] || !seen_d["C"] || mc["C"] < 1) { print "CAND_BAD"; exit }
      if (!at_seen["C"]) { printf "NOT_MOUNTED\t%s\t%s\t%s\n", d, birth["C"], emp["C"]; exit }
      if (id["C"] !~ /^[0-9]+:[0-9]+$/) { print "CAND_BAD"; exit }
      if (at_rw["C"] != "rw") { printf "READONLY\t%s\t%s\t%s\n", d, birth["C"], emp["C"]; exit }
      if (id["I"] != id["C"] || at_all["I"] != at_all["C"]) { printf "OTHER_DATA\t%s\t%s\t%s\n", d, birth["C"], emp["C"]; exit }
      for (p in sub_pts) {
        if (!sub_seen["I", p]) { printf "EXTRA_MOUNT\t%s\t%s\t%s\n", p, birth["C"], emp["C"]; exit }
        if (!sub_seen["C", p]) { printf "MISSING_MOUNT\t%s\t%s\t%s\n", p, birth["C"], emp["C"]; exit }
        if (sub_all["I", p] != sub_all["C", p]) {
          printf "%s\t%s\t%s\t%s\n", (sub_rw["I", p] == "rw" && sub_rw["C", p] == "ro" ? "SUB_READONLY" : "SUB_OTHER"), p, birth["C"], emp["C"]; exit
        }
      }
      print "OK"
    }
  ' "$2" "$3"
}
bk_volcheck_no_writes() { # <service> <private-tmp-dir> <data mount>...: refuses settings with which Compose itself would write into a data volume while it starts the check container
  local svc="$1" f="$2/volcheck-reset.yml" base none kind target d why='' seen=''
  shift 2
  why="could not check $svc: docker compose could not resolve the configuration. Nothing was stopped or recreated. See why with: $(bk_dc_hint "${BK_COMPOSE_OVERRIDE:-}") config --quiet"
  # Compose's own hash of the service, with and without a setting, says whether the setting is there; no value is read.
  base="$(bk_dc config --hash "$svc" 2>/dev/null)" && [ -n "$base" ] || bk_die "$why"
  printf 'services:\n  %s:\n    post_start: !reset []\n    configs: !reset []\n    secrets: !reset []\n' "$svc" >"$f" || bk_die "could not write $f. Nothing was stopped or recreated."
  none="$(BK_COMPOSE_PINS="$f" bk_dc config --hash "$svc" 2>/dev/null)" && [ -n "$none" ] || bk_die "$why"
  [ "$none" != "$base" ] || return 0
  printf 'services:\n  %s:\n    post_start: !reset []\n' "$svc" >"$f" || bk_die "could not write $f. Nothing was stopped or recreated."
  none="$(BK_COMPOSE_PINS="$f" bk_dc config --hash "$svc" 2>/dev/null)" && [ -n "$none" ] || bk_die "$why"
  [ "$none" = "$base" ] || bk_die "$svc has a post_start hook. The check container would run it on the installed data, so the data volumes cannot be checked. Nothing was stopped or recreated. Take post_start of $svc out of the compose files for the upgrade, then run this again."
  why="$svc has a config or secret inside a data volume, or at a path this check cannot read. Compose would write it into the installed data when the check starts, so the data volumes cannot be checked. Nothing was stopped or recreated. Give the configs and secrets of $svc a plain target path outside its data volumes for the upgrade, then run this again."
  while IFS=$'\t' read -r kind target; do
    [ "$kind" != end ] || break
    seen=1
    case "$target" in /*) ;; *) target="/$target"; [ "$kind" = configs ] || target="/run/secrets$target" ;; esac
    case "$target" in *[\'\"\\]*|*..*|*//*|*/./*) bk_die "$why" ;; esac
    for d in "$@"; do ! bk_path_touches "$target" "$d" || bk_die "$why"; done
  done < <(bk_dc config "$svc" 2>/dev/null | awk -v svc="  $svc:" '
    function out() { if (src != "") print kind "\t" (tgt != "" ? tgt : src); src = tgt = "" }
    /^[^ ]/ { out(); top = $0; on = 0; kind = ""; next }
    top != "services:" { next }
    /^  [^ ]/ { out(); on = ($0 == svc); kind = ""; next }
    !on { next }
    /^    [^ -]/ { out(); kind = ($1 == "configs:" || $1 == "secrets:") ? substr($1, 1, 7) : ""; next }
    kind == "" { next }
    /^      - / { out(); src = "?\\"; sub(/^      - /, "        ") }
    /^        source: / { src = substr($0, 17) }
    /^        target: / { tgt = substr($0, 17) }
    END { out(); print "end" }')
  [ -n "$seen" ] || bk_die "$why"
}
bk_data_start_alone() { # refuses settings with which `up ... postgres minio` starts more than the two and the services whose volumes they use (`volumes_from`): that would run before their data is confirmed
  local more
  # `config <service>...` prints these services and all that Compose starts with them (depends_on, links, network_mode, ...).
  more="$(bk_dc config postgres minio 2>/dev/null | awk '
    function name(s) { gsub(/["\047]/, "", s); sub(/:.*/, "", s); return s }
    /^[^ ]/ { top = $0; from = 0; next }
    top != "services:" { next }
    /^  [^ ]/ { has[name($1)] = 1; from = 0; next }
    /^    [^ -]/ { from = ($1 == "volumes_from:"); next }
    from && $1 == "-" { if ($2 !~ /^["\047]?container:/) ok[name($2)] = 1 } # `container:<name>` is no service of this file
    END {
      if (!has["postgres"] || !has["minio"]) exit 1
      for (s in has) if (s != "postgres" && s != "minio" && !ok[s]) print s
    }' | LC_ALL=C sort)" \
    || bk_die "could not read which services start with postgres and minio. Nothing was stopped or recreated. See why with: $(bk_dc_hint "${BK_COMPOSE_OVERRIDE:-}") config --quiet"
  [ -z "$more" ] || bk_die "a start of postgres and minio would also start ${more//$'\n'/, } (depends_on, links or a shared namespace in a compose file or an override), before this run can confirm the data. Nothing was stopped or recreated. Take that setting out for the upgrade, then run this again. A service whose volumes they use (volumes_from) may stay."
}
bk_check_data_volumes() { # <private-tmp-dir>: refuses before any stop unless every data mount matches the installed one
  local tmp_dir="$1" svc rc no_started='' pg_id='' pg_name='' minio_id='' minio_name='' pg_never='' minio_never=''
  local cid cname def_dir st sa running img kind t src dst in_cv i emp probe_yml t0 vok res r_kind r_path r_birth r_emp why env_var
  local settings="${VOLUME_SETTINGS:-RELEASE_POSTGRES_VOLUME and RELEASE_MINIO_VOLUME, or the volumes of a compose file or an override}"
  local inspect_fmt='{{.State.Status}}{{"\x1f"}}{{.State.StartedAt}}{{"\x1f"}}{{.State.Running}}{{"\x1f"}}{{.Image}}{{"\x1e"}}{{range .Mounts}}{{if and .RW (or (eq .Type "volume") (eq .Type "bind"))}}M{{"\x1f"}}{{.Type}}{{"\x1f"}}{{if eq .Type "volume"}}{{.Name}}{{else}}{{.Source}}{{end}}{{"\x1f"}}{{.Destination}}{{"\x1e"}}{{end}}{{if eq .Type "tmpfs"}}T{{"\x1f"}}{{.Destination}}{{"\x1e"}}{{end}}{{end}}{{range $k, $_ := .HostConfig.Tmpfs}}T{{"\x1f"}}{{$k}}{{"\x1e"}}{{end}}{{if .Config}}{{range $k, $_ := .Config.Volumes}}V{{"\x1f"}}{{$k}}{{"\x1e"}}{{end}}{{end}}'
  local -a all_ds all_types all_srcs all_imgonly cvs ds types srcs tmpfs

  for svc in postgres minio; do
    rc=0; bk_service_container "$svc" 2>/dev/null || rc=$?
    case "$rc" in
      0) docker inspect --format "$inspect_fmt" "$SVC_ID" >"$tmp_dir/inspect-$svc" 2>/dev/null \
           || bk_die "could not check the $svc container $SVC_NAMES. Nothing was stopped or recreated. Check that docker is reachable, then run this again."
         IFS=$'\x1f' read -r -d $'\x1e' st sa running img <"$tmp_dir/inspect-$svc" || st=''
         if [ "$st" = created ] || [ -z "$sa" ] || [ "$sa" = '0001-01-01T00:00:00Z' ]; then
           no_started="${no_started:+$no_started }$svc"
           [ "$svc" = postgres ] && pg_never="$SVC_NAMES" || minio_never="$SVC_NAMES"
         elif [ "$svc" = postgres ]; then pg_id="$SVC_ID"; pg_name="$SVC_NAMES"
         else minio_id="$SVC_ID"; minio_name="$SVC_NAMES"; fi ;;
      1) no_started="${no_started:+$no_started }$svc" ;;
      2) bk_refuse_several_data "$svc" "$SVC_NAMES" ;;
      *) bk_die "could not ask docker for the $svc container. Nothing was stopped or recreated." ;;
    esac
  done
  if [ -n "$no_started" ]; then
    for svc in $no_started; do
      cname="$minio_never"; [ "$svc" = postgres ] && cname="$pg_never"
      if [ -n "$cname" ]; then bk_log "Data volume check for $svc: container $cname was never started; nothing proves which volume holds the data."
      else bk_log "Data volume check for $svc: no installed $svc container; nothing proves which volume holds the data."; fi
    done
    bk_log 'Start it with the volume settings, compose file and override of the installed version, not with changed ones:'
    bk_log "   RELEASE_POSTGRES_VOLUME=<volume used before> RELEASE_MINIO_VOLUME=<volume used before> STORAGE_S3_BUCKET=<bucket used before> docker compose -p $(printf '%q' "$PROJECT") --env-file <env file of the installed version> -f <compose file of the installed version> [-f <its override>] up -d --force-recreate --no-deps --wait $no_started </dev/null"
    bk_log 'The env file, compose file and override of this run may be used only when they are unchanged since the installation.'
    bk_log 'Look at the data before running this again: a start on a wrong volume makes that volume the installed one, and this check cannot tell.'
    bk_log 'After `docker compose down`, an unnamed volume is not found again.'
    bk_die "no started container for ${no_started/ / and }; nothing proves which volume holds the data. Nothing was stopped or recreated."
  fi

  bk_data_start_alone
  for svc in postgres minio; do
    cid="$minio_id"; cname="$minio_name"; def_dir=/data
    [ "$svc" = postgres ] && { cid="$pg_id"; cname="$pg_name"; def_dir=/var/lib/postgresql/data; }
    all_ds=(); all_types=(); all_srcs=(); all_imgonly=(); cvs=(); tmpfs=()
    {
      IFS=$'\x1f' read -r -d $'\x1e' st sa running img || bk_die "could not check $svc: unexpected inspect output. Nothing was stopped or recreated."
      while IFS=$'\x1f' read -r -d $'\x1e' kind t src dst; do
        case "$kind" in
          M) case "$dst" in *$'\n'*|*$'\r'*|*$'\t'*) bk_die "could not check $svc: a data mount destination contains a line break or a tab. Nothing was stopped or recreated. Fix the volume setting and run this again." ;; esac
             [ "$dst" != / ] && dst="${dst%/}"
             all_types+=("$t"); all_srcs+=("$src"); all_ds+=("$dst") ;;
          V) [ "$t" != / ] && t="${t%/}"; cvs+=("$t") ;;
          T) tmpfs+=("$t") ;;
        esac
      done
    } <"$tmp_dir/inspect-$svc"
    [ "${#all_ds[@]}" -gt 0 ] || bk_die "data volume check for $svc: installed container has no data mount (data may be in the container layer or tmpfs). Nothing was stopped or recreated. Move the data to a named volume through backup and restore."
    for i in "${!all_ds[@]}"; do
      in_cv=0
      for t in ${cvs[@]+"${cvs[@]}"}; do [ "$t" = "${all_ds[$i]}" ] && { in_cv=1; break; }; done
      if [ "${all_types[$i]}" = volume ] && [[ "${all_srcs[$i]}" =~ ^[0-9a-f]{64}$ ]] && [ "$in_cv" -eq 1 ] && ! bk_path_touches "${all_ds[$i]}" "$def_dir"; then
        all_imgonly+=(1)
      else all_imgonly+=(0); fi
    done
    local inst_out="$tmp_dir/inst-$svc" cand_out="$tmp_dir/cand-$svc" vb="$tmp_dir/vb-$svc" va="$tmp_dir/va-$svc"
    if [ "$running" = true ]; then
      docker exec -u 0 "$cid" sh -c "$BK_VOLCHECK_SCRIPT" sh /proc/self/mountinfo "${all_ds[@]}" >"$inst_out" 2>/dev/null \
        || bk_die "could not check $svc: could not read the installed container's mounts. Nothing was stopped or recreated. Check that docker is reachable and the container is readable, then run this again."
    else
      [[ "$img" =~ ^sha256:[A-Za-z0-9]+$ ]] || bk_die "could not check $svc: could not read the image of the stopped container $cname. Nothing was stopped or recreated."
      # --volumes-from leaves the tmpfs mounts out: those below a data mount are added, or they would look new (or gone unseen).
      set --
      for t in ${tmpfs[@]+"${tmpfs[@]}"}; do
        for dst in "${all_ds[@]}"; do case "$t" in "$dst"/*) set -- "$@" --tmpfs "$t"; break ;; esac; done
      done
      bk_volcheck_name
      docker run --rm --name "$BK_VOLCHECK_CTR" --pull never --network none --memory 64m --no-healthcheck --user 0:0 --volumes-from "$cid" "$@" --entrypoint sh "$img" -c "$BK_VOLCHECK_SCRIPT" sh /proc/self/mountinfo "${all_ds[@]}" </dev/null >"$inst_out" 2>/dev/null \
        || bk_die "could not check $svc: could not read the installed container's mounts. Nothing was stopped or recreated. Check that docker is reachable and the container is readable, then run this again."
      BK_VOLCHECK_CTR=''
    fi
    ds=(); types=(); srcs=()
    for i in "${!all_ds[@]}"; do
      if [ "${all_imgonly[$i]}" -eq 1 ]; then
        emp="$(BK_D="${all_ds[$i]}" awk -F '\t' '$0=="END"{ok=1} $1=="S"&&$2==ENVIRON["BK_D"]{e=$5} END{if(ok&&e!="")print e}' "$inst_out")"
        [ -n "$emp" ] || bk_die "could not check $svc: unexpected answer from the installed container. Nothing was stopped or recreated."
        [ "$emp" = 1 ] && continue
      fi
      ds+=("${all_ds[$i]}"); types+=("${all_types[$i]}"); srcs+=("${all_srcs[$i]}")
    done
    [ "${#ds[@]}" -gt 0 ] || bk_die "data volume check for $svc: installed container has no data mount (data may be in the container layer or tmpfs). Nothing was stopped or recreated. Move the data to a named volume through backup and restore."
    # What each start of this run is compared with (bk_verify_data_mounts). The last line shows that it is whole.
    { for i in "${!ds[@]}"; do printf '%s\t%s\n' "${ds[$i]}" "$(bk_mount_desc "${types[$i]}" "${ds[$i]}" "${srcs[$i]}")"; done; echo END; } >"$tmp_dir/rec-$svc" \
      || bk_die "could not write $tmp_dir/rec-$svc. Nothing was stopped or recreated."
    bk_volcheck_no_writes "$svc" "$tmp_dir" "${ds[@]}"
    probe_yml="$tmp_dir/volcheck-$svc.yml"
    printf 'services:\n  %s:\n    networks: !reset {}\n    healthcheck: {disable: true}\n' "$svc" >"$probe_yml" \
      || bk_die "could not check $svc: could not write $probe_yml. Nothing was stopped or recreated."
    vok=1
    docker volume ls -q --filter "label=com.docker.compose.project=$PROJECT" 2>/dev/null | LC_ALL=C sort >"$vb" || vok=0
    t0="$(date +%s)"
    bk_volcheck_name
    rc=0
    COMPOSE_REMOVE_ORPHANS=false BK_COMPOSE_PINS="$probe_yml" bk_dc --progress quiet run --rm --name "$BK_VOLCHECK_CTR" -T --no-deps --user 0:0 --entrypoint sh "$svc" -c "$BK_VOLCHECK_SCRIPT" sh /proc/self/mountinfo "${ds[@]}" </dev/null >"$cand_out" 2>/dev/null || rc=$?
    [ "$rc" -ne 0 ] || BK_VOLCHECK_CTR=''
    docker volume ls -q --filter "label=com.docker.compose.project=$PROJECT" 2>/dev/null | LC_ALL=C sort >"$va" || vok=0
    if [ "$rc" -ne 0 ]; then
      bk_log "Data volume check for $svc: could not start the candidate check container."
      bk_log "   Check the compose configuration with: $(bk_dc_hint "${BK_COMPOSE_OVERRIDE:-}") config --quiet"
      bk_log "   If the $svc image is not on this host and cannot be pulled, load it first: docker load or docker pull."
      bk_volcheck_report_created "$vb" "$va" "$vok" "$t0"
      bk_die "could not check $svc: candidate probe failed. Nothing was stopped or recreated."
    fi
    for i in "${!ds[@]}"; do
      res="$(bk_volcheck_cmp "${ds[$i]}" "$inst_out" "$cand_out")"
      [ "$res" = OK ] && continue
      IFS=$'\t' read -r r_kind r_path r_birth r_emp <<<"$res"
      case "$r_kind" in
        INST_BAD) bk_die "could not check $svc (${ds[$i]}): unexpected answer from the installed container. Nothing was stopped or recreated. Check that the container runs normally (docker logs $cname), then run this again." ;;
        CAND_BAD)
          bk_volcheck_report_created "$vb" "$va" "$vok" "$t0"
          bk_die "could not check $svc (${ds[$i]}): unexpected answer from the candidate check container. Nothing was stopped or recreated." ;;
        NOT_MOUNTED) why="not mounted at all at ${ds[$i]}" ;;
        READONLY) why="mounted read-only at ${ds[$i]}" ;;
        OTHER_DATA) why="other data at ${ds[$i]}" ;;
        EXTRA_MOUNT) why="a mount at $r_path that was not there" ;;
        MISSING_MOUNT) why="a mount at $r_path that is gone" ;;
        SUB_READONLY) why="mount at $r_path is read-only" ;;
        *) why="other data at $r_path" ;;
      esac
      bk_log "Data volume check for $svc (${ds[$i]}): $why."
      bk_log "   Installed $svc container currently uses: $(bk_mount_desc "${types[$i]}" "${ds[$i]}" "${srcs[$i]}")."
      if [ "${types[$i]}" = volume ] && [[ "${srcs[$i]}" =~ ^[0-9a-f]{64}$ ]]; then
        if [ "${ds[$i]}" = "$def_dir" ]; then
          env_var=RELEASE_MINIO_VOLUME; [ "$svc" = postgres ] && env_var=RELEASE_POSTGRES_VOLUME
          bk_log "   Name this volume: set $env_var=${srcs[$i]} and remove the unnamed entry from the override, then run this again."
          bk_log "   That needs the volume entry of docker-compose.production.yml. When the override replaces the whole list (volumes: !override) or the compose file is your own, instead mount <key>:${ds[$i]} under $svc.volumes and add top-level volume <key>: with external: true and name: ${srcs[$i]}."
        else
          bk_log "   Name this volume: mount <key>:${ds[$i]} under $svc.volumes and add top-level volume <key>: with external: true and name: ${srcs[$i]}, then run this again."
        fi
      else
        bk_log "   Restore the volume settings ($settings) so $svc mounts the same data at ${ds[$i]}, then run this again."
      fi
      bk_volcheck_report_created "$vb" "$va" "$vok" "$t0" "${ds[$i]}" "$r_birth" "$r_emp"
      bk_die "data mount check failed for $svc (${ds[$i]}): $why. Nothing was stopped or recreated."
    done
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
    BK_LOCK_HELD=1 # before the owner is written: a failure there must give the lock back
    BK_LOCK_OWN_TOKEN="$$.$(date +%s).$RANDOM$RANDOM"
    printf 'pid=%s\ntoken=%s\noperation=%s\nsince=%s\n' "$$" "$BK_LOCK_OWN_TOKEN" "$1" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >"$path/owner" \
      || bk_die "could not write the owner of the maintenance lock $path. Nothing was stopped or started."
    umask "$old_umask"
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
bk_lock_release() { # 1, after a warning, when the lock may be left
  local path
  [ "$BK_LOCK_HELD" -eq 1 ] || return 0
  BK_LOCK_HELD=0
  path="$(bk_lock_path)"
  rm -f -- "$path/owner"
  rmdir -- "$path" 2>/dev/null && return 0 # released: a lock that is there from now on belongs to another run
  # Look at the lock itself; a directory that cannot be searched does not show it is gone.
  if [ -e "$path" ] || [ ! -d "$(dirname "$path")/." ]; then
    bk_log "WARNING: the maintenance lock $path may be left. It blocks the next backup, upgrade or restore of this project: only if you checked that none is running, remove it with: rm -rf $(printf '%q' "$path")"
    return 1
  fi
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
bk_verify_data_mounts() { # <private-tmp-dir>: 0 when the real postgres and minio containers hold every data mount that bk_check_data_volumes recorded; else 1, with recorded and attached on stderr. Without a whole record of both it is 1 too
  local tmp_dir="$1" svc now d desc res kind path whole i bad=0
  local -a ds descs
  for svc in postgres minio; do
    now="$tmp_dir/now-$svc"; ds=(); descs=(); whole=0
    # Read once: what is compared below is what was found whole here. END counts only as the last line.
    [ ! -r "$tmp_dir/rec-$svc" ] || while IFS=$'\t' read -r d desc; do
      if [ "$d" = END ]; then whole=1; else whole=0; ds+=("$d"); descs+=("$desc"); fi
    done <"$tmp_dir/rec-$svc"
    if [ "$whole" -eq 0 ] || [ "${#ds[@]}" -eq 0 ]; then
      bk_log "Data volume check for $svc after its start: the record of what was attached before this run is missing or not whole."
      bad=1; continue
    fi
    if ! bk_service_container "$svc" 2>/dev/null \
      || ! docker exec -u 0 "$SVC_ID" sh -c "$BK_VOLCHECK_SCRIPT" sh /proc/self/mountinfo "${ds[@]}" </dev/null >"$now" 2>/dev/null; then
      bk_log "Data volume check for $svc after its start: could not read the mounts of its container${SVC_NAMES:+ ($SVC_NAMES)}."
      bad=1; continue
    fi
    for i in "${!ds[@]}"; do
      d="${ds[$i]}"; desc="${descs[$i]}"
      res="$(bk_volcheck_cmp "$d" "$tmp_dir/inst-$svc" "$now")"
      [ "$res" != OK ] || continue
      bad=1
      IFS=$'\t' read -r kind path _ <<<"$res"
      case "$path" in "$d"/*) ;; *) path="$d" ;; esac
      bk_log "Data volume check for $svc after its start: $path is not what was attached before this run."
      bk_log "   Recorded before the stop: $desc, mounted from $(bk_mount_root "$path" "$tmp_dir/inst-$svc")"
      bk_log "   Attached now: mounted from $(bk_mount_root "$path" "$now")"
    done
  done
  [ "$bad" -eq 0 ]
}
