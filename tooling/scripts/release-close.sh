#!/usr/bin/env bash
# Lead-only release preparation. Run from the checkout being verified.
set -euo pipefail

usage() {
  cat <<'HELP'
Usage: bash tooling/scripts/release-close.sh <command>

Run from the slice head or release-docs checkout as appropriate.
  hotspots [review-dir ...]
    Regenerate hotspots.json, then report missing, unused and wrong rules. Without a
    directory it reads .review of the main checkout. Name that one too when you
    add another host's reports, copied with their mtimes (rsync -t or scp -p).
    Include hotspots.json in the release-docs PR: PR guard fails without it.
    Apply the guide keep-test to proposed rules and review unused rules before
    pruning. Before the tag, correct each rule a review called wrong
    (reports of the last two minor releases), or write in
    the release notes (`## 일부러 안 한 것`) why it is right.
  quality <output-file>
    Run on the slice head and attach the complete report to the quality review brief.
  records <release-day> [review-dir ...]
    Do what hotspots does, then fold menu change records for YYYY-MM-DD.
    A release without menu records runs hotspots instead.
  sdk-records <version> <out-dir>
    Build tarballs and schemas, check the consumer, update the public API
    snapshot, then fold SDK change records. <out-dir> is resolved like the SDK
    tools resolve it; it and its sibling <out-dir>-schemas must be absent or empty.
    After a failed build or check, outputs are retained. Retry with a fresh
    output pair. Update ap.sdk in menus/ and platform/ and the gen-menu
    SDK_RANGE in the release-docs PR.

Tagging and upload are lead gates. Run these after the tag SHA's green CI:
  gh release create sdk-vX.Y.Z --target <full tag SHA>
  gh workflow run release-assets.yml -f tag_sha=<sha> -f version=X.Y.Z
  After the dry run passes, rerun with -f upload=true. The upload job reuses
  that dispatch's checked bytes. Enable it once with:
    gh variable set RELEASE_ASSET_UPLOAD --body enabled
  Manual fallback from a clean detached checkout of the tag SHA:
    node tooling/sdk/release-assets.mjs --version X.Y.Z --sha <sha> --out <external-dir> --upload
  The fallback checks the asset set and refuses to overwrite release assets.
  Core images for an app release are built on the native amd64 desktop host
  (Docker 28+) from the same detached SHA:
    bash ops/platform-api/scripts/release/pack-images.sh --tag vX.Y.Z --out <image-dir>
    gh release upload vX.Y.Z <image-dir>/*
HELP
}

fail() {
  printf 'release-close: %s\n' "$1" >&2
  exit 2
}

case "${1:-}" in
  --help|-h) usage; exit 0 ;;
  '') usage >&2; exit 2 ;;
esac

refresh_lists() {
  local directory main report_args=()
  if (( $# == 0 )); then
    main=$(git rev-parse --path-format=absolute --git-common-dir)
    set -- "$(dirname "$main")/.review"
  fi
  for directory in "$@"; do
    [[ -d "$directory" ]] || fail "expected a review directory: $directory"
    report_args+=(--reports "$directory")
  done
  node tooling/scripts/hotspots.mjs
  node tooling/scripts/hotspots.mjs --report "${report_args[@]}"
}

command=$1
shift
case "$command" in
  hotspots)
    refresh_lists "$@"
    ;;
  quality)
    (( $# == 1 )) || fail 'quality needs an output file'
    pnpm quality:report --out "$1"
    ;;
  records)
    (( $# >= 1 )) || fail 'records needs a release day'
    refresh_lists "${@:2}"
    pnpm menu:changelog --release --date "$1"
    ;;
  sdk-records)
    (( $# == 2 )) || fail 'sdk-records needs a version and output directory'
    version=$1
    [[ -n "$2" ]] || fail 'sdk-records needs a nonempty output path'
    # The SDK tools path.resolve() each --out, which folds `..` before links and drops trailing slashes;
    # check and pass exactly the two paths they will write.
    # `--` keeps a path that starts with `-` an argument; the `/` marker keeps trailing newlines through $(...).
    out=$(node -e 'process.stdout.write(require("node:path").resolve(process.argv[1]) + "/")' -- "$2")
    out=${out%/}
    schemas=$out-schemas
    shopt -s nullglob dotglob
    for directory in "$out" "$schemas"; do
      [[ ! -e "$directory" && ! -L "$directory" ]] && continue
      entries=("$directory"/*)
      [[ -d "$directory" && -r "$directory" && -x "$directory" && ${#entries[@]} -eq 0 ]] || fail "output directory must be absent or empty: $directory"
    done
    pnpm sdk:changelog --release "$version" --dry-run >/dev/null
    trap 'printf "release-close: outputs may remain in %s and %s; retry with a fresh output pair.\n" "$out" "$schemas" >&2' ERR
    pnpm sdk:pack --version "$version" --out "$out"
    pnpm sdk:schemas --version "$version" --out "$schemas"
    pnpm sdk:consumer-check "$out"
    pnpm sdk:api --update
    pnpm sdk:changelog --release "$version"
    ;;
  *) fail "unknown command: $command (see --help)" ;;
esac
