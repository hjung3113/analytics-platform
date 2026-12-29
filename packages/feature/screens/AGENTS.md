# Frontend Agent Guide

Feature-folder guides under `src/features/` describe semantic screen intents. Runtime registration belongs to platform menus and `@ap/feature-bridge`; standalone routes and `*Route` compositions are retired (#597). Adapters under `src/test` are test-only.

**Frozen ([ADR-0133](../../../docs/adr/0133-feature-screens-frozen-new-screens-on-sdk.md)):** do not add new feature folders or screens here; new platform features go in `platform/<feature>/` as SDK consumers. Bug fixes and behaviour changes to existing screens stay here.

## Required docs

- `docs/design/features/README.md` — read before frontend changes.
- `packages/feature/screens/docs/ui-design-system.md` — component behavior and layout contracts.
- `packages/feature/screens/docs/component-inventory.md` — check before a new shared component.
- `packages/feature/screens/docs/routes-and-layout.md` — URL state, list/detail behavior, responsive navigation.
- `packages/feature/screens/docs/tokens.md` — raw token seed only.
- `packages/feature/screens/docs/traps.md` — before writing a test, or when one cannot find an element, passes without its fix, or never settles; also dialog, chip and button traps.
- `packages/feature/screens/src/features/*/AGENTS.md` — route ownership before adding screens.

## Entry and host rules

- Public screen/core entries are libraries mounted by the platform bridge (#597, ADR-0097); there is no standalone runtime, generated route tree, login or app layout.
- `package.json` `exports` is the one list of bridge entries (exact keys, no wildcard: a new folder must not become public by existing). The boundary lint (`featureBridgeMenuPreset`), its fixtures and `feature-entry-graph.node.test.ts` read it, so adding an entry means adding one `exports` key; an entry that departs from the default graph assertions is listed in that test's `ENTRY_ALLOWANCES`.
- Test-local memory-router hosts live under `src/test`; private legacy feature components still using TanStack keep that dependency.
- Build every API path that carries a value with `apiPath` from `src/lib/api/path.ts`. Ids from the URL and from responses alike. A detail read checks the response `id` against the requested one (`withRequestedId`). A success response with `Content-Disposition: attachment` is refused by the client (#2049).
- Route ownership per feature: `docs/agents/feature-implementation.md` → Implementation Boundaries (canonical list, includes `voc-cluster`); Finding and Integration details in `features/findings/AGENTS.md` and `features/integration/AGENTS.md`.

## Lint

- When the same override or hard-coded value repeats, add a shared token, variant or component instead of repeating it.
- The root Radix rule (`@radix-ui/*` only in `@ap/ui`) is enforced here by `pnpm --filter @ap/platform-api-ops check:boundaries`.
- The `createFeatureQueryClient` cache listener owns read retention. Each refusal withdraws its answer. A role change ages all fetched answers: an older answer stays only while watched and awaiting a full re-read. A successful full read started after the change renews it. Current answers and the session identity survive passing failures. Directional reads never renew an older list.
- `apiRequest` checks the ID of parsed GET answers for UUID paths. Readers with opaque IDs check them in their parser.
- Draw `shown` and group retry in `ReadContentRegion`. Keep links from shown records, independent reads, selection, address, focus and drafts. Keep hooks outside drawing callbacks.
- Pass an armed action to both the control and its handler. It requires `confirmed` inputs and successful applicable permission checks. Undo uses the person's own write snapshot. Test write availability during failed re-reads.

## Design rules

- Light, compact, list-first visual model: no decorative cards, broad gradients, oversized hero sections, empty whitespace.
- One primary action per toolbar or panel; secondary actions in subtle buttons, menus or contextual rows.
- Keep reporter-facing status separate from internal workflow status, visually and structurally.
- Keep row click, inline controls, keyboard focus, hover, selected, active, disabled, loading, error and permission-limited states distinct.
- Right detail panels preserve list context on desktop.
- Permission-limited content shows an approved summary or a request path, never a blank failure.
- Role Level labels: Admin, Developer, User; backend capability checks remain authoritative.
- Keep Public Update, Reporter Reply and Internal Comment as separate communication surfaces.
- `WorkbenchShell.toolbar` is optional: high-density screens (e.g. VOC Triage) may omit it and express route identity via an inline kicker as the first child of the route-owned toolbar; the inner toolbar must stay 50px (FO ADR-0020 §2; toolbar-kicker rule in FO ADR-0020 §Amendment).

## Component intake

- Build repeated UI patterns as feature-local components and compose them in screens, never directly in screens; before a new component check `packages/feature/screens/src/ui`, the feature's existing components and `packages/feature/screens/docs/component-inventory.md`.
- Add new tokens or variants to docs before using them broadly.

## Verification

- When touched: test route restore, selected detail panels, blocked permission states, cross-system pending/error flows, status badge separation.

## New surfaces and gaps

- The shipped UI is the reference for existing screens (`docs/agents/feature-implementation.md` → UI Authority, FO ADR-0060). New surfaces follow current platform contracts and the owner-confirmed prototype per the root `AGENTS.md`; historical standalone captures are reference only.
- Undecided behavior or visual questions: check `packages/feature/screens/docs/specs/`, `docs/product/features/` and the ADRs; if all are silent, ask — never fill the gap with framework defaults or personal taste. Record the resolution in the PR body.

## Invariants

- Browser/E2E and platform captures belong to the conductor when the worker brief prohibits them.
- **FSC-02** · `packages/feature/screens/src/lib/cross-system/useListDenial.ts` · Classify a scoped 200-empty list from the server role decision. Keep decision shape and scope aligned with the API. A role-required denial offers neither request nor point check. · check: `packages/feature/screens/src/lib/cross-system/__tests__/useListDenial.test.tsx`
- **FSC-03** · `packages/feature/screens/src/components/request-access-button.tsx` · Route permission-card links and the pending action through host `follow`. FeatureBridge handles registered in-app destinations via Kernel navigation. If the host is absent or declines, keep native link navigation and use `location.assign` for the pending action. · check: `packages/feature/screens/src/features/admin/permissions/__tests__/request-access-button.isolated.test.tsx`
- **FSC-06** · `packages/feature/screens/src/features/home/permission-requests/PermissionRequestsScreen.tsx` · Announce each rejected write once via the actionable inline alert or host toast. Check the bridge `notifyError` wiring in `packages/feature/bridge/src/feature/FeatureBridge.tsx`. · check: `packages/feature/screens/src/features/home/permission-requests/__tests__/PermissionRequestsScreen.test.tsx`
- **FSC-07** · `packages/feature/screens/src/features/voc/hooks/useTriageCommand.ts` · Snapshot the row before optimistic mutation or write. Roll back, undo or compensate against the mutation’s own VOC ID after the screen advances. · check: `pnpm --filter @ap/feature-screens run test VocTriageScreen.errorRollback.test.tsx TriagePanel.compensateSnapshot.test.tsx`
- **FSC-08** · `packages/feature/screens/src/lib/query/refused-read.ts` · Cancelling a TanStack Query read can put back the state from before that read. `cancelQueries` does so by default, and so does the last observer leaving a read that uses its abort `signal`. So setting `data` to `undefined` while a read runs can be undone. When the running read must end too, use `settleRefused` (records the refusal) or `clearAnswer` (starts over; a watched query gets its `initialData` back). When a valid re-read must go on, keep it and clear again if it is cancelled, as `withdrawVocRecord.ts` does. · check: `packages/feature/screens/src/features/voc/hooks/__tests__/vocListRefusal.test.tsx`
