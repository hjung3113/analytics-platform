# Stage 7 — Look finish (`## 7.`, IDs `S`)

Goal: for a product menu, the look left open after assembly, picked on the real app, and a fix list. Product menus are the groups root [`AGENTS.md`](../../../../AGENTS.md) «Purpose of this repository» marks as products (now `log-dev`, [`menus/log-dev/AGENTS.md`](../../../../menus/log-dev/AGENTS.md)).

## Sample menu — one line, then stop

Write `해당 없음: 견본 메뉴` under `## 7.` and run `pnpm -s menu:status <spec>`. A sample menu is built only as far as the contract it verifies.

## Page capture

`bash tooling/scripts/capture-page.sh <name> <route> [--variant <id>]` writes a temporary spec and prints its `pnpm exec playwright test …` line; run that line, take the image from `.review/<name>-shots/<name>.png`, then `bash tooling/scripts/capture-page.sh --clean <name>` so the temporary spec never reaches a commit.

## Prefill

- Per-depth captures from stage 6 (`.review/menu-depths-shots/<menu-id>-depth-<n>.png`); a route without drill: a page capture (§Page capture above).
- What is still open: `## 4.` decisions sourced `제안:`, and look questions noted during stage 6.

## Decisions, in this order

1. **Which items need variants** (S): root [`AGENTS.md`](../../../../AGENTS.md) §UI tests A and B, and the menu look gate in [`PROFILE.md`](../../../conductor/PROFILE.md) §Owner gates; cite them, do not restate them. The menu look gate's pick is the owner's: when the person is not the owner, send the page to the owner and wait.
2. **Variant picks** (S, one per open item): build 2–3 `?variant=<id>` versions on the real route, capture each as a page capture with its own `<name>` (e.g. `<menu-id>-<variant>`; one name reused overwrites the image), and show them as one `captures` page with [`menu-show-and-pick`](../../menu-show-and-pick/SKILL.md). Keep the picked code; delete the rest.
3. **Fix list** (S, one per fix): walk the captures with the person; each fix is one decision with its source and `이유:`. Build it, then add `- 결과: <test or PR>`.

## Check

- Re-run the stage 6 depth check; show before and after as one `captures` page.
- `pnpm -s menu:status <spec>` names no next stage.
