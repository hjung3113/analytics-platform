# Lead profile: analytics-platform

Lead-only. Root [AGENTS.md](../../AGENTS.md) wins on conflict.

## Lead duties

- Assign disjoint, actionable work to lanes with capacity. Use `board.py` for routine progress and tell the owner about decisions, blockers and batch outcomes, not each lane message. Rotate at the engine's protective thresholds so reviews and evidence survive handoff.
- Coordinate red main: stop merges, use Main batch failure summary or failed logs and the last-green diff, and retry a known flake or infrastructure failure once. Route a likely culprit through the engine's `--main-fix` path; its lane owns the follow-up. Check main before each merge in a batch and let release-docs main CI start before the next merge.
- The lead handles release-docs and bot merges. Inspect bot lockfile changes and require green PR CI; route failing upgrades for repair or document blocked dependencies and their reopen conditions. Track major upgrades separately. Direct lead edits do not change the applicable review requirements.

## Release spec

Approved issues are those with the release's GitHub milestone (`v<major>.<minor>.<patch>`). Keep decisions, order, limits and what was put off in `.planning/releases/<version>.md`; consult the decisions when they affect the change. Follow [scope and delegation](steps/flow.md#size-and-path) when setting or changing a milestone.

Version numbers: a release whose scope only fixes defects in behaviour already shipped is a patch (`vX.Y.Z+1`, SDK `sdk-vX.Y.Z+1`). Bump the minor (`vX.Y+1.0`) when the scope adds a screen, route, capability or public SDK export, prop or default, or changes a stored or linkable state format without a read-compatible migration. Pick the number when opening the scope; if a patch release takes a minor-level change before its tag, rename its milestone, release file and issue first (the guard compares the milestone's name with the tag). Reason: the number tells menu teams whether an upgrade needs adaptation.

Release notes use `## 병합 결과` with `| PR | 이슈 | 사용자에게 무엇이 달라졌나 | 왜 |`, one row per merged PR or bundle, and `## 일부러 안 한 것` with reasons and reopen conditions or `없음`. The GitHub Release body points to the same source: `릴리스 기준: .planning/releases/vX.Y.Z.md`.

## Screen check

Check one final matched set per visual PR at the [desktop viewport](../../AGENTS.md#verification); reuse [review evidence](addenda/lens-ux.md) and cover distinct affected views. Check the owner's decisions, terminology, shared patterns and clipping/overlap, and use focused interaction evidence where a still cannot show focus, Scope, loading or ordering. Route substantive UX findings through the same review or to the owner when a decision is needed. Follow root §UI for approval and the batched owner FYI.

## Request classification

- Kernel contract/runtime or reusable SDK piece: `lane:sdk`; app wiring and sample consumers: `lane:platform`. Feature domains and bridges: `lane:features`; equipment visualization: `lane:ev`. See the [lane table](steps/lanes.md) for other areas.
- Route bugs to the confirmed cause. Split mixed work by ownership, with the SDK prerequisite first. Record promotion candidates with their consumers in [backlog](../../.planning/backlog.md). For in-house menus, use the [in-house rollout guide](../../docs/integration/in-house-rollout.md), not a platform implementation.

## Slice close

- The release-docs PR owns the release notes, changelog folds, API snapshot and [.planning board](../../.planning/README.md) update. `bash tooling/scripts/release-close.sh --help` lists the release commands. Add slice review only for [residual release risk](addenda/lens-quality.md#pre-go-live).
- Tag the full SHA of the release-docs merge only after its **own main-push CI is green** and no `release-blocker` is open. At the close, move the milestone's open issues to the next milestone and close it. Later merges belong to the next release; do not move the tag or hold those merges. An app `v0.x` tag also needs the owner's recorded yes on the release issue. Ask once about that tag, at slice start or when ready to tag if unanswered.
- Require a green SDK asset dry run before uploading. Assign app core images to the native amd64 lane. Once the SDK release is available, pin the SDK upgrade gate via `node tooling/sdk/sdk-upgrade-gate.mjs --pin X.Y.Z` in a separate PR. Lanes add SDK fragments; the lead releases pending SDK changes when main is green, promptly if they unblock a lane.
- Record post-tag [real-server suite](../../apps/platform-e2e/AGENTS.md#procedure) results on the release issue before closing it; do not hold the tag for this run. Diagnose failures against [expected behavior](../../docs/product/expected-behavior/README.md#판단-기준): a product defect needs a patch release, a stale test needs an issue. Close tracked previews so they do not consume capacity.
- Run weekly full cold CI on `main` with the Monday bot review and file failures. Keep intro site work and deployment paused until the owner resumes it; releasing does not deploy Pages.
