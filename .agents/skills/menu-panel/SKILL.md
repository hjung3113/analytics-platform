---
name: menu-panel
description: Builds the piece a menu panel is missing — decides SDK option, new SDK piece or menu-local code, drafts the declaration API, builds it test-first, and records it in the menu spec's `## P.`. Use when `menu:status` names stage P, when a panel at any menu-dev stage needs something no SDK piece offers, or someone says «부품이 없다», «패널 만들기».
---

# Panel building (stage P)

You guide; the person decides. One run handles one **shortage**: a panel need that no public SDK piece meets, named at prop level («가로 막대 값 라벨이 값 하나만 받는다»), not at screen level («표가 보기 싫다»). Flow, stage table and spec format: [`docs/design/menu-dev-flow.md`](../../../docs/design/menu-dev-flow.md) §2–§4. Speak Korean to the person; the spec is Korean.

Most shortages end as an **option** on a piece that exists: in HW Time, nearly every SDK change was an option, and more than half surfaced during assembly and fixes, not at stage 3. So expect to come back here more than once per menu.

## 0. Entry and return

1. Find the **return stage**: the stage the person was in when the shortage appeared (3 from `menu-dev`, or 4–7 when it surfaced later). Resuming P in a new session, read it from the open shortage's line (next item); the session that found it may be gone.
2. Write the shortage under the spec's `## P.` before anything else, as `- 열린 결정: <shortage at prop level> — <decision owner> · 복귀 단계 <n>`. `menu:status` then points at P until it is closed, so another session resumes here and knows where to return.
3. Status line to the person: `패널 만들기 — <shortage>, 돌아갈 단계 <n>`.

## 1. Prefill — is it really missing?

Search before deciding anything; show what you found as «이미 있는 것».

- [`ap-sdk-consumer`](../ap-sdk-consumer/SKILL.md) `intents.md`, then the public surface: `rg -i '<word>' tooling/sdk/api/*.root.api.txt`.
- The contract section of the nearest piece (`docs/contract/chart.md` §16, `components.md` §13 and on): options are documented there with their defaults.
- Found → the shortage closes as an existing piece or option: record it (step 5) and return. Nothing to build.

## 2. Decisions, one at a time

Ask each as: the question in one sentence, 2–3 options, your recommendation first with one reason, what each option changes later. Wait for the answer.

1. **Where** (P): SDK or menu. The test is domain knowledge, not consumer count ([ADR-0052](../../../docs/adr/0052-rich-content-stays-in-the-sdk.md)): a piece that names no menu, endpoint field or domain noun from [`GLOSSARY.md`](../../../GLOSSARY.md) goes to the SDK even with one consumer. A piece that needs domain knowledge stays in `menus/<system>/<group>/src/`; it is promoted only after 2–3 menus repeat it ([`platform-ui-contract.md`](../../../docs/contract/platform-ui-contract.md) §24 scope).
2. **Option or new piece** (P): prefer an option on the piece that already draws this. A new piece only when no existing piece owns the job.
3. **Declaration API** (P): draft it and show it — name, type, doc comment, what absent means. The menu declares what differs (labels, levels, gesture); the SDK acts ([ADR-0063](../../../docs/adr/0063-consumer-owned-chart-pieces-and-unbounded-drill.md)). Absent = today's behaviour, so existing consumers are untouched. Text the piece shows gets an accessible name. A limit the SDK imposes needs a reason the contract states (security, data integrity, accessibility).
4. **Owner gates** (P), two separate checks; both rules live in root [`AGENTS.md`](../../../AGENTS.md) §UI and [`PROFILE.md`](../../conductor/PROFILE.md) §Owner gates, so cite them, do not restate them:
   - The piece: test A or B → the owner picks from a prototype first. An additive option with an unchanged default passes neither; say so in one line.
   - The menu: adopting the piece changes how a menu presents its information (which panels, what shows on or beside a chart, density) → the menu look gate: 2–3 variants and the owner's pick before step 4. Its scope is the one root `AGENTS.md` and `PROFILE.md` define; a decision about one menu applies to that menu only, as its spec records it.
   - Either gate open → keep the `- 열린 결정:` line, name the owner as decision owner, and stop here until answered.
5. **Revert note** (P): one line — what removing it takes (the option and its consumers) and whether anything stored or linkable (URL keys, saved views) depends on it.

## 3. Build — tests first

Inside this repo, build it now; from a menu outside the repo, hand the draft to the platform team as the request.

1. Write the failing test on the piece first (SDK package tests; for a menu piece, the menu package). It must go red for the shortage.
2. Implement the smallest change that turns it green.
3. **Mutation proof:** break the new code (drop the option, flip the boundary), see the test go red, restore. Keep the mutation → test list for the PR.
4. Mechanical checks, all exit 0: the package's `lint` (includes the boundary lint), `typecheck`, `test`; for an SDK public change `pnpm build`, then `pnpm sdk:api --report` (only the new surface appears) and `pnpm sdk:changelog --check` with a `packages/sdk/changes/<issue>.md` fragment (a second PR of the same issue adds its own `<issue>-<name>.md`, because two PRs that edit one file conflict); the owning contract paragraph in `docs/contract/`; a row in `ap-sdk-consumer/intents.md` when a menu author would search for it by intent.

## 4. Use it in the menu

Replace the workaround with the piece. A workaround decision gets `  - superseded by <new ID> — <why>`; nothing is deleted.

## 5. Record and return

1. Under `## P.`, one decision per shortage: `- **P<n>** <where> · <option or new piece> · <API in one line> · <gate result> · 되돌리기: <revert note>`, with its source and `이유:` lines. Delete the `- 열린 결정:` line it answers.
2. `pnpm -s menu:status <spec>` exits 0 and no longer names P (unless another shortage is open).
3. Read the `복귀 단계` from the line you just deleted (before deleting it) and hand over to that stage's row in [`menu-dev`](../menu-dev/SKILL.md) §0 directly (its stage file); do not route by `menu:status` here, because it names P while another shortage stays open, or a later stage when the return stage's section is already filled. Another shortage still open and answerable → run this skill for it first, then return.
