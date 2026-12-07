---
name: menu-show-and-pick
description: Show one menu-development decision to the person as a self-contained HTML page (option table, panel candidates, per-depth layout sketch, capture comparison) and read their pick back. Use when a menu-dev stage needs the person to see and pick, or a menu spec has no visual-mode line yet.
---

# Show and pick

One decision → one HTML page → the person picks → the pick comes back as text the agent reads. The page is the same file in both modes: local mode opens it in a browser, Artifact mode publishes it. Generator: [`tooling/scripts/show-and-pick.mjs`](../../../tooling/scripts/show-and-pick.mjs) (Node builtins only, works offline).

## 1. Mode, once per menu

Read the menu spec's visual-mode line (`menus/<system>/<group>/docs/<menu>.md`):

```
시각 출력: Artifact
```

or `시각 출력: 로컬 HTML`. When the line is missing, ask the person once, before the first visual decision, with the default named:

- Default **Artifact** when this session has the Artifact tool; otherwise **로컬 HTML** (in-house machines may have no claude.ai access).

Write the answer into the spec as that line and keep using it; ask again only when the person changes it.

## 2. Build

Write the decision as JSON next to your working notes (outside the repo, or a scratchpad), then run from the repo root:

```bash
node tooling/scripts/show-and-pick.mjs <decision.json> --out <dir>/<NN-step>.html
```

Without `--out` the page lands in the OS temp folder; the script prints the path. Image paths are relative to the JSON file and get inlined as data URIs; a URL or a missing file is an error.

Common fields: `template`, `stage` (number, gives `NN`), `step` (`[a-z0-9-]+`), `decision` (spec ID such as `S2`), `title`, `question`, `recommended` (an option id), `multi` (checkboxes), `options[]` with `id`, `label`, `summary`. Per template:

| `template` | Option fields | Use for |
| --- | --- | --- |
| `options` | `pros[]`, `cons[]`, `effect` (effect on later stages) | a 2–3 way choice with a recommendation |
| `panels` | `piece` (SDK piece or «새 부품 필요»), `image` | panel candidates for a question |
| `layout` | `depths[]`: `{ name, boxes: [{ label, x, y, w, h }] }` on a 12-column grid | per-depth screen sketches, one sheet per depth |
| `captures` | `image` (PNG of the real route), `caption` | before/after or variant captures |

Worked inputs for all four: [`examples/`](examples/).

## 3. Show

- **Artifact mode:** publish the generated HTML with the Artifact tool and give the link.
- **로컬 HTML mode:** open it with the first that works: `open <file>` (macOS), `xdg-open <file>` (Linux), `start "" <file>` (Windows). When none works (headless, remote shell), print the path and paste the `--text` table into the chat:

```bash
node tooling/scripts/show-and-pick.mjs <decision.json> --text
```

Tell the person: pick, add a note if any, press «결과 복사» and paste it here (or «JSON 저장», which downloads `NN-<step>.choice.json`).

## 4. Read the choice back

The pasted text ends with a fenced block:

```json
{"decision":"S2","picked":"one","notes":""}
```

`picked` is one id, or an id list when `multi`. A saved file has the same three keys; read it from the person's download folder when they say they saved it. From the chat table fallback, take the id the person types. Record the pick in the spec under its decision ID with the note as the reason, then continue the stage.
