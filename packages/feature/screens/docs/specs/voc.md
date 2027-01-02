# VOC Frontend Implementation Spec

> Status: Decided. This spec describes the shipped VOC surfaces. The [VOC API](../../../../../docs/architecture/platform-api/api/voc.md) owns request and response contracts. [Routes and layout](../routes-and-layout.md) owns screen state. The host mounts the feature screens through the platform bridge. Token values are in `@ap/ui/styles/tokens.css` and `packages/feature/screens/docs/tokens.md`.
>
> Conflict resolution and UI authority: `docs/agents/feature-implementation.md` → Source Of Truth (authority follows subject; there is no universal ladder). The shipped UI is the authority for existing surfaces (FO ADR-0060); this spec records the as-built contract.

---

## 1. Header & Scope

### What this spec covers (Slice 3 VOC)

- **Create VOC** — the platform rail `VOC 등록` drawer (no standalone URL), including attachments dropzone, MS / AA pickers, `voc-description` rich editor surface.
- **VOC Inbox** — `/flow/inbox` list-first + RightDetailPanel, with the [Inbox queue tabs](../../../../../docs/product/features/04-voc-system.md#voc-inbox) in `ListToolbar`. Includes a single-select Analytics Area control, `<ListFilterButton>` and `<ListSortButton>`. There is no row selection or bulk toolbar: no batch VOC endpoint exists (`.planning/post-mvp-feature-backlog.md`, Slice 62). Inbox and My VOCs load `GET /vocs` in cursor pages of 50 with the shipped `더 불러오기` control; the cursor is never a URL key.
- **My VOCs** — the reporter side is the platform `소통 › VOC` menu (`/voc`, `/voc/:vocId`, `platform/my-activity`); see R-VOC-MY.
- **Triage Console** — `/flow/triage`, read and decide one VOC at a time: a 360 px queue, the text of the VOC with `유사 VOC 추천`, and the decision (severity-decide / owner-assign / AA-link / change summary) with the confirm button always in view. Optimistic mutation + 4-second undo toast. The `유사 VOC 추천` section always stands under the text, independent of the same-Managed-System peer count, because FO ADR-0034 candidates are workspace-wide.
- **VOC Detail Panel** — identity, triage block, description (TipTap read render), linked-execution section, linked-entity trail, public timeline, internal timeline, three-tab composer (Public Update / Reporter Reply / Internal Comment), Reporter-facing status change block, composer preview modal, sticky next-action footer.

### What this spec does NOT cover

These surfaces shipped in later slices and are governed by their ADRs plus the code itself — no separate frontend spec doc was ever written for them, so read the ADR and the route.

- **VOC Cluster** (`/flow/clusters`, `platform/voc/src/pages/FeatureClusters.tsx`) — shipped; FO ADR-0020 (shell), FO ADR-0031 (similarity). Screen: `packages/feature/screens/src/features/voc-cluster/`.
- **Finding create flow from VOC** (`POST /vocs/:id/create-finding` UI) — shipped in Slice 5. FO ADR-0024.
- **Task Request from VOC** (`POST /vocs/:id/request-task` UI) — shipped in Slice 6. FO ADR-0028.
- **Entity Links create UI** (free-form linking, bulk detach) — shipped in Slice 4. FO ADR-0023.
- **Attachment upload backend** — covered by the FO ADR-0011 abstraction.
- **Mobile / tablet layouts** — desktop-only per HANDOFF §11; basic responsive guardrails inherited from `AppShell`.
- **Permission Request in-product creation UI** — shipped as the request-access dialog (`RequestAccessButton`, `packages/feature/screens/src/components/request-access-button.tsx`). The review console is the platform menu `권한 요청 검토` at `/operations/permission-request-review` (`platform/access`).

### Upstream references

| Topic | Source |
|---|---|
| Product invariants | `AGENTS.md`, `docs/product/features/00-product-overview.md` |
| VOC system design | `docs/product/features/04-voc-system.md` |
| Domain shapes | `docs/product/features/01-domain-model.md`, `docs/product/features/15-data-contracts.md` |
| Routes / URL state | `packages/feature/screens/docs/routes-and-layout.md` |
| UI contract | `packages/feature/screens/docs/ui-design-system.md`, `packages/feature/screens/docs/component-inventory.md`, `packages/feature/screens/docs/interaction-patterns.md` |
| API contract | `docs/architecture/platform-api/api/voc.md` §VOC Create And Conversation Contract |
| Permission policy | `docs/product/features/09-permission-access.md`, `docs/architecture/platform-api/05-permission-policy.md` |
| Entity linking | `docs/architecture/platform-api/06-entity-linking-contract.md`, `docs/product/features/11-entity-linking.md` |
| Error envelope | `docs/adr/history/feedbackops/0012-error-code-contract.md` |
| Operational safety (rate-limit, idempotency, headers) | `docs/adr/history/feedbackops/0015-operational-safety-rate-limit-headers-migrations-idempotency.md` |
| Rich editor + attachment storage | `docs/adr/history/feedbackops/0002-use-wysiwyg-first-rich-content-editor.md`, `docs/adr/history/feedbackops/0011-rich-content-editor-and-attachment-storage.md` |
| Slice 2 locked decisions | `docs/adr/history/feedbackops/0019-slice2-review-followups.md` Sections A/B/D/E |
| Prototype operating rules | `docs/design/history/feedbackops-prototype/HANDOFF.md`, `docs/design/history/feedbackops-prototype/DESIGN-MAP.md` |
| Prototype visual baselines | `docs/design/history/feedbackops-prototype/screenshots/final-baselines/voc-inbox-detail.png`, `voc-triage-console.png`, `voc-new.png`, `voc-clusters.png` (+ `manifest.json` for `mustSurvive` contract) |
| Frontend module guide | `packages/feature/screens/AGENTS.md`, `packages/feature/screens/src/features/voc/AGENTS.md` |
| Backend layer rules | `apps/platform-api/AGENTS.md` (Tx union, tx-not-pool for mutations, snake_case at HTTP / camelCase in services) |

---

## 2. Route Matrix

The screens mount as platform menus in `platform/voc` (operator) and `platform/my-activity` (reporter). The URL column is the platform address. Optional params use the feature screen's own search keys; the bridge route tables in `packages/feature/bridge/src/feature/voc-routes.ts` map them to the menu's page keys: `selected` → `focus`, `filter.severity` → `severity`, `filter.reporterStatus` → `reporterStatus`, `filter.owner` → `owner`, `filter.analytics_area` → `area`; `q`, `tab`, `sort` and `managedSystem` keep their names. Every operator menu also carries `returnTo`.

| ID | URL | Page / component owner | Required params | Optional params | Panel | Loading | Empty | Success | Error | Permission |
|---|---|---|---|---|---|---|---|---|---|---|
| R-VOC-INBOX | `/flow/inbox` | `platform/voc/src/pages/FeatureInbox.tsx` → `<VocInboxScreen>` | none | `managedSystem=:msId\|all`, `selected=:vocId`, `tab=all\|mine\|untriaged\|high\|unassigned\|similar\|no-link\|no-task\|high-no-link` (bare Inbox defaults to `untriaged`), `filter.severity=…`, `filter.reporterStatus=…`, `filter.owner=assigned\|unassigned`, `filter.analytics_area=:areaId\|unset` (set from the toolbar's single-select `Analytics Area` control, whose options follow the actor's `voc.read` scope (`GET /me/permissions/scope`), including Admin denies: `전체 Analytics Area` clears it, `미지정` writes `unset`, archived areas read `· 보관됨`), `q=:text` (the box named `제목 또는 ID`), `sort=created_at:desc\|created_at:asc\|severity:desc\|severity:asc\|reporter_facing_status:asc` | `<VocDetailPanel>` when `selected=` resolves | Skeleton rows (10) in `<VocList>`; detail panel skeleton sections | "큐가 비었습니다" with the existing create action. Unfiltered Mine shows "직접 담당한 VOC가 없습니다" after a successful read. Search and filter results retain their empty states. | — | Toast on list fetch fail; `<ErrorState>` row with retry | If actor has no VOC read capability for any MS in scope and the 403 carries no `requestable_permission` → render `<PermissionBlockedPanel state="blocked_not_requestable">` instead of the list, with a `My VOCs` link to the `소통 › VOC` menu (#562). A permission denial clears cached VOC reads and navigation counts and clears the selected record, closing the detail drawer. A 403 naming one Managed System offers the hosted request link only after the point permission check confirms that System is requestable. A targetless `voc.read` denial shows System-selection guidance until the permission check confirms the selected System is requestable. The confirmed selection opens the exact-target dialog. |
| R-VOC-MY | `/voc`, `/voc/:vocId` | `platform/my-activity/src/pages/MyVoc.tsx` (`PublicVocListScreen` + `VocReadingPane`), `VocDetail.tsx` | none | page keys `q`, `status`, `sort`, `focus`, `mine`, `system` (`/voc`); `returnTo` (`/voc/:vocId`) | reading pane for `focus` | — | — | — | — | `voc:view` (every signed-in actor). A feature link `/vocs?view=my` opens `/voc`, and `/vocs?view=my&selected=<uuid>` opens `/voc/<uuid>` (`packages/feature/bridge/src/feature/voc-links.tsx`); the menu's own behaviour is in its code and ADR-0110. When the focused control inside the reading pane or the full-page detail goes away and nothing else has taken the focus, the detail region that stays on screen takes it. |
| R-VOC-TRIAGE | `/flow/triage` | `platform/voc/src/pages/FeatureTriage.tsx` → `<VocTriageScreen>` | none | `tab=unassigned\|untriaged\|high\|waiting` (default `unassigned`; `untriaged` excludes postponed VOCs, which are in `waiting`; postponed VOCs stay in `미배정`/`높음` with a `보류` marker), `managedSystem=:msId\|all`, `selected=:vocId`, `filter.analytics_area=:areaId\|unset` (same single-select `Analytics Area` control in the toolbar; the queue request carries it; no `sort` or `q`) | `<TriagePanel>` (text and decision, §3.3) while a VOC is on screen, or its summary view (§5.8); an explicit selection shows its matching record, reading, failed, or missing; with no selection, the first available row is the default | While an Analytics Area filter is active the nav-count endpoint cannot answer for it, so the tab counts are omitted (no number, neutral tab-empty copy, never a fabricated 0); the global nav counts are unchanged and the unfiltered numbers return when the filter is cleared. Triage appends 50-row cursor pages through `더 보기`. The visit keeps its opened depth across command re-reads. Toolbar + tablist stay mounted during a queue load; the route-level `불러오는 중…` covers only first reads of `/me` and the capability (§5.8); a pending tab refetch says `불러오는 중…` to assistive technology (`<output>`) inside the queue column (`TriageQueue` `queuePending`): the first read of a tab draws placeholder rows, and a tab that answered empty shows that one line at its own width while it is read again | "큐가 비었습니다 · 현재 범위에 분류할 VOC가 없습니다" — `<TriageEmpty>` only when the whole-queue total is a known 0; a positive or unknown total renders the neutral tab-empty copy "이 탭에 해당하는 VOC가 없습니다" (`VOC_TRIAGE_TAB_EMPTY_LABEL`) | — | A failed first read of `/me` or the capability replaces the screen with a failure message and `다시 시도` (§5.8). Toast on per-action failure; rollback optimistic state. A failed queue read with no rows (failed first read, or failed refetch over a cached empty page) renders `불러오기 실패 · 잠시 후 다시 시도해 주세요.` with a `다시 시도` button inside the queue column (`TriageQueue` `queueError`, mirroring `VocList`); the toolbar and tabs stay mounted and the deep-link-missing notice is suppressed; a transient failed refetch over cached base rows keeps showing them. A transient selected read failure stays in the selection panel with its own Retry. A 403 on that read withdraws the queue | Requires VOC triage capability (Admin or same-MS Developer). The triage queue does not show an out-of-scope summary: the API supplies `out_of_scope_summary` only to scoped Inbox reads. **Layout (V1 inline kicker, 2026-05-21):** `WorkbenchShell` renders without `toolbar` prop; the platform page head names the screen; on a host without one the kicker ("Console · Triage") is the first child of `VocTriageScreen`'s own toolbar. ShellHeader is absent for this route only. Pixel-diff baseline `voc-triage-console.png` is stale (shows removed 50px header); re-capture is a follow-up. |
| R-VOC-CREATE | platform rail `VOC 등록` drawer (no standalone URL) | `packages/feature/screens/src/features/voc/components/compose/VocComposeScreen.tsx` (bridge `VocCompose` page) | none (drawer) | Managed System seeded from the opening screen's Context when the user's list holds it | none (drawer form) | Skeleton form | n/a | Host toast `접수 완료: <display_id>`, then the drawer closes and 내 VOC refreshes | Field-level error from `code='validation.failed'`; host `notifyError` on transport failure; the shell asks before closing a dirty draft | Any AD-authenticated Actor may submit (FR-VOC-001). Workspace + MS submission eligibility enforced server-side; the picker hides MSs the actor cannot submit to. |
| R-VOC-DETAIL | `/flow/inbox?focus=:vocId` (no standalone operator page) | `<VocDetailPanel>` mounts inside whichever list route owns selection | `selected=:vocId` | — | n/a (panel itself) | Panel skeleton blocks | n/a | — | If `GET /vocs/:id` returns `404 not_found.record` → render `<DetailPanelNotFound>` with "선택을 해제" CTA; if `403 permission.denied` → `<PermissionBlockedPanel state="denied">` | If actor lacks read permission on the targeted VOC, route still resolves but panel shows blocked state per `permission_decision` envelope. |

**Route-state rules** (per `packages/feature/screens/docs/routes-and-layout.md` §URL State Rules):
- Filter, tab, sort, and `selected` MUST round-trip through URL; refresh on a selected URL must restore the panel.
- Closing the panel clears `selected=` but preserves filters, sort, tab, scroll.
- The Managed System scope switcher writes `managedSystem=` and re-fetches the list; switching does not change the route tree.
- For Developers, `managedSystem=all` resolves to the actor's effective scope union (per FO ADR-0019 Section D + backend `actor.effective_scope`); for My VOCs, the backend rejects `managed_system_id=all` (`validation.failed`).
- Browser back/forward must restore prior URL state intact.
- Closing the panel during a dirty composer prompts the `<DirtyConfirmation>` modal (per `interaction-patterns.md`).

---

## 3. Component Mapping

Production tree under `packages/feature/screens/src/features/voc/`. Shared primitives live in `packages/feature/screens/src/ui/` (extracted only after a second feature consumer exists, per `packages/feature/screens/AGENTS.md`).

### 3.1 Detail / panel scaffolding

| Prototype surface | Production component | shadcn/ui base | Props | State variants |
|---|---|---|---|---|
| `<DetailPanelHeader kind="voc" id … extras>` | `<DetailPanelHeader>` from `@ap/ui` (custom — no shadcn equivalent) | none (Tailwind + `lucide-react` for icons) | `kind: 'voc' \| 'finding' \| 'task_request' \| 'task' \| 'milestone' \| 'survey' \| 'cluster'` (7 kinds), `id?: string`, `onClose?: () => void`, `extras?: ReactNode` | One color band per kind, bound to `--surface-card-elevated` + kind-specific accent token (voc uses `--color-aether-blue` accent stripe); fullscreen toggle before close inside the detail slot |
| `<PanelTitleBlock>` | `<PanelTitleBlock>` from `@ap/ui` | none | `title: string`, `badges?: ReactNode`, `className?: string`, `titleTabIndex?: number`, `size?: 'lg' \| 'xl'` (default `'lg'`) | `size='lg'`: `text-lg font-semibold tracking-tight leading-[1.35]` (prototype `.panel-title`, VOC detail and triage default). `size='xl'`: `text-xl font-bold tracking-tight` (legacy opt-in only). `children` prop does not exist — use `badges` slot. |
| `<NestedTextBlock>` | `<NestedTextBlock>` from `@ap/ui` | none | `padding?: number`, `children: ReactNode` | Default only |
| `<FieldRow>` | `<FieldRow>` from `@ap/ui` | none | `label: string`, `children: ReactNode` | Default |
| `<PanelSectionTitle>` | `<PanelSectionTitle>` from `@ap/ui` | none | `children: ReactNode`, `action?: ReactNode` | Default |
| `<Callout tone icon title action>` | `<Callout>` from `@ap/ui` | shadcn `<Alert>` (variant prop replaced by `tone`) | `tone: 'amber' \| 'red' \| 'blue' \| 'cyan' \| 'emerald'`, `icon?: ReactNode`, `title?: string`, `action?: ReactNode`, `children: ReactNode` | 5 tones; each binds a raw color token (amber `--color-amber`, red `--color-warning-red`, blue `--color-aether-blue`, cyan `--color-cyan-spark`, emerald `--color-emerald`) |
| `<DetailPanelHeaderActions entityKind entityId copyHash extraMore?>` | `<DetailPanelHeaderActions>` from `@ap/ui` | shadcn `<DropdownMenu>` for kebab, `<Tooltip>` for icon buttons | `entityKind: string` (display name), `entityId: string`, `copyHash: string` (production receives `copyUrl: string` instead), `extraMore?: MoreItem[]` | Copy link and kebab; no expand toggle; "copied" toast state after clipboard write |
| `useFullscreenPanel()` | `useFullscreenPanel()` hook in `packages/feature/screens/src/lib/panel/` | none | none | `(isFullscreen, toggle)`. Triage's local panel uses it; AppFrame owns detail-slot state. |

### 3.2 List + toolbar

The Inbox and Triage Analytics Area selects offer only areas belonging to the visible Managed Systems returned by the global Managed System switcher query, further restricted to the selected System when scoped. When offered areas span multiple Systems, options read `Area name · Managed System name`, with ` · 보관됨` last for archived areas. A URL Area outside those options remains an active filter and chip without an option row.

| Prototype surface | Production component | shadcn/ui base | Props | State variants |
|---|---|---|---|---|
| `<VocList>` + `<VocRow>` | `<VocList>` in `features/voc/components/list/`; Inbox rows are `<VocInboxRow>` in `<VocInboxTable>` ([Inbox list](#inbox-list-4765)), any other view draws `<VocRow>` with paperclip + attachment count chip, but the platform mounts only the Inbox view | none (Tailwind grid) | `vocs: VocListItem[]`, `selectedId: string \| null`, `onSelect: (id) => void` | default · hover · selected · permission-limited (row body replaced by `<PermissionBlockedPanel state="summary_visible">`) · skeleton · error. Inbox and My VOCs read cursor pages of 50 (`useInfiniteQuery`, every filter, sort, scope, tab and `q` in the key) and append pages under the rows with `<ListLoadMore>`; a non-permission next-page failure keeps the loaded rows and turns the control into `다시 시도`. An Inbox permission denial at any page or refetch hides the loaded rows, paging controls and out-of-scope summary. Only a `q`-only change (and the search start/clear that also drops or restores the tab) keeps the loaded pages visible while page one of the new key loads (`placeholderDataForSearchOnly`); any other tab, filter, sort, scope or Managed System change restarts at page one with the pending state. Triage shares base pages by Managed System, tab and filters; selection leaves their key and the visit's depth unchanged. |
| `<ListToolbar tabs activeTab onTabChange action>` | `<ListToolbar>` from `@ap/ui` | shadcn `<Tabs>` for tab strip | `tabs: TabDescriptor[]`, `activeTab: string`, `onTabChange`, `action?: ReactNode`, `children?: ReactNode` | default; `action` slot pinned right via `position: sticky` (per Pack 12 wiring rule) |
| `<ListFilterButton categories applied onChange onClear>` | `<ListFilterButton>` from `@ap/ui` | shadcn `<Popover>` + `<Checkbox>` group | `categories: FilterCategory[]`, `applied: Record<string, Set<string>>`, `onChange: (cat, value, on) => void`, `onClear: () => void` | closed · open · applied (count badge) |
| `<ListSortButton fields value onChange>` | `<ListSortButton>` from `@ap/ui` | shadcn `<Popover>` + `<RadioGroup>` | `fields: SortField[]`, `value: string` (`'<field>:<asc\|desc>'`), `onChange` | closed · open · sorted (chip on button) |
| `<SearchInput placeholder>` | `<SearchInput>` from `@ap/ui` | shadcn `<Input>` + leading icon | `placeholder`, `value?`, `onValueChange?`, `onCommit?` (passing `onValueChange` enables the box; without it the box renders disabled with a tooltip; `onCommit` fires on Enter and on blur in controlled mode) | disabled · default · focus · with-value; Escape clears a non-empty value and never commits. Inbox/My VOCs (#821, #864) name the box `제목 또는 ID` (`LIST_SEARCH_PLACEHOLDER`, the Findings/Tasks wording; VOC body search is not offered): Enter or blur writes the URL `q` at once (an unchanged draft writes nothing, and so does a repeat of a draft the URL has not acknowledged yet; an Enter that confirms an IME composition does not commit). Otherwise a 300 ms debounce does (700 ms when the draft ends in a Hangul character, which may still be a half-typed syllable), and `GET /vocs` receives it as `q`. An explicit `all` or `mine` stays selected as search starts and clears. Starting a search from a legacy queue drops that tab to search all statuses. Clearing the search restores the previous tab unless the user picked a tab during the search. |
| `<SeverityIndicator severity>` | `<SeverityIndicator>` from `@ap/ui` | none (3×16px Tailwind bar) | `severity: 'low' \| 'medium' \| 'high' \| 'critical' \| null`, optional `label` / `decorative` | Null uses neutral bars and `심각도 미지정`; 4 colors via `--severity-*` |

### 3.3 Triage queue specifics

| Prototype surface | Production component | shadcn/ui base | Props | State variants |
|---|---|---|---|---|
| Triage queue | `<TriageQueueTable>` in `features/voc/components/triage/`: the shared `<ListTable>` of `@ap/ui` with its headings read but not drawn, and the cells of `<VocInboxTable>` (`list/vocListCells`) | `<ListTable>` | `vocs`, `selectedId`, `showPostponed`, `onSelect` | default · selected · loading (ten placeholder rows on a tab's first read, one line while an empty tab is read again) |
| `<TriagePanel>` | `<TriagePanel>` in `features/voc/components/triage/` | shadcn `<RadioGroup>` for severity, `<Button>` ghost for cluster decision | `voc: VocDetail`, `onAct: (kind: 'confirm' \| 'finding' \| 'skip') => void` | dirty · clean · submitting (button spinner) |
| Severity picker grid | `<SeverityPicker>` in `features/voc/components/triage/` | shadcn `<ToggleGroup>` | `value`, `onChange`, `disabled?` | 4 options, color bar per option |
| Owner picker rows | `<OwnerPicker>` in `features/voc/components/triage/` | shadcn `<Combobox>` (when count > 5) or `<RadioGroup>` rows | `candidates: OwnerCandidate[]`, `value: string \| null`, `onChange`, `loadMore?` | default · loading suggestions · empty |
| Triage undo toast | `<UndoToast>` from `@ap/ui` | shadcn `<Toast>` from `sonner` (per `packages/feature/screens/AGENTS.md` "use installed libraries" rule) | `message`, `actionLabel: '실행 취소'`, `onAction`, `duration: 4000` | visible · dismissing · paused — `duration` counts active time only: keyboard focus anywhere inside the sonner toast (its `<li data-sonner-toast>` wrapper included) or pointer over the card pauses it, and resume continues with the remaining time; a `duration` change restarts the full budget; Escape while focus is inside the toast dismisses it |

Actor candidates come from schema-parsed `GET /vocs/:id/owner-candidates`, requiring effective `voc.triage` and `voc.read` for the VOC Managed System. Retained ineligible current owners are labelled with the Admin registry ineligible copy and disabled in both picker branches. Teams keep their existing source; explicit unassign remains available. Owner 422 races use the existing originating-VOC restore/reselect and toast path, without draft field-error state.

**Layout (#5170).** The bar has the queue tabs with their counts on the left and `<VocAreaFilterSelect>` on the right, after a quiet `N건 처리됨`. It draws no screen name of its own, no total and no order text; a count that is not known has no number. The queue is 360 px wide on the card surface. An empty or failed queue with no VOC beside it takes the whole width.

- **Row:** the title on up to two lines, then severity, status and time. `분석 영역 미지정`, the owner and `보류` stand there only where they apply (`보류` not in the 보류 tab). The VOC ID and the area's name are in the panel. The row's name reads title, severity, status and these facts; a missing severity reads `심각도 미지정`.
- **Panel:** two named regions, `VOC 내용` (title, status, time, description, `유사 VOC 추천`) and `분류 결정` (severity, owner, area, changes, in that order). From 48rem of the panel (`@container/triage-panel`) they stand side by side, the decision 340 px wide, each with its own scroll. In a narrower panel and in full screen the decision stands under the text in one scroll. The action bar is outside every scroll, so the confirm button is always in view. A change of VOC starts both at the top.
- **No section navigation:** the text and the decision are both in view ([FO ADR-0051](../../../../../docs/adr/history/feedbackops/0051-triage-panel-grouped-sections-and-diff-summary.md), amended by #5170).

### 3.4 Create form

- **Pre-submit same-Managed-System peer panel** — once a Managed System is selected, the right column reads `GET /vocs/pre-submit-peers?managed_system_id=:managedSystemId` and shows up to three authorized peers under `같은 Managed System의 최근 VOC`, as title plus `display_id · relative time`. The panel exposes no count or total. Activating a peer navigates to that existing VOC (`/vocs?view=inbox&selected=:vocId`); it creates neither a new VOC nor a relationship. An empty result is normal. There is no dismiss or confirm action.

- **Optional semantic draft preview (FO ADR-0068; implemented by #1100)** — Query `GET /vocs/similarity-preview/availability` once on create with a five-minute stale time and no retries; render this card only after `available:true`. Loading, error, unavailable, or a click-time `provider_disabled` response render no card or placeholder, preserving the provider-free MVP right column. a separate compact `유사 VOC 추천` card above the unchanged recent-peer panel discloses: `버튼을 누르면 제목과 설명이 AI 임베딩 서비스로 전송됩니다. 첨부파일은 전송되지 않습니다.` Only `유사 VOC 확인` sends `POST /vocs/similarity-preview` with the shared strict request/response schemas and a fresh Idempotency-Key per click, without automatic retries. Enable the button for a selected MS UUID, trimmed title of 1–200 characters and non-blank description; this validation is panel-local. Actual title/description/MS changes immediately clear pending/results/errors, abort and ignore late responses; unchanged values and unrelated rerenders preserve the current check. Keep the button mounted and focusable while loading with `aria-disabled="true"` and the shared Button disabled styling; the synchronous in-flight guard prevents clicks and Enter/Space from spending another attempt. Native `disabled` is reserved for an invalid draft; enable it again in result and quota/provider/empty states when the draft is valid, with distinct copy from the heuristic. Status/outcome text uses `text-text-secondary`; errors and 429 use the create form’s `text-text-danger` token. Up to three candidate rows show title and `display_id · relative time`; `/vocs?view=inbox&selected=:vocId` uses the existing dirty-form blocker. Preview never blocks or triggers submit, and offers no create/join/dismiss/confirm decision.

| Prototype surface | Production component | shadcn/ui base | Props | State variants |
|---|---|---|---|---|
| `<PageShell>` | `<PageShell>` from `@ap/ui` | none | `header?: ShellHeaderProps` (`title?`, `subtitle?`, `actions?`, `variant?`), `children`, `detailPanel?`, `fluid?`, `className?`, `contentClassName?` | default |
| `<FieldLabel required tip>` | `<FieldLabel>` from `@ap/ui` | shadcn `<Label>` + `<Tooltip>` (for `tip`) | `required?: boolean`, `tip?: string`, `children: ReactNode` | required · with-tip · default |
| Managed System chip selector | `<ManagedSystemPicker>` in `packages/feature/screens/src/ui/components/ManagedSystemPicker.tsx` (already named in `component-inventory.md`) | shadcn `<ToggleGroup>` (chip style) | `value: string`, `onChange`, `options: ManagedSystemRef[]`, `disabled?: string[]` (MSs the actor cannot submit to) | default · disabled-chip (hover tooltip with reason) |
| Analytics Area chip selector | `<AnalyticsAreaPicker>` in `packages/feature/screens/src/ui/components/AnalyticsAreaPicker.tsx` | shadcn `<ToggleGroup>` | `managedSystemId: string`, `value: string \| null`, `onChange`, `allowEmpty: true` (defaults to true; user may pick 없음) | default · empty-list (helper text) |
| Source segmented control | `<SourceContextSegmented>` in `features/voc/components/create/` | shadcn `<RadioGroup appearance="segmented">` | `value: SourceContext`, `onChange`, `labelId`, `disabled?` | radiogroup named `출처` with 4 labeled radio options; no proxy sub-fields (Proxy Report adds no extra row) |
| Dropzone + file list | `<AttachmentDropzone>` (with an internal `AttachmentRow`) in `features/voc/components/create/` | none (HTML5 drag/drop + shadcn `<Card>` for rows) | `attachments: PendingAttachment[]`, `onAdd`, `onRemove`, `maxBytes: 25 * 1024 * 1024` (per file), `accept?: string[]` | empty · drag-over · with-files · over-limit (row-level error) |
| `<RichEditor surface="voc-description">` | `<RichEditor>` from `@ap/ui` (`packages/sdk/ui/src/rich-content/`; TipTap-based per FO ADR-0011) | none (TipTap React) | `surface: 'voc-description' \| 'reporter-reply' \| 'public-update' \| 'internal-comment'`, `value?: TipTapDoc`, `defaultValue?: TipTapDoc`, `onChange: (doc: TipTapDoc) => void`, `placeholder?: string`, `onAttach?`, `onMention?`, `minHeight?: number`, `disabled?: boolean` | per-surface toolbar allowlist (see §5.7), focused · invalid · disabled · uploading |
| `<DirtyConfirmation>` modal | `<DirtyConfirmation>` from `@ap/ui` | shadcn `<AlertDialog>` | `open`, `onConfirm`, `onCancel`, `title?`, `message?` | open · closed |

### 3.5 Detail panel composers + Reporter status

| Prototype surface | Production component | shadcn/ui base | Props | State variants |
|---|---|---|---|---|
| Composer tab strip | `<ComposerTabs>` in `features/voc/components/detail/` | shadcn `<Tabs>` | `value: 'public' \| 'reply' \| 'internal'`, `onChange` | tab-active per surface; the `internal` tab Preview button is disabled (intentional, per Pack 12 wiring). The `reply` tab is offered only to the VOC's Reporter (any role, `actor.id === voc.reporter_id`); Admin and Developer on someone else's VOC see Public (and Internal with `voc.triage`) only. A hidden selected tab falls back to the first visible one |
| Public-update composer body | `<PublicUpdateComposer>` in `features/voc/components/detail/` | composes `<RichEditor surface="public-update">` + `<ReporterStatusChangeBlock>` + `<ComposerFooter>` | `voc: VocDetail`, `task: TaskRef \| null`, `nextReporterStatus`, `onChangeNextStatus`, `draftDoc`, `onChangeDraftDoc`, `onPublish`, `onPreview` | dirty · clean · publishing · gated (publish disabled when `reporterStatusGate` returns a reason) |
| Reporter-reply composer | `<ReporterReplyComposer>` in `features/voc/components/detail/` | composes `<RichEditor surface="reporter-reply">` | `voc`, `draftDoc`, `onChange`, `onSend`, `onPreview` | dirty · clean · sending |
| Internal-comment composer | `<InternalCommentComposer>` in `features/voc/components/detail/` | composes `<RichEditor surface="internal-comment">` | `voc`, `draftDoc`, `onChange`, `onAdd` | dirty · clean · sending |
| `<ReporterStatusChangeBlock>` | `<ReporterStatusChangeBlock>` in `features/voc/components/detail/` (NOT extracted to `packages/feature/screens/src/ui` — single consumer per Pack 8 comment) | shadcn `<Select>` for picker | `voc: VocDetail`, `task: TaskRef \| null`, `nextStatus`, `onChangeStatus`, `draftDoc`, `owner: ActorRef`, `transitions: ReporterStatusTransitions` (from `GET /vocs/:id` next_states envelope) | unchanged · staged · forbidden-selected (Callout red) · linked-task-gated (Callout amber) |
| `<ComposerPublicPreview>` (inside modal) | `<ComposerPublicPreview>` in `features/voc/components/detail/` | none | `voc`, `owner`, `nextStatus`, `draftDoc` | with-body · empty-body (italic placeholder) |
| `<ComposerReplyPreview>` (inside modal) | `<ComposerReplyPreview>` in `features/voc/components/detail/` | none | `voc`, `owner`, `reporter`, `draftDoc` | with-body · empty-body |
| `<PreviewModal>` | `<PreviewModal>` from `@ap/ui` | shadcn `<Dialog>` (size `lg`) | `open`, `onClose`, `title`, `children` | open · closed |

### 3.5b Detail panel body card + attachment chips (PLAN-22 §Bug-1/2/3, 2026-05-22)

| Prototype surface | Production component | Composition | State variants |
|---|---|---|---|
| BODY card (description) | `<DescriptionSection>` in `features/voc/components/detail/` | BODY label + `bg-surface-card-elevated` rounded card · `<RichContentRenderer doc=voc.description_rich_content mode="internal">` · `<AttachmentChipList attachments=voc.attachments>` rendered below the card when non-empty · `<EditDescriptionModal>` opener (reporter-on-own-VOC only) | empty body → `본문 없음` · with body → rich render · attachments=[] → no chip list · attachments[].length>0 → horizontal chip row |
| Screen info (`screen_context`, #4694) | `<ScreenInfoSection>` in `features/voc/components/detail/` | Below the body in the staff detail (after `<IdentityMetadataStrip>`) and in the reporter's own detail; rules in §5.12 `화면 정보` · `<PanelSectionTitle>` + `화면 열기` link · `<FieldList>`/`<FieldRow>` | null, missing or empty → nothing drawn · folded · opened · `path: null` → no link |
| Conversation entry body | `<TimelineEntry>` in `features/voc/components/detail/` | actor `<UserChip>` + kind `<OutlineBadge>` · `<RichContentRenderer>` · `<AttachmentChipList attachments=entry.attachments>` below the body · optional status-transition pair | public/reporter_reply/internal_comment all read `entry.attachments[]` |
| Attachment chip | `<AttachmentChip>` in `features/voc/components/detail/` | `<Paperclip>` icon + truncated filename + `formatFileSize(size_bytes)` rendered as `<a href="/attachments/:id/download" download={name}>`. Same-tab navigation; BE's `Content-Disposition: attachment` makes the browser save. | default · hover (`bg-surface-card-elevated`) |
| Existing attachments in EditDescriptionModal | `<EditDescriptionModal>` `voc.attachments` slot | When `voc.attachments?.length > 0`, render `기존 첨부` label + `<AttachmentChipList>` above the active `<AttachmentDropzone>`. **PATCH is additive**: only NEW upload ids land in `attachment_ids[]`; existing rows are NOT re-sent (BE `linkAttachments` rejects already-linked ids). Remove affordance deferred — chips are read-only this slice. | hydrated (chips visible) · empty (dropzone-only) |
| `formatFileSize(bytes)` util | `packages/feature/screens/src/features/voc/lib/format-file-size.ts` | Single source of truth — previously duplicated in `<AttachmentDropzone>` and `<ComposerAttachmentDropzone>`. Returns `0 B` · `<n> B` · `<n.n> KB` · `<n.n> MB`. | n/a |

### 3.6 Status + signal badges

| Prototype surface | Production component | shadcn/ui base | Props | State variants |
|---|---|---|---|---|
| `<ReporterStatusBadge status>` | `<ReporterStatusBadge>` in `packages/feature/screens/src/ui/badges/` | shadcn `<Badge>` (pill variant — `rounded-full`) | `status: ReporterFacingStatus` (8 enum values) | 8 colors via `--status-reporter-*`; **pill-shaped** by default, never squared; `appearance="list"` draws a dot and a word and keeps the pill only for `reopened` |
| `<InternalTaskBadge status>` | `<InternalTaskBadge>` in `packages/feature/screens/src/ui/badges/` | shadcn `<Badge>` (squared variant — `rounded-sm`) | `status: InternalTaskStatus` (7 enum values) | 7 base tints via `--status-internal-*` with AA-safe label text via `--status-internal-*-label`; **always squared** — never inherits reporter pill tokens |
| `<SeverityBadge severity>` | `<SeverityBadge>` in `packages/feature/screens/src/ui/badges/` | shadcn `<Badge>` (compact chip + `<SeverityIndicator>` bar prefix) | `severity: Severity` (4 enum) | 4 colors via `--severity-*`; `appearance="plain"` draws the bars and the word without a fill |
| `<ManagedSystemPill id>` | `<ManagedSystemPill>` in `packages/feature/screens/src/ui/badges/` | shadcn `<Badge>` (variant outline + 6px round color dot) | `id: string` (resolves to `{ name, color, mark }` via `useManagedSystem(id)`) | 4 MSs in MVP fixtures; unknown id renders muted "Unknown MS" |
| `<OutlineBadge>` | `<OutlineBadge>` in `packages/feature/screens/src/ui/badges/` | shadcn `<Badge variant="outline">` | `children`, `color?` | default |
| `<EntityIconBadge type size>` | `<EntityIconBadge>` in `packages/feature/screens/src/ui/badges/` | none | `type: 'voc' \| 'finding' \| 'task' \| 'request' \| 'evidence' \| 'survey' \| 'outcome'`, `size?: number` | 7 letter glyphs |

### 3.7 Permission, linking, hover preview

| Prototype surface | Production component | shadcn/ui base | Props | State variants |
|---|---|---|---|---|
| `<PermissionBlockedPanel state category reason requiredScope summary>` | `<PermissionBlockedPanel>` from `@ap/ui` | shadcn `<Alert>` (custom layout) | `state: 'request_access' \| 'summary_visible' \| 'denied' \| 'blocked_not_requestable'`, `category: string`, `reason?: string`, `requiredScope?: string[]`, `summary?: ReactNode`, `decisionId?: string`, `evaluatedAt?: string`, `onRequestAccess?: () => void` | 4 state variants. `request_access` shows CTA into the permission-request creation flow; administrator review deep links use `/admin/permissions/requests?tab=…&selected=…` only (the strict search schema rejects `action`, `capability`, `scope`, and `source_entity`). `summary_visible` renders `summary` slot. `denied` is read-only. `blocked_not_requestable` hides CTA entirely. |
| `<EntityHoverPreview type id blocked>` | `<EntityHoverPreview>` in packages/feature/screens/src/ui/hover/ (미구현 설계) | shadcn `<HoverCard>` | `type: 'voc' \| 'finding' \| 'task' \| 'evidence' \| 'request'`, `id: string`, `blocked?: PermissionDecision \| null`, `children: ReactNode` | resolved (id · title · status · MS · owner · jump) · blocked (renders compact `<PermissionBlockedPanel state="summary_visible">`) · loading (skeleton) · error |
| `<LinkedEntityTrail nodes selectedKey onNodeClick>` | `<LinkedEntityTrail>` in `packages/feature/screens/src/ui/entity/` | none | `nodes: TrailNode[]`, `selectedKey?: string`, `onNodeClick?` | default · selected-node · placeholder-node (dashed) · blocked-node (shield icon). In VOC detail, `LinkedEntityTrailSection` consumes `voc.links`; a Reporter renders a Task only from the `summary_visible.summary` payload (`public_title`, projected `reporter_facing_status`, and present optional public fields). `allowed` Task DTOs render only for explicit Admin/Developer identities; unknown and User identities fail closed. `hidden` renders nothing; `denied` uses a minimal acknowledged blocked surface. Finding links (`evidence_of` / `created_finding`, #1174b) follow the same backend-decided matrix (FO ADR-0023 §C / FO ADR-0024 §D): `allowed` renders the Finding's display id + title with a destination to `/findings?selected=`, `denied` renders the acknowledged blocked surface without identifiers or navigation, `hidden` renders nothing, and a `summary_visible` payload fails closed because Findings have no reporter summary. A Finding link the actor may see also suppresses the `연결된 실행 없음` empty state in the linked-execution section. |
| `<UserChip user size sub>` | `<UserChip>` from `@ap/ui` | none (Tailwind + `<Avatar>`) | `user: ActorRef`, `size?: 'sm' \| 'md'`, `sub?: string` | default · unknown (renders "Unknown") |
| `<UserAvatar user size>` | `<UserAvatar>` from `@ap/ui` | shadcn `<Avatar>` | `user: { display_name: string }`, `size?: 'sm' \| 'md' \| 'lg'` | initials only (no image URL) |

### 3.8 Command palette (⌘K)

Shipped in #611 as `CommandPalette` in the former FO shell, hosted by `AppFrame` (both removed). The platform palette `packages/sdk/shell/src/routing/CommandPalette.tsx` does menu navigation only; entity commands are Deferred. See §5.2.

### 3.9 Form primitives (already in `packages/feature/screens/src/ui` per inventory)

`<Button>`, `<Input>`, `<Textarea>`, `<Select>`, `<Combobox>`, `<Checkbox>`, `<RadioGroup>`, `<Tooltip>`, `<Popover>`, `<Dialog>`, `<Sheet>` (the drawer), `<Skeleton>`, and `sonner` for toasts (`<Toaster>` was mounted in the former TanStack root route, packages/feature/screens/src/routes/__root.tsx, now removed). Use these directly — do not re-wrap.

---

## 4. Data Mapping

Prototype mock entity → production DTO. **snake_case at HTTP boundary, camelCase in services + components** (per `apps/platform-api/AGENTS.md`). Frontend uses TypeScript types generated from Zod schemas in `packages/feature/shared/src/vocs/`.

### 4.1 VOC core record

| Prototype `Voc` field (`data.js`) | Production HTTP field (`docs/product/features/15-data-contracts.md`) | Frontend camelCase | Notes / gaps |
|---|---|---|---|
| `id` (e.g. `VOC-2814`) | `id: uuid` | `id: string` | Prototype uses readable slugs; production uses UUID v7 as the canonical object id. |
| `id` (display slug) | `display_id: text` | `displayId: string` | Backend assigns `VOC-####` via `next_voc_display_id(workspace_id)`. The counter is per workspace, so each workspace has an independent contiguous sequence starting at `VOC-1000`; uniqueness is `(workspace_id, display_id)`. |
| `title` | `title: text` | `title: string` | — |
| `description` (plain string) | `description_rich_content: rich_content` (TipTap JSON, FO ADR-0011) | `descriptionRichContent: TipTapDoc` | Prototype stores plain text; production stores TipTap JSON in `jsonb`. Render via `<RichContentRenderer doc={descriptionRichContent}>`. |
| `reporter` (`u-1`) | `reporter_id: uuid` | `reporterId: string` | Resolved via `useActor(reporterId)` hook; backend may inline `reporter: ActorRef` envelope on `GET /vocs/:id`. |
| `managedSystem` | `primary_managed_system_id: uuid` | `primaryManagedSystemId: string` | Resolve via `useManagedSystem(id)`. |
| `analyticsArea` | `analytics_area_id?: uuid \| null` | `analyticsAreaId?: string \| null` | Absent = reporter-hidden ([`docs/architecture/platform-api/api/voc.md` §Reporter-safe VOC wire projection](../../../../../docs/architecture/platform-api/api/voc.md#reporter-safe-voc-wire-projection-1173-696)). Must belong to `primary_managed_system_id` (enforced server-side, validated client-side by picker). |
| `severity` | `severity?: enum(low\|medium\|high\|critical) \| null` | `severity?: Severity \| null` | Omitted for reporter-only access; null until triage for operators. Never submitted on create (FR-VOC-001). |
| `reporterStatus` | `reporter_facing_status: enum` (8 states) | `reporterFacingStatus: ReporterFacingStatus` | Enum mirrors `data.js · ReporterStatusLabels` keys. |
| `internalState` (`triaged`/`unassigned`) | `triage_state: enum(untriaged\|triaged\|needs_more_information\|dismissed_not_actionable)` | `triageState: TriageState` | Prototype values (`unassigned`, `in_progress`, `assigned`, `done`) do not match the contract enum. **Use the contract values.** |
| `owner` (`u-1`) | `owner_user_id?: uuid \| null` | `ownerUserId?: string \| null` | Mutually nullable with `owner_team_id`. Absent = reporter-hidden ([`docs/architecture/platform-api/api/voc.md` §Reporter-safe VOC wire projection](../../../../../docs/architecture/platform-api/api/voc.md#reporter-safe-voc-wire-projection-1173-696)). |
| n/a | `owner_team_id?: uuid \| null` | `ownerTeamId?: string \| null` | Absent = reporter-hidden ([`docs/architecture/platform-api/api/voc.md` §Reporter-safe VOC wire projection](../../../../../docs/architecture/platform-api/api/voc.md#reporter-safe-voc-wire-projection-1173-696)). Teams are read-only in MVP per FO ADR-0018 / FO ADR-0019 Section C; the picker shows teams but cannot create them. |
| `createdAt` (`'2시간 전'`) | `created_at: timestamp` (ISO 8601) | `createdAt: string` | Format via `formatRelativeTime(createdAt)` from `@/lib/format/datetime`. |
| n/a | `updated_at: timestamp` | `updatedAt: string` | Used as `If-Match`-equivalent for optimistic concurrency (see §5 Triage flow + FO ADR-0019). |
| `similarCount` | `similar_count?: integer` (from VOC list/detail responses) | `similarCount?: number` | Absent = reporter-hidden ([`docs/architecture/platform-api/api/voc.md` §Reporter-safe VOC wire projection](../../../../../docs/architecture/platform-api/api/voc.md#reporter-safe-voc-wire-projection-1173-696)). Authorized active peer total in the same workspace and primary Managed System. Retain the DTO field, but do not render it as a per-row list signal; detail and triage copy names the same-Managed-System peers. |
| `linkedFindingId`, `linkedTaskId` | derived from `entity_links` per `docs/architecture/platform-api/06-entity-linking-contract.md` | `links?: EntityLinkDto[]` on `GET /vocs/:id` | VOC detail consumes the backend-projected `links` read DTO already included in its detail response; it does not issue a separate entity-links request. Reporter-facing Task UI must never synthesize a summary from an `allowed` DTO. |
| `sourceContext` (display string) | `source_context: enum(direct_use\|proxy_report\|operational_discovery\|stakeholder_request)` | `sourceContext: SourceContext` | Prototype uses display strings (`'Direct Use'`); production stores the enum and renders the inline `LABELS` map in `packages/feature/screens/src/features/voc/components/create/SourceContextSegmented.tsx`. |
| `nextAction` (single string) | `next_actions: NextAction[]` per `docs/architecture/platform-api/api/next-actions.md` §Next Action Contract | `nextActions: NextAction[]` | Render the highest-priority `available` action in the sticky footer; surface the rest in `<DetailPanelHeaderActions>` More menu. Frontend MUST NOT infer eligibility. |
| `cluster` (cluster id) | `cluster_id: uuid \| null` (TBD per VOC Cluster spec) | `clusterId: string \| null` | Cluster confirmation/dismissal lives in VOC Cluster spec; this spec only consumes presence. |
| `permissionDecisions: { linkedFinding, … }` | `permission_decisions: Record<DecisionKey, PermissionDecision>` per `docs/architecture/platform-api/05-permission-policy.md` §3 Permission Envelope | `permissionDecisions: Record<DecisionKey, PermissionDecision>` | See §7. |

### 4.2 PermissionDecision envelope

```ts
type PermissionDecisionState =
  | 'request_access'           // actor may request the missing scope
  | 'summary_visible'          // safe summary returned, full content hidden
  | 'denied'                   // explicit deny — no request CTA
  | 'blocked_not_requestable'; // structural restriction — actor must not know it can request

interface PermissionDecision {
  state: PermissionDecisionState;
  category: string;             // human-readable label, e.g. "Finding · safe summary only"
  reason?: string;              // domain-safe explanation
  requiredScope?: string[];     // MS ids actor would need
  summary?: SafeSummary | null; // only present when state === 'summary_visible'
  decisionId: string;           // for audit correlation
  evaluatedAt: string;          // ISO 8601
}
```

VOC summary detail maps `_self.reason` codes `explicit_deny`, `grant_expired`,
`grant_revoked`, and `no_grant` to Korean copy in `lib/copy/permission-reasons.ts`.
Unknown codes omit the reason and use the panel's default text; raw codes are never displayed.

Triage's request-access panel opens the existing `RequestAccessButton` dialog.
On a queue denial, a request action requires a `voc.read` or `voc.triage` hint
with a valid Managed System ID. The capability and ID come from the server's
`requestable_permission`. When that permission is `voc.read`, the panel
copy names the missing VOC 조회 access (`vocTriageMissingRead` /
`vocTriageMissingReadManagedSystem` in `lib/copy/permission-reasons.ts`) and the
dialog requests that capability and System. A `voc.read` hint without a valid
Managed System ID renders the panel as `blocked_not_requestable` with
`vocTriageMissingReadSelectSystem` (`Managed System을 선택한 뒤 VOC 조회 권한을
요청하세요.`). Selecting a System in the existing selector re-gates into the
scoped request flow. The dialog's scope summary shows the Managed
System name, falling back to the raw UUID only while the name is unresolved.
On a capability-gate denial, the dialog requests
`voc.triage`, with the selected Managed System when present, and a
selected-System block uses `선택한 Managed System의 VOC Triage 권한이 없습니다.`.
Return intent stays the triage screen (`/flow/triage`). Non-requestable point-check states keep
the panel without a request button.

### 4.3 Conversation entries (public_updates, reporter_replies, internal_comments)

Each entry is append-only (per `docs/architecture/platform-api/api/voc.md` §VOC Create And Conversation Contract).

| Field | Type | Notes |
|---|---|---|
| `id: uuid` | required | |
| `voc_id: uuid` | required | |
| `actor_id: uuid` | required | author |
| `body_rich_content: TipTapDoc` (jsonb) | required | sanitized server-side per FO ADR-0011 |
| `created_at: timestamp` | required | |
| `visibility: enum('public_update' \| 'reporter_reply' \| 'internal_comment')` | required | also implicit from endpoint, but persisted for unified `conversation_timeline` queries |
| (public_updates only) `reporter_facing_status_before: enum`, `reporter_facing_status_after: enum`, `skip_public_update: bool`, `skip_reason: text \| null` | per status-change paired-write rule (`docs/architecture/platform-api/api/voc.md` §VOC Create And Conversation Contract (`skip_public_update`)) | |

**GAP:** `docs/product/features/15-data-contracts.md` lists VOC but does not enumerate the conversation tables. The shapes above are the minimum surface the frontend consumes; the migration spec lives in backend issue S3-001.

### 4.4 Pending attachment (Create form local state, pre-upload)

```ts
interface PendingAttachment {
  id: string;                   // client-generated, replaced with server uuid after upload
  name: string;
  size: number;                 // bytes
  mimeType: string;
  serverAttachmentId?: string;  // populated after POST /attachments returns
  uploadState: 'pending' | 'uploading' | 'uploaded' | 'failed';
  errorCode?: string;           // 'attachment.too_large' | 'attachment.unsupported_type'
}
```

Per-file limit: **25 MB** in the prototype Create form, **50 MB** in the RichEditor footer copy. Spec aligns to **25 MB per file** as the binding limit (the larger number is prototype copy drift). Production limit lives in FO ADR-0011 derivative.

### 4.5 Reporter-facing status transitions

```ts
type ReporterFacingStatus =
  | 'received' | 'reviewing' | 'assigned' | 'progress'
  | 'prep' | 'resolved' | 'reopened' | 'closed';

interface ReporterStatusTransitions {
  allowed: ReporterFacingStatus[];
  forbidden: Partial<Record<ReporterFacingStatus, string>>; // value = reason
}

interface VocDetailEnvelope {
  // ...VOC fields...
  next_reporter_states: ReporterStatusTransitions;
  reporter_status_gate?: {                 // optional — present when a linked-task gate applies
    blocking_for: ReporterFacingStatus[];  // e.g. ['resolved']
    reason: string;                        // e.g. "연결된 Task가 doing 상태입니다…"
  };
}
```

Prototype hardcodes the matrix in `data.js · REPORTER_STATUS_TRANSITIONS`. Production reads it from `GET /vocs/:id`. The matrix in `data.js` is the spec for which transitions are allowed; backend S3-001 ships the same matrix server-side as the source of truth.

---

## 5. Interaction Contract

### 5.1 Filters / Sort / Group by

| Surface | Categories | Sort fields | URL sync |
|---|---|---|---|
| Inbox (`/flow/inbox`) | `severity` (low/medium/high/critical), `reporterStatus` (8 states, option names equal the `<ReporterStatusBadge>` names, both from `REPORTER_STATUS_LABELS`), `owner` (assigned / unassigned) | `created_at` and `severity` (asc/desc), `reporter_facing_status` (asc) | `filter.severity=high,critical`, `filter.reporterStatus=received`, `filter.owner=unassigned`, `sort=severity:asc` |
| Triage (`/flow/triage`) | inline filter on the toolbar mirrors Inbox categories; **no Sort popover** — queue is sorted server-side as `unassigned first → severity desc → created asc` | n/a | `tab=unassigned\|untriaged\|high\|waiting` (default `unassigned`; `untriaged` excludes postponed VOCs, which are in `waiting`; postponed VOCs stay in `미배정`/`높음` with a `보류` marker); tab change writes URL and drops `selected` (#922 clears the #383 deep-link pin — a pinned VOC must not union into every tab's list) |

**Multi-value encoding:** comma-separated in URL (`filter.severity=high,critical`); parsed back into `Set<string>` in component state.

**Group by:** **NOT supported on VOC surfaces in Slice 3** (group-by lives on Tasks board). State explicitly that the prototype Sort button is single-axis Sort only.

### 5.2 Command palette (Ctrl+K / ⌘K)

The shortcut is Ctrl+K on Windows/Linux and ⌘K on macOS.

> Shipped in #611 in the former FO shell's command palette (removed; it was not `features/voc/command-catalog.ts`): the navigate commands (`이동`) are derived generically from `RAIL_ITEMS` + `NAV_TREE` (no per-domain catalog), `VOC 생성` (`/vocs?action=create`) is the only create verb, and display-id open (`열기`) resolves on demand via `GET /nav/resolve`, whose `route_intent: { route, search }` uses `selected` for VOC and Finding and the `/tasks` `param` for Task Request and Task (`view=requests` or `view=board`). Managed System scope switching and recent-record rows are out of scope for the first version, and the palette does not synthesize commands the backend does not resolve. See `packages/feature/screens/docs/routes-and-layout.md` → Global command palette (#611). The platform palette `packages/sdk/shell/src/routing/CommandPalette.tsx` does menu navigation only; entity commands are Deferred.

### 5.3 Optimistic mutation + undo (Triage Console)

Mirrors prototype `screen-voc-create.jsx · TriageScreen.handleAct`.

1. User clicks `Triage 확정 & 다음 VOC` (or `Finding 만들기` / `보류`).
2. Frontend computes the next row after the acted-on VOC, else the first other row, and replaces URL `selected` with it (clearing `selected` when no row remains). A singleton mark keeps its row. Action-driven advances focus the selected queue row, or the active tab when empty; fullscreen remains open and focuses the selected panel title. Ordinary selection, reads, and failure reselection do not move focus. Finding creation defers this focus while its modal is open; dismissal applies it, and successful navigation cancels it. Confirm/Finding removes the acted-on VOC from the local visible queue. `보류` removes it only on `미분류` (`untriaged`); all other tabs retain it with an optimistic postponed state (`review_postponed_at !== null`). The `보류` row meta-tag appears outside `waiting`, whose tab name already announces that state. Row meta is linked as the accessible description. Undo clears that marker; forward failure restores the original marker and selects the failed VOC. The optimistic exclusion belongs only to that queue context (tab, Managed System scope and Analytics Area, with `unset` distinct from absent; row selection and the deep-link pin do not expire exclusions). Switching Area expires the exclusions and cancels pending advance-focus intent without remounting the screen or toolbar; the session processed count, queue command ownership, postponement markers, Finding-modal target and per-VOC panel drafts keep their session lifetimes, and undo or error restoration still uses the original VOC ID. It expires when the context changes or a successful, settled, non-placeholder queue read no longer includes the VOC; pending/error/placeholder reads do not expire it. Undo and error restoration still use the original VOC ID. The screen and toolbar remain mounted across tab changes. Undoing Triage 확정/Finding 만들기 on a postponed VOC restores its `보류` marker and original timestamp.
3. Toast (`<UndoToast>`) appears with `실행 취소` action and 4 seconds of active auto-dismiss time: the timer pauses while keyboard focus is inside the sonner toast (its `<li data-sonner-toast>` wrapper included) or the pointer is over it, and resumes with the remaining time. Escape while focus is inside the toast dismisses it. Toasts stay clickable above an open modal dialog, and a click on a toast does not dismiss the dialog. On the platform the undo notice carries no duration of its own and uses the host's action-toast default (8 s, platform 06 §toast); the standalone stays 4 s.
4. Mutation fires: `PATCH /vocs/:id` with the triage payload, `Idempotency-Key: <uuidv4>` header (per FO ADR-0015).
5. **On success:** toast remains until timeout; increment `TriageRoute`'s session processed-count independently of exclusions and invalidate `['vocs', 'triage']` list queries alongside navigation counts. Tab, scope, selection, settled reads, and permission-gate screen unmounts do not reset the counter; it resets when the Triage route unmounts.
6. **On failure:** dismiss that command's optimistic success toast; on `409 conflict.stale_write`, invalidate the triage list queries to refresh the next command's `If-Match`. For a command still eligible for lifecycle error handling, rollback local state (re-insert VOC), select the failed VOC, give back the command's taken panel picks unless a newer command for the same VOC was sent in between (without overwriting fields picked after the command or values dropped in between), toast with `tone: 'danger'`, show retry. A late failure of an undone or preempted command does not change selection or run this rollback/error UI. Error body parsed per FO ADR-0012 (`code`, `message`, optional `requestable_permission`).
   A forward archived failure (`conflict.record_archived` / `conflict.parent_archived`) excludes a marked row, discards its marker override, and invalidates the lists; an already removed row stays excluded; an archived failure does not reselect the archived VOC. `conflict.idempotency_key_reuse` discards a mark override and invalidates the lists while retaining the panel lock and any removal exclusion. A late forward failure after undo or preemption only discards the marker override, using the original command's VOC ID.
7. **On undo:** the forward PATCH is never aborted, because an abort cannot un-send a request.
   A user change or session end retires late triage undo and command responses without further requests, screen updates, or notices, even if the same user logs in again.
   If a triage command or its undo is refused after the same user's rights are refreshed, the app shows the refusal even if the user has left the VOC screen.
   When the restored VOC is the one the open Finding creation dialog targets, the dialog closes: undo while the forward request is in flight closes it at once; undo after it settled closes it when compensation succeeds, and a failed compensation leaves it open.
   Undo restores the row; it does not change selection or focus. Undo performs no selection navigation and creates no screen-owned focus request; sonner's existing focus return is unchanged. The existing null-selection fallback remains: after undo of the last row, URL `selected` stays unset and the restored row is displayed through the ordinary first-row fallback. Focus is not guaranteed to match the displayed selection. Compensation, list invalidation, queue outcomes, and route-session counter updates still complete.
   - **Undo while the forward PATCH is in flight:** restore the local optimistic state at once. Never abort the request. Compensate if it succeeds; nothing to compensate if it fails.
   - **Undo after it settled:** send the compensating PATCH first, then restore when it succeeds.
   Undo invalidates the triage list queries, and successful compensation invalidates them again after restoring the original ID. Successful compensation decrements the session counter once; undo before success is never counted.
   Failed compensation (detail refetch failure or compensating PATCH rejection) discards the marker override and invalidates the triage lists so the server decides the marker. Exclusions are unchanged: undo after settle keeps its exclusion until the existing context/settled-read expiry rules retire it; in-flight undo or preemption already restored the row, so server reads decide visibility without a new exclusion. Existing failure toasts fire once.
   Once a command's lifecycle has ended (forward failure, compensation success or failure), no local override for that VOC outlives the next settled server read.
   The compensating PATCH keeps the prior `triage_state`, severity, owner, and Analytics Area values, uses the forward response's `updated_at` as `If-Match`, and uses a fresh `Idempotency-Key`.

**Idempotency key rules** (per FO ADR-0015 §Idempotency):
- One key per logical user-intent batch. Generating a fresh key on undo prevents the dedupe layer from returning the cached confirm response when the user intends a different write.
- Keys are UUIDv4, client-generated, 24-hour TTL server-side.
- Same key with different payload → `409 conflict.idempotency_key_reuse` (per FO ADR-0012 / FO ADR-0015) → display "다시 시도해 주세요" toast.
- Conversation composers (Public Update, Reporter Reply, Internal Comment) keep one `Idempotency-Key` per draft content (body, status selection, and attachments): resending unchanged content after a lost response reuses the same key, editing mints a new key, and changing back recovers the first key. A key ends on success of that content, confirmed discard, VOC switch, or unmount. On `409 conflict.idempotency_key_reuse`, all three lock only the unchanged content (editing unlocks) and refresh the VOC detail and conversation queries so the user can check whether the message was recorded.

### 5.4 Detail panel header actions

`<DetailPanelHeaderActions>` provides:

| Affordance | Action | Production wiring |
|---|---|---|
| Copy link | Copies the host's absolute address of the VOC in the Inbox (`/flow/inbox?focus=<id>`), reported through the host toast; a host without `absoluteHref` shows no actions | `VocHeaderActions` (`DetailHeader.tsx`) → host `absoluteHref` |
| Expand | `DetailPanelHeader` owns the toggle for every detail-slot drawer; Triage uses a local toggle. An expanded panel is a centred 60rem reading column with bordered gutters, in both the detail slot and Triage. Esc collapses unless already handled; closing the panel and changing route collapse it. | AppFrame's `DetailPanelSlotProvider` (`@ap/ui`) owns detail-slot state; Triage uses `useFullscreenPanel()` |
| Kebab → Mark read | Not implemented; no backend endpoint | Shipped kebab renders the item disabled with `disabledReason: '이후 제공 예정입니다'` |
| Kebab → Snooze | Not implemented; no backend endpoint (snooze/mute backlog row in `.planning/post-mvp-feature-backlog.md`) | same |
| Kebab → Subscribe / Unsubscribe | Not implemented (notifications, FO ADR-0014) | same |
| Kebab → Archive | Not implemented (Slice 2 archive policy in FO ADR-0019 Section A; archived VOCs are immutable) | same |

Only Copy link is implemented. The shipped kebab (`packages/sdk/ui/src/panel/DetailPanelHeaderActions.tsx`, `DEFERRED_ITEMS`) renders the four items disabled with `이후 제공 예정입니다`; read-state/snooze/subscribe/archive endpoints do not exist (backlog rows in `.planning/post-mvp-feature-backlog.md`).

### 5.5 Composer Preview modal

- Triggered by the "Preview" button in `<ComposerFooter>`. Disabled on `internal` tab (intentional — internal notes have no public render).
- Renders `<ComposerPublicPreview>` or `<ComposerReplyPreview>` inside `<PreviewModal>`.
- Public preview reflects: VOC id, next `<ReporterStatusBadge>`, title, owner attribution, `descriptionRichContent` rendered through `<RichContentRenderer mode="reporter_visible">`, and a footer reminder ("첨부·외부 링크·@멘션은 공개 본문에 포함되지 않습니다…").
- Closing the modal does not commit; user must press Publish in the composer.

### 5.6 Permission-blocked surfaces (VOC)

VOC reads one `permission_decision` key (`LinkedExecutionSection.tsx`):

| Key | Where shown |
|---|---|
| `linkedFinding` | Detail panel `Linked Finding` section, replacing the inlined finding card; also collapses the trail node into a placeholder ("Restricted Finding · access limited") |

Who may see a linked record is owned by the [Entity Linking Contract](../../../../../docs/architecture/platform-api/06-entity-linking-contract.md#visibility-enforcement) §Visibility Enforcement.

Inbox and Triage list gates use `PermissionBlockedPanel layout="card"`. When access can be requested, `RequestAccessButton` links to the host's permission-request page or opens the local dialog (required reason, optional expiration, `POST /permission-requests`). A pending request replaces the request action with a status link when the host can open it. The card's final action is the host's permitted Home link when available. The Admin route's strict search schema accepts only `tab` and `selected`.

When the Inbox list returns 403 (`view=inbox`), the host header supplies the page title, the card title is `VOC 처리함`, and the screen omits the local title, tabs, search, filter/sort, and active-filter bar. If the host supplies an action slot, the permitted `VOC 생성` secondary button goes there and the screen omits the local toolbar. Without a host action slot, the screen renders a local toolbar only for that button when permitted. The `내 VOC` shortcut appears only when the 403 carries no `requestable_permission`. A blocked Triage console adds the same secondary create button plus `내 VOC` only in the `blocked_not_requestable` state. These shortcuts sit outside the card.

An Inbox list denial starts a fresh `voc.read` point check when the 403 carries a `requestable_permission` hint for `voc.read` and resolves to a concrete Managed System: the server-provided System ID when present and valid, otherwise the selected concrete Managed System when the hint leaves the System unset. The card shows `확인 중` during the initial check and every recheck. On failure the card shows a warning and `다시 시도`. The request action appears when the settled check for that denial returns a denied decision with requestable scopes (#2622, #2675).
An open Inbox request dialog retains the 201 receipt or 409 notice during the same denial's recheck. The dialog gives the reason while submit and `다른 권한 요청` are disabled. A settled requestable decision enables those actions again.

Production adapter (`packages/feature/screens/src/lib/cross-system/getPermissionDecision.ts`; returns `null` for a missing key or a schema failure):

```ts
function getPermissionDecision(
  entity: { permission_decisions?: Record<string, unknown> | null } | null | undefined,
  key: string
): PermissionDecisionView | null;
```

### 5.7 RichEditor per-surface contract

| Surface | Allowed toolbar actions | Footer hint | Surface warning |
|---|---|---|---|
| `voc-description` | H1–H3, Bold, Italic, Underline, Strike, Code, List, Link, Highlight, Color, Blockquote, HorizontalRule, CodeBlock, TaskList, Table, Details, TableOfContents, Attach/Image; slash menu, bubble formatting, block drag handle | "본인이 직접 겪은 일을 기준으로 적어주세요. 첨부 파일은 25 MB 이하." | none |
| `reporter-reply` | Bold, Italic, Link, Attach | "공개 타임라인에 기록되며 리포터에게 알림이 발송됩니다." | "리포터에게 보이는 메시지입니다. 내부 도구/티켓 ID는 노출하지 않는 게 안전합니다." |
| `public-update` | Bold, Italic, List | "Reporter-facing status가 변경됩니다. 공개 안전한 표현인지 한 번 더 확인하세요." | "리포터에게 노출됩니다. 첨부 · 외부 링크 · @멘션은 사용할 수 없습니다." |
| `internal-comment` | Bold, Italic, Code, List, Link, @Mention, Attach | "팀원에게만 보입니다. 코드 블록 · @멘션을 자유롭게 사용하세요." | none |
| `comment` | Bold, Italic, Code, List, Link | none (the SDK sets no hint; the consumer adds one) | none |

`comment` is the domain-free SDK surface (#3763): the `internal-comment` set without `mention` and `attachmentRef`. It is not a VOC surface; the human-reported item thread ([log-lifecycle API](../../../../../docs/architecture/platform-api/api/log-lifecycle.md) `validationIssueComment`) and the knowledge Item thread ([log-knowledge API](../../../../../docs/architecture/platform-api/api/log-knowledge.md) `logKnowledge.itemComment`) use it.

Backend sanitization is authoritative (FO ADR-0011): the editor enforces the toolbar allowlist client-side as UX guidance only. The server rejects nodes/marks outside the surface allowlist with `code: 'rich_content.disallowed_node'` (added to FO ADR-0012 in Slice 3 #13). Attribute failures use first-class codes: `rich_content.disallowed_attr` for unknown attr keys, `rich_content.invalid_attr_value` for schema failures, and `rich_content.missing_required_attr` for absent required attrs. The shared allowlist contract also declares atomic `leafNodes`; `attachmentRef`, `mention`, `image`, `horizontalRule`, and `tableOfContents` must be rejected with `rich_content.disallowed_node` when they carry non-empty `content[]`. FE/BE parity is pinned by the canonical corpus in `packages/feature/shared/src/rich-content/fixtures.ts`; backend tests consume it directly, while `@ap/ui` keeps a local mirror (`packages/sdk/ui/src/rich-content/`; the SDK must not import `@ap/feature-shared`) plus drift/sanitize-on-render tests.

The feature surfaces' rich-editor extension capability map lives in `packages/feature/shared/src/rich-content/allowlist.ts`; the generic `comment` surface's lives next to `COMMENT_ALLOWLIST` in `packages/sdk/contracts/src/rich-content/comment-allowlist.ts`. The server sanitizer (`apps/platform-api/src/lib/rich-content/`) takes the allowlist its caller passes, while `packages/sdk/ui/src/rich-content/allowlist-local.ts` mirrors them locally because `@ap/ui` must not import either package.

[ADR-0127](../../../../../docs/adr/0127-sdk-rich-editor-extensions-and-inline-attachment-images.md) supersedes FO ADR-0011's image ban only for opted-in surfaces. `voc-description` adds capabilities `heading`, `strike`, `highlight`, `color`, `blockquote`, `horizontalRule`, `codeBlock`, `taskList`, `table`, `details`, `tableOfContents`, and `image`; mention remains off. `comment` and `internal-comment` carry the same structural capabilities without `image` (`mention` and `attachmentRef` stay only where the write path validates them); `public-update` and `reporter-reply` add `table` and `codeBlock`. The toolbar, slash menu, block handle and selection bar stay as the table above lists them. The table attrs and the 32-character `codeBlock.language` rule below apply to every surface that carries the node.

| Added nodes / marks | Stored attrs (all other attrs rejected) |
|---|---|
| `heading` | optional integer `level`, 1–3 |
| `blockquote`, `horizontalRule`, `taskList`, `table`, `tableRow`, `detailsSummary`, `detailsContent`, `tableOfContents` | none |
| `codeBlock` | optional `language`: null or a string of at most 32 characters (a label; the editor highlights the seven languages below and shows any other label as plain text) |
| `taskItem`, `details` | optional boolean `checked`, `open` respectively |
| `tableCell`, `tableHeader` | optional integer `colspan` / `rowspan`, 1–20; `colwidth` integer array, each 25–4096, at most 20 items |
| `image` (leaf) | required UUID `id`; optional integer `width`, 80–4096 |
| `strike` mark | none |
| `highlight`, `textStyle` (Color) marks | optional `color`: `default`, `info`, `success`, `warning`, `danger` token palette key |

Server attr kinds `int`, `boolean`, `enum` and `intArray` use the bounds above. Invalid optional client attrs are dropped; an over-long client `codeBlock.language` is dropped. An image with an invalid/missing UUID is dropped on the client. The server rejects `image` with any `src` or on another surface as `rich_content.external_image_forbidden`; other unknown attrs, absent required attrs and invalid values keep the codes above. Neither pasted HTML/markdown images nor URL input rules create images. `resolveAttachmentUrl(id)` resolves at view time; absent/null renders a chip and stores no URL/display attrs. The same seven language grammars serve static read highlighting; headings feed a pure outline in both modes.

VOC creation shares one `useAttachmentUploadQueue` between editor `onAttach` and the Create attachment list. Paste/drop uploads each file once: images appear in both the body and list, non-images in the list only; failed uploads create no inline node. Toolbar non-image attachmentRef compatibility remains. `normalizeAttachmentRefs` removes transient attrs and uses shared `collectRichContentAttachmentIds` to collect both `attachmentRef.id` and `image.id` for `attachment_ids`. Create and edit-description reject body references absent from the VOC's linked attachments with 422 `validation.failed`, `detail.fields[].path = ['description_rich_content']`, `code = 'attachment_not_linked'`; linking and validation share the write transaction. Already-linked IDs need not be resent on edit. Editing keeps its attachment dropzone and does not enable editor uploads.

### 5.8 Dirty-save patterns

- **Create form:** unsaved changes prompt `<DirtyConfirmation>` on navigate-away (browser back, sidebar nav click, ⌘K navigation). Save Draft button (prototype copy "초안 저장") is not built; the production form has none.
- **Detail panel composers:** dirty state per surface (public / reply / internal). A rejected submit keeps the editor content and attachments; a successful one clears only the sent snapshot (preserving newer edits or in-flight uploads) and moves focus to the editor when cleared, and the latest successful post selects its conversation timeline tab: Public Update or Reporter Reply selects `신고자 대화`; Internal Comment selects `내부` only with `canTriage`. In the other direction, a conversation tab the person chooses (click or keyboard) moves the composer to the same side: `내부` to Internal Comment; `신고자 대화` keeps Public Update or Reporter Reply when one is shown, otherwise selects the first visible of the two. It moves only when the surface shown holds nothing unsent (text, a file including one uploading or failed, a picked status, a send in flight); a draft on a hidden surface neither stops the move nor is lost. A send whose outcome is not known (no answer, an unreadable answer, a timeout or a 5xx) still holds the surface, also with an emptied editor. Only a success of the same content, `버리기` or another VOC ends that hold. A refused retry does not end it, because it does not say what happened to the first send. A send refused at its first try holds nothing itself; text, files or a picked status keep their own hold. `버리기` also ends the hold of a request that is still open. The choice is used once, never selects a surface the person cannot use, and moves neither focus nor scroll. The tab change after a post, the fallback when triage access ends, and a direct choice of a composer tab move nothing on the other side. In Public Update, an unpicked staged status moves only on an own successful publish for the same VOC (including a late success after discard: to the published status, or to the detail status if a newer re-read already arrived), not on a re-read alone. A picked status is never overwritten (only cleared when it equals the published status in the same generation) and is compared against the saved status (bridged from a same-generation response until the detail re-reads). A late success from a discarded generation changes neither body, files, baseline, nor dirty state. Switching tabs preserves each surface's draft in component state (per prototype `key={composerTab}` reset rule — production keeps drafts in a `useReducer` keyed by `(vocId, surface)`). Closing the panel with any dirty composer prompts `<DirtyConfirmation>`.
- **Failed detail re-read (#4757, #4850, #4845, #4881):** a transient failure (408, 429, 5xx, network, or an unreadable or mismatched-id 200 answer on `GET /vocs/:id` or `GET /vocs/public/:id`) or a 401 keeps the loaded content, its drafts and focus. In the detail (operator panel, reporter detail, public reading pane), it shows an amber `Callout` with `최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.` and `다시 시도` at the top, in view at every scroll position, until a read answers. The triage body and the public-update dialog after confirmation only keep the content, with no re-read notice. While the retry runs its button is busy and keeps the focus; when a read answers, that focus moves to the detail. A 401 is not retried by itself: it is about the session, so the content stays until the host has checked the session, and goes when the host ends it. Any other 4xx is not retried and withdraws the content: the cached answer is dropped, so no later failure or mount shows it again. With nothing loaded, the operator detail shows its load-error message with `다시 시도` after a transient failure (not after a 403 or 404), and the operator and reporter details show the loading view, not not-found, until a first answer arrives, also while offline. A 403 or 404 on the detail removes the row from cached VOC lists (inbox, triage, my and public), lets a running read of those lists end and removes the row from its answer too, marks the lists stale so that their next focus or mount asks, and asks `/nav/counts` at once. It does not read the lists itself, so the freed place is filled at that next read. An answer that is a summary applies the same rule to inbox and triage, and when that answer arrives while the VOC is on screen in triage, whether selected or first of the queue, removing the row changes neither the panel, which shows the summary view, nor the URL. The summary view stays while its latest detail answer is a summary and the selection is unchanged; for a VOC that is not the selected one, the queue context has to be unchanged and a refused queue read also closes it. When a server answer of the queue without the row arrives while that VOC's own detail read is running (not paused offline), the triage panel stays on that VOC until the read ends: a summary keeps the summary view and the URL as in the other order, while a readable answer, refusal or failure (after its retry) gives way to the explicit selection's own read state. With no explicit selection the first remaining row is the default. An action that advances the queue writes the next selection itself. With no detail read running, or on an operator command, another selection, a changed queue context or a refused queue read, it does not wait. A focus that was on the removed row or panel moves to the list or the panel frame, and to the selected triage tab when the last VOC leaves. Other rows, cursors and the open drawer stay; while a list has no visible row and a read is running it shows loading, and when a next page exists it shows the paging control rather than empty copy. When a conversation can no longer be read, both tabs clear their entries at once and show a loading view inside the focusable conversation region with no failure line or empty message, while the detail heading, body, typed text, attachments and focus stay in place during the check. If the record is still readable, the conversation loads again; if the conversation remains unavailable, the detail shows its unavailable view (error or not-found) and the row leaves VOC lists. If the check fails or takes too long, the detail body leaves and shows the load-error view with `다시 시도`, loading, or not-found as appropriate; a later answer still updates the view. When a full detail answer omits an entry inside the range it covers, and a conversation page loaded before that detail was asked still holds it and has not been read again since, every loaded page of the conversation is cleared and the open tab is read again. The validated `voc` returned by a conversation post (Public Update, Internal Comment, Reporter Reply) is followed like a detail answer, also when the detail re-read after it fails. If another answer arrived in between, or the conversation is being checked while a full answer arrives, the next read decides. A summary answer to a post sent during that check still decides when the detail has not changed since the send. A summary answer to a triage command (forward or undo) follows the same detail-answer rule when the detail has not changed since the send, while a full triage answer leaves the detail cache alone. Auxiliary VOC detail sections (recommendations, public-update review candidates, triage owner candidates) also clear their previous rows and counts when they can no longer be read.
- **분류 화면을 여는 읽기 (#4782):** 화면 전체를 정하는 읽기는 세션(`/me`), `voc.triage` 권한 확인, 시스템을 고르지 않았을 때의 `voc.triage` 권한 범위뿐이다. 나머지 읽기는 화면을 그대로 두며, 화면을 바꾸는 것은 목록의 권한 거절(403)뿐이다. 분류 목록의 쪽 조회나 선택한 VOC 조회가 거절되면 같은 분류 목록 묶음의 탭·필터·쪽·선택 캐시를 비우고 진행 중이거나 멈춰 있던 읽기를 끝내며, 지금 보이는 다른 분류 목록은 자신의 조건으로 한 번 다시 읽는다(다른 목록의 거절을 넘겨받지 않는다). 다음 쪽 읽기가 거절되면 추가 쪽 요청을 처음 상태로 돌리고 첫 쪽을 한 번 다시 읽는다. 목록과 VOC 상세는 화면 안에서 실패를 알린다. 건수는 읽지 못하면 모르는 값(`— VOC`)으로 보이고, 분석 영역 선택은 읽지 못한 영역을 선택지에서 뺄 뿐 실패를 따로 알리지 않는다. 첫 답을 받기 전에 실패하면 `분류 화면을 불러오지 못했습니다`(세션) 또는 `분류 권한을 확인하지 못했습니다`(권한)와 `다시 시도`를 보이고, 권한이 없다고 말하지 않는다. 이 화면을 열기 전의 실패는 보이지 않고, 지금 읽는 동안은 `불러오는 중…`이다. 다시 시도가 또 실패하면 같은 안내를 화면 낭독기에 다시 알린다. 단추는 다시 읽는 동안 제자리에서 진행 중임을 나타내고, 화면이 열리면 초점은 선택된 탭으로 간다. 답을 받은 뒤의 권한 재확인은 위 상세의 다시 읽기와 같은 기준으로 마지막 답을 지키거나 거둔다. 시스템을 고르지 않은 채 열린 화면에서 권한 확인의 답이 허용에서 허용 아님으로 바뀌었는데 권한 범위를 읽은 적이 없으면, 범위의 답이 올 때까지 화면과 쓰던 내용을 두고 그 답으로 유지하거나 거둔다. 범위 읽기의 일시 실패는 답이 아니므로 화면을 둔다. 권한 확인 자체가 거절되면 범위를 기다리지 않고 바로 거둔다. 세션을 한 번 받은 뒤에는 `/me`를 다시 읽거나 그 읽기가 실패해도 화면이 그대로다.
- **Triage panel:** dirty when severity / owner / area differ from the loaded VOC. The panel shows and sends the newest saved record among the queue row, the detail (when it carries the postponement state), and this screen's own write answer as one unit; picked values stay while untouched fields follow that newest saved record. While a command for a VOC has no answer yet (from the press through its last answer, including undo), that VOC takes no further command (confirm, Finding, postpone); picks and the undo action in the notice stay usable, and confirm, Finding and postpone on the next VOC wait until the panel's current command answers. Values picked in the panel stay with their VOC while the triage screen stays open, including across a Managed System switch, another VOC selection, or an empty queue, and never show on another VOC. The post-confirm Public Update review session, dialog, composer and discard prompt are mounted in `TriageScreen` as a sibling of the queue-or-notice tree (not inside `VocTriageScreen`), so gate notices (`loading`, `failed`) and queue refusals never unmount the composer or drop its body, status pick, running upload, in-flight send or focus; only a cleared send, explicit discard, Undo of the very confirmation that opened it (not of another one of the same VOC), actor change, or proven loss of the access it writes with ends it. That access is the answer of one read, the `voc.triage` point check of its own VOC's Managed System, whatever the address is. An answer that excludes the System, or a refusal of the check, closes the draft; no answer or a failed check keeps it with publishing off. A refused publish closes the draft that sent it and asks the check again: publishing stays off everywhere until it answers, and nothing else changes. The detail panel's Public Update is armed by the same answer and keeps its tab and text when publishing is off. When publishing is off because that check or the session read failed, the composer says `분류 권한을 확인하지 못했습니다` beside Publish with `다시 확인`, which asks only that read again and keeps the draft and the focus (no such line while a read only waits). When a composer goes, its running uploads are aborted and say nothing. Only fields the user changed are kept, so untouched fields show the saved values of the panel's active record; dirty means a changed field differs from the saved value. Setting a field back to the saved value makes it follow the saved value again, with owner user and team treated as one value. Confirm, Finding and postpone take that VOC's kept values when sent (sending what the panel showed); if a refused command restores the VOC, it gives those values back unless a newer command for the same VOC was sent in between, without overwriting fields picked after the command or values dropped in between. Undo leaves later picks alone. A changed actor drops all kept values. A summary or refusal (403, 404) on the VOC's detail drops that VOC's kept values, and leaving the triage screen (another route, session end, triage denial, or whole-queue refusal) drops all of them. Confirm-and-next is enabled when dirty **or** the VOC's `triage_state` is not `triaged` (`untriaged`, `needs_more_information`): confirming unchanged values marks it triaged and sends the full confirm body with the current values (nulls kept). For a VOC that is already `triaged` (entered through `selected`/`pin_voc_id`) with nothing changed it stays disabled.
- **Triage summary:** unchanged fields read `변경 없음 — 현재 값 그대로 확정됩니다.` for a VOC not yet triaged and plain `변경 없음` for an already triaged one; changed fields list as from → to rows. Below it, `공개 상태: <current reporter-facing status badge>` and `확정해도 공개 상태는 바뀌지 않습니다.` Triage confirmation never writes the reporter-facing status; it changes only through an explicit Public Update or reporter-status review (`docs/architecture/platform-api/api/voc.md`).

### 5.9 Drag / drop

VOC description editing supports capability-gated block dragging and file ingest by paste/drop (§5.7). Tasks board owns task-card reordering. The Create attachment list does not reorder files.

### 5.10 Reporter-facing status change (Public Update tab)

Per `<ReporterStatusChangeBlock>` (Pack 8):

1. Block appears only on the `public` composer tab.
2. The status picker lists the current status, then allowed transitions from `voc.next_reporter_states.allowed`, then disabled transitions. It displays each repeated reason from `voc.next_reporter_states.forbidden[status]` once above the options it describes. A reason specific to one option appears on that option. Each disabled option references its reason as an accessible description. The list fits within the status block and wraps reason text. Migration `0181_voc_reporter_status_forbidden_reasons.sql` supplies reasons for the remaining disallowed non-self pairs. `차단됨` is the fallback if the response omits a reason.
3. Non-allowed options are `disabled`, and the staged status is initialised to the current status, so the only way the staged status becomes non-allowed is that **another actor moved the VOC and the detail query refetched underneath the selection**. The staged status is deliberately **not** resynced on refetch — resyncing would silently drop the user's choice while the body draft survives, leaving them to publish believing the status change went with it. Instead a red `<Callout>` states that the current status changed, names both statuses, and tells the user to pick again; `voc.next_reporter_states.forbidden[next]` is appended as the concrete rule when present. **Publish is disabled while the staged status is non-allowed** — except for an unchanged draft whose earlier send has no known outcome, which may be sent again with its original idempotency key until edited — before #356 only the inline Callout fired and submit went through, and the server rejected it with an opaque `validation.failed` toast.
4. If `voc.reporter_status_gate` blocks the staged status (e.g. linked Task not yet released), an amber `<Callout>` renders with an "Open task" CTA. **Publish button is disabled while the gate is active.**
5. Reporter preview card mirrors the reporter inbox row: VOC id · new `<ReporterStatusBadge>` · 업데이트 chip · title · owner attribution · sanitized body excerpt · public-safe footer reminder.
6. On Publish: `POST /vocs/:id/public-updates` with body `{ body_rich_content, next_reporter_facing_status, skip_public_update: false }`. **Status change and Public Update body are paired in one request** per FO ADR-0019 / API contract (atomic; one audit row each for `public_update_created` + `reporter_facing_status_changed`).
7. The API also accepts the skip path `{ skip_public_update: true, skip_reason: <text>, next_reporter_facing_status }`, but the composer offers no skip toggle: `PublicUpdateComposer` always sends `skip_public_update: false`.

### 5.11 Triage flow

| Step | Action | Endpoint |
|---|---|---|
| Severity decide | Click chip in `<SeverityPicker>` → local dirty state | none yet |
| Owner assign | Click `<OwnerPicker>` row → local dirty | none yet |
| AA link | Click `<AnalyticsAreaPicker>` chip → local dirty | none yet |
| Cluster confirm/dismiss | Per-candidate actions in the `유사 VOC 추천` section (FO ADR-0034); not part of the triage PATCH | `POST /vocs/:id/recommendations/:candidate_id/confirm` · `…/dismiss` |
| Triage 확정 & 다음 VOC | Atomic `PATCH /vocs/:id` with `{ severity, owner_user_id, owner_team_id, analytics_area_id, triage_state: 'triaged' }` + Idempotency-Key + `If-Match: <updated_at>`. After successful confirmation, a VOC whose first fresh detail read is still `접수됨` opens the existing Public Update composer as its own session for an actor allowed to publish, with `검토 중` and editable prefilled copy; when cached `접수됨` detail is already present, the user can write over it while sending waits while the re-read runs. The draft changes no status; publishing pairs the answer and status through the existing command, while closing sends nothing. Once a send starts in a draft generation, any non-empty body counts as unsent (including text equal to the default prefill, whether running, refused, or kept after success) until cleared; Escape/close asks once unless empty with no file and no differing status choice. Later allowed re-reads with another status keep the dialog while a send is running, unsent content remains, or a previous send succeeded with remaining content (an untouched idle dialog still closes; lost permission closes it). A final read refusal ends the composer instance (clearing its dirty/sending/kept state; its late answer may still dismiss this opening's undo but never closes or keeps open a later composer), and a successful retry decides anew (a `접수됨` answer with the body opens a fresh composer with the default copy; another status closes); a temporary error keeps the composer. A send result never closes, keeps open, or changes the undo of a later opening. Undo while the editor is open closes it without publishing; undo does not cancel a running send or revert an already-published Public Update. | `PATCH /vocs/:id` (backend service must apply `SELECT … FOR UPDATE` on the VOC row per FO ADR-0019 Section E pattern extended to VOC — see S3-002) |
| Finding 만들기 | Same triage commit, then opens the Finding create flow (FO ADR-0024) | `PATCH /vocs/:id`, then `POST /vocs/:id/create-finding` |
| 보류 | Triage state stays `untriaged`; sends `{ postpone_review: true }` and the backend sets `triage_state_review_postponed_at` (valid only while `untriaged`). The action is disabled with a reason when the VOC is not `untriaged` or is already postponed; `422 invalid_state` on `postpone_review` shows the specific state reason | `PATCH /vocs/:id` |
| 보류 취소 | Triage 보류를 취소하며 `{ postpone_review: false }`만 보냅니다. 보류된 `untriaged` VOC의 `triage_state_review_postponed_at`를 비우고, 보류되지 않은 VOC에서는 no-op입니다. `postpone_review`는 `true`와 `false` 모두 `triage_state`와 함께 보낼 수 없습니다. 자세한 조건은 [API 계약](../../../../../docs/architecture/platform-api/api/voc.md) 참조 | `PATCH /vocs/:id` |

**Audit events emitted by backend** (consumed by Activity sections, frontend never invents these names):
- `voc_created`
- `voc_triage_committed` (severity / owner / AA)
- `voc_triage_postponed` (보류)
- `voc_triage_postpone_cleared` (보류 취소)
- `voc_owner_assigned`
- `voc_severity_set`
- `voc_analytics_area_linked`
- `public_update_created` + `reporter_facing_status_changed` (paired when status changes)
- `reporter_reply_created`
- `internal_comment_created`

Full event vocab lives in backend audit module; this spec lists VOC-touching names so reviewers can validate Activity tab copy.

### 5.12 신고자용 상세의 순서 (소통 › VOC, #4694)

내 VOC(`ReporterVocDetail`)와 다른 사람의 VOC(`PublicVocDetail`)는 `ReaderVocLayout`을 함께 쓴다. 운영 패널(`VocDetailPanel`)에는 적용하지 않는다.

- **머리.** 제목, 한 줄(ID · 시스템 · 진행 단계 · 오른쪽 끝 동작), 접수·최근 변경 순이다. 현재 단계는 상태 배지 하나로 보여 상태를 한 번만 말하고 `aria-current="step"`을 단다. `다시 처리 중`은 `검토 중` 자리에 자기 이름으로 보인다. 시스템 이름은 두 상세 모두 공개 상세 응답에서 온다. 동작(`목록 보기`, `업무 흐름에서 처리`, `전체 화면`)은 페이지가 넘기며, 불러오는 중에도 보인다. 실패·찾을 수 없음에서는 열 상세가 없으므로 `전체 화면`만 빠진다. 전체 화면에는 동작이 없다.
- **읽기 실패.** 처음 읽기에 실패하면 문구 아래 `다시 시도`를 두고, 읽는 동안 그 자리에서 버튼만 바쁨으로 바뀐다. 내 VOC는 상세와 세션 중 실패한 읽기를 모두 다시 읽는다. 상세가 보이는 중에 다시 읽기가 실패하면 머리글과 본문을 공급하는 읽기(내 VOC의 공개 조회 포함)의 일시 실패를 안내 하나로 합쳐 내용은 그대로 두고 위에 붙이며, `다시 시도`는 실패한 읽기만 다시 실행한다. 안내의 바탕은 놓인 면(읽기 창은 흰 면, 전체 화면은 페이지 바탕)과 같다.
- **담당자 답변이 있을 때.** 대화(다른 사람의 VOC는 `담당자 답변`) → 답글 입력(내 VOC만) → 본문과 첨부 → 연결 항목 순이다. 대화는 본문이 있는 가장 최근 담당자 답변(`skip_public_update: true`인 상태 변경은 이력으로 남기되 답변에서 제외)에서 시작해 오래된 글에서 새 글로 이어진다. 그 앞의 글은 대화 위쪽의 `이전 항목 더보기`로 연다. 이미 받은 글을 먼저 보이고, 다음에 누르면 페이지를 불러온다. 다음 페이지 실패 안내도 같은 자리에 둔다. 다른 사람의 VOC는 공개 상세 응답 하나만 쓴다.
  - **버튼이 남을 때.** `이전 항목 더보기`로 이미 받은 글을 열거나, 버튼을 눌러 요청한 페이지가 붙었을 때 이전 글이 위에 나타나고 초점이 그 버튼에 있으면 가장 가까운 새 글로 옮긴다. 초점 대상이 가려져 있으면 보이는 만큼만 스크롤한다. 첫 읽기, 자동 재조회, 요청 실패나 다른 조회로 대체된 응답, 새 글이 위에 없는 응답에서는 초점이 버튼에 남는다. 연결이 끊겨 요청이 멈췄다가 이어지면 그 페이지를 계속 기다린다.
  - **버튼이 사라질 때.** 초점은 위에 새로 나타난 글 중 가장 가까운 글로 옮긴다. 그런 글이 없으면 남아 있는 더보기 버튼, 기존 글 사이에 새로 나타난 글, 가장 오래된 글, 대화 영역 순으로 옮긴다.
  - **기다리는 동안 화면 위치.** 버튼을 누를 때 보던 항목이 갱신 직전에 같은 위치에 있으면 그대로 보고 있는 것으로 판단한다. 목록이 갱신되거나 위치를 보정한 직후에는 위치를 다시 잰다. 항목 위치가 달라졌으면 남은 버튼은 초점을 유지하고, 사라진 버튼의 초점은 위 규칙에 따라 넘긴다. 두 경우 모두 초점 대상이 보이도록 추가로 스크롤하지 않는다. 브라우저가 보정하지 않은 외부 레이아웃 이동도 화면 위치가 달라진 경우에 포함된다.
  - **글이 위에 붙거나 사이에 끼어들 때.** 보이는 영역의 맨 위 항목을 기준으로 화면 위치를 유지한다. 고정한 항목이 사라지면 남은 항목 중 가장 가까운 보이는 항목을, 목록 전체가 보이는 영역 위에 있으면 마지막 항목을 기준으로 삼는다. 목록 전체가 아래에 있거나 글이 맨 뒤에만 붙으면 스크롤하지 않는다. 보이는 영역에서 고정 머리글과 실패 안내가 가린 부분을 제외한다. 초점을 옮길 글이 보이는 영역보다 크면 가까운 가장자리에 맞춘다.
- **담당자 답변이 없을 때.** 본문 → 대화(최신순, 버튼은 아래) → 답글 입력 → 연결 항목 순이다. 상세에 실린 글에 답변이 없으면 뒤 페이지가 있어도 이 순서를 쓰고, 순서를 정하려고 페이지를 더 읽지 않는다.
- **순서를 정하는 때.** VOC를 열었을 때 처음 화면에 올라온 데이터(캐시된 데이터 포함)를 기준으로 한 번 정하고, 그 VOC를 보는 동안 바꾸지 않는다. 답변이 없던 캐시로 열린 직후 새 답변이 도착하거나 다시 조회해서 새 답변이 와도 쓰던 답글, 초점, 첨부가 남고 답변은 대화에 더해진다. 새 답변이 반영된 뒤 VOC를 다시 열면 새 순서로 보인다.
- **본문 모양.** 읽기 창은 바탕 없이, 전체 화면은 상자 안에 보인다. 본문이 비면 `본문 없음`으로 적는다. 두 상세가 같다.
- **화면 정보.** 내 VOC는 본문과 첨부 바로 아래에 `화면 정보`(`screen_context`)를 보이고, 두 순서 모두 본문과 함께 움직인다. 운영 상세도 같은 부품(`ScreenInfoSection`)을 본문의 시스템·유입 경로 표시 아래에 둔다. 다른 사람의 VOC에는 보이지 않고 빠졌다는 말도 하지 않는다. 공개 상세 응답에 이 항목이 없고, `ReporterVocDetail`만 `ReaderVocLayout`에 넘긴다.
  - `화면`은 `screen` 값이다. 항목 이름은 신고자의 언어로 저장되므로 이름으로 찾지 않는다. 오류 신고의 추적 번호는 값이 VOC의 `trace_id`와 같은 항목이다. 이 둘은 늘 보인다. 이름이 같은 항목은 모두 보이고, 빈 값은 `값 없음`으로 적는다.
  - 나머지 조건은 저장된 순서로 처음 3개를 보이고 `조건 더 보기`로 펼치고 `접기`로 접는다. 가려질 조건이 한두 개뿐이면 접지 않는다. 200자를 넘는 값은 수와 관계없이 접힌 쪽에 두며, 펼치면 전체를 줄바꿈해 보인다. 초점은 단추에 남는다.
  - `화면 열기`는 저장된 경로를 같은 출처의 새 탭으로 연다. 경로가 없으면 보이지 않는다. 링크는 권한을 주지 않으며 대상 화면이 여는 사람의 권한을 확인한다. 신고자 브라우저가 보낸 값이므로 검증된 정보라고 하지 않는다.
  - 값이 없거나 비어 있으면 제목과 간격도 두지 않는다. 설명 끝에 블록이 있는 예전 VOC는 그대로 보이고, 글에서 블록을 찾아 떼어 내지 않는다.
  - 등록 화면은 아직 `screen_context`를 보내지 않고 설명 끝 블록을 쓴다(미구현, 다음 릴리스). 그때까지 등록 화면에서 만든 VOC에는 이 구역이 나타나지 않는다.

---

## 6. Visual Contract

There is no `tailwind.config.ts` any more: since FO ADR-0058 the Tailwind theme is the CSS-first `@ap/ui/styles/theme.css` (v4 `@theme inline` aliasing the token variables). **CSS custom property names from `docs/design/history/feedbackops-prototype/styles.css` port verbatim** (values follow FO ADR-0021 light-only); the theme exposes them as kebab-case utility keys.

Values: `@ap/ui/styles/tokens.css` and `packages/feature/screens/docs/tokens.md` (FO ADR-0021 light-only).

### 6.7 Density + radii

| Token | Tailwind | Value | Usage |
|---|---|---|---|
| `--row-height-compact` | `h-row-compact` | 44px | List dense mode (not used in Slice 3 VOC) |
| `--row-height-default` | `h-row-default` | 60px | VOC Inbox / My rows |
| `--row-height-expanded` | `h-row-expanded` | 96px | none in VOC (`ObjectRow` expanded rows) |
| `--sidebar-width` | `w-sidebar` | 240px | Sidebar |
| `--rail-width` | `w-rail` | 52px | Global rail (Slice 3 keeps the prototype's rail) |
| `--detail-panel-width` | `w-detail-panel` | 440px | Right detail panel (`min 360, max 520` per ui-design-system.md — Tailwind utility `min-w-[360px] max-w-[520px]`) |
| `--radius-sm` | `rounded-sm` | 2px | Tags |
| `--radius-md` | `rounded-md` | 6px | Default buttons, inputs, cards |
| `--radius-lg` | `rounded-lg` | 8px | Toasts, preview modal |
| `--radius-pill` | `rounded-full` | 9999px | Reporter status badge, MS pill |
| `--focus-ring` shadow | `shadow-focus` | `0 0 0 2px var(--color-pitch-black), 0 0 0 4px var(--color-neon-lime)` | keyboard focus ring on all interactive |

---

## 7. Permission Envelope Mapping

Backend `permission_decision` envelope (per `docs/architecture/platform-api/05-permission-policy.md` §3 + FO ADR-0019 Section D for the `'managed_system_scope'` decision variant) attaches to each linked-object reference and is keyed on the relationship name.

VOC reads the following keys:

| Key | Where attached | Frontend surface | Hook |
|---|---|---|---|
| `linkedFinding` | `GET /vocs/:id` envelope: `permission_decisions.linkedFinding` | Detail panel `Linked Finding` section + trail node + `Open finding` footer button (changes copy to `Request Finding access`) | `getPermissionDecision(voc, 'linkedFinding')` |
| `execution` | (not on VOC envelope — lives on Finding) | n/a here — cross-spec reference only | n/a |
| `linkedVoc` | (not on VOC envelope — lives on Task) | n/a here — cross-spec reference only | n/a |
| `source` | (not on VOC envelope — lives on Evidence) | n/a here — cross-spec reference only | n/a |

**Decision lifecycle:**

```text
1. Frontend renders VOC detail.
2. getPermissionDecision returns the parsed decision, or `null`.
3. If state === 'request_access': render the panel; its CTA appears only when the caller supplies `onRequestAccess`, and opens the request-access dialog (`RequestAccessButton`).
4. If state === 'summary_visible': render the safe summary slot.
5. If state === 'denied' or 'blocked_not_requestable': render copy, no CTA.
6. Below the panel, always render the audit footer:
   `<Icon name="shield" /> Decision <code>{decisionId}</code> · evaluated {formatRelative(evaluatedAt)}`
```

The `decisionId` + `evaluatedAt` line is **mandatory** per Pack 8: reviewers correlate the visible block with the audit log row.

---

## 8. API Mapping

Endpoint contracts (request and response bodies, error codes, permissions, audit events) are owned by `docs/architecture/platform-api/api/voc.md`; the request and response schemas are the Zod schemas in `packages/feature/shared/src/vocs/`. This section keeps only what is specific to the frontend. All request bodies are snake_case JSON and all non-2xx responses follow the FO ADR-0012 error envelope.

| Endpoint | Contract |
|---|---|
| `POST /vocs` | `docs/architecture/platform-api/api/voc.md` → VOC Create And Conversation Contract |
| `GET /vocs` | `docs/architecture/platform-api/api/voc.md` → VOC (endpoint list); query schema `packages/feature/shared/src/vocs/list-query.ts` |
| `GET /vocs/:id`, `GET /vocs/:id/conversation` | `docs/architecture/platform-api/api/voc.md` → VOC (endpoint list); response schemas `packages/feature/shared/src/vocs/detail.ts` and `conversation.ts` (`conversationPageSchema`) |
| `PATCH /vocs/:id` | `docs/architecture/platform-api/api/voc.md` → VOC (endpoint list); request schema `packages/feature/shared/src/vocs/patch-request.ts`; `If-Match` rule in `docs/architecture/platform-api/03-api-contracts.md` |
| `POST /vocs/:id/public-updates`, `POST /vocs/:id/reporter-replies`, `POST /vocs/:id/internal-comments` | `docs/architecture/platform-api/api/voc.md` → VOC Create And Conversation Contract (VOC conversation endpoints) |

### 8.1 Frontend-specific notes

- **Idempotency-Key per mutation.** `apiRequest` (`packages/feature/screens/src/lib/api/client.ts`) mints a UUIDv4 `Idempotency-Key` for every POST, PATCH, and DELETE unless the caller passes one; the triage undo's compensating PATCH passes a fresh key (§5.3). One key per logical user intent (FO ADR-0015).
- **Query key shape.** Inbox and My VOC use `['vocs', view, 'pages', { managedSystemId, tab, q, filters, sort }]`. The Triage queue shares server pages under `['vocs', 'triage', 'pages', { managedSystemId, tab, filters }]`. A separate read for a missing selected VOC uses `['vocs', 'triage', 'selected', { managedSystemId, tab, filters }, pinVocId]`. Both reads share the Triage list family and send only while their exact key has an enabled reader. A 403 from either read withdraws cached rows for the family and checks active page chains with their own scopes. A transient failure or successful omission from a selected read affects the selection alone.
- **운영 목록의 권한 거절(403).** 분류(`['vocs', 'triage']`)와 처리함(`['vocs', 'inbox']`)은 각각 하나의 목록 묶음으로 다루며 `내 VOC`는 별도로 유지한다. 취소되지 않은 읽기가 403을 받으면 같은 묶음의 다른 목록에서 보이지 않는 캐시는 비우고 제거하며, 보이고 활성화된 목록 중 데이터나 진행 중인 읽기가 있는 목록은 비운 뒤 자신의 선택으로 한 번 다시 읽는다. 비활성화된 목록은 비우기만 하고 활성화될 때 스스로 읽는다. 데이터 없이 이미 오류 상태인 목록은 건드리지 않아 보이는 목록 둘이 서로 다시 묻지 않는다. 거절 오류는 다른 목록에 넘기지 않으며, 401·408·429·5xx·네트워크 오류·400·422는 다른 목록을 건드리지 않는다. 분류의 대기열(`['vocs', 'triage', 'pages']`)은 쪽을 잇는 읽기가 403을 받으면 첫 쪽에서 한 번 다시 읽고, 불러온 깊이는 처음으로 돌아간다.
- **Triage deep link.** The detail panel's `트리아지에서 변경` link opens `/flow/triage?focus=:vocId`. When the drawn queue pages settle without the selected ID, Triage sends a separate `GET /vocs` with the same scope, `pin_voc_id` and `limit=1`. The request asks for one selected record. The server can return it even when its triage state excludes it from the tab, and the reply can include one additional row from the tab. An out-of-scope or unknown ID, or a VOC in an archived Managed System, is omitted with 200. Only the matching ID is drawn, once at the top until it appears in the queue pages. The missing-target notice (`요청한 VOC를 이 대기열에서 찾을 수 없습니다.`) waits for the selected read to settle successfully (#922).
- **`out_of_scope_summary`.** Scoped `GET /vocs?view=inbox` reads may return `out_of_scope_summary: { count, severity_distribution }`; the Inbox renders its count and distribution with the shared Korean `SEVERITY_LABELS`. Triage does not consume this Inbox-only summary.
- **Conversation pagination.** The conversation infinite-query hook issues its first `GET /vocs/:id/conversation` without a `cursor`; later pages carry `page.cursor` returned by the previous page, and `page.has_more` ends the paging. The response is `{ items, page: { cursor?, has_more } }`, parsed with `conversationPageSchema`. A failed load shows a retry line in the public and internal timelines. 운영 패널의 두 대화는 가장 오래된 항목부터 보이고, 최신 항목이 맨 아래 답글 입력 쪽에 있다. 불러온 항목은 처음부터 모두 보이며, 새로 쓴 글은 맨 아래에 붙고 화면을 스크롤하지 않는다. 신고자용 상세의 순서는 §5.12를 따른다. 응답 시각은 밀리초까지라, 같은 밀리초의 항목은 상세와 페이지 각각의 순서를 지키고 둘에 모두 있는 항목을 기준으로 합친다. 합치면서 한쪽에만 있는 두 항목을 서로 비교하게 될 때, 둘의 시각이 같은 밀리초면 앞뒤를 알 수 없어 `id`가 큰 항목을 더 새로운 항목으로 본다. 이때는 서버 순서와 다를 수 있지만, 상세와 페이지가 각각 같은 항목을 같은 순서로 주면 결과도 늘 같다. `이전 항목 더보기`와 다음 페이지 실패 안내는 가장 오래된 항목 쪽 끝에 둔다. 오래된 글부터 보이는 대화(운영 패널, 담당자 답변이 있는 신고자용 상세)에서는 첫 항목 위, 최신순 대화(담당자 답변이 없는 신고자용 상세)에서는 마지막 항목 아래다. 오래된 글부터 보이는 대화에서 글이 위에 붙거나 사이에 끼어들 때의 위치 유지, 요청한 페이지가 붙었을 때와 버튼이 사라질 때의 초점, 기다리는 동안 화면 위치가 달라졌을 때의 규칙은 §5.12의 «담당자 답변이 있을 때»와 같다. 최신순 대화에서는 버튼이 남아 있으면 초점도 버튼에 남는다. 최신순 대화에서 마지막 페이지로 버튼이 사라지면, 버튼에 있던 초점은 조회 후에도 남아 있는 기존 항목 중 첫 항목 뒤에 새로 들어온 첫 항목으로 간다(남은 기존 항목이 없으면 처음 나오는 새 항목). 최신순 대화에서 마지막 페이지로 버튼이 사라졌는데 그런 새 항목이 없으면 초점은 가장 오래된 항목으로, 목록이 비어 있으면 대화 영역으로 간다. 대소문자가 다른 VOC ID 링크도 같은 VOC로 열리고 갱신된다. 대화 항목이 없고 불러오는 중이면 대화 영역에 빈 상태 문구·실패 안내·더보기 단추 대신 불러오는 상태(`대화 불러오는 중`)만 보인다. 항목이 없을 때 실패 안내와 빈 상태 문구는 동시에 보이지 않으며, 초점이 있던 대화 목록 전체나 실패 안내가 사라지면 초점은 대화 영역으로 옮겨진다.

### 8.2 Headers, rate limit, error rendering

- **List read failure accessibility (#953).** Inbox `VocList` and `TriageQueue` announce their no-row load failure through a call-site `role="alert"` around `EmptyState`, reusing `VOC_LIST_LOAD_ERROR_LABELS`. Activating `다시 시도` moves focus before refetch to the stable labelled list container (`VOC 목록` / `분류 대기열`, `tabIndex={-1}`), retained through pending → error and pending → rows. First load and background refetch do not move focus. Triage's phase-keyed scroll boundary and #922 settlement behavior remain unchanged.
- **공개 VOC 목록의 확정 응답·일시 실패와 초점.** 공개 상세 읽기가 확정 거절이나 없음을 받으면 목록에서 그 행만 바로 빠진다. 목록 조회가 `403`을 받으면 모든 검색·필터의 공개 목록 캐시를 비우고, 그 밖의 확정 오류(`400`·`404`·`422` 등)는 그 검색·필터의 캐시만 비워 첫 페이지부터 `다시 시도`하게 한다. 일시 실패(`5xx`·`408`·`429`·네트워크·응답 형식 오류)와 `401`은 받은 행과 커서를 남긴다. 다음 페이지가 이렇게 실패하면 목록 아래 단추가 `다시 시도`가 되고, 행이 남은 목록의 배경 재조회 실패는 따로 표시하지 않는다. 행이 모두 빠지고 커서만 남으면 빈 목록 문구 없이 `더 불러오기`를 두고, 그 페이지가 실패하면 `다시 시도` 하나만 둔다. 두 단추는 요청을 보내는 동안 누를 수 없다.
  - 초점이 있던 행이나 단추가 사라지거나 본문의 `다시 시도`를 누르면 초점은 `VOC 목록` 영역으로 간다.
  - 초점이 `더 불러오기`에 있을 때 누르면 요청이 끝날 때까지(연결이 끊긴 동안 포함) 영역이 초점을 지킨다. 성공하면 새로 들어온 첫 행으로 가고, 일시 실패면 목록 아래의 `다시 시도`로 간다. 확정 실패나 새 행이 없는 성공, 행이 모두 빠져 `다시 시도`가 본문에 뜨는 일시 실패, 다른 재조회가 요청을 대신한 때는 영역에 남는다. 요청 뒤 목록을 스크롤했으면 화면 위치를 그대로 둔다. 사용자가 초점을 옮겼으면 되돌리지 않는다.

- A `429` envelope's `detail.retry_after_seconds` is what the toast renders, via `formatRetryAfter` in `packages/feature/screens/src/lib/copy/rate-limit.ts`. A finite number greater than 0 and below 60 is shown as `{n}초`; 60 or above is rounded up to whole minutes (`{ceil(n / 60)}분`). The actor message is `요청이 너무 많습니다. {wait} 후 다시 시도해 주세요.` with that wait, or `요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.` when the value is missing, not a finite number, or not positive. The `Retry-After` header is parsed in `packages/feature/screens/src/lib/api/client.ts` and is not an input to this copy.
- `packages/feature/screens/src/lib/api/errorMapper.ts`'s `CATALOG` owns user-facing copy for most codes, keyed on `code`. The Triage mutation policy (`packages/feature/screens/src/features/voc/lib/triage-error-policy.ts`) classifies its own errors and uses the same rate-limit copy. The frontend **never** displays the raw English `message` field.
- `requestable_permission` (present on `permission.*` codes when safe) is forwarded into `<PermissionBlockedPanel state="request_access">` props automatically.

---

## 9. Acceptance Evidence Per Route

Per HANDOFF §5 P0/P1 reproduction criteria.

| Route | Curated screenshot | P0 (must match) | P1 (should match) |
|---|---|---|---|
| `/flow/inbox?focus=<id>` | `docs/design/history/feedbackops-prototype/screenshots/final-baselines/voc-inbox-detail.png` (full-page: `voc-inbox-detail-full.png`) | Reporter pill vs internal squared badge separation; 60px default row height; sticky `+ New VOC` action in toolbar; 3-tab composer; sticky next-action footer; entity trail action panel | Detail panel rhythm matches screenshot; Linked execution section sits above abstract trail; Compose tabs are visually distinct (megaphone icon for public) |
| `/flow/triage?focus=<id>` | `docs/design/history/feedbackops-prototype/screenshots/final-baselines/voc-triage-console.png` | Superseded by §3.3 for the rows, the bar and the panel layout. Still current: 4-second undo toast bottom-center; "큐가 비었습니다 · 현재 범위에 분류할 VOC가 없습니다" whole-queue empty state only when the queue total is a known 0, tab-scoped "이 탭에 해당하는 VOC가 없습니다" empty state otherwise | Severity picker uses 4 chips with helper tooltips; Triage 결과 미리보기 card mirrors the screenshot's labels |
| rail `VOC 등록` drawer | `docs/design/history/feedbackops-prototype/screenshots/final-baselines/voc-new.png` | Two-column form (1fr + 320px sidebar); compact `<FieldLabel>` style; MS chip strip; AA chips disabled when MS unselected; HTML5 dropzone with 25 MB hint; bottom action bar with "VOC 제출" disabled until valid | Reporter card + same-Managed-System peer card in sidebar; muted severity help line above the form (`심각도는 검토 후 운영팀이 결정합니다. 직접 설정할 수 없습니다.`); header back link returns to 처리함, or 내 VOC when settled nav counts omit the Inbox key; Source segmented control (no proxy sub-fields are built) |

**Acceptance use** (per HANDOFF §5): for clean-room implementation, compare against the screenshots only after the source docs are followed; never let the implementation regress from the contract because the screenshot is missing.

---

## 10. What This Spec Does Not Cover

| Topic | Where it lives |
|---|---|
| VOC Cluster CRUD, cluster detail panel | Shipped — FO ADR-0020 / FO ADR-0031 + `packages/feature/screens/src/features/voc-cluster/` |
| Finding create flow from VOC (`POST /vocs/:id/create-finding`) | Shipped in Slice 5 — FO ADR-0024 |
| Task Request from VOC (`POST /vocs/:id/request-task`) | Shipped in Slice 6 — FO ADR-0028 |
| Entity Links create UI, bulk-detach | Shipped in Slice 4 — FO ADR-0023 |
| Attachment upload backend (storage abstraction wiring, virus scan policy) | FO ADR-0011 implementation |
| Mobile / tablet layouts | Deferred per HANDOFF §11 |
| Notifications (subscribe / unsubscribe on kebab menu) | Not built — FO ADR-0014 derivative |
| VOC read-state, snooze, archive | Not built; menu items render disabled |
| Saved list views | Shipped as sidebar saved views (`packages/feature/screens/src/lib/api/saved-views.ts`, `docs/architecture/platform-api/api/saved-views.md`); `/vocs?view=list` is not a route |
| Draft VOC ("초안 저장") | Not built |

The committed search draft hook is shared at `packages/feature/screens/src/lib/useCommittedSearchDraft.ts` (also used by Task list/board and Findings); VOC search behavior is unchanged.

### Reporter severity projection (#1173)

`내 VOC` hides severity filters and sort options and the `high` / `high-no-link`
tabs for every actor. Restored bookmarks and saved views drop severity filters,
severity sorting, and these tabs from the URL before fetching with My VOC defaults.
Absent wire severity renders no indicator or badge. Visible null severity renders
no standalone indicator and no `심각도 미지정` announcement. The list row draws a left
accent bar only while it is selected (the accent token for every severity state,
including absent and null); unselected rows have no bar. Severity is encoded
once per view: the list row announces it only through its `SeverityBadge`
(`심각도 낮음/중간/높음/심각`, retained on every row that has one; an Inbox row takes the word
`심각도` from its column name), the selected-row accent bar is
decorative, and the detail panel keeps severity in the Triage block — the metadata strip
below the body carries only Managed System and source context.

### Inbox list (#4765)

`<VocInboxTable>` is one ARIA table. Its column names (제목, 심각도, 상태, 담당자) stand once above the
rows, and each column starts at the same place in every row. Ordinary status is a dot and a word;
only `다시 처리 중` and `담당자 없음` are filled (`담당자 없음` stays neutral in the `미배정` tab).

- **Lower line:** number, system (`(보관됨)` when archived), analytics area when the VOC has one, created
  time, `신고 <name>` and attachments, as text. No line starts or ends with a separator, and separators
  are not read out. The column that holds this line is named `등록 정보` for assistive technology only.
- **Narrow list** (container under 42rem): severity and status move to the lower line; the assignee stays.
- **Title:** two lines at most, the full text in its `title`.
- **Row name:** each cell with its column name, so a focused row tells the assignee from the reporter.
  A row whose owner fields were withheld names no assignee and leaves the cell empty.
- **Detail:** `같은 시스템의 VOC` follows the same status and severity rule. The metadata strip is plain text,
  and the severity in `분류 (읽기 전용)` has no fill. The status at the top of the detail stays a filled badge.

### Detail follow-up trail and primary action (#1225)

The existing detail panel's 이력 section renders the backend-projected
`linked_execution.trails` with `LinkedEntityTrail`: readable Cluster
memberships and the canonical Finding → Task Request → Task branches, including
Finding → Task branches and Request-only follow-up. Cluster membership is
provenance, not an entity-link tuple. Bare membership keeps `연결된 실행 없음`
and `Finding 생성`; several Clusters and branches are retained rather than
collapsed into compatibility refs. Existing direct `links` still render;
rows already in the projection are not duplicated in that legacy list.

Only backend-approved summaries supply node labels and statuses. Allowed
operator nodes open their existing Cluster, Finding, Task Requests or Task
route, with a plain-text fallback when no navigation callback exists. The
full Task DTO guard remains operator-only; inherited Task labels come from
backend summaries. Hidden edges render nothing and do not affect empty state
or CTA. Denied edges acknowledge only the safe blocked category; Task reporter
summaries have no internal navigation. Per-edge groups are labelled with the
readable endpoint display IDs so repeated nodes can be distinguished.

For Admin/Developer, disclosed follow-up changes the primary action to
`연결된 실행 확인`, which scrolls to the existing trail section without navigating
to a denied or summary-only target. With none disclosed, `Finding 생성` remains.
`Task 요청` and the inline request draft flow remain available. This projection
does not change the mounted panel or composer/draft lifetime.

### Detail no-follow-up decision (#1226)

The `후속 조치 불필요로 결정` action appears when the actor has Triage permission
and `follow_up.can_record` is true. Its dialog requires a nonblank reason, rejects
whitespace-only input, and limits the reason to 2,000 characters. A recorded
decision shows its reason and a metadata line with the actor name (falling back
to the actor ID) and short date.

With Triage permission, `follow_up.can_withdraw` exposes `결정 철회`; withdrawal
sends a bodyless request. A failed record submit keeps the draft and reuses its
idempotency key on retry. The draft is discarded when the VOC, Managed System
scope, permission, or follow-up eligibility changes.
