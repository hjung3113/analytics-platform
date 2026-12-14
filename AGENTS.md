# AGENTS.md — analytics-platform

Read `~/AGENTS.md` and applicable folder guides. This guide wins on conflicts.

## Purpose of this repository

This repo builds the **platform**. Sample Consumers verify its contracts. In-house teams build real menus. Product menus such as [log-dev](menus/log-dev/AGENTS.md) follow their folder guide’s product scope.

| Area | Content | Source |
| --- | --- | --- |
| Kernel functions | Menu Registry, global Context, deep link/URL contract, permissions and Scope, Audit | `docs/contract/kernel.md` §4–6 |
| Common components | PlatformDataTable, DetailDrawer, AuditTimeline, DataTrustIndicator and others | `docs/contract/components.md` §13 |
| Chart contract | Chart Frame + common Zoom/Brush/Compare/Annotate interaction | `docs/contract/chart.md` §16 |
| Layout | Five Page Archetypes: Overview/Analysis Workspace/Management/Catalog/Workflow | `docs/contract/layout.md` §12 |
| Cross-menu links | Cross-menu Context Link, destination ID kept separate from analysis Context | `docs/contract/cross-menu-links.md` §22 |

[Platform UI contract index](docs/contract/platform-ui-contract.md) links each owning section (§24 commonization, §29 Platform Done).

- **SDK promotion:** a domain-free piece another menu can use as is goes in the SDK, regardless of consumer count ([ADR-0052](docs/adr/0052-rich-content-stays-in-the-sdk.md)). Add a compatible option. Promote a menu-specific pattern only after 2–3 real consumers confirm it (§24). Kernel duties (§4) have their own contract.
- Menus declare their own hierarchy, step count, names and gestures. The SDK composes them. Its contract gives the security, integrity or accessibility reason for each constraint ([ADR-0063](docs/adr/0063-consumer-owned-chart-pieces-and-unbounded-drill.md)).
- Touch sample menus only to verify the platform contract. Fit menu requests to common contracts and raise any needed contract change with the owner. Confirm scope before building three or more new menu screens in a row.

## Where to start

| Task | Read |
| --- | --- |
| Find work and pending decisions | [Planning](.planning/README.md) |
| Find a contract or design decision | [Docs index](docs/INDEX.md), [ADRs](docs/adr/README.md) |
| Check terminology | `rg -n -i '<term>' GLOSSARY.md` |
| Change visuals | [Shared visual rules and owning guides](DESIGN.md) |
| Work on feature domains | [Feature implementation](docs/agents/feature-implementation.md) and its contracts |
| Worktree, sandbox or capture operations | [Operations](docs/agents/operations.md) |
| Lane workflow, owner gates, verification | [PROFILE.md](.agents/conductor/PROFILE.md) |

Leads read [lead.md](.agents/conductor/lead.md) and PROFILE §§Flow, Size and path, Owner gates and questions before any HANDOFF checklist.

## Code

- Run commands from the workspace root. Feature packages use primitives through `@ap/ui`. Kernel, components and shell stay independent of menus and mocks. [Package boundaries](docs/integration/platform-packages.md)

## Verification

- PR CI runs lint, typecheck, changed-package tests, selected E2E, and—when the PR touches the server or a contract—backend integration (including real-server conformance). [CI schedule](.agents/conductor/PROFILE.md#pre-go-live)
- Menu declaration snapshot producers, menu and platform endpoint and manifest sources, and their transitive relative static value imports count as server changes for PR CI.
- Full E2E and release-only gates run on main push and manual runs (which also always run backend integration). [CI schedule](.agents/conductor/PROFILE.md#pre-go-live)
- During work use shared-cache package checks and before push run `pnpm pr:check`. For local gates, fix rounds and rebases see PROFILE §Verify. For docs-only changes run `pnpm docs:links`.
- **Desktop capture scope.** Captures and visual QA cover desktop only. Check changed screens at 1440×900. Run targeted E2E in `apps/platform-e2e`. Full local E2E reproduces CI failures.
- GitHub protects `main` with the Platform workspace and E2E checks, and blocks force pushes and deletions.
- `pnpm lint` includes design-system rules. A suppression needs an inline reason.

## Workflow

- Feature and bug work starts from GitHub issues. Small fixes and doc cleanup can go directly. See PROFILE §§Size and path, Fold scope and Deferrals for bundles and found work.
- Merges and red main follow the engine's `references/lane-merge.md`. Bug fixes start with a failing regression test.
- Update changed contracts in their [owning documents](docs/AGENTS.md).
- Bring space and menu decisions to the owner with a recommendation and real-app prototype, even when domain agreement is pending. See PROFILE §Owner gates and questions.

## UI

A or B requires a `?variant=` prototype and owner confirmation by Artifact. Otherwise attach one before/after capture, record the call under **Decisions** and have the lead verify before merge and send the capture to the owner after merge. Menu presentation changes always need 2–3 variants and the owner’s pick. Bug fixes and confirmed looks are exempt. A departure from the confirmed spec needs the owner's OK in the PR body. Keep the decision in the issue or ADR and discard prototype code.

**A. New:** adds a screen or route, a Page Archetype, a shell region, a new visual component exported from `@ap/ui` or `@ap/components`, a new token family, or a new `DESIGN.md` direction.

**B. Critical or hard to undo:** changes every screen at once, judged by path: a token value in `packages/sdk/ui/src/styles/*.css` or `packages/sdk/ui/src/theme/theme-tokens.json`, the shell frame in `packages/sdk/shell/src/frame/`, or a Page Archetype default in `packages/sdk/components/src/archetypes/` (tests excluded); changes a public SDK prop or default that menus must adapt to; changes stored or linkable state (URL keys, persisted layout, saved views); moves or renames spaces or menus; or removes a user-visible function.

**In doubt:** if reverting this one PR restores the previous behaviour for users and for menus, it is not B.

Use [menu-dev](.agents/skills/menu-dev/SKILL.md) for new analysis menus and record decisions in the spec.

## Agent assets

- Folder guides pair `AGENTS.md` with a `CLAUDE.md` symlink.
- See [agent assets](.agents/README.md).
