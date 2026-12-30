# @ap/ui

[Form design](src/forms/DESIGN.md)

UI Primitive layer (06 §13) and the design-system CSS. It knows no platform concept (Context, Scope, menu).

## Rules

- This package is the design-system source ([ADR-0046](../../../docs/adr/0046-design-system-source-moves-to-platform-whole-package.md)). Feature `@ap/feature-ui` is a separate copy; change the shape of a transferred piece here first.
- Put no data fetching, permission decisions, routing or domain copy here. Such combinations belong in `@ap/components`.
- Shared tokens originate in [tokens.css](src/styles/tokens.css) and [semantic.css](src/styles/semantic.css). See [DESIGN](../../../DESIGN.md) and [FO ADR-0058](../../../docs/adr/history/feedbackops/0058-tailwind-v4-css-first-theme.md).
- Keep Tailwind before `@ap/ui/styles.css` and preserve the CSS entry cascade. Change canvas token consumers with CSS token names.
- Follow [DESIGN accessibility pairing](../../../DESIGN.md#accessibility-pairing-rules) for the roles and allowed surfaces of label, vivid accent and control boundary; new consumers check these pairings too.
- Keep badge and badge frame defaults in the shared `components/statusTone.ts` table.
- Keep overlay and reduced-motion defaults in the primitives and shared CSS (FO ADR-0063).

## Structure

- Feature screens import individual `@ap/ui/styles/` CSS exports plus `sources.css`. Keep both import recipes in sync when changing shared CSS.
- `src/theme/` — `theme-tokens.json` and `tokens.generated.ts` are generated from the CSS source. Never edit them; change the color token, then run `pnpm --filter @ap/ui gen:theme`. Classify each new color token in `scripts/theme-tokens.config.mjs` as published or excluded, with the reason.
- `copyText.ts` is the one success rule for plain-text copy (06 §15); every copy action goes through it.
- Kernel cannot import `@ap/ui`, so it keeps its own internal storage helper copy.
- The IME Enter guard is `useImeEnterGuard`: a form takes its `onKeyDown`, a text field that acts on Enter itself returns early on `isComposingEnter(event)`; both put `onCompositionStart`/`onCompositionEnd` on the field or form.
- Platform code uses the shell toast stack, not sonner's `Toaster`/`toast` (they stay public for feature screens).

## Rich content

- **Allowlist parity (security):** `rich-content/allowlist-local.ts` and `fixtures-local.ts` are copies of the sanitizer allowlist. The `allowlist-drift` and `fixtures-drift` tests pin the copies to inline fixtures. The [source parity test](../../../apps/platform-web/src/__tests__/assembly/rich-content-allowlist-parity.test.ts) compares the allowlist's full rules and the fixture corpus without importing the feature package set (`tooling/eslint/src/feature-packages.js`). The originals: the `comment` surface in [`@ap/contracts`](../contracts/src/rich-content/comment-allowlist.ts), the other four surfaces in [`@ap/feature-shared`](../../feature/shared/src/rich-content/allowlist.ts). Changing the allowlist here requires the same change in the original.
- **Extension boundary:** `RichEditor.tsx` is the lazy public wrapper. Editing plugins live in `RichEditorImpl.tsx` / `editor-extensions.ts`; `content-schema.ts` holds reader-safe schema/render definitions.
  - Drive all controls from the mirrored surface capabilities.
  - Inline images store only a UUID `id` and optional bounded `width`; resolve URLs through the optional editor/renderer prop.
  - Keep full attr-schema and fixture parity with the original (above) and the server ([ADR-0127](../../../docs/adr/0127-sdk-rich-editor-extensions-and-inline-attachment-images.md), [VOC §5.7](../../../packages/feature/screens/docs/specs/voc.md#57-richeditor-per-surface-contract)).
  - Engine DOM styling belongs in `styles/compat.css`, which both CSS entry recipes include.

## Detail panel slot

- Read the [drawer contract](../../../docs/contract/components/13-14-detaildrawer.md#detaildrawer--docked-shell-slot-decided-adr-0013) when touching slot state. Keep activation, pause and expansion aligned with the shell geometry and Kernel URL restore. A temporarily empty slot must preserve a restored expansion until registration.
- Reuse `TransientOverlayScope` for transient portals. A hidden scope keeps its children mounted; use `detached` for an independent owning pane. Escape gives the popup first claim, then collapses a detail, then closes it. Check focus return as a browser interaction.

## Invariants

- **UI-01** · `packages/sdk/ui/src/styles/compat.css` · On every rich surface, in both the editor and the renderer, a long unbroken token (in paragraphs, links and code blocks) wraps inside the content box; the editor rule stays outside every CSS layer · a token that keeps its min-content width widens a detail drawer, and Tiptap's injected unlayered `.ProseMirror` style beats a layered rule · check: `packages/sdk/ui/src/rich-content/__tests__/long-token-wrap.isolated.test.tsx`
- **UI-02** · `packages/sdk/ui/src/styles/compat.css` · Text a person wrote breaks Korean between words: the rich renderer root carries `break-keep`, the editor's editable root gets `word-break: keep-all` outside every layer (as UI-01's editor rule), and plain user text reads through the one `user-text` utility (line breaks kept, `keep-all`, `overflow-wrap: anywhere`), also through a variant · a menu that hand-combines these drifts (a missing `keep-all` splits Korean words mid-syllable) · check: `packages/sdk/ui/src/rich-content/__tests__/user-text.isolated.test.tsx`
- **UI-03** · `packages/sdk/ui/src/index.ts` · A Dialog, Sheet, panel or page write form uses [FormSurface](../../../docs/contract/components/13-19-09-formsurface.md#formsurface) for guarded exits and its shared discard prompt · check: `pnpm --filter @ap/ui exec vitest run FormSurface`
- **UI-04** · `packages/sdk/ui/src/forms/FormSurface.tsx` · Keep or reject every field edit after submission begins · a successful write otherwise closes the form with newer input unsaved · check: `pnpm --filter @ap/components exec vitest run SaveViewDialog && pnpm --filter @ap/feature-screens exec vitest run admin-dialog-polish`
- **UI-05** · `packages/sdk/ui/src/rich-content/plain-text.ts` · plain-text extraction is the same rule as the `plain-text.ts` copy in `@ap/contracts`, run over the shared fixtures (`PLAIN_TEXT_FIXTURES`) · a table rule changed on one side only makes the editor's length count and the server's disagree · check: `apps/platform-web/src/__tests__/assembly/rich-content-plain-text-parity.test.ts`
- **UI-07** · `packages/sdk/ui/src/rich-content/reader-table-copy.tsx` · editor and reader table copies preserve displayed cell text, with formula protection on reader copies · either tree walk can lose a label or blank line (T10) · check: `pnpm --filter @ap/ui test table-copy-parity.test.tsx`
- **UI-06** · `packages/sdk/ui/src/rich-content/clipboard.ts` · Apply editor paste metadata before enforcing the document limit so the check sees the transaction after paste rules. · check: `pnpm --filter @ap/ui test paste-plan.test.tsx`

- **UI-08** · `packages/sdk/ui/src/panel/FieldList.tsx` · The root `dl` owns both the caller’s class and the width used for column thresholds · check: `apps/platform-e2e/tests/contract-field-rows.spec.ts`

## Verification

Check token and style changes on screen with `pnpm dev`.

- When feature UI part behavior changes, narrow with `pnpm --filter @ap/feature-ui exec vitest run`.
- Keep the `@formkit/auto-animate@0.10.0` patch while `useListMotion` exists (`patches/@formkit__auto-animate@0.10.0.patch`, `patchedDependencies` in root `pnpm-workspace.yaml`). Without it two `useListMotion` tests fail (polling timer after destroy). After changing the patch, check the `pnpm install` result and workspace state.

## Repository-side reading (not in the shipped README, #1603)

- [First menu screen](../../../docs/guides/first-menu-screen.md); visual rules [DESIGN.md](../../../DESIGN.md).
- Components that apply a choice to reversible work, recorded judgment or irreversible work follow the [decision rules](docs/decision-rules.md) (ADR-0174).
