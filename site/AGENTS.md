# AGENTS.md — site

The in-house adoption intro page. Not product code. Use only static HTML/CSS/classic JS outside the pnpm workspace; add no workspace package imports, external CDN, fetch or analytics scripts.

## Content rules

- Every fact and number maps to a row in SOURCES.md. Add the ledger row before a new claim. Mark synthetic values as examples.
- Titles, cards, diagrams and summaries are noun phrases with the key term first (#1057). Behaviour, accuracy and constraint explanations are short `~합니다` fact sentences. A title is a feature name (GLOSSARY term) or what the user can do, not a technology name. Things that do not work yet read «아직 안 됨 → 예정 #n». No advertising or contrast rhetoric (#607).
- Describe what the platform supports as features; write «예정 #n» only for menus not yet declared. Never state «현재 X 메뉴만» as the representative fact (owner decision).
- On-screen words use `GLOSSARY.md` names (`공간`→업무 시스템, `조회 범위`→Scope, `실어댑터`→서버 어댑터, `레일`→시스템 레일, …). Code names (`Space`) appear only in the developer appendix.
- `glossary.html` follows the term names and meanings of `GLOSSARY.md` in the site voice (`~합니다`, no ADR or section numbers, one or two sentences per term).
- Colors, fonts and radii consume the product tokens. Do not duplicate values; `site.css` holds no color literal.
- Publishing before the maintenance issue is resolved needs `--assumption`. Keep executed pass counts and declared test counts apart.
- The demo links D1–D10 are checked one by one in a browser on the deployed demo before publishing. Render no link when there is no demo.
- The D1–D10 instruction sentences exist only in `<template id="demo-step-copy">` at the end of `index.html`; assembly plants them into each `demo-link`'s empty `<p data-demo-step="D#">`. Never edit the copies by hand.
- AI-tell check: before copy or decks go to the owner, a worker who did not write them reviews them. Sentences: `korean-humanizer` (detect only; fix every S1) and `copy-plain-ko`. Screen/slide shape: the `impeccable` skill's critique. The report keeps the evidence lines and fixes. Reason: a decision maker who reads the material as AI-made stops trusting the content.
- `presentation/intro.html` is the owner's offline standalone HTML from Claude Design (no external requests), inserted as is. Do not rewrite or edit it; replace the whole file at the same path for a new version. Ledger, glossary, voice rules and the assembled check do not apply to it. Reason: it is the owner's own deck and the intro page only links to it.

## Build and check

- Assemble: `node site/scripts/assemble.mjs --out "$TMPDIR/ap-site" --site-base / --assumption`. Preview: `python3 -m http.server -d "$TMPDIR/ap-site" 8080` → `http://127.0.0.1:8080/`.
- Assembled check: `node site/scripts/check-assembled.mjs --site <assembled folder> --captures <shots.mjs output folder> --browser`.

## Publishing

The site is on hold (#4473). `site/published-intro.json` alone decides which intro is public: `asset`, a file attached to the app release `release`, with its `sha256`. `.github/workflows/pages.yml` publishes it unchanged beside a new Storybook; `.github/scripts/pages-site.sh` checks it first. A run that fails before its deploy leaves the public site as it is.

- **Publish the same again:** `gh workflow run pages.yml`. Every run on `main`, a re-run too, publishes the newest `main`. Exception: never re-run a run that has a separate `deploy` job. It uses the workflow of its time and can put an old site back. To repair that, start a new Pages run on `main`.
- **Publish a new intro:**
  1. Choose an app release (`v*`). `main`, branches, commits and `sdk-v*` cannot be chosen, because the archive is kept on the release: release a change first.
  2. `gh workflow run intro-archive.yml -f release=vX.Y.Z`. It builds the site of that release and attaches the archive. It publishes nothing and never replaces an asset.
  3. Put the three values from the run's summary into `site/published-intro.json` in a PR. Its merge publishes the intro.
- **Go back:** restore the earlier values of `site/published-intro.json` in a PR. Keep every archive that this file has named, apart from a damaged one (next point).
- **The archive is missing or damaged:** delete that asset by hand if it is still there. With a good copy (its `sha256sum` equals the file's value), run `gh release upload <release> <asset>` (never `--clobber`), then publish the same again. Without a copy, follow «Publish a new intro» for the same release and use the `sha256` of the new archive.
- **`intro-archive.yml` says the asset was not attached:** if the release already has a good one, take its value from `gh release view <release> --json assets`: the entry with this `name` and `state` `uploaded`, its `digest` without `sha256:`. If its `state` is `starter`, the upload broke off: delete that asset by hand and start again.

## Captures

- Only `scripts/shots.mjs` and `scripts/shots-real.mjs` borrow the e2e package's Playwright runtime (not a site runtime dependency).
- `intro-archive.yml` shoots only the mock demo with `shots.mjs` (no server). Not implemented (on hold, #2153): `ci.yml` no longer runs the `Intro site captures` check, and the `shots.mjs` switch to `data-testid` selectors and capture refreshes wait — the owner does not maintain the intro site until they say to resume it. Reopen when the owner resumes the site: restore the job from git history (before #2153) and switch the selectors to testids first. The analysis board screen is gone too (#4523): the `board-*` captures, `index.html`, `glossary.html` and `SOURCES.md` still describe it, so show tabs with screens side by side instead before the next archive. Until then a screen-label change can break the archive of a newer release; Storybook publishing does not depend on it.
- Screens that need the core server (platform-menu notifications, surveys, my VOC; the VOC registration drawer's compose view) are shot by hand with `scripts/shots-real.mjs` and committed as JPEG under `assets/real/`:
  1. `AP_BACKEND_ORIGIN=<core server> pnpm --filter @ap/platform-web exec vite --mode real --host 127.0.0.1 --port <port> --strictPort`
  2. `node site/scripts/shots-real.mjs --url http://127.0.0.1:<port> --out site/assets/real`
  - Shoot at scale 2 on a throwaway DB holding the seed persona (`mock-user-2`) and Korean example data, cropped to the topic box.
  - Caption `실서버 모드 · 예시 데이터` and add a ledger row.
