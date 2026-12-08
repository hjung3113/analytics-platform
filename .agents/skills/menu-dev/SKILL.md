---
name: menu-dev
description: Guides a person through building one read-only analysis menu on this platform, stage by stage, from the questions and data it shows to its screen structure, one decision at a time, writing each decision into the menu spec. Use when someone says «새 메뉴 만들자», «메뉴 이어서», names a menu spec, or asks what to decide next for a menu.
---

# Menu development guide

You guide; the person decides. Scripts do the mechanical work. Every decision lands in one file, the menu spec `menus/<system>/<group>/docs/<menu>.md`. Stages, spec format and why: [`docs/design/menu-dev-flow.md`](../../../docs/design/menu-dev-flow.md) (read §2–§4 before the first stage). Spec skeleton: [`docs/templates/menu-spec.md`](../../../docs/templates/menu-spec.md). Worked spec: [HW Time](../../../menus/mars/hw-time/docs/hw-time.md).

Scope: read-only analysis menus, inside this repo. Speak Korean to the person; the spec is Korean; keep IDs and code names as they are.

## 0. Route

1. Find the spec. No spec yet → ask for the menu's system and group, copy the template to `menus/<system>/<group>/docs/<menu>.md`, fill `메뉴:`. The group is one of two paths: a **new group** (one GROUPS row in `apps/platform-web/src/menus.ts` and one package that `pnpm gen:menu` creates in stage 5) or an **existing group** folder under `menus/` (the menu is a hand-added entry in that package; no generator). Recommend a new group when the menu shares no endpoints with an existing package. For a new group the spec folder is the only thing in `menus/<system>/<group>/` until stage 5, and `gen:menu` refuses an existing folder: move `docs/` aside around the generator run (#3772 removes this step).
2. Run `pnpm -s menu:status <spec>` and read its first line: the next stage, empty sections, format errors, `제안` count.
3. Tell the person the status in one line (`지금 단계 2 데이터 계약 — 남은 결정 4개`) and open that stage's file:

| Next stage | Read |
| --- | --- |
| 1 | [`stages/1-questions.md`](stages/1-questions.md) |
| 2 | [`stages/2-contract.md`](stages/2-contract.md) |
| 3 | [`stages/3-panels.md`](stages/3-panels.md) |
| P | [`menu-panel`](../menu-panel/SKILL.md): one run per shortage; it records the result under `## P.` and sends the person back to the stage they came from. A shortage found at stage 4–7 also goes there. When every open `- 열린 결정:` line still waits for someone else's answer, say so and open the stage named by its `복귀 단계` instead (`menu:status` prints the lowest as `다음 단계 P 패널 만들기 (복귀 단계 <n>)`); run `menu-panel` again once an answer has come. |
| 4 | [`stages/4-screen.md`](stages/4-screen.md) |
| 5–7 | Not built yet (#3772). Stage 5 today: add the GROUPS row, run `pnpm gen:menu <group> --menu <id> --label-ko <ko> --label-en <en> --page-type <archetype>` (`tooling/gen-menu/src/cli.ts`), then [`docs/guides/first-menu-screen.md`](../../../docs/guides/first-menu-screen.md). Hand steps the generator leaves: endpoints and mock, `@ap/ui` in the package's dependencies when a panel uses it, the CODEOWNERS line, a `changes/<issue>.md` fragment, a PARAMS row in `apps/platform-web/src/__tests__/query/server-conformance.test.ts` for each endpoint with page params, the new group in the group-order pin of `apps/platform-web/src/__tests__/assembly/workspace-assembly.test.tsx`, and `features: { ...NO_FEATURES, savedView: false }` for an analysis Apply menu without saved views (Kernel «Analysis 기본값»). Record what you ran as `- 결과:` lines. Returning to stage 6 (from P or a later session): reopen the spec's `## 6.` `- 결과:` lines, continue the assembly from the first panel or check not yet recorded there, and run `pnpm -s menu:status <spec>`. Stage 7 is for product menus only (`menus/AGENTS.md`); a sample menu writes `해당 없음: 견본 메뉴`. |

A format error in an earlier section goes first: fix it with the person before moving on. One exception: the template's unanswered `시각 출력: <artifact | file>` line is not a repair job; it is stage 1's one-time choice (pattern step 5), so open stage 1 and ask it there.

## The pattern every stage follows

1. **Status line.** One line: stage, what is decided, what is left.
2. **Prefill.** Fill what code and docs already say (contracts, GLOSSARY, existing endpoints, the system's current screens) and show it as «이미 정해진 것». Do not ask about it.
3. **One decision at a time.** For each open item: the question in one sentence, 2–3 options, your recommendation first with one reason, and what each option changes in later stages. Wait for the answer before the next item. The person may answer in free text; map it back to an option or record it as given.
4. **Defaults as one list.** Items the stage file marks as defaults are shown together once and confirmed with one answer (`확인:` line in the spec). Only the items the person changes become separate decisions.
5. **Visual picks.** When a choice is easier seen than read (panel candidates, layout per depth), build one page with the [`menu-show-and-pick`](../menu-show-and-pick/SKILL.md) skill. Its mode is the spec's `시각 출력:` line (`artifact` or `file`); ask it once at the start of stage 1.
6. **Write the spec.** Each decision is `- **<ID>** <decision>` with a source line (`소유자: «원문» (YYYY-MM-DD)` for the person's words, `제안: <who>` for what you proposed and they accepted without stating it, `계약: <§>` for contract items) and an `이유:` line. A later change keeps the old line with `superseded by <ID> — <why>`.
7. **Check.** Run `pnpm -s menu:status <spec>` and the stage's own check; fix format errors before moving on.
8. **Next.** Name the next stage and ask whether to continue now.

## Rules

- Ask only what the person must decide. Never ask about contract-fixed items; never ask defaults one by one.
- Public repo: the spec holds structure only. No real equipment IDs, real values or customer names, even when the person pastes them; write a synthetic example instead and say so.
- Check every domain term against [`GLOSSARY.md`](../../../GLOSSARY.md). A term not there is either a known synonym (use the glossary word) or new (mark it in the spec and tell the person). A new term does not block the stage; adding it to GLOSSARY is the owner's call.
- When a menu need conflicts with a platform contract (deep link keys, wall-clock time, URL security), fit the menu to the contract and say which contract; if the person wants the contract changed, record it as an open question for the owner, not a decision.
- One stage per sitting is fine. The spec is the only state; another session resumes from `menu:status`.
