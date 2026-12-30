## Review lens: quality

Read touched package guides, [package boundaries](../../../docs/integration/platform-packages.md) and the relevant [contracts](../../../docs/contract/platform-ui-contract.md). Check real architecture risks: dependency direction, wrong commonization, compatibility, dead prototype code and cache inputs that can hide stale results. Assess reachability before treating a finding as release-blocking; use measurements or a focused architecture report when they can resolve a question.

## Advisor

Use one advisor when a blocker from the same cause returns, or for a concrete disagreement or proposed `REBUILD`/`REFACTOR` that needs independent judgment. For a returning blocker, ask for the simplest general design under which that cause can no longer occur, not for the next patch. Give the advisor the cause, affected invariants and competing options. When two causes or designs stay plausible, name one observation or bounded check that would tell them apart, and record the observation with the decision it changes. When that evidence is not available, name the unresolved fact and where to get it. Record the resulting design decision in **Decisions**, not a round-number receipt. A targeted reviewer still closes the defect against the fix.

## Pre-go-live

- **PR:** lint, typecheck, changed-package tests and selected E2E. CI adds the specs that `WATCHED` in `.github/scripts/select-e2e.mjs` ties to a changed source and uses full mock E2E if selection fails. SDK bundle changes run tarball and kit checks, the runtime import-cycle check and the SDK upgrade gate. A change to the app bundle builds the real bundle, checks its start-up size and scans it for source maps and external origins. Server or contract changes run DB-backed integration and real-server conformance. Server inputs include declaration snapshot producers, endpoint and manifest sources, and their transitive relative static value imports.
- **Main push and manual runs:** full E2E, backend integration (a push skips it when nothing it reads changed since the last green main), SDK upgrade with its self-test, backend images and production assembly checks. Introduce new CI gates here or at release before making them PR requirements.
- **Slice and tag:** use extra UX, architecture or [doc review](doc-audit.md) only for residual cross-PR or release risk. Before go-live use full cold CI, seeded real-server E2E and focused proof for remaining permission, data or screen risk. Check deferred items against reopen conditions. Tag only under the [release authority rule](../lead.md#slice-close).
