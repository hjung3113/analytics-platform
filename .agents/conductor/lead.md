# Lead profile — analytics-platform

Lead-only sections of the conductor profile; workers and reviewers do not read it. Root `AGENTS.md` wins on conflict.

## Lead duties

- **Bot PRs** (Dependabot, `.github/dependabot.yml`): the lead reads the lockfile diff and the PR CI, then merges a green one like any PR. If CI is red, the lead closes it or hands the fix to a worker on the bot branch; a dependency that cannot move gets an `ignore` entry with its reason and a backlog row per the global deferral rule. Each major upgrade is its own issue.
- App `v0.x` tags: at slice start ask once: 'tag when the tag SHA's main-push CI is green?'. If not chosen, ask once, alone, just before the tag. Record the answer on the release issue.
- **Direct edits:** the lead edits light-tier diffs and small-tier diffs of at most 100 changed lines in one package itself; the review the tier requires is unchanged. Larger work, or work after the lead's context has been compacted, goes to a worker.
- **Lead turns:** the lead does not reply to a status-only lane message. Lanes merge their own PRs ([`PROFILE.md`](PROFILE.md) §Flow); a `병합` message needs no reply. The owner gets a report only at a stage change (a batch merged, a lane went idle, a question, main red), not per lane message. The lead rotates when `lane-rotate.sh` prints `rotate=after-issue` or `now` (§Lead rotation in the engine's `references/lanes-multisession.md`).
- **Periodic check:** what the lead reports to the owner is, per open PR, the three `PR guard` numbers (changed lines and files, pushes, scope verdict) and whether the capture link is in the PR body. Board drift and terminal hygiene stay in the tool output.
- **Idle lanes:** on every lane message and every periodic check, the lead runs `hosts-capacity.sh` and names each lane with no running work. An idle lane on a `start=yes` host gets work that can start now: the next release-scope issue, or the parts of a waiting issue that do not depend on the running one (a security or design review, a regression check, a spec). A dependency between issues sequences their merges, not their starts.

## Release spec

The lead keeps one file per release, `.planning/releases/<version>.md`: the owner's decisions quoted with dates, the scope issues, an «결정 안 됨» list, and the screen checklist below. The lead re-reads it before every merge.

The scope section is `## 범위`: the issue numbers the owner picked at release start, as `#n`, plus the release issue. CI reads this section from `main` ([`PROFILE.md`](PROFILE.md) §Size and path, Mechanical caps), so a PR that closes an unlisted issue is red until it carries `owner-ok:scope` ([approval and lead delegation](PROFILE.md#size-and-path)) or the number is added here in its own labelled PR. Use the same approval and delegation guidance for scope additions. A defect already on `main` gets its own issue under [Flow](PROFILE.md#flow).

The release notes are this file's `## 병합 결과` and `## 일부러 안 한 것`, written in the release-docs PR (§Slice close step 1). `## 병합 결과` is a table `| PR | 이슈 | 사용자에게 무엇이 달라졌나 | 왜 |`, one row per merged PR or bundle, both last cells filled; `## 일부러 안 한 것` lists what the release left out with its reason and reopen condition, or `없음`. The GitHub Release body stays the one line `릴리스 기준: .planning/releases/vX.Y.Z.md`, so it shows the same parts. The PR guard's `release notes` row fails a release-docs PR whose file gains `## 병합 결과` without them (#3745); the Release body is written by hand at the tag and no check reads it.

## Screen check

Before merging a screen PR under [PROFILE §Review](PROFILE.md#review), check its before/after captures at the [desktop viewport](../../AGENTS.md#verification) and follow the [consistency rules](addenda/prototype-consistency.md). Check that terms and hierarchy match `GLOSSARY.md`; Panel and card frames do not mix on one screen; nothing is cut off, overlapping, or left as empty space after a collapse; nothing changed beyond the owner's decisions in the release spec; every action is a real one-line button labelled for what it does, never bare text or an indented link. Any miss is fixed before merge or becomes an owner question.

## Request classification

Classification picks the area (PROFILE §Lanes table, for paths and E2E port); the lead assigns the issue to that area's lane.


Take the first match:

1. **Kernel duty** (06 §4 list, `packages/sdk/kernel/AGENTS.md`): contracts/runtime → `lane:sdk`; wiring into the app → `lane:platform`. Changing an 06 contract is an owner decision.
2. **SDK piece:** if the rest is a domain-free part another menu could use once menu-specific parts become menu declarations → `lane:sdk` ([ADR-0052](../../docs/adr/0052-rich-content-stays-in-the-sdk.md)).
3. **Menu share:** sample menu → `lane:platform` (touch only what the platform contract needs). Feature consumer/bridge → `lane:features`. EV module → `lane:ev`. In-house menus are not built here: point to `docs/integration/in-house-rollout.md` §5 and close the issue.

- **Mixed request:** split it by class. The SDK issue goes first.
- **Bugs:** go to the lane that owns the confirmed cause, not the symptom.
- **Promotion candidates:** go in `.planning/backlog.md` with their current consumers.

## Slice close

Release order.

  1. Regenerate hotspots and prepare the release-docs PR. Update [.planning/README.md](../../.planning/README.md) once in that PR. Use `board.py` for mid-slice progress. Use `bash tooling/scripts/release-close.sh --help` for hotspots, changelog folds, SDK checks and the API snapshot. Apply the [keep-test](PROFILE.md#review) to hotspot proposals and review uncited rules before pruning. Include the guide edits in release-docs or record them in one issue for the current release. Run slice quality review, the [doc audit](addenda/doc-audit.md) and any [slice screen walk-through](PROFILE.md#pre-go-live) during preparation. Generate `pnpm quality:report --out <file>` on the slice head and attach it to the quality reviewer brief. Fold review fixes before opening and pushing release-docs once.
  2. The tag SHA is the release-docs PR's merge commit. A PR merged after it goes to the next release; never hold the tag for it, and never hold other merges for the tag.
  3. Require green main-push CI on the tag SHA. An unrelated infrastructure failure or known flake gets one retry.
  4. When CI is green and no `release-blocker` is open, tag the SDK and the app if the owner approved it under §Lead duties. Run the SDK asset workflow dry run, require green, then dispatch upload; use the manual fallback when needed. Assign the app's core images to the native amd64 desktop lane while CI runs. The release-close script's help carries the commands.
  5. Right after the `sdk-v*` Release is up, pin the SDK upgrade gate to it in a `main` fix PR (`node tooling/sdk/sdk-upgrade-gate.mjs --pin X.Y.Z`, commit `tooling/sdk/previous-bundle.json`).
  6. After the tag, without holding it: run the real-server suite (`pnpm --filter @ap/platform-e2e run e2e:real`) on a throwaway database, by the procedure in [`apps/platform-e2e/AGENTS.md`](../../apps/platform-e2e/AGENTS.md#procedure), and post the pass/fail counts and the gate table on the release issue. A failing spec is diagnosed (product defect or stale test, [expected-behavior](../../docs/product/expected-behavior/README.md#판단-기준) «판단 기준»); a product defect gets a patch release, a stale test an issue for the next release.
  7. After the tag and the step 6 record (real-server counts and gate table) are on the release-scope issue, the lead closes that issue.

- **Weekly cold run:** dispatch `ci.yml` with `full=true` on main with Monday's Dependabot review. File failures as bugs. See [check schedule](PROFILE.md#pre-go-live).
- **Gate table:** after tagging (step 6), the lead posts the table of the global `references/lanes.md` §Gate measurement on the release issue, with one row: bundles (PRs, issues per PR, median changed source lines, PR CI runs per PR). A `tier=small` row returns only when PRs record their `tier.sh` result. Include median issue-to-merge time, median and max review rounds, minutes main was red, and share of `start=no` checks. Use the bundle row to tune [bundle limits](PROFILE.md#size-and-path).
- **SDK release timing:** a lane adds only its `packages/sdk/changes/<issue>.md` fragment. The lead releases the SDK when a fragment (or a leftover `다음 릴리스` row) exists and main CI is green, and at once if a lane is waiting for it.
- **Intro site (paused):** do not update, test, capture or deploy `site/`, and leave it out of release reports and questions; a release does not deploy Pages (manual `workflow_dispatch` only). Resume when the owner says to.

Tag with the full SHA (`git rev-parse origin/main`, `gh release create --target "$SHA"`). `app-preview.py status` must show no tracked previews at the end.
