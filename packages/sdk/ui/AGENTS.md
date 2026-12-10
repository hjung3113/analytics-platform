# @ap/ui

UI Primitive layer (06 §13) and the design-system CSS. It knows no platform concept (Context, Scope, menu).

## Rules

- This package is the design-system source ([ADR-0046](../../../docs/adr/0046-design-system-source-moves-to-platform-whole-package.md)). Feature `@ap/feature-ui` is a separate copy; change the shape of a transferred piece here first.
- Put no data fetching, permission decisions, routing or domain copy here. Such combinations belong in `@ap/components`.
- Shared token, font, radius and body values originate in [tokens.css](src/styles/tokens.css) and [semantic.css](src/styles/semantic.css); the consumption contract follows [FO ADR-0058](../../../docs/adr/history/feedbackops/0058-tailwind-v4-css-first-theme.md) (platform decision: [ADR-0011](../../../docs/adr/0011-design-direction-feedbackops-shell.md)). The design source of the platform extension is [DESIGN.md](../../../DESIGN.md#platform-extension-layer); this package owns the implementation. No hex values outside token files.
- Apps import Tailwind → `@ap/ui/styles.css`, in that order. The entry keeps the order tokens·semantic (`layer(base)`) → theme → compat → `platform-tokens.css` (`layer(base)`) → `themes.css` (`layer(base)`, accent themes by root `data-theme`, #2723) → `@source`; never change the cascade order. Accent themes are defined in `themes.css`; canvas parts that paint token colours put `useThemeRevision()` (`@ap/ui/theme`) in their redraw dependencies ([DESIGN](../../../DESIGN.md#표면선그림자-v3--decided-2722)). Apps import fonts without a layer.
- Follow [DESIGN accessibility pairing](../../../DESIGN.md#accessibility-pairing-rules) for the roles and allowed surfaces of label, vivid accent and control boundary; new consumers check these pairings too.
- `StatusBadge` (`Tone`: success/warning/danger/neutral/info) and `StatusBadgeFrame` take their default label and dot colours from one table, `components/statusTone.ts`; Frame `muted` uses the `neutral` colours, Frame adds the `internal-*` tones and keeps its documented caller overrides (`textClassName`, `tintClassName`, `token`, `indicator`), and each badge owns its background. A new tone is a DESIGN change.
- Motion (tokens, overlay enter/exit, reduced-motion) comes from `theme.css`, `compat.css` and the primitives (FO ADR-0063, 06 §26); never override it in the platform. `useListMotion` and the motion constants are public for feature screens; platform screens do not use them yet (06 §24).
- In the platform, pass `closeLabel` when rendering `DialogContent`/`SheetContent`, and `listboxLabel`/`emptyText` for `Combobox`, from i18n.
- The command palette uses `DialogContent scrim="palette"`; other `DialogContent` keep the default modal scrim.
- Transferred tests run under `vitest.config.ts` (`globals`, jest-dom setup `src/vitest.setup.ts`) on dependency versions that differ from the feature's (jsdom 26, lucide 1.x). Find the cause of a new failure before changing code.

## Structure

- Consumers without platform extensions (feature screens) import `@ap/ui/styles/{tokens,semantic,theme,compat}.css` individually (plus `themes.css` in `layer(base)` to use accent themes), plus `@ap/ui/styles/sources.css` for class scanning.
- `src/theme/` — `theme-tokens.json` and `tokens.generated.ts` are generated from the CSS source. Never edit them; change the color token, then run `pnpm --filter @ap/ui gen:theme`. Classify each new color token in `scripts/theme-tokens.config.mjs` as published or excluded, with the reason.
- Public exports are explicit in `src/index.ts` and pinned by `src/__tests__/public-exports.test.ts`.
- `copyText.ts` is the one success rule for plain-text copy (06 §15); every copy action goes through it.
- Kernel cannot import `@ap/ui`, so it keeps its own internal storage helper copy.
- The IME Enter guard is `useImeEnterGuard`: a form takes its `onKeyDown`, a text field that acts on Enter itself returns early on `isComposingEnter(event)`; both put `onCompositionStart`/`onCompositionEnd` on the field or form.
- Platform code uses the shell toast stack, not sonner's `Toaster`/`toast` (they stay public for feature screens).
- Parts tied to a feature domain belong to the feature (ADR-0050): `badges/` except `StatusBadgeFrame`, `entity/LinkedEntityTrail`, `components/{ChipPicker,ManagedSystemPicker,AnalyticsAreaPicker}`. The SDK has `data/ObjectRow`, `identity/{UserAvatar,UserChip}`, `indicators/{ProgressMeter,SeverityIndicator}`, `permissions/PermissionBlockedPanel`, `badges/StatusBadgeFrame` and `rich-content/`.

## Rich content

- **Allowlist parity (security):** `rich-content/allowlist-local.ts` and `fixtures-local.ts` are copies of the sanitizer allowlist. The `allowlist-drift` and `fixtures-drift` tests pin the copies to inline fixtures. The [source parity test](../../../apps/platform-web/src/__tests__/assembly/rich-content-allowlist-parity.test.ts) compares the allowlist's full rules and the fixture corpus without importing the feature package set (`tooling/eslint/src/feature-packages.js`). The originals: the `comment` surface in [`@ap/contracts`](../contracts/src/rich-content/comment-allowlist.ts), the other four surfaces in [`@ap/feature-shared`](../../feature/shared/src/rich-content/allowlist.ts). Changing the allowlist here requires the same change in the original.
- **Extension boundary:** `RichEditor.tsx` is the lazy public wrapper. Editing plugins live in `RichEditorImpl.tsx` / `editor-extensions.ts`; `content-schema.ts` holds reader-safe schema/render definitions.
  - Drive all controls from the mirrored surface capabilities.
  - Inline images store only a UUID `id` and optional bounded `width`; resolve URLs through the optional editor/renderer prop.
  - Keep full attr-schema and fixture parity with the original (above) and the server ([ADR-0127](../../../docs/adr/0127-sdk-rich-editor-extensions-and-inline-attachment-images.md), [VOC §5.7](../../../packages/feature/screens/docs/specs/voc.md#57-richeditor-per-surface-contract)).
  - Engine DOM styling belongs in `styles/compat.css`, which both CSS entry recipes include.

## Detail panel slot

`DetailPanelSlot.tsx` is the shell detail-slot registration primitive (Provider, host hook, registration hooks). It knows no domain or URL (06 §13, ADR-0013). URL and geometry belong to Kernel and shell, never this primitive.

- `activation` increases by 1 only when the detail newly becomes visible (a new portal registrant, a new non-null content registrant, the same registrant going `null` → node). It does not increase on a re-render with a new node of an open registrant, a closed (`null`) registrant, `clearContent`, or disposal / return of the previous registrant. The shell uses it only to yield the docked VOC drawer to the detail (06 §13).
- `SurfacePauseScope paused` / `useSurfacePaused()` declare that the screen owning a registrant is hidden but still mounted (domain-neutral, [ADR-0088](../../../docs/adr/0088-surface-pause-detail-slot.md)):
  - A paused registrant keeps its place but has `open` false, `activation` unchanged (also for content updates while paused) and no `onSuperseded` call.
  - On resume it becomes visible again (and `activation` increases) only if it is still the winner. Registering while paused places it at the end of the list.
  - A content registrant's content is not drawn while paused; a portal registrant's subtree stays mounted in the hidden host.
- `TransientOverlayScope` closes the transient portals of Dialog, AlertDialog, Popover, Sheet, DropdownMenu and Select by scope. A hidden scope keeps its children; `detached` separates it from the parent pane's visibility.

### Detail expansion (ADR-0126)

- `DetailPanelSlotProvider` is the single expansion owner: optional `expanded`/`onExpandedChange` support host control; omission keeps local state.
- Open replacements inherit expansion. Close, clear and surface pause end it; an initially empty controlled slot does not clear restored state.
- `useDetailPanelSlot({ localExpansion: true })` selects in-memory presentation for an owning surface such as a board pane. Both registration forms receive the same fullscreen context.
- Shared `useDetailPanelEscape(onClose)`: a popup gets the first claim, then it collapses, then it calls the existing close path; the window listener must respect that claim. Escape focus return suppresses a newly opened tooltip so the next Escape can close.

## Invariants

- **UI-01** · `packages/sdk/ui/src/styles/compat.css` · On every rich surface, in both the editor and the renderer, a long unbroken token (in paragraphs, links and code blocks) wraps inside the content box; the editor rule stays outside every CSS layer · a token that keeps its min-content width widens a detail drawer, and Tiptap's injected unlayered `.ProseMirror` style beats a layered rule · check: `packages/sdk/ui/src/rich-content/__tests__/long-token-wrap.test.tsx`
- **UI-02** · `packages/sdk/ui/src/styles/compat.css` · Text a person wrote breaks Korean between words: the rich renderer root carries `break-keep`, the editor's editable root gets `word-break: keep-all` outside every layer (as UI-01's editor rule), and plain user text reads through the one `user-text` utility (line breaks kept, `keep-all`, `overflow-wrap: anywhere`), also through a variant · a menu that hand-combines these drifts (a missing `keep-all` splits Korean words mid-syllable) · check: `packages/sdk/ui/src/rich-content/__tests__/user-text.test.tsx`
- **UI-03** · `packages/sdk/ui/src/index.ts` · A Dialog, Sheet, panel or page write form uses [FormSurface](../../../docs/contract/components.md#formsurface) for guarded exits and its shared discard prompt · check: `pnpm --filter @ap/ui exec vitest run FormSurface`
- **UI-04** · `packages/sdk/ui/src/forms/FormSurface.tsx` · Keep or reject every field edit after submission begins · a successful write otherwise closes the form with newer input unsaved · check: `pnpm --filter @ap/components exec vitest run SaveViewDialog && pnpm --filter @ap/feature-screens exec vitest run admin-dialog-polish`
- **UI-05** · `packages/sdk/ui/src/rich-content/plain-text.ts` · plain-text extraction is the same rule as the `plain-text.ts` copy in `@ap/contracts`, run over the shared fixtures (`PLAIN_TEXT_FIXTURES`) · a table rule changed on one side only makes the editor's length count and the server's disagree · check: `apps/platform-web/src/__tests__/assembly/rich-content-plain-text-parity.test.ts`
- **UI-06** · `packages/sdk/ui/src/rich-content/clipboard.ts` · apply paste metadata before checking the limit on the dispatched transaction · paste rules can change the checked document (T4a and T4b) · check: `pnpm --filter @ap/ui test paste-plan.test.tsx`
- **UI-07** · `packages/sdk/ui/src/rich-content/reader-table-copy.tsx` · editor and reader table copies preserve displayed cell text, with formula protection on reader copies · either tree walk can lose a label or blank line (T10) · check: `pnpm --filter @ap/ui test table-copy-parity.test.tsx`

## Verification

Check token and style changes on screen with `pnpm dev`.

- When feature UI part behavior changes, narrow with `pnpm --filter @ap/feature-ui exec vitest run`.
- Keep the `@formkit/auto-animate@0.10.0` patch while `useListMotion` exists (`patches/@formkit__auto-animate@0.10.0.patch`, `patchedDependencies` in root `pnpm-workspace.yaml`). Without it two `useListMotion` tests fail (polling timer after destroy). After changing the patch, check the `pnpm install` result and workspace state.

## Repository-side reading (not in the shipped README, #1603)

- [First menu screen](../../../docs/guides/first-menu-screen.md); visual rules [DESIGN.md](../../../DESIGN.md).
- Components that apply a choice to reversible work, recorded judgment or irreversible work follow the [decision rules](docs/decision-rules.md) (ADR-0174).
