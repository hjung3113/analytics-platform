## analytics-platform addendum (AP addendum)

- Base ref: `origin/main` (`git diff origin/main...HEAD`).
- **Inputs:** a permission or feature PR's task names a real-server capture path. If it is missing, the verdict is `CHANGES`.
- **Siblings (required report section):** for each blocker or major finding, the `rg` pattern you ran and every sibling site it found, each marked fixed in this diff or not. Unfixed sites go into one follow-up issue, not into this PR.
- **Guides:** read every folder `AGENTS.md` the task lists under `Read first` (the plan's `guides`). For each `## Invariants` rule (a bullet starting `- **<ID>**`) whose path the diff touches, check its `check:` target still guards it; cite the rule ID on a finding and fill the report's `Guides read:` / `Rules applied:` / `Rules checked, no finding:` / `Rule proposal:` lines.
- **Contract and test:** follow the touched 06 contracts (URL, Context, permissions, Scope, query lifecycle, cross-menu links) and related ADRs.
- **Quality** (the classes per-PR review used to miss):
  - State: for each value the diff stores or caches, name its key and when it clears (session, Scope, generation); a missing clear is major.
  - Silence: for each new cap, default, empty `catch` or `?? fallback`, is the user told? If not, major.
  - Duplication: `rg` the member set, regex or list the diff adds; a second copy elsewhere is a finding that names the one home.
  - Permission: every read path the change opens (list, detail, replay, export), including ones outside the diff.
  - SDK: a hand-built table, picker, formatter or gate that `@ap/*` already provides is major, not a nit.
  - Readability: a line you had to read twice (nested ternary, 3+ positional literals, a null/undefined sentinel with meaning, a second spelling of an existing union or predicate) is a minor finding with the named fix; two in one file is major.
- **Perf** (only when the task names it): query counts, refetches, rerenders, bundle size.
- **Measurement code:** DOM reads stay outside `setState` updaters; `MutationObserver`/`ResizeObserver` cover only the needed area and exclude their own row, so virtual-row scrolling does not retrigger them.
