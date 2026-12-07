#!/bin/sh
# Root `prepare` (pnpm install) points git at .githooks (#3746), only when core.hooksPath is unset: a developer's own hooks path
# stays, with a note. Never fails the install (no git, a CI runner, or an export without .git).
[ -n "${CI:-}" ] && exit 0
git rev-parse --git-dir >/dev/null 2>&1 || exit 0
current=$(git config core.hooksPath)
if [ -z "$current" ]; then
  git config core.hooksPath .githooks && echo "prepare: core.hooksPath set to .githooks (pre-push runs the PR guard's diff rows; skip once with git push --no-verify)"
elif [ "$current" != .githooks ]; then
  echo "prepare: core.hooksPath is already $current, left as is; the repo's pre-push check (.githooks/pre-push) is not installed" >&2
fi
exit 0
