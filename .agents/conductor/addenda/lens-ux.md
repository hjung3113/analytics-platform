## Review lens: UX

- **Preview:** use mock for ordinary checks and the isolated real server for feature or permission work (see Browser evidence). Set the role in localStorage `platform:role` as a JSON string (`"admin"`). Pick loading, empty and error states in mock DevTools each time a page opens.
- **Viewport:** the [desktop capture scope](../../../AGENTS.md#verification) and a 1280px check with the detail slot open.
- **References:** root `AGENTS.md`, [shared visual rules and owning guides](../../../DESIGN.md); `GLOSSARY.md` only to look up a term; `docs/contract/platform-ui-contract.md` (shell §7, detail slot §13, charts §16, status §19, cross-menu links §22, plus the issue's sections and ADRs); the owner-confirmed `?variant=` prototype — if the implementation differs, raise `owner-question`.
- **Checks:**
  - URL: refresh, back/forward and copied links give the same screen. Context bar changes keep or clear page values per 06 §6.4.
  - Keyboard: 06 §26.
  - Copy: Korean, existing i18n wording, `GLOSSARY.md` terms.
  - Visuals: 50px page header, tokens, `@ap/ui`/`@ap/components`.
- **Severity:** blocker = data from another Scope is visible. major = 06 violation.

## Browser evidence

- For ordinary prototypes, use 2–3 variants when there are real layout alternatives. Otherwise compare one variant with the current screen. The [menu look gate](../PROFILE.md#owner-gates-and-questions) governs menu presentation changes. Apply [prototype consistency](prototype-consistency.md). Implementers take their own before/after, prototype and real-server captures.

- UX reviewers drive the previews themselves: `$ENGINE/app-preview.py start <checkout> --name <n>-branch` (baseline `<n>-main`). Stop the preview in the same turn and close the ego tabs (`references/lanes.md` §Machine resources).
- For feature and permission previews, including slice and go-live checks, use `ops/platform-api/conductor/scripts/app-preview.py start <checkout> --backend --env "${ISSUE_DB_ENV:?}" --seed`. Set `ISSUE_DB_ENV` to the isolated verification env’s absolute path per [PROFILE §Verify](../PROFILE.md#verify). Use a dedicated verification DB per run.
- Browser control is `ego-browser`; if it is blocked, use a one-off Playwright capture from `apps/platform-e2e` and record the substitution in VERIFY.
