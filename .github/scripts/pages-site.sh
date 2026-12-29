#!/usr/bin/env bash
# Checks the archive of the intro site and unpacks it into <out>, then puts the Storybook beside it (#4473).
# `pages.yml` runs it before the deploy; `intro-archive.yml` runs it without a Storybook before it attaches a new archive.
# Any failure exits 1 before a deploy, so the public site stays as it is.
#
#   .github/scripts/pages-site.sh <archive> <sha256> <out> [<storybook>]
set -euo pipefail

archive=$1 sha256=$2 out=$3 storybook=${4:-}
stop() { echo "::error::$1 Nothing was published. What to do: site/AGENTS.md, Publishing."; exit 1; }
filled() { [ -f "$1" ] && [ -s "$1" ]; }

filled "$archive" || stop "The intro archive is missing or empty."
# macOS `sha256sum -c` accepts a malformed line, so the shape is checked first.
[[ $sha256 =~ ^[0-9a-f]{64}$ ]] || stop "The sha256 of the intro archive is not 64 hex digits."
printf '%s  %s\n' "$sha256" "$archive" | sha256sum -c - || stop "The intro archive does not match its sha256."

# Only files and folders that stay inside <out>; tar prints one line per entry, with the type first.
entries=$(tar -tvzf "$archive") && names=$(tar -tzf "$archive") || stop "The intro archive cannot be read to its end."
if grep -v '^[-d]' <<<"$entries"; then stop "The intro archive holds a link or a special file."; fi
if grep -E '^/|(^|/)\.\.(/|$)' <<<"$names"; then stop "The intro archive holds an entry that leaves its folder."; fi

mkdir -p "$out"
[ -z "$(ls -A "$out")" ] || stop "The output folder is not empty."
tar -xzf "$archive" -C "$out" || stop "The intro archive cannot be unpacked."
for page in index.html glossary.html presentation/intro.html demo/index.html site-config.js; do
  filled "$out/$page" || stop "The intro archive has no $page, or it is empty."
done
[ ! -e "$out/storybook" ] || stop "The intro archive brought a storybook/ of its own."

[ -n "$storybook" ] || exit 0
for page in index.html iframe.html; do
  filled "$storybook/$page" || stop "The Storybook has no $page, or it is empty."
done
cp -R "$storybook" "$out/storybook"
