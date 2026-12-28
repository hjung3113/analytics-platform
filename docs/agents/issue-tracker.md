# Issue Tracker: GitHub

Issues, decisions and PRDs live in GitHub issues at `hjung3113/analytics-platform`; use `gh`. Issues and milestones are the source of truth, and [`.planning/README.md`](../../.planning/README.md) is the at-a-glance view. "Publish to the issue tracker" in a skill means create a GitHub issue.

- **Create** with `--body-file`, one triage label, at least one `area:*` label, one `lane:*` label, and a milestone when one applies. `gh label list` shows what each label covers; [PROFILE §Lanes](../../.agents/conductor/PROFILE.md#lanes) and [lead.md](../../.agents/conductor/lead.md) say how to classify a request.
- **Triage labels** use their canonical names: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`.
- **`on-hold`** marks an issue waiting on an external condition; remove it when the condition clears.
- **Close** through `Closes #n` in the PR body. Close a decision that has no PR with `gh issue close <n> --comment "<decision and rationale>"`.
- **PR labels** `owner-ok:size` and release-milestone scope approval follow [PROFILE §Size and path](../../.agents/conductor/PROFILE.md#size-and-path).
- Pull requests are not a request surface. Issues and PRs share numbers: resolve an ambiguous one with `gh pr view`, then `gh issue view`.
