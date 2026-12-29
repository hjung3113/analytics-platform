# menus/ — menu Consumer packages

Holds only business-system menu Consumer packages: `menus/<system>/<group>/` (two levels), one package per Registry group (`@ap/menu-<group>`). Platform features (home, my activity, notices, operations console, feature screens) live one level down in `platform/<feature>/` ([`platform/AGENTS.md`](../platform/AGENTS.md)). The rules below apply to `@ap/menu-*` packages under both roots.

## Invariants

- **CPMENU-10** · `menus` · Changing a server action also affects the menu mock — compare null array positions, UUIDs and validation order · check: `git diff origin/main -- apps/platform-api/src/modules menus`
- **CPMENU-11** · `menus` · Changing a copied or new-tab link also affects sub-path deployments — use Kernel `absoluteUrl` · check: `apps/platform-e2e/tests/base-path.spec.ts`
- **CPMENU-12** · `menus/log-dev` · Late writes after item switches affect the open list. Follow [KRN-13](../packages/sdk/kernel/AGENTS.md#invariants) for Provider write records. · check: `packages/sdk/kernel/src/query/__tests__/query-engine.test.tsx`
- **CPMENU-20** · `menus` · Changing an endpoint declaration also affects `endpoints.json` — regenerate and commit it · check: `pnpm --filter @ap/contract-schemas gen:endpoints`
- **CPMENU-22** · `menus` · Changing a label also affects tests, E2E and menu description/label translations — search the old text · check: `git grep -n <old-word> -- platform packages/feature/screens/src apps/platform-e2e menus`

- **MNU-01** · `menus/log-dev/log-knowledge/src/mock/itemActivity.ts` · Item comment mocks and server actions return the same normalized document, plain text and field errors for the same document input; the server's secret rule (`secret_detected`) is server-only and tested there · check: `pnpm --filter @ap/menu-log-knowledge exec vitest run src/mock/itemActions.test.ts && PLATFORM_API_ENV_FILE="${ISSUE_DB_ENV:?}" pnpm --filter @ap/platform-api test:integration src/modules/log-knowledge/__tests__/item-comment-activity.integration.test.ts`
  - The Item attach mock (`itemAttachFilesMock`, #3808 f) answers the server's codes for the same input: `id` `not_found`/`archived`, `attachmentIds` `required`/`too_many`/`duplicate`, and `attachmentIds.<i>: invalid` for a file the link refuses (not the caller's data-file upload, already linked, unknown); the upload ids are opaque, so the mock does not ask for a uuid · check: `pnpm --filter @ap/menu-log-knowledge exec vitest run src/mock/__tests__/item-attach-files.test.ts && PLATFORM_API_ENV_FILE="${ISSUE_DB_ENV:?}" pnpm --filter @ap/platform-api test:integration src/modules/log-knowledge/__tests__/item-attachments.integration.test.ts`

## Rules

Set `ISSUE_DB_ENV` per [API verification](../apps/platform-api/AGENTS.md#verification).

- A behaviour or screen change adds `changes/<issue>.md` in that package (a second PR of the same issue adds its own `changes/<issue>-<name>.md`, because two PRs that edit one file conflict; first line `bump: patch` or `bump: minor`, then `- ` bullets in the CHANGELOG voice without `(#n)`) and leaves `version` and `CHANGELOG.md` alone. Reason: two open PRs would pick the same next version; the release-docs PR folds the fragments once.
- `src/index.ts` exports only `manifests: MenuEntry[]`. Do not re-export pages or aggregates (`METRICS`, `resolveMetric`, …): the app must be able to import `manifests` alone without breaking route lazy-loading.
  - Config the app must inject into a menu goes through a separate subpath, not the index (for example `@ap/menu-<g>/mock`).
- Cross-menu navigation goes through the Kernel link API only (06 §22): `linkTo(menuId)` for a destination the package owns or declares in `linkTargets.required`.
- A link to another menu branches on `resolveLink(...).kind` (`none` = this assembly lacks it: draw no entry); never search `registry.menus` for it. The manifest may declare the target in `linkTargets` (06 §22, ADR-0158).
- When a pressed control can leave the screen, as a pager or filter does while its list reads again, spread `useFocusHome()` (`@ap/ui`) last on the area that stays; the innermost home holds lost focus until a person acts, so a later named hand-over still takes it. The next Tab goes to the first control of that area, or past it when it has none: in a long list, name the place yourself, as the next row. A workspace panel, a drawer and a dialog already do this for their content.
- Take period math `periodHours` and `bucketStart` from `@ap/contracts` (`period.ts`); take display constants from the menu's own `src/endpoints.ts`.
- Pure contracts shared by screen and server (codecs, metric-version resolution) live in `src/endpoints.ts`.
- Reject malformed page keys (`sort`, `trend`, `row`, table `filter`, …) with SDK `usePageKeyRules` / `PageKeyWarning` (tables: `TableUrlWarning`). Do not silently repair them.
- `@ap/menu-analytics` is the reference implementation of the query pattern (`productivity-overview` = apply path, `execution-detail` = every Context `reference`).
- `PlatformDataTable` owns table export and copy ([components/AGENTS.md](../packages/sdk/components/AGENTS.md), 06 §15). Menus supply the `export` bundle (`rows` is required) and declare the export endpoint in `src/endpoints.ts` as a row array with `limits.maxRows`. Never read the full list through a render gate.
- Do not hang a screen on a `component`-less entry: adding a screen needs a separate request and verification (06 §5, §29).
- For Analysis manifest defaults and opt-outs, see [query declaration, Kernel §5](../docs/contract/kernel/05-00-menu-extension-contract.md#5-menu-extension-contract) and [saved views, §21](../docs/contract/kernel/21-00-saved-view-contract.md#21-saved-view-contract).
- Before adding or changing a screen, read and follow the [`ap-sdk-consumer`](../.agents/skills/ap-sdk-consumer/SKILL.md) skill. It has the steps and the intent table for finding SDK pieces that already exist.

## New group package

1. A human first adds the `GROUPS` row (`apps/platform-web/src/menus.ts`, id via `groupId('…')`). Do not edit the contracts package (ADR-0072).
   - The package writes its group and permissions in one place: `const GROUP = groupId('…')` and `menuPermission('…')`. Declare a new permission in the app's `PERMISSIONS` too.
2. Run `pnpm gen:menu <group> --label-ko … --label-en …`, then `pnpm install` (outputs and wiring: [tooling/gen-menu/AGENTS.md](../tooling/gen-menu/AGENTS.md)).
   - The generator writes the package's `.github/CODEOWNERS` and `tooling/architecture/owners.json` rows and `--remove` deletes them; no hand edit is needed.
   - `platform/` does not set a space by folder name. The `SPACES` list is managed at the app assembly point; a new space follows the app checklist [«Adding a space»](../apps/platform-web/AGENTS.md#adding-a-space).
3. The result is a skeleton, not Domain Done. Do not generate several menus at once. `overview` is owned by `platform/home`.

## Next

Screen authoring is [apps/platform-web README "페이지 작성 가이드"](../apps/platform-web/README.md#페이지-작성-가이드-consumer-규칙); the menu declaration contract is 06 §5.
