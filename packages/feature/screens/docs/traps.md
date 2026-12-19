# Feature screen traps

Each item is an independent, measured trap. Check the test sections before blaming a selector for "element not found".

## Building with `@ap/ui`

- `DialogContent` always renders a built-in close button whose sr-only name is the Korean `closeLabel` default (`packages/sdk/ui/src/components/shadcn/dialog.tsx`, imported from `@ap/ui`; `SheetContent` does the same; override per call with the `closeLabel` prop). A second button with that same name makes `getByRole('button', { name })` match two elements; target dialog buttons by `data-testid` and keep the visible label.
- For an action that must look like a control, use `secondary`; `destructive` is for deletes only.
- A chip inside a row or card must not use its container's surface token (`surface-row-*`, `surface-card*`) as its background, or it disappears on hover. Mirror an existing chip: a `/10`-alpha background of its foreground token plus the matching foreground color.

## Radix and editor interactions in jsdom

- `TabsTrigger` activates on `fireEvent.mouseDown`, not `click`. An already-selected tab does not fire `onValueChange`; assert the active tab via `aria-selected`.
- `DropdownMenu` opens with neither `mouseDown` nor `pointerDown` in jsdom. Open it with `fireEvent.keyDown(trigger, { key: 'Enter' })`.
- `ChipPicker`, `ManagedSystemPicker`, and `AnalyticsAreaPicker` are single-select `ToggleGroup`s: items are `role="radio"` inside a `radiogroup`, not `role="button"`.
- TipTap/ProseMirror accepts no text in jsdom. When a test needs body text, replace `RichEditor` with a textarea stand-in in that file only (`vi.mock('@ap/ui', importOriginal)`; a `sonner` mock in the same file needs a `Toaster` entry because the spread reads every `@ap/ui` export).
- A file that mounts the real `RichEditor` calls `useEditorTimerCleanup()` from `packages/feature/screens/src/test/realEditor.tsx`: the bubble menu's debounce timer outlives `editor.destroy()` and throws `document is not defined` after the file's jsdom is torn down.
- jsdom has no `document.execCommand` (stub it) and no `Element.prototype.scrollIntoView` (polyfilled in `packages/feature/screens/src/test/setup.ts`; without it Radix Select crashes and unmounts the tree).
- `userEvent.setup()` installs its own `navigator.clipboard`. Install a clipboard stub after calling it, via `Object.defineProperty(navigator, 'clipboard', { value, configurable: true })`, and delete it in `afterEach`. `vi.stubGlobal('navigator', …)` does not work in jsdom.
- Tab accessible names include count badges (`Pending 1`); match by prefix (`/^Pending/`).

## Assertions that silently stop protecting anything

- A test that pins a hook's whole return object with `toEqual` breaks when a key is added. That pin is intentional: update the expected value; do not loosen it to `toMatchObject`.
- A double-submit lock test must click twice inside one `await act(async () => { … })`. Two separate `fireEvent.click` calls re-render in between, so the test passes even without the lock.
- react-query `mutate` runs in a microtask. Before asserting that no request was sent, flush with `await act(async () => { await Promise.resolve(); })`, and count only the relevant method (e.g. POSTs).
- A partial `vi.mock('@/lib/api', () => ({ … }))` drops `ApiParseError`, and hooks whose `retry` predicate uses `instanceof ApiParseError` then never settle. Spread the original: `vi.mock('@/lib/api', async (importOriginal) => ({ ...(await importOriginal()), … }))`.
- Hooks with `retry: 1` take about 1 s to reach `isError`, beyond the default `findBy` timeout. Use a longer `waitFor` or a no-retry client.
- jsdom has no layout engine, so a grid/flex placement regression passes every unit test. Check retained screens in the assembled platform and run the affected platform E2E checks. Standalone visual baselines were retired in #597; platform visual reinforcement is recorded as not implemented in `.planning/backlog.md`.

## Environment

- Outside a secure context (http on a non-localhost origin) browsers drop `crypto.randomUUID` and `navigator.clipboard`. Test fallback paths as primary paths (stub `crypto` both with only `getRandomValues` and as `undefined`), copy the backend's validation regex into the test oracle, and branch success messages on the actual result.
