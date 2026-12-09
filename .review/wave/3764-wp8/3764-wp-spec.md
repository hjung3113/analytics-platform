## 입력·수정 UX 원칙과 고칠 목록 (advisor, 2026-12-09) — v0.61 마지막 범위의 사양

소유자 2026-12-09 «ㅇㅋ»: §5 Q1–Q7 모두 추천대로 결정. 아래 문서가 사양이며 WP-0이 계약 문서·ADR로 옮긴다.

<details><summary>전문</summary>

# Input and edit UX: principles, decisions and fix list (v0.61, #3764)

Advisor output. Judged on the end result for users only; effort and PR count were not weighed.

Inputs read: `.review/v061/input-edit-ux-research.md` (research), the live audit of 96 write flows (ids `flow-*`, `homeops-*`, `logtools-*`, `savedview-*`), `.review/wave/3764-rich-inline-design.md` (lane draft), the rich-content allowlists, `packages/sdk/components/src`, `@ap/ui` forms/feedback, and the `FormLayout` rule (DESIGN.md «입력 폼 화면», commit 605769b95 / #3929; that commit is not in this checkout's `main`, I read it from the commit).

Not verified here: captures were not opened (the audit text was enough); `useTableTransfer` copy behaviour, whether a browsable log Source listing exists, and whether VOC/Task mentions already produce notifications were not read from code. Each is marked where it matters.

## 0. The diagnosis in one paragraph

The product has most of the parts (rich editor, `UndoToast`, `DirtyConfirmation`, `useUnsavedGuard`, `useSessionDraft`, `useValidatedSubmit`, `Button.disabledReason`, `StatusChangeControl` with per-target reason, `AccessRequestEntry`, `FileAttachmentRegion`, `FormLayout`). What is missing is one place that composes them, so every screen wires its own subset: 5 unsaved-change behaviours, Cmd+Enter nowhere, undo on one screen, two required marks, rich text decided per surface name. The rich-text limits are the clearest case: the allowlist is keyed by surface (`voc-description` has tables, `comment` does not) with no security, integrity or accessibility reason for the difference, which is exactly what the root AGENTS.md forbids for SDK constraints. The fix is therefore few new pieces, each owning one behaviour for every screen, plus enforcement so a new screen cannot opt out by accident.

## 1. Principles

Twelve rules. «Default change» says whether an existing SDK default or public contract changes (owner approval needed, see §5).

| # | Rule | Reason | SDK piece that enforces it | Default change |
| --- | --- | --- | --- | --- |
| 1 | **Existing values are edited where they are read.** No «수정» button that opens a drawer or modal with a copy of the record. Forms are for creating. | The user keeps the record, its comments and its evidence in view; one click fewer per edit; owner complaint 2. | New `InlineEdit` family in `@ap/components` (§2.1). | No (new piece); the menus change. |
| 2 | **Short fields save by themselves, long text saves when told.** Text/number/date: Enter or blur saves, Esc cancels. Select/person/toggle: saves on choice. Rich body: «저장»/«취소», Cmd/Ctrl+Enter saves, blur never saves or closes. Explicit and auto save are never mixed inside one form. | Blur-save on a long body loses or publishes half-written text (Jira's oldest complaint); a save button on a single select is a wasted click (flow-10). | `InlineEditField`, `InlineEditBody`. | No. |
| 3 | **One document format for everything people write.** Bodies and comments get the same feature set: tables, headings, lists, checklists, quote, code block, link, image, attachment reference, mention. A narrower set exists only where the reader is outside the working group, and the contract states that reason. | A limit without a reason is the «막아 둔 것» the owner named; users cannot predict where a table will survive. | One `document` allowlist that the internal surfaces share (§2.2); toolbar density is a declared presentation option, not a security list. | **Yes** (`comment`, `internal-comment` widen). |
| 4 | **The spreadsheet is a first-class source and destination.** Pasting cells (TSV or HTML table) makes a table or fills rows; copying a table or selected rows yields TSV that pastes into Excel cell by cell; Cmd/Ctrl+Shift+V pastes plain text. Too large to be a table becomes an attached file with preview, never an error. | Raw logs are TSV `.txt` and users move between Excel and the product constantly; owner complaint 3. | `RichEditor` table paste, `PastedRowsInput` (new), `FilePreview`/`PlatformDataTable` copy. | Paste-to-table default on for table-capable surfaces: **yes** (additive). |
| 5 | **People never type what the system knows.** No UUID, Actor ID, SW ID, slug, hash, path or delimiter typed by hand. People are picked by name, objects by name, files by attaching; hashes are computed; slugs are derived and editable; a raw id never appears as a label or accessible name. | Typed keys fail on format, cannot be recalled, and leak storage into the UI (homeops-18, logtools-01/03/10, flow-20/21). | `PersonPicker`, `EntityPicker`, `FileSourceInput`, `DerivedKeyField` (new, `@ap/components`). | No. |
| 6 | **Ask only what the system cannot work out.** Preselect from the current Scope/Context and the opener; auto-select a single option; default dates; ≤4 choices are radio cards, not a select. | Create flows cost 6–13 clicks mostly on values the screen already had (flow-17/18/16/12, logtools-06). | `FormSurface` `defaults` contract + review rule; no new widget. | No. |
| 7 | **Nothing is dead.** A primary button is never inert: pressing it validates, moves focus to the first thing to fix and says so next to that field. A control that is blocked by state shows the reason in text before the press; a blocked option shows its own reason; a control the user can never use is hidden unless access can be requested, in which case the request is offered in place. Server refusals land at the field, and the client checks first whatever the server would refuse. | Today «답변 공개» is silent while «거절» fails with HTTP 422, inside the same product (flow-02, homeops-32/35). `disabled` controls are unreachable by keyboard and tell nothing (a11y). | `useValidatedSubmit` (exists), `Button.disabledReason` (exists; rendered with `aria-disabled` so it stays focusable), `AccessRequestEntry` (exists, gains `returnTo`). | **Yes** (submit buttons stop being `disabled`). |
| 8 | **Undo where the action can be reversed; confirm only where it cannot.** Reversible actions run at once and report with «되돌리기». A confirm dialog is kept for irreversible or other-people-affecting actions, names the object and consequence, and labels buttons by outcome. One gate per action: a required reason is the confirmation; never reason + dialog, never checkbox + dialog. | Confirmation on routine work trains «예»; silence leaves mistakes unnoticed (homeops-09 archived the wrong row). | New `useActionOutcome` over the existing `UndoToast`; `AlertDialog` for the rest. | No (new piece). |
| 9 | **Every write answers once, in the same way.** While saving, the pressed control shows progress and cannot fire twice; on success one toast that closes itself (with «되돌리기» and/or «열기» when they apply); on failure the input stays and the error sits where it can be fixed, never only in a toast. After creating, the user stays where they were. | Saves take 1.5–3 s with no sign; toasts stack to three or are missing; create throws the user onto another screen (flow-08, homeops-18, logtools-01). | `FormSurface` (pending state), `useActionOutcome` (toast policy). | No. |
| 10 | **Unfinished work is never lost silently and is asked about in one way.** Clean surface: Esc, ✕, outside click and navigation close at once. Dirty form: the same single prompt on every exit path. Long text (bodies, comments, replies) is also kept as a local draft per person and record and restored with a notice. Every save carries the version it was based on; a stale save is refused with the text kept. | Five behaviours today, including silent discard (logtools-01/02) and inert Esc (flow-01, homeops-05). Jira's local drafts overwrote newer edits because they had no base version. | `FormSurface` (composes `useUnsavedGuard`, `DirtyConfirmation`, `useSessionDraft`). | **Yes** (prompt copy and Esc behaviour unify). |
| 11 | **The keyboard contract is the same on every write surface.** Opening an input surface focuses its first field. Enter submits a single-line form (IME-safe). Cmd/Ctrl+Enter submits from any multi-line field. Esc cancels the topmost layer only. The shortcut is shown on the submit control. | Cmd+Enter works nowhere (P1); focus lands on ✕ (P4); power users repeat these flows all day. | `FormSurface`, `RichCommentComposer`, `InlineEditBody`, `StatusChangeControl`. | **Yes** (additive key handling and first-field focus). |
| 12 | **A reason is demanded only when the reason is the record.** Required for refusing, cancelling, revoking, reopening, disputing, self-approving. Optional (one collapsed line) for routine forward steps and for content edits; the system records who, when and what changed without asking. Repeated work on many rows is one selection, one action, one shared reason. | A mandatory reason on every routine step is the largest per-action cost in log-dev and permissions (logtools-02/14/15, homeops-22: 12 steps for 3 revokes). | `StatusChangeControl` `reason: 'required' \| 'optional' \| 'forbidden'` (exists; menus declare), `BatchActionBar` (new, on `useTableSelection`). | Item revise contract: **yes**. |

Enforcement (owner rule «a rule is real only when CI enforces it»): §3 WP-14 turns rules 3, 5, 7, 10, 11 into lint rules and one write-surface contract spec.

## 2. Decisions on the contested items

### 2.1 In-place edit vs drawer, per record type

The surface rule, one line each:

- Edit an existing value: **in place** on the detail (page or the detail panel).
- Create with up to about 5 short fields and nothing to look up: **dialog**; one or two fields: popover or inline row.
- Create with long text or a need to read the page behind: the **non-modal detail panel in its «new» state**, or a `FormLayout` page when it is multi-step or must be linkable.
- A decision that needs input (refuse with reason, status with note): **anchored inline panel** (`StatusChangeControl`), not a drawer and not a dialog on a drawer.
- Irreversible confirmation: `AlertDialog`.
- Never a dialog on a dialog, never a drawer on a drawer (flow-05, logtools-07, flow-23).
- One task, one surface everywhere (permission group: homeops-15 vs -23).

`InlineEdit` behaviour (decided):

- Entry: click on the value (not on a link, mention, attachment or while text is being selected), or Enter/F2 when focused, or the pencil that appears on hover and focus. Read view and edit view share box metrics so nothing jumps.
- No edit right: plain text, no hover box, no pencil.
- Body: explicit save, Cmd/Ctrl+Enter, blur keeps it open, Esc closes at once when unchanged and asks «변경 내용을 버릴까요? [계속 작성] [버리기]» when changed; local draft restored with «이전에 작성하던 내용을 불러왔습니다. [버리기]».
- Conflict: text kept, message «다른 사람이 먼저 수정했습니다.» with «최신 내용 보기» (side by side), «내 내용 복사», «내 내용으로 저장» (explicit re-save on the new version).
- Three forms of one piece: `InlineEditField` (short values), `InlineEditBody` (rich), `InlineEditList` (rows added, edited and removed in the list, e.g. evidence rows). The piece takes `canEdit`, a renderer and `onSave(value, { baseVersion })`; audit and versioning stay in the menu's existing write path.

| Record | Decision |
| --- | --- |
| 기술 Item (log-knowledge) | Title and the four body fields in place, field by field; evidence rows in place (`InlineEditList`); attachments already in place. `ItemWriteDrawer` remains for «등록» only, with rich fields (logtools-13). |
| VOC | Title and description in place in the detail; `EditDescriptionModal` removed (flow-05). The auto-inserted «화면 정보» block leaves the body and becomes a property. Who may edit: §5 Q5. |
| Finding, Task, Task 요청, 마일스톤, 반복 VOC | Every property in place; person and status save on choice with «되돌리기» (flow-10, flow-14, homeops-10/12: 우선순위·마감일 become editable). Summary / 요청 근거 / 결과 / 목적 are rich bodies. |
| 개선 아이템 | 문제 and 조치 in place as rich bodies; 조치 written at creation is the same field the status change asks for, shown prefilled (homeops-19). |
| 공지 | Create in a dialog; edit in place in the detail pane (homeops-02); body is a rich body. |
| 개발 건 (log-dev) | 담당 · SW · 목표일 in place in the header strip (logtools-04); stage move is an anchored `StatusChangeControl`, not a drawer (logtools-02/05). IA stays with #3933. |
| 저장된 뷰 | Name in place in the row (F2 / double-click / menu), same in both places it appears (savedview-02, flow-07). |
| 권한 그룹, 부서 규칙, 토큰 | Create in one surface per task (dialog). Values that depend on each other keep a form with one save. |
| 흐름 정책 (thresholds) | Stays a form with a save bar: the values are validated together (flow-22). Remove the second «완료» step. |
| 설문 | Builder stays a page with explicit save; options add on Enter (flow-18). |

### 2.2 Rich surfaces for bodies and comments

Decision: **two tiers, defined by who reads, not by which screen writes.**

- `document` (readers inside the working group): the current `voc-description` set (headings 1–3, lists, checklist, quote, divider, code block, table, details, table of contents, image, attachment reference, bold/italic/underline/strike/code/link/highlight/colour) plus `mention`. Used by every body and every internal comment. `voc-description`, `internal-comment` and `comment` resolve to it.
- `external` (reader outside the working group: `public-update`, `reporter-reply`): stays narrower, with the reason written in the contract (no mention: names of internal people; attachments and links per the existing public-body policy). Whether it gains tables and code blocks: §5 Q6.
- The allowlist is the security boundary and there is one. What differs per place is **presentation**, declared by the menu: `toolbar: 'full' | 'compact'` (a comment shows B, I, code, list, link, table, attach, @; everything else is reachable by markdown shortcut and the `/` menu), and capabilities that need a provider (`mention` needs a people source and a notification path; `image`/`attachmentRef` need an attach handler). No provider, no button; the format itself is not narrowed.
- I do not take the draft's `item-body` + `comment-rich` pair as the end state: it adds a third and fourth list to keep in parity on three sides (SDK, feature/shared, contracts) and leaves two comment tiers for menus to choose between with no reason for the lower one. The names are also domain names in an SDK list. If the owner declines the default change (Q1), the fallback is one opt-in surface named `document` used by both bodies and comments, with `comment` left as is.

Editor behaviour (all surfaces): markdown shortcuts while typing, `/` insert menu, URL pasted over a selection makes a link, image by paste/drop/pick with the limit stated, spreadsheet paste (2.3).

Storage (take the draft's plan, with two changes):

- Per prose field a jsonb `*_rich` column; the existing `text` column stays as the extracted plain text, filled on every write, so search index, excerpts and derived drafts keep working. Old rows are read as paragraph documents when `*_rich` is null; revisions the same way.
- Change 1: plain-text extraction of a table writes a **tab between cells and a newline between rows** (not a space). Search still tokenises, and the extracted text is itself valid TSV.
- Change 2: the same column pair and the same two helpers are used for every record that gains a rich body (Finding summary, Task fields, milestone purpose, notice body, improvement item), not designed again per feature.
- Limits stay (50 KB, 5000 nodes, depth 32; reason: denial of service, already stated). A paste that would exceed them is offered as an attachment (2.3).
- Mentions: validation reuses `apps/platform-api/src/lib/rich-content/mentions.ts`; the picker lists only people who can read the record and only they are notified (reason: a notification to someone without access leaks the title).
- Comments: edit and delete own comment from its menu, «수정됨» marker with history, Cmd/Ctrl+Enter, draft kept.

### 2.3 Spreadsheet in and out

- Paste into a rich field: HTML `<table>` or tab/newline text becomes a table; ragged rows are padded; nothing is guessed about headers (table bar offers «첫 행을 머리글로»). A single line with no tab stays text. Cmd/Ctrl+Shift+V pastes plain.
- Over the size limit: «붙여넣은 표가 큽니다(1,240행). 파일로 첨부할까요? [파일로 첨부] [일반 텍스트로 붙여넣기]». The file is a `.tsv` attachment shown with `FilePreview`, where rows can be cited (`RowReferenceChip` exists).
- Copy out: selecting cells of a rendered table, a «표 복사» button on the table, selected rows of `PlatformDataTable`, and selected rows of `FilePreview` all put TSV in `text/plain` (plus an HTML table), so Excel receives cells.
- Paste into structured multi-row inputs (Round samples, investigation files, catalog import, permission lists): `PastedRowsInput`, a small grid that accepts a pasted range, shows row-level errors before anything is saved, and can also be typed in cell by cell. This generalises the one flow the audit praised (logtools-12).

### 2.4 Change-reason prompts

Decision: **B, per field, with history grouped for reading; A is not taken.**

- Saving a field makes a revision. «변경 사유 (선택)» is one collapsed line beside «저장». Left empty, the revision records an automatic summary («관찰 사실 수정», «표 1개 추가»). Who, when and the diff are always recorded.
- The history view groups consecutive revisions by the same person within a short window into one entry for reading. Stored revisions stay immutable.
- Why not A (one reason per edit session): it brings back an edit mode with a page-level save, which is what rule 1 removes. Why not C (typo detection): a rule users can game and cannot predict. D (published only) is unnecessary once the reason is optional.
- A reason stays **required** where it is the content of the decision: 반려, 거절·명시적 거부, 권한 회수, 개발 건 취소, 요청 취소, 다시 열기/단계 되돌리기, «이견 있음», 본인 승인. It becomes **optional** for forward stage moves (logtools-02), «관찰됨»/«조사 중»/«해결됨» (logtools-14/15), 보류, 조치 불필요 (optional reason + undo, flow-27).
- This changes the Item revise contract (reason required, ≤500): §5 Q2.

### 2.5 Undo vs confirm

| Action | Decision |
| --- | --- |
| Status, assignee, priority, date changes; board drag; 보류; 조치 불필요; 반복 VOC 확정·VOC 제거; 숨기기; 알림 읽음·보관; 즐겨찾기 | Immediate + toast «‘할 일’로 옮겼습니다. [되돌리기]» (flow-10/14/15/19/24/27, homeops-08/09/10). |
| 공지 삭제, 나만 보는 저장된 뷰 삭제, 대기 중 검증 요청 취소, 내 권한 요청 철회 | Immediate + undo; needs a server-side restore (soft delete or inverse call). Client-side delayed commit is not used: closing the tab would drop the write (integrity). (homeops-03, flow-07, homeops-33, savedview-03, logtools-07) |
| 공유된 뷰 삭제, 토큰 폐기, 설문 시작·종료, Revision 게시, EV Template 승격, Round 열기 | Confirm dialog stays: irreversible or other people lose something. Submit labelled by outcome («Round 열고 샘플 고정»). |
| 권한 회수, 반려, 거절, 개발 건 취소 | Required reason is the single gate; the second dialog goes (homeops-22). Buttons «돌아가기» / «권한 회수», never «취소» / «권한 취소». |
| 토큰 값 닫기 | One gate: copy button + «완료» with the warning text; checkbox and final dialog go (homeops-16: 7 → 4). |

Toast policy: success closes itself (about 4 s; 8 s when it carries «되돌리기»; paused on hover/focus as `UndoToast` already does), at most two visible, errors never toast-only.

### 2.6 Unsaved-change protection

- One prompt, one wording, for every dirty form on every exit path (Esc, ✕, outside click, row switch, route change): «작성 중인 내용을 버릴까요?» [계속 작성] [버리기]. Reload/tab close uses `beforeunload`.
- Clean surfaces close at once on Esc. Esc is never inert.
- Long text is additionally drafted (rule 10), so the prompt is about the form, and a crash or reload does not lose a body or comment.
- Covers the unguarded ones: 설문 응답 (homeops-07), 개발 건 서랍 (logtools-01/02), import wizard (logtools-12).

### 2.7 Cmd/Ctrl+Enter

On by default in `FormSurface` (every dialog, panel and page form), `RichCommentComposer`, `InlineEditBody`, `StatusChangeControl`. Not a per-screen option. Hint on the submit control via the existing `KeyboardShortcut`. IME composition is respected (`useImeEnterGuard`).

### 2.8 Disabled-with-reason vs fail-on-click

Decided as rule 7; neither of today's two patterns survives as is.

- Submit/primary: always pressable (only an in-flight submit blocks it). Press → validate → focus first invalid field → message under the field that names the field and the fix («종료 일시를 선택하세요», not «필수 항목입니다»). Three or more errors also get a summary. Browser validation off everywhere (flow-07, homeops-33).
- A single-field composer may dim its send button while empty, but it stays focusable and a press focuses the editor with the message.
- Non-submit actions blocked by state: `disabledReason` visible in text («저장 후 게시할 수 있습니다»), reachable by keyboard. Options blocked in a list each carry their reason (flow-04 «차단됨», flow-22 «잠김»).
- Field marks: one mark, text «필수», on required fields; optional fields unmarked; `aria-required` always (§5 Q3).
- Validation timing: on submit; once a field is invalid it re-validates as it is fixed and its error clears on input (homeops-25).

### 2.9 Technical keys typed by hand

| Today | Replace with |
| --- | --- |
| 담당 Actor ID (UUID), 귀속 Actor radio named by UUID | `PersonPicker`: search by name, shows name and department; single option preselected (logtools-01/04, homeops-25) |
| SW ID | `EntityPicker` over SW versions by name (logtools-01/04) |
| 개선 아이템 대상 «외부 키» | Target search on the existing `TargetPicker` source; raw key entry removed (homeops-18) |
| 슬러그, EV Template ID, 카탈로그 코드 | `DerivedKeyField`: derived from the name, shown under «고급», editable, rule violations named at the field; non-ASCII names get a generated key (flow-20/21, logtools-11/18) |
| 샘플 위치 + SHA-256, «경로⇥SHA» textarea | `FileSourceInput`: attach or drop files, hash computed by the system; for files that must stay on a registered Source, pick from that Source's listing. Several at once via `PastedRowsInput` only for values that are not keys. (logtools-03/10; Source listing availability not verified, settle in #3933) |
| Raw ids as row labels and accessible names | Human identifier everywhere: name, or «모델 · Round · 요청 시각» (homeops-26/30/35, flow-25, logtools-06) |
| Native date inputs (`mm/dd/yyyy`) | `DatePicker` from `@ap/ui`, YYYY-MM-DD, quick chips «+1일 / +7일 / +30일» (homeops-01, logtools-01, flow-16) |

## 3. Fix list (work packages)

Order: WP-0 → foundation WP-1…8 (1–4 and 5–8 can run in parallel) → menu packages WP-9…13 → WP-14 enforcement lands with the foundation and tightens as menus migrate. «Owner» = needs an owner decision before start (see §5); «Gate A» = new visual SDK component, so a `?variant=` prototype and Artifact confirmation by the root AGENTS.md UI rule.

### Foundation (SDK)

**WP-0 Contract text.** Write §1–2 into `docs/contract/components.md` (input and edit contract), DESIGN.md «입력 폼 화면» (surface rule, required mark, toast policy) and one ADR. Owner: Q1–Q4 answered first. Acceptance: every later WP cites a contract section; `pnpm docs:links` passes.

**WP-1 `FormSurface` (`@ap/ui`).** One wrapper/hook used by Dialog, Sheet, detail-panel forms and `FormLayout` pages: dirty tracking, the single prompt on all exit paths, Esc, first-field focus, Enter / Cmd+Enter submit, pending state with double-submit guard, `useValidatedSubmit`, optional local draft. Fixes P1, P2, P4, P11: flow-01/02/03/05/08/12/13/16/23, homeops-01/02/05/06/07/11/13/16/18/23/35, logtools-01/02/07/08/11/12/13/14. Acceptance: on every migrated surface Cmd/Ctrl+Enter submits (network write observed), focus starts in the first field, clean Esc closes, dirty Esc/✕/outside/route change shows the same prompt, a second press during save sends nothing. Owner: Q4. Depends: WP-0.

**WP-2 Validation, marks, copy.** Required mark default, field-named messages, error summary at ≥3, server error mapping at the field, `noValidate`, particle helper for names in messages («모델을(를)», «설문로»), `DatePicker` in place of native date inputs. Fixes P5: flow-07/09/11/16/23, homeops-01/07/13/18/25/33/35/36, logtools-01/04/10/11/18. Acceptance: no browser-language bubble anywhere; every required-field message names its field; flow-23 empty submit shows errors; the 409 duplicate in homeops-36 shows at the permission with a link to the pending request. Owner: Q3.

**WP-3 `useActionOutcome` (`@ap/components`).** One call for the result of a write: success toast, optional undo, optional «열기», auto-dismiss, stack cap; refuses to be the only carrier of an error. Fixes P3: flow-02/05/07/10/11/13/14/15/19/20/21/22/24/27, homeops-03/08/09/10/17/22/33, logtools-01/02/04/05/07/11/17/18, savedview-03. Acceptance: each listed write shows exactly one toast that closes itself; each action in §2.5 rows 1–2 can be undone from the toast and the undo is a server write; no toast remains after 10 s without hover/focus. Depends: restore endpoints for the row-2 actions (Q7).

**WP-4 Never dead.** Submit buttons pressable (`aria-disabled` + reason, not `disabled`), per-option block reasons, `AccessRequestEntry` on every permission wall with `returnTo`, «여기서 만들기» option in pickers that returns with the new item selected, reviewer reason shown to the requester. Fixes P6, P8: flow-02/04/18/22/27/28/29, homeops-11/15/23/24/32/34/35/37, logtools-03/08/09/10/18/19/22. Acceptance: no control in the audited flows is silent when pressed or focused; homeops-24 completes without leaving the rule form (8 clicks → at most 4); after logtools-08 the user is back on the blocked screen; a refused requester sees the reason and «다시 요청». Owner: Q4 (submit default).

**WP-5 `document` format and editor.** One allowlist on the three sides (SDK copy, `packages/feature/shared`, `@ap/contracts`) with the parity test extended; toolbar density option; markdown shortcuts, `/` menu, link-on-paste; table paste and plain-paste escape; over-limit → attach; table plain-text extraction with tab/newline; table copy as TSV. Fixes owner complaints 1 and 3 at the root; base for P12. Acceptance: a 30×8 Excel range pasted into an Item body, a comment and a VOC description gives the same 30×8 table; copying it back pastes into Excel as 30×8 cells; a 2,000-row paste offers attachment; documents stored before the change render unchanged; server rejects exactly what the client rejects (parity test). Owner: Q1 (contract change). Depends: WP-0.

**WP-6 `InlineEdit` family (`@ap/components`).** As decided in §2.1, including draft, conflict and no-edit rendering. Gate A (new visual component): prototype on the real Item detail and VOC detail, 2–3 variants of the affordance only (hover box + pencil; pencil only; always-visible subtle edit link); behaviour is fixed by this document. Acceptance: click on text enters edit, click on a link navigates, selecting text does not enter edit; keyboard entry and exit work; a stale save keeps the text and shows the three choices; a read-only user sees no affordance. Depends: WP-5 (body), WP-1 (shared guard/keys).

**WP-7 Pickers and derived keys.** `PersonPicker` (promote `usePeopleSearch` from saved-view), `EntityPicker`, `DerivedKeyField`, `FileSourceInput`. Fixes P7: homeops-18/25/26/30/35, logtools-01/03/04/06/10/11/18, flow-20/21/25. Acceptance: no audited form has a field whose valid value is a UUID, hash, path or slug that the user must type; no accessible name is a raw id. Gate A applies to any picker exported as a new visual component.

**WP-8 `PastedRowsInput` and `BatchActionBar`.** Grid paste with row-level dry run; batch bar on `useTableSelection` with one shared reason, per-row permission check and a list of partial failures. Fixes P10 and complaint 3 for structured input: logtools-03/10/12, homeops-08/22/29, logtools-25. Acceptance: three revokes are one selection + one reason (12 steps → 4); «모두 읽음» exists; a pasted range of sample rows shows per-row errors before save; logtools-12 with no rows to review goes from «검사» straight to the summary. Gate A.

### Menus

**WP-9 기술 Item (log-knowledge).** `*_rich` columns and migration for the four body fields, in-place edit of title, bodies and evidence rows, rich create form, comments on the `document` format with mentions and edit/delete, optional reasons per §2.4. Fixes logtools-13/14/15/23. Owner: Q2 (reason contract), Q7 (comment edit history, mention notification). Depends: WP-5, WP-6, WP-3. Acceptance: editing one body field is click → type → Cmd+Enter with no drawer and no mandatory reason; search finds text inside a table cell; an old revision renders as before.

**WP-10 VOC.** In-place title/description; «화면 정보» out of the body; the automatic «담당자 답변 작성» modal after triage becomes a toast action «신고자에게 답변하기», and the prefilled public text is never sent without the handler opening it (flow-06); status change without a forced public body where policy allows (flow-04); composers on WP-1 keys and drafts (flow-02/03, homeops-06, «답변/답장» one word); create defaults from Scope and «VOC 열기» in the toast (flow-01, homeops-05). Owner: Q5, Q6; the triage change alters a menu flow, so it goes out with a before/after capture and is recorded under Decisions. Depends: WP-1, WP-3, WP-5, WP-6.

**WP-11 Flow records** (Finding, Task, Task 요청, 마일스톤, 반복 VOC, 개선 아이템). In-place properties with save-on-choice and undo; rich prose fields; stay in place after create with «열기» (flow-08/24, homeops-18); summary prefilled from the VOC (flow-08); approve and «Task로 전환» in one step with the option to stop at approval (flow-12); announced result when the panel moves to the next request (flow-13); milestone defaults (flow-16); cluster create opens the VOC picker directly (flow-23). Fixes flow-08…16, 23, 24, 27, 28, homeops-10/11/12/18/19. Depends: WP-1, 3, 5, 6, 7.

**WP-12 Home and operations.** 공지 (rich body, in-place edit, undo delete, default end date: homeops-01/02/03); 알림 (undo, bulk read, rows do not shift under the pointer: homeops-08/09/29); 토큰 (homeops-16/17/25); 권한 요청·검토·부여·그룹·부서 규칙 (system field shown from the start, decision block at the top, audit fields above the long list, scope chips per permission instead of N × scope rows, one surface for groups: homeops-13/15/20/21/22/23/24/32/35/36/37, logtools-08/25); 시스템 정책 (labels, confirm on «지정 0명»: homeops-26); 설문 (radio cards, Scope preselect, Enter adds an option, response draft: flow-17/18, homeops-07); 저장된 뷰 (one delete rule, rename in the row, Korean validation, what is being saved is visible: flow-07, homeops-33, savedview-01…04); 분석 영역·시스템 등록 (flow-20/21). Depends: WP-1…4, 7, 8.

**WP-13 log-dev input fixes** (principles only; IA stays in #3933). Pickers and dates in 개발 건 forms, one-click create with defaults (logtools-01), header facts in place (logtools-04), anchored stage move with optional reason and danger styling for cancel (logtools-02/05), «Round 열기» as a visible action with file attach instead of typed path and hash (logtools-03), single-choice auto-select and readable request names (logtools-06), undo for request cancel (logtools-07), investigation files by attach/Source pick and no literal-TAB format (logtools-10), catalog create closes with one toast (logtools-11). Depends: WP-1, 3, 7, 8; coordinate file handling with #3933.

**WP-14 Enforcement.** Lint (design-system rules in `pnpm lint`): no native `required` without `noValidate`; no form in a Dialog/Sheet without `FormSurface`; no `disabled` on a submit; no bare `<textarea>` for a field declared as prose; no native date input; no id-typed text field in menus. One write-surface contract spec (Playwright, main push first per the PR CI rule) that walks a declared list of write surfaces and checks rule 11 and rule 10 on each. Acceptance: breaking each rule in a fixture fails the matching check (mutation proof in the PR).

### Found by the audit but not input UX (report separately)

- logtools-16: preview DB lacks migration 0163 (environment).
- logtools-24: `analytics:view` cannot be requested or granted by any product flow; the wall offers a request that cannot succeed.
- logtools-19, logtools-22: no way to create a Model or a test dataset from the product; the empty states do not say where they come from.
- flow-25: 연결 관계 has status tabs for states nothing can set.
- flow-12: session user changed mid-audit (unexplained).
- flow-28: default triage tab opens empty while another tab has work.

## 4. What the owner's three complaints become

1. «표가 VOC에만 된다»: one `document` format for every body and comment (rule 3, WP-5, WP-9…12).
2. «수정 누르고 서랍»: in-place edit for every record (rule 1, WP-6, WP-9…13); the edit drawers and `EditDescriptionModal` are removed.
3. «엑셀과 오가며 쓴다»: paste makes tables and rows, copy yields cells, oversized pastes become previewable files (rule 4, WP-5, WP-8).

## 5. Owner questions

Only decisions that change a public default, a contract, or a domain rule. Each has a recommendation.

- **Q1. Widen the existing `comment` and `internal-comment` surfaces to the full `document` format, or add a new opt-in surface?** Recommend: widen. One format, no lower tier to choose by mistake; stored content stays valid because the change only adds. Cost of the alternative: two comment tiers stay and every menu must opt in.
- **Q2. Make the Item revise reason optional (automatic summary when empty), keeping it required only for the decisions listed in §2.4?** Recommend: yes. Contract change in the log-knowledge API.
- **Q3. Required mark: one text mark «필수» as the SDK default instead of `*` (and nothing on optional fields)?** Recommend: yes. Changes the look of every form at once.
- **Q4. Approve these SDK default changes as one batch: Cmd/Ctrl+Enter submits everywhere, input surfaces focus the first field, one unsaved-change prompt and wording, submit buttons are never `disabled`, spreadsheet paste makes a table.** Recommend: yes. All are additive for menus; none needs menu code to adapt.
- **Q5. Who may edit a VOC after it is triaged?** Today only the author, only while untriaged. Recommend: the author may edit the description until the VOC is closed, the handler may edit the title, every edit shows «수정됨» with history; the handler never edits the reporter's description (integrity of the reporter's statement).
- **Q6. Public bodies (`public-update`, `reporter-reply`): add tables and code blocks?** Recommend: yes for tables and code blocks (reporters paste from Excel too); keep mentions out and keep the current link/attachment policy.
- **Q7. Under «stability over features», are these in scope now: restore endpoints for undo (notice, private saved view, request cancel), comment edit/delete with history, mention notifications for Item comments?** Recommend: yes to all three; without the restore endpoints rule 8 falls back to confirm dialogs on exactly the low-risk actions.

</details>

