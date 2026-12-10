# docs/ — platform design documents

The source of product and platform contracts. Check here what is decided before touching code. Entry point: [INDEX.md](INDEX.md) (reading paths per task). Remaining work and plans live in [`.planning/`](../.planning/README.md), not here.

## Ownership

- `contract/platform-ui-contract.md` (status, ownership, governance, definition of done, and the «절 → 문서» table) and the per-area indexes `contract/{kernel,components,chart,layout,cross-menu-links}.md`: global contracts and navigation IA. § numbers form one numbering system across the split documents; other documents consume them. kernel, components, chart, layout and the numbered § of platform-ui-contract are split one file per § under `contract/<name>/NN-<slug>.md` (a § over 20 KB splits at its next heading level); the index lists § → file, and a link names the file that holds the § (`pnpm docs:links` fails a contract file over 20 KB, a physical line over 1000 characters, or a calendar date that stands alone as a word; a date passes only as part of a name, such as an anchor slug or a file name, or on a line inside a fenced block whose fence starts within three spaces of the line start (so a fence inside a blockquote does not count; put a dated example in a top-level fence); a decision date belongs in an ADR). Rule text lives only in the § files.
- `adr/`: decisions chosen among real alternatives, with reasons. Index: [adr/by-topic.md](adr/by-topic.md) (the one list, by topic, with status); format rules: [adr/README.md](adr/README.md). Detailed rules live in the owning document; the ADR links to it.
- `guides/`: reader-specific step-by-step guides (usage and commands only; rules stay in the owning document, which the guide links to) — `first-menu-screen.md` (first menu screen), `standalone-start-kit.md` (start kit outside the repository), `sdk-public-api-change.md` (one public SDK export).
- `adr/history/feedbackops/`, `design/history/feedbackops-prototype/`, `user-guide/history/feedbackops/` and the former local-development README are frozen references, not live design sources. Navigation and superseding decisions are indexed in `integration/feature-history.md`.
- `research/` and `reviews/`: dated investigation and review records, not design sources. Opened only from a link in the document that relies on them; list for both: [research/README.md](research/README.md).

## ADR numbering

- Platform ADRs are `ADR-NNNN`; historical feature ADRs (`docs/adr/history/feedbackops/`) are `FO ADR-NNNN`. The two number spaces overlap, so never cite a historical feature ADR without the prefix in platform documents or code comments (`pnpm docs:adr-citations` fails a bare `ADR-00NN` ≤ 0072 under the feature paths).
- Choose the next ADR number by this one procedure (other documents link to this line): `bash tooling/scripts/next-adr.sh` reads only the local tree, so fetch and compare `origin/main`, check open branches and worktrees, then reserve the chosen number by writing it in #598.

## Rules

- Keep the status words Decided / Candidate / Open / Deferred / Superseded / 부분 대체. Superseded and 부분 대체 must name the replacing ADR number. Do not decide an Open item on your own. When it is decided, fix the source document and add one line to `adr/by-topic.md` (ADR; `pnpm docs:links` fails when a platform ADR is missing from it) or the `05` table (non-ADR). Questions that need an answer go to `.planning/`.
- Change a contract in its owning document only; other documents link to it. Never copy the same rule into several documents.
- Put a document in the folder of the scope it covers. One package/app/menu: that folder's `docs/` (outside `src/`, because Tailwind reads strings in `src/` as classes). A folder `AGENTS.md` inside Tailwind-scanned `src/` is allowed, but must not spell class names as examples. Design or contract several packages follow: root `docs/`. Reason: whoever edits the code finds it beside the code. Move records of finished work to the same area's `history/` and state at the top that it is a past record.
- When a document and code disagree, find out which is right, then fix it. Do not report a document comparison as runtime verification.
- Keep no process records in documents (worker reports, review rounds, handoff history, "previously …" narration). Git history, issues and PRs carry them.

## Invariants

- Changing the written status of a decided rule also affects how readers interpret the current product — keep one implementation-status sentence in the owning document and remove it when the code ships.
