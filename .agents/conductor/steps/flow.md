# Flow and PR size

Part of the [conductor profile](../PROFILE.md).

## Flow

- A lane brief contains the goal and done condition: issue or outcome, acceptance, and only the fixed scope, owner decisions or risky invariants that change acceptance. Merge grant, host and Run settings are reusable lane metadata. The lane chooses order, verification, worker/model and work split. Note affected consumers or regressions when shared behavior is at risk.
- Use the engine's lane references and `references/lane-merge.md` for authorized squash merges to `main`. Lanes own their PRs, with independent review and exact-head CI as applicable. Report confirmed merges and actionable blockers by `lane-send.sh`; routine progress stays in `board.py`. The lead owns bot and release-docs merges and coordinates red main. Stop merges on red main so a bad base cannot invalidate later results.

## Size and path

Use tiers where they change review, verification or locking. Same-area issues can bundle, one commit per issue. Main fixes, configured shared paths and issues waiting for owner prototype decisions ship separately to keep merge and approval boundaries clear.

**Mechanical caps.** The [PR guard](../../../.github/scripts/pr-guard.mjs) checks size (400 changed lines or 40 files, with exclusions), release scope and the [PR template](../../../.github/pull_request_template.md) gates for intent, docs, tests, review and release notes. Use `Size:` to explain a larger diff. Run counts are telemetry, not reasons to block a merge.

**Owner labels and scope.** Apply `owner-ok:*` (such as `owner-ok:size`) only after the owner's yes to that PR's `질문 #n`; the owner or lead applies it and the lead quotes the yes in **Decisions**. Standing delegation allows the lead to apply `owner-ok:size` for fixes, finishing work or prerequisites of capabilities already in use; record `lead — 위임: <reason>` in **Decisions**. For scope, the release milestone on an issue (`v<major>.<minor>.<patch>`, open and untagged) is the approval. Only the lead sets or changes it, before or after the PR is opened. A new function needs the owner's word first, quoted in **Decisions**; standing delegation covers fixes, finishing work and prerequisites. After a milestone is set, `gh run rerun --job <guard job id>` reruns the guard and the job that collects it; `gh run rerun <run> --failed` also reruns every other failed job.
