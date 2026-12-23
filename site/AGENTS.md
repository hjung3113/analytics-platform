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

The site is on hold and published from one stored file, so Storybook can be published without building an old version (#4473). `.github/workflows/pages.yml` holds the jobs, `.github/scripts/pages-intro.mjs` the checks.

- **Where it is:** `intro-site-<commit>.tar.gz`, an asset of the app release the site was built from. The live `site-config.js` names that release (`ref`) and `commit`. The file holds everything the public site serves outside `storybook/`; a push to `main` publishes it unchanged beside the new Storybook.
- **Publish the intro of a release:** `gh workflow run pages.yml -f ref=vX.Y.Z`. The run builds the intro at that tag, stores it on the release and publishes it. If the release already has the file, the run publishes that file and builds nothing. `ref` must be an app release (`v*`), because the file is stored there: `main`, branches, commits and `sdk-v*` cannot be chosen. To publish a change on `main`, release it first.
- Let a manual run finish. Its last job waits 11 minutes, because Pages caches answers for 10 minutes and the next push reads the live intro from the public site. A queued run that shows «cancelled» was replaced by a newer push: start it again.
- **A run says the file is missing, damaged or of another intro:** nothing was deployed. Download the file and look at it with `REF=<ref> COMMIT=<commit> node .github/scripts/pages-intro.mjs check <file>`. If it is unusable, delete that asset on the release by hand (no job replaces or deletes one), then run the manual publication for the same release: it builds and stores the file again. With a good copy at hand, attach it with `gh release upload <ref> intro-site-<commit>.tar.gz` (never `--clobber`) and re-run the failed run.
- **The build of an old release fails:** pack a downloaded Pages artifact (kept for one day) or another copy of the site: `REF=<ref> COMMIT=<commit> node .github/scripts/pages-intro.mjs pack <site folder> intro-site-<commit>.tar.gz`, then attach it as above.

## Captures

- Only `scripts/shots.mjs` and `scripts/shots-real.mjs` borrow the e2e package's Playwright runtime (not a site runtime dependency).
- A manual Pages run that builds an intro shoots only the mock demo with `shots.mjs` (no server). Not implemented (on hold, #2153): `ci.yml` no longer runs the `Intro site captures` check, and the `shots.mjs` switch to `data-testid` selectors and capture refreshes wait — the owner does not maintain the intro site until they say to resume it. Reopen when the owner resumes the site: restore the job from git history (before #2153) and switch the selectors to testids first. Until then a screen-label change can break the manual publication of a newer release; Storybook publishing does not depend on it.
- Screens that need the core server (platform-menu notifications, surveys, my VOC; the VOC registration drawer's compose view) are shot by hand with `scripts/shots-real.mjs` and committed as JPEG under `assets/real/`:
  1. `AP_BACKEND_ORIGIN=<core server> pnpm --filter @ap/platform-web exec vite --mode real --host 127.0.0.1 --port <port> --strictPort`
  2. `node site/scripts/shots-real.mjs --url http://127.0.0.1:<port> --out site/assets/real`
  - Shoot at scale 2 on a throwaway DB holding the seed persona (`mock-user-2`) and Korean example data, cropped to the topic box.
  - Caption `실서버 모드 · 예시 데이터` and add a ledger row.
