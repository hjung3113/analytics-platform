# tooling/ — shared development tool configuration

Configuration packages shared by workspace packages. Hold no runtime code.

## Invariants

- **MSP-03** · `tooling/eslint/src/index.js` · A rule that guards a kind of code is declared once as a named block (`IME_ENTER_GUARD`, `BUILD_OUTPUT`) and listed in every preset that covers that code, SDK and consumer presets alike · a rule enabled preset by preset leaves one surface unguarded · check: `tooling/eslint/src/boundaries.test.ts`

## Rules

- A config change spreads to every package: run the root checks after it.
- Write the package prefix (`@ap/`, provisional) in config in one constant only (package boundary §8).
- Change root workspace files (`package.json`, `pnpm-workspace.yaml`, `turbo.json`) and CI (`.github/workflows/ci.yml` job `platform-workspace`) together with the rules here. The CI step order is owned by the CI row of [package boundary §6](../docs/integration/platform-packages.md#6-경계-강제와-도구).
- When the SDK tag is raised, update every menu's `ap.sdk` and `SDK_RANGE` in `gen-menu/src/templates.ts` together.

## eslint/ (`@ap/eslint-config`)

Package-boundary and contract lint (ESLint flat config). Boundary rule source: [package boundary §3](../docs/integration/platform-packages.md#3-패키지-구성).

- `hostModule` is for modules of other repositories and allows only `@ap/contracts` and `@ap/ui`. Never apply it to this repo's packages; use `hostModuleDir(dir)` only on the shell's fixed module fixture directory (ADR-0053).
- Do not mix feature source presets with other presets. Mapping from the old Biome rules: [package boundary §6](../docs/integration/platform-packages.md#6-경계-강제와-도구).
  - The theme is read from the root `components.json` `tailwind.css` (the app `style.css`; packages have no Tailwind entry CSS, so without it platform utilities such as `t-mono` are unknown). Components are recognised by `@ap/ui` / `@ap/components` imports.
  - The platform contracts that features lack are the four accessibility floors (ADR-0023 amendment).

## gen-menu/ (`@ap/gen-menu`, `pnpm gen:menu`)

Rules live in the folder guide [gen-menu/AGENTS.md](gen-menu/AGENTS.md).

## sdk/ tools

- Use HTTP for the SDK consumer check: a `file:` install hides #806.
- See the [CI workflow](../.github/workflows/ci.yml) for the `SDK release tarballs and outside consumer` and `Start kit browser check` conditions.
- Change the start-kit README «둘째 메뉴» steps and `addSecondMenu` together.
- The five SDK tarballs and the schemas bundle carry a README (`package/README.md`) that must read without the repository: no relative link and no `docs/`·`AGENTS.md` (`assertReadme` in `sdk/sdk-pack.mjs`, shared with the consumer check and `sdk/sdk-schemas.mjs`). Rules stay in the contract documents; repository-side links go in the package `AGENTS.md` (#1603).
- `sdk/release-assets.mjs` builds (`--out <dir>`), checks (`sdk:pack` → `sdk:schemas` → `sdk-kit` → `sdk-kit-check` → asset/checksum set), or verifies pre-built artifacts without rebuilding (`--from <dir>`, #3726), and optionally (`--upload`, refusing existing names) uploads `sdk-vX.Y.Z` Release assets; driven by `.github/workflows/release-assets.yml` (#2964, ADR-0143).

## scripts/quality-report.mjs (`pnpm quality:report`)

- Lists every site of nine patterns as `path:line` rows (jscpd clones, string-literal unions declared more than once, catches that return a default or swallow, Web Storage keys, `toLocale*` calls, files over 500 lines, ternaries nested three levels or deeper with a per-package count, functions with more than four parameters, functions over 300 lines) for the slice-close `review-quality` to cite (#2181). `--only <ids>`, `--json`, `--out <file>`.
- The report runs by hand only, never in PR CI (#2181). Its unit test (`node --test tooling/scripts/quality-report.test.mjs`, no jscpd run, under a second) runs in the `ci.yml` static step, because every tracked node test must run in CI (`check-ci-lists.test.mjs`). A new pattern is one finder plus one `SECTIONS` row and its test.

## scripts/test-proof.mjs (`pnpm --config.verify-deps-before-run=false test:proof <spec.json>`)

Copy `변이 증명:` into the PR. Use ` > ` in names. Options: `--json`, `--keep`. Requires installed deps, same lockfile and DB-free tests.

The oracle overlays `before` and is hashed: tests, default config, literal setup, and helpers, data and snapshots in test directories unless the package's product code imports them. Faults exclude oracle, tests and manifests.

Scripts: `&&` chains ending in `[prefix] vitest run [supported flags]`. The loaded config must match the scanned default. Pre-step failures stop green and annotate red/faults. Clean pre-steps reset build output between faults. Cwd and TMPDIR are the snapshot's, Git env is stripped. Absolute and parent writes can escape.

```json
{
  "before": "HEAD",
  "tests": [{"file":"limit.test.ts","name":"accepts equality","expect":"expected false"}],
  "faults": [{"file":"limit.ts","find":"n <= max","replace":"n < max","breaks":"rejects equality"}]
}
```

## menu-spec/ (`@ap/menu-spec`, `pnpm menu:status <spec.md>`)

- Checks menu specs against the format in [menu dev flow §4](../docs/design/menu-dev-flow.md#4-메뉴-명세-형식) and prints the next stage in one line per spec (exit 0 = well-formed, 1 = format error, 2 = usage, unreadable file or no spec found). `--all` checks every `menus/*/*/docs/*.md` with a «메뉴:» line (any value, so a broken value is reported, not skipped). A format rule changes in that section and here together, with one `--self-test` case per rule (the self-test also spawns the CLI for its exit statuses).
- Discovery and validation share a Markdown token reader. Test that literal HTML comment delimiters inside code preserve visible headers and sections.
- `platform-static` installs `@ap/menu-spec` before running `--self-test` and `--all` on every PR. Docs-only PRs skip the full workspace install.

## scripts/hotspots.mjs (fix hotspots, #3747)

- Writes `.agents/conductor/hotspots.json`: source files (the quality report's `isSourceFile`, plus CSS) that at least `MIN_FIXES` fix or revert commits touched in the 90 days before the ref's commit date, with their recent fix titles; renames carry a file's fixes to its new path. The engine's `review-plan.py` reads it for the tier floor and the reviewer's `Fix history` (`.agents/conductor/PROFILE.md` §Review). Only the lead regenerates it, at slice close; never hand-edit it.
- `--report` prints the slice-close lists (hotspots without a covering rule, rules uncited for two releases). Its unit test runs in the `ci.yml` static step like the quality report's.

## changes/ (`pnpm menu:changelog`)

- `fragments.mjs` owns the per-issue fragment file rules for the SDK and menu packages (name `<issue>.md`, non-empty, deleted after the release fold); `sdk/sdk-changelog.mjs` and `menus.mjs` own their row formats. Change a file rule here once, not per caller.

## scripts/static-report.mjs (CI job `static-report`)

- knip counts (unused files, exports, types, dependencies; root `knip.json`) and madge SDK import-cycle counts, with and without type-only imports. A report with one gate: main push and manual runs only; never move it onto PRs (#2181). The runtime cycle count (type imports excluded) may not exceed `RUNTIME_CYCLE_LIMIT` (11, owner 2026-12-07): the script exits 3 and the job fails; lower the constant in the PR that removes a cycle, raising it needs the owner. A tool or network failure (exit 1) only warns. knip stays a report.
- The tool versions are pinned in the script and run through `pnpm dlx`, not `package.json`. Knip evaluates workspace configs: a config that throws without an env var gets a stub in `KNIP_ENV`, never a real value.

## scripts/show-and-pick.mjs

- Builds the one-decision HTML page of the `menu-show-and-pick` skill (`.agents/skills/menu-show-and-pick/SKILL.md`, which owns the input shape). The page must load nothing from outside: CSS/JS inline, system fonts, images as data URIs, so it works on in-house machines without network (#3769). Its node test runs in the `ci.yml` static step.

## test-support/vitest-projects.mjs & scripts/check-node-tests.mjs (#4451)

- A DOM-free test file is named `*.node.test.ts(x)`: the project is chosen by name, not a list, so a delete or rename cannot leave a stale entry; a new test is otherwise `jsdom`.
- `splitNodeAndJsdomProjects({ nodeIsolate, nodeSetupFiles, include, exclude, jsdom, node })` splits a jsdom-default package: `node` takes `**/*.node.test.{ts,tsx}` (package `include` mapped with `.node.`, so a narrower include gains no file), `jsdom` the rest.
- `nodeIsolate: false` shares a worker across `node` files; enable it only after three shuffled runs (`--sequence.shuffle --sequence.seed=...`) pass.
- `tooling/scripts/check-node-tests.mjs` checks every `*.node.test.{ts,tsx}`: no `@vitest-environment jsdom`/`happy-dom`, DOM library or browser-only `react-dom` import, free `document`/`window`, or gate/skip on browser globals. Unit test: `node --test tooling/scripts/check-node-tests.test.mjs` (`ci.yml` static step).
- `tooling/eslint/src/relative-escape.js` allows `vitest.config.*` files to import `tooling/test-support/vitest-projects.mjs`. Any package using it must also have `$TURBO_ROOT$/tooling/test-support/vitest-projects.mjs` in its Turbo `test` inputs (covered by root `tasks.test` and package overrides).
