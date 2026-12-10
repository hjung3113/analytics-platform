## analytics-platform addendum (AP addendum)

- Base ref: `origin/main` (`git diff origin/main...HEAD`).
- **Inputs:** a permission or feature task names a capture from the [isolated real server](lens-ux.md#browser-evidence). A missing capture gets `CHANGES`. Follow [PROFILE §Review](../PROFILE.md#review) for merge review gates and [§Owner gates](../PROFILE.md#owner-gates-and-questions) for decisions.
- **Intent (#3745):** before the diff, read the PR body's `## 왜`, `## 먼저 볼 곳 · 위험한 곳` and `## 일부러 안 한 것` (`gh pr view <n> --json body`, or the PR body file your task names when the PR does not exist yet). Name at least one risk the author did not name. Add two report lines: `Intent: <matches | differs> — <one-line reason>` (the diff does what `왜` says and nothing `일부러 안 한 것` excludes) and `Tests: <adequate | missing> — <one-line reason>` (each changed behaviour has a test that fails without it). Reason: a reviewer who reads only the diff cannot tell an intended gap from a forgotten one.
- **Siblings (required report section):** for each blocker or major finding, the `rg` pattern you ran and every sibling site it found, each marked fixed in this diff or not. Apply PROFILE §Deferrals to remaining sites.
- **Guides:** read every folder `AGENTS.md` the task lists under `Read first` (the plan's `guides`). For each `## Invariants` rule (a bullet starting `- **<ID>**`) whose path the diff touches, check its `check:` target still guards it; cite the rule ID on a finding and fill the report's `Guides read:` / `Rules applied:` / `Rules checked, no finding:` / `Rule proposal:` lines.
- **Contract and test:** follow the touched 06 contracts (URL, Context, permissions, Scope, query lifecycle, cross-menu links) and related ADRs.
- **Quality** (the classes per-PR review used to miss):
  - State: for each value the diff stores or caches, name its key and when it clears (session, Scope, generation); a missing clear is major.
  - Silence: for each new cap, default, empty `catch` or `?? fallback`, is the user told? If not, major.
  - Duplication: `rg` the member set, regex or list the diff adds; a second copy elsewhere is a finding that names the one home.
  - Permission: every read path the change opens (list, detail, replay, export), including ones outside the diff.
  - SDK: a hand-built table, picker, formatter or gate that `@ap/*` already provides is major, not a nit.
  - Readability: a line you had to read twice (nested ternary, 3+ positional literals, a null/undefined sentinel with meaning, a second spelling of an existing union or predicate) is a minor finding with the named fix; two in one file is major.
- **Severity:** state whether a user can reach the finding in the product. For cost claims, give a measured time. Unreachable paths or hand-made inputs are notes.
- **Perf** (only when the task names it): query counts, refetches, rerenders, bundle size.
- **Measurement code:** DOM reads stay outside `setState` updaters; `MutationObserver`/`ResizeObserver` cover only the needed area and exclude their own row, so virtual-row scrolling does not retrigger them.
