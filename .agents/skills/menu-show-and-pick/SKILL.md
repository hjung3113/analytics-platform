---
name: menu-show-and-pick
description: Show one menu-development decision to the person as a self-contained HTML page (option table, panel candidates, per-depth layout sketch, capture comparison) and read their pick back. Use when a menu-dev stage needs the person to see and pick, or a menu spec has no visual-mode line yet.
---

# Show and pick

One decision → one HTML page → the person picks → the pick comes back as text the agent reads. Show one decision per page, and wait for its pick before you build the next page: a later decision often depends on the earlier pick. The page is the same file in both modes: `file` mode opens it in a browser, `artifact` mode publishes it. Generator: [`tooling/scripts/show-and-pick.mjs`](../../../tooling/scripts/show-and-pick.mjs) (Node builtins only, works offline).

## 1. Mode, once per menu

Read the menu spec's visual-mode line (`menus/<system>/<group>/docs/<menu>.md`):

```
시각 출력: artifact
```

or `시각 출력: file`. These two values are the only ones the spec checker accepts; their source is docs/design/menu-dev-flow.md §6. When the line is missing, ask the person once, before the first visual decision, with the default named:

- Default `artifact` when this session has the Artifact tool; otherwise `file` (in-house machines may have no claude.ai access).

Write the answer into the spec as that line and keep using it; ask again only when the person changes it.

## 2. Build

Write the decision as JSON next to your working notes, outside the repo (a scratchpad): it is a throwaway input, the pick is recorded in the spec, and a stray file in the worktree ends up in a commit. Then run from the repo root:

```bash
node tooling/scripts/show-and-pick.mjs <decision.json> --out <dir>/<NN-step>.html
```

Without `--out` the page lands in the OS temp folder; the script prints the path. Image paths are relative to the JSON file and get inlined as data URIs; a URL or a missing file is an error.

Common fields: `template`, `stage` (number, gives `NN`), `step` (`[a-z0-9-]+`), `decision` (the spec ID, with a prefix its stage's section accepts: `Q` stage 1, `D` stages 2 and 5, `P` stage 3 and the panel stage, `S` stages 4, 6 and 7; docs/design/menu-dev-flow.md), `title`, `question`, `recommended` (an option id), `multi` (checkboxes), `options[]` with `id`, `label`, `summary`. Per template:

| `template` | Option fields | Use for |
| --- | --- | --- |
| `options` | `pros[]`, `cons[]`, `effect` (effect on later stages) | a 2–3 way choice with a recommendation |
| `panels` | `piece` (SDK piece or «새 부품 필요»), `image` | panel candidates for a question |
| `layout` | `depths[]`: `{ name, boxes: [{ label, x, y, w, h }] }` on a 12-column grid | per-depth screen sketches, one sheet per depth |
| `captures` | `image` (PNG of the real route), `caption` | before/after or variant captures; capture the route on mock data only and check that no real equipment ID is visible before you publish or open the page |

Worked inputs for all four: [`examples/`](examples/).

## 3. Show

- **`artifact` mode:** publish the generated HTML file as is with the Artifact tool and give the link. It is the same HTML as in `file` mode: it reflows to phone width and follows the viewer's light or dark theme, so it needs no Artifact-specific version.
- **`file` mode:** open it with the first that works: `open <file>` (macOS), `xdg-open <file>` (Linux), `start "" <file>` (Windows). When none works (headless, remote shell), print the path and paste the `--text` table into the chat:

```bash
node tooling/scripts/show-and-pick.mjs <decision.json> --text
```

Tell the person: pick, add a note if any, press «결과 복사» and paste it here (or «JSON 저장», which downloads `NN-<step>.choice.json`).

## 4. Read the choice back

The pasted text ends with a fenced block:

```json
{"decision":"S2","picked":"one","notes":""}
```

`picked` is one id, or an id list when `multi`. A saved file has the same three keys. When the person says they saved it, read the newest `NN-<step>.choice*.json` in their download folder (a browser names a repeat download `… (1).json`) and check that its `decision` matches the decision you asked; if it does not, ask for «결과 복사» instead. From the chat table fallback, take the id the person types. A new decision takes an ID that spec does not use yet (`pnpm menu:status <spec>` reports a duplicate). Record the pick in the spec under its decision ID with an `이유:` line and a `소유자: «<the person's words>» (<date>)` line, then continue the stage. The reason is the note; when the note is empty, ask the person why in one question before recording, because the spec checker refuses an empty `이유:`.
