#!/usr/bin/env bash
# Lead-only release preparation. Run from the checkout being verified.
set -euo pipefail

usage() {
  cat <<'HELP'
Usage: bash tooling/scripts/release-close.sh <command>

Run from the slice head or release-docs checkout as appropriate.
  hotspots <main-review-dir> [other-review-dir ...]
    Regenerate hotspots.json, then report missing and unused rules. Preserve
    report mtimes when copying another host's reports (rsync -t or scp -p).
    Include hotspots.json in the release-docs PR. Apply the guide keep-test
    to proposed rules and review unused rules before pruning.
  quality <output-file>
    Run on the slice head and attach the complete report to the quality review brief.
  records <release-day>
    Fold menu change records for YYYY-MM-DD.
  sdk-records <version> <out-dir>
    Build tarballs and schemas, check the consumer, update the public API
    snapshot, then fold SDK change records. Both <out-dir> and its sibling
    <out-dir>-schemas must be absent or empty and outside the checkout.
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

preflight_output() {
  node --input-type=module - "$@" <<'JS'
import { accessSync, constants, lstatSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';

function onDisk(target) {
  try {
    lstatSync(target);
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
  return true;
}

function canonical(target) {
  if (onDisk(target)) return realpathSync(target);
  return join(canonical(dirname(target)), basename(target));
}

function contains(parent, child) {
  const part = relative(parent, child);
  return part !== '..' && !part.startsWith(`..${sep}`);
}

function validate(target, kind) {
  if (onDisk(target)) {
    const stat = statSync(target);
    if (kind === 'dir' && (!stat.isDirectory() || readdirSync(target).length)) {
      throw new Error(`output directory must be absent or empty: ${target}`);
    }
    if (kind === 'file' && !stat.isFile()) throw new Error(`expected an output file: ${target}`);
    accessSync(target, kind === 'dir' ? constants.W_OK | constants.X_OK : constants.W_OK);
    return;
  }
  let parent = dirname(target);
  while (!onDisk(parent) && kind === 'dir') parent = dirname(parent);
  if (!statSync(parent).isDirectory()) throw new Error(`output parent is not a directory: ${parent}`);
  accessSync(parent, constants.W_OK | constants.X_OK);
}

try {
  const [kind, input] = process.argv.slice(2);
  if (!input || /[\r\n]/.test(input)) throw new Error('expected a nonempty output path on one line');
  const target = canonical(resolve(input));
  if (kind === 'file') {
    validate(target, kind);
    if (/[\r\n]/.test(target)) throw new Error('output file must be on one line');
    console.log(target);
  } else {
    const schemas = canonical(`${target}-schemas`);
    const checkout = realpathSync('.');
    if (contains(checkout, target) || contains(checkout, schemas) || contains(target, schemas) || contains(schemas, target)) {
      throw new Error('SDK output directories must be distinct and outside the checkout');
    }
    validate(target, kind);
    validate(schemas, kind);
    if (/[\r\n]/.test(target + schemas)) throw new Error('output directories must be on one line');
    console.log(target);
    console.log(schemas);
  }
} catch (error) {
  console.error(`release-close: ${error.message}`);
  process.exitCode = 2;
}
JS
}

case "${1:-}" in
  --help|-h) usage; exit 0 ;;
  '') usage >&2; exit 2 ;;
esac

command=$1
shift
case "$command" in
  hotspots)
    (( $# >= 1 )) || fail 'hotspots needs at least one review directory'
    report_args=()
    for directory in "$@"; do
      [[ -d "$directory" && -r "$directory" && -x "$directory" ]] || fail "unreadable review directory: $directory"
      report_args+=(--reports "$directory")
    done
    preflight_output file .agents/conductor/hotspots.json >/dev/null
    node --input-type=module - "$@" <<'JS'
import { accessSync, constants } from 'node:fs';
import { reportFiles } from './tooling/scripts/hotspots.mjs';

for (const directory of process.argv.slice(2)) {
  for (const file of reportFiles(directory)) accessSync(file, constants.R_OK);
}
JS
    node tooling/scripts/hotspots.mjs
    node tooling/scripts/hotspots.mjs --report "${report_args[@]}"
    ;;
  quality)
    (( $# == 1 )) || fail 'quality needs an output file'
    out=$(preflight_output file "$1")
    pnpm quality:report --out "$out"
    ;;
  records)
    (( $# == 1 )) || fail 'records needs a release day'
    pnpm menu:changelog --release --date "$1"
    ;;
  sdk-records)
    (( $# == 2 )) || fail 'sdk-records needs a version and output directory'
    version=$1
    outputs=$(preflight_output dir "$2")
    out=${outputs%$'\n'*}
    schemas=${outputs#*$'\n'}
    preflight_output file packages/sdk/CHANGELOG.md >/dev/null
    [[ -r packages/sdk/CHANGELOG.md && -d packages/sdk/changes && -w packages/sdk/changes && -x packages/sdk/changes ]] ||
      fail 'SDK changelog and fragment directory must be accessible'
    [[ -d tooling/sdk/api && -w tooling/sdk/api && -x tooling/sdk/api ]] ||
      fail 'SDK API snapshot directory must be writable'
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
