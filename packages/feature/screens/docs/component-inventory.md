# Frontend Component Inventory

## Purpose

This inventory defines the reusable components that should exist before domain screens are built. The shipped feature-owned `src/ui` export inventory is `packages/feature/screens/src/ui/index.ts` (shared parts such as `EmptyState` and the shells come from `@ap/ui`); this document describes reusable component contracts and required states.

Component ownership paths live in `packages/feature/screens/docs/component-stack.md`.
Screen mapping lives in `packages/feature/screens/docs/ui-design-system.md`.

## Token Governance

```text
- packages/feature/screens/docs/tokens.md provides raw visual token seed.
- Frontend components consume semantic tokens from the design system layer.
- Screen code must not hard-code colors, radii, or shadows.
- New tokens require updating this document or packages/feature/screens/docs/ui-design-system.md.
```

## Primitive Components

| Component | Variants | Required States | Accessibility Contract |
| --- | --- | --- | --- |
| Button | primary, secondary, subtle, destructive; `size=toolbar`, `icon-sm`, `icon-xs`; `spacing=compact`; `padding=compact`; `wrapText` (size `sm` only) | hover, pressed, focus-visible, disabled, loading | label required |
| FieldLabel | `appearance=section`, `tone=secondary` | default, required, help tip | associated control; the required `*` is `aria-hidden`; the help tip trigger has an accessible name |
| FieldRow | `inset=none`, `layout=property` | default, detail property | label and value remain readable |
| Card / CardContent | `Card padding=compact`; `CardContent padding=none` | default | presentational container |
| EmptyState | `density=compact`, `padding=wide` | title, optional body, icon, action | useful text; action is keyboard reachable |
| IconButton | subtle, selected, destructive | hover, pressed, focus-visible, disabled | aria-label and tooltip required |
| Badge | status, signal, visibility, permission | default, muted, urgent, blocked | text label required |
| TextInput | default, search, invalid | focus, disabled, invalid, loading | associated label and error |
| Textarea | default, public-update, internal-note | focus, disabled, invalid | associated label and error |
| RichEditor (+ RichContentRenderer for read) | voc-description, reporter-reply, public-update, internal-comment; `RichContentRenderer size=sm` | focus, disabled, invalid, uploading, readonly | label, toolbar, and editor region required |
| Select | single, multi; `SelectTrigger appearance=canvas`, `appearance=field`, `density=compact` | focus, disabled, invalid, loading | keyboard navigable |
| DatePicker | typed date, calendar; `appearance=detail` | focus, disabled, invalid, min/max, clear, keyboard navigation | associated label; live validity for submit gating; error appears after blur or submit; calendar is keyboard accessible |
| Combobox | user, analytics-area, entity | focus, empty, loading, error, disabled option | keyboard navigable; disabled options are labelled, `aria-disabled`, skipped by keyboard and cannot be selected |
| Checkbox | default, indeterminate | focus, checked, disabled | label required |
| RadioGroup | default, segmented; `spacing=compact` | focus, selected, disabled | group label required |
| TabsList / TabsTrigger | default | focus, selected, disabled | keyboard navigable; Tabs semantics preserved |
| ToggleGroup | `appearance=filter` | selected, unselected, disabled | group semantics preserved |
| Tooltip | text, shortcut; `TooltipContent size=sm` | open, closed | not sole source of critical info |
| Popover | menu, info, picker; `PopoverContent padding=compact`, `none` | open, focus-trapped when interactive | escape closes |
| Dialog | confirmation, destructive; `DialogFooter spacing=compact` | open, loading, error | focus trap |
| Drawer | create, detail, multi-step | open, dirty, loading, error | focus management |
| Toast | success, error, warning, info | visible, dismissed | non-blocking |
| Skeleton | row, panel, card; `shape=rounded` | loading | reduced motion safe |
| `SkeletonRows` | `size=compact` (`h-12`), `regular` (`h-14`); caller-owned count | loading | decorative placeholders |
| `SkeletonBlocks` | `line`, `title`, `body`, `badge` detail presets | loading | decorative placeholders |
| `ProgressMeter` | `size=thin` (4px), `normal` (6px); `clip` (clip the fill to the rounded track; off by default); primary, success, warning, danger tones; unannotated by default, decorative, or labeled meter/progressbar semantics | current value | caller preserves its prior accessibility mode; decorative parts are hidden |
| `StatusBadgeFrame` | reporter, task, severity, compact, compact-identity, compact-outline, link geometry; `plain` (mark and word, no fill) for ordinary states in a list; shared semantic tones | caller-owned state-to-tone map | text label required; indicator optional |
| `ManagedSystemMark` | 16, 18, 22, 28px square marks | known and fallback color | decorative; adjacent system name supplies identity |
| `KeyboardShortcut` | compact keyboard hint | platform-specific label | hint text remains readable |
| `ToolbarKicker` | label, divider, route name | workbench toolbar identity | route name and label remain text |
| ToggleGroupItem | `appearance=selected-filter` | selected, unselected, disabled | keyboard navigable |
| Avatar | user, team | default, missing image | text fallback |
| Table | data, comparison | loading, empty, selected | keyboard row navigation |
| ListRow | object, action-queue | hover, selected, active, permission-limited | row action is keyboard reachable |
| Panel | detail, blocked, create | loading, dirty, error | close is keyboard reachable |
| DetailPanelHeader | VOC, Finding, Task Request, Task, Milestone, Survey, Cluster | record id available or omitted | consumer-owned label/accent chip (map: `src/lib/copy/detail-panel.ts`) uses its accent and dot; Milestone uses `appearance="badge"`, other headers retain the accent stripe; fullscreen toggle sits before close inside the detail slot |
| DetailPanelReadingColumn | detail slot, Triage | expanded, collapsed, no fullscreen context | expanded: centred 60rem column with bordered gutters; otherwise `contents`, so the panel stays mounted across the toggle |
| UnassignedBadge | owner, reviewer | assigned value or missing | default label is `담당자 없음`; reviewer uses `검토자 없음`; danger tone (default) includes text; `tone="neutral"` only inside unassigned views (Inbox `tab=unassigned`, Triage unassigned) |
| Toolbar | view, action, bulk | default, selection-active | one primary action maximum |

## Composed Components

This list is the original prescriptive inventory and several entries were never built under these names, or at all. The platform shell is `AppShell` / `AppRail` / `AppSidebar` (`packages/sdk/shell/src/frame/`); the built mapping below identifies the current owners. Route shells (`ListShell`, `PageShell`) and `ObjectRow` live in `@ap/ui` (`packages/sdk/ui/src/layout/`, `packages/sdk/ui/src/data/ObjectRow.tsx`). Treat the current platform contracts and SDK code as authoritative when they disagree with a design-time name here. The Built Mapping section below maps design-time names to what shipped.

```text
AppShell (platform shell)
RoleLevelAwareSidebar (built as AppRail + AppSidebar)
ManagedSystemScopeSwitcher (built as the AppSidebar scope control, #143)
ScopeFilterBar
ObjectList
InboxList
DataTable
DetailPanel
LinkedEntityTrail
EvidenceHighlight
StatusBadge
SignalBadge
PublicUpdateComposer
ConversationComposer
ReporterSummaryBlock
ActionQueueRow
PermissionBlockedPanel
CommandMenu
ActionToolbar
ManagedSystemPicker
AnalyticsAreaPicker
ReviewerPicker
UserPicker
AuditTimeline
```

## Built Mapping

Names in the primitive table and the composed list above are design-time names. This table maps them to what shipped; `packages/feature/screens/src/ui/index.ts` is the inventory of the 18 feature-owned `src/ui` exports only; SDK parts (shells, `ObjectRow`, `RichEditor`, panels, toolbars, forms) are exported from `@ap/ui` (`packages/sdk/ui/src/index.ts`).

| Design-time name | Shipped as | Path |
| --- | --- | --- |
| AppShell | `AppShell` | `packages/sdk/shell/src/frame/AppShell.tsx` |
| RoleLevelAwareSidebar | `AppRail` + `AppSidebar` | `packages/sdk/shell/src/frame/` |
| ManagedSystemScopeSwitcher | scope selector (`ManagedSystemScopeOption`), rendered by `AppSidebar` and the platform `목록 범위` | `packages/feature/screens/src/operator-screens/scope-picker/ManagedSystemScopePicker.tsx` |
| ObjectList, ListRow | `ObjectRow` + `ListToolbar` / `ListTabs` + `ListStateMessage` | `@ap/ui` (`ObjectRow`, `ListToolbar`, `ListTabs`), `packages/feature/screens/src/components/ListStateMessage.tsx` |
| Two-line Finding list | `ListTable` and `ListTableLoadingRow`, composed by `FindingListTable` | `@ap/ui`, `packages/feature/screens/src/features/findings/components/FindingListTable.tsx` |
| VOC inbox table, rows and loading rows | VOC declares the column layout and cell contents using the shared `ListTable` parts | `@ap/ui` (`ListTable`, `ListTableRow`, `ListTableCell`, `ListTableLowerLine`, `ListTableLoadingRow`), `src/features/voc/components/list/VocInboxTable.tsx` |
| Survey management table, rows and loading rows | Survey declares the title, status and operator columns and the lower line of number, type and system using the shared `ListTable` parts | `@ap/ui`, `src/features/surveys/components/list/SurveyTable.tsx` |
| Entity link table, rows and loading rows | Integration declares one column per kind of value (출발, 관계, 도착, 상태, 시스템, 생성자, 업데이트, ID) using the shared `ListTable` parts in the `one-line` row size. Rows are read-only. Under 56rem system, creator, updated time and ID move to the lower line. Under 42rem the two ends and the relation stack. An end stays on one line. System and creator names are always shown in full and wrap when space is tight. Long words can break within the column. A restricted link shows `권한 제한` and `접근할 수 없는 항목` in place of its ends | `@ap/ui` (`ListTable` parts), `src/features/integration/components/EntityLinksTable.tsx` |
| VOC inbox and detail fact line | Plain facts separated by decorative dots | `@ap/ui` (`FactLine`, `Fact`) |
| Active filters | `ActiveFilterBar` — presentational chips with visible labels, tooltip-backed remove buttons, and one clear-all control; empty items render nothing | `@ap/ui` |
| FilterViewTabs, Toolbar | `ListTabs` composed by `ListToolbar`, with `ListFilterButton` and `ListSortButton` | `@ap/ui` |
| LoadingState, ErrorState | `Skeleton` rows; `ListStateMessage` `error` variant | `@ap/ui`, `packages/feature/screens/src/components/ListStateMessage.tsx` |
| BulkActionBar | internal `BulkActionBar` of the VOC list (actions disabled by design) | `packages/feature/screens/src/features/voc/components/list/VocList.tsx` |
| DetailPanel, Panel | `DetailPanelHeader`, `DetailPanelReadingColumn`, `DetailPanelSectionNav` (mount the nav as a sibling above the scroll root; the cover is then the strip's overlap with the root), `PanelTitleBlock` (`inset=none`), `PanelSectionTitle` (`inset=panel`, `size=tiny`), `FieldRow`, `NestedTextBlock`, `Callout` | `@ap/ui` |
| StatusBadge | shared `ReporterStatusBadge` (`appearance=list`: dot and word, filled only for `reopened`), `InternalTaskBadge` and `LifecycleListStatus` (hollow draft, blue active, green done, gray ended). `SurveyStatusBadge` and `FindingStatusBadge` use the shared lifecycle marks for `appearance=list`. Other badges include `LinkStatusBadge` (dot and word, filled only for `stale` and `revoked`), `MilestoneStatusBadge` and `PermissionRequestStatusBadge`. | `packages/feature/screens/src/ui/badges/`, `packages/feature/screens/src/features/surveys/components/`, `packages/feature/screens/src/features/findings/components/`, `packages/feature/screens/src/features/integration/components/`, `packages/feature/screens/src/features/tasks/components/`, `packages/feature/screens/src/features/home/permission-requests/` |
| SignalBadge | `SeverityBadge` (default accessible prefix `심각도`; full `ariaLabel` override for Task `우선순위`; `appearance=plain`: mark and word without a fill), `SeverityIndicator` (full `label` override; from `@ap/ui`), `UnassignedBadge`, `ManagedSystemPill`, `EntityIconBadge`, generic `OutlineBadge` | `packages/feature/screens/src/ui/badges/`, `packages/feature/screens/src/ui/indicators/` |
| RichContentEditor | `RichEditor` + `RichContentRenderer` (from `@ap/ui`; the allowlist drift anchors `allowlist-local.ts`, `sanitizeClient.ts`, `fixtures-local.ts` live in `packages/sdk/ui/src/rich-content/`) | `packages/sdk/ui/src/rich-content/` |
| PublicUpdateComposer | feature-local `PublicUpdateComposer` | `packages/feature/screens/src/features/voc/components/detail/` |
| ConversationComposer | feature-local `ComposerSection` + `ComposerTabs` hosting `PublicUpdateComposer`, `ReporterReplyComposer`, `InternalCommentComposer` | `packages/feature/screens/src/features/voc/components/detail/` |
| Evidence inventory | feature-local `EvidenceContent`, `EvidenceMetadata`, `EvidenceRow`, `EvidencePanel` | `packages/feature/screens/src/features/integration/components/` |
| EvidenceHighlight | feature-local `EvidenceHighlights` | `packages/feature/screens/src/features/findings/components/FindingDetail/` |
| Integration destination card | feature-local `IntegrationJumpCard`; optional secondary link is a sibling of the primary anchor (Coverage Area tab) | `packages/feature/screens/src/features/integration/components/IntegrationDashboardCards.tsx` |
| ActionQueueRow | feature-local `ActionQueueRow` (Home); `IntegrationDashboardCards` (Integration) | `packages/feature/screens/src/features/home/DashboardScreen.tsx`, `packages/feature/screens/src/features/integration/components/IntegrationDashboardCards.tsx` |
| CommandMenu | `CommandPalette` hosted by the platform shell | `packages/sdk/shell/src/routing/CommandPalette.tsx` |
| UserPicker | feature-local `OwnerPicker` (VOC Triage owner) | `packages/feature/screens/src/features/voc/components/triage/OwnerPicker.tsx` |
| Drawer | `Sheet` | `@ap/ui` |
| Toast | Platform toast stack; `sonner` / `UndoToast` remain public SDK exports | `packages/sdk/shell/src/frame/AppShell.tsx`, `@ap/ui` |
| Avatar | `Avatar`, `UserAvatar`, `UserChip` | `@ap/ui` |
| TextInput | `Input` | `@ap/ui` |
| Progress indicator | `ProgressMeter` | `@ap/ui` |
| Status badge frame | `StatusBadgeFrame` | `@ap/ui` |
| Managed System square mark | `ManagedSystemMark` | `packages/feature/screens/src/ui/badges/ManagedSystemMark.tsx` |
| Loading rows and panel blocks | `SkeletonRows`, `SkeletonBlocks` | `@ap/ui` |
| Keyboard shortcut hint | `KeyboardShortcut` | `@ap/ui` |
| Icon button with a name tag | `IconButton` | `@ap/ui` |
| Workbench toolbar kicker | `ToolbarKicker` | `@ap/ui` |
| Picker option grid | `PickerOptionGrid` (VOC triage) | `packages/feature/screens/src/features/voc/components/triage/PickerOptionGrid.tsx` |

Built under the same name: `LinkedEntityTrail`, `ManagedSystemPicker`, and `AnalyticsAreaPicker`. `PermissionBlockedPanel` is forwarded from `@ap/ui` through its local compatibility module.

Never built: `Table` / `DataTable`, `InboxList`, `ScopeFilterBar`, `ReporterSummaryBlock`, `ActionToolbar`, `ReviewerPicker`, `AuditTimeline`.

## Implemented Shared Flow Components

- `CommandPalette` (`packages/sdk/shell/src/routing/CommandPalette.tsx`) — the inventory's `CommandMenu`, hosted by the platform shell. Its dialog and palette treatment use SDK `@ap/ui` primitives.
- `packages/feature/screens/src/features/cross-system/request-task/TaskRequestDraftCard.tsx` — neutral inline source request form and pending-source read presentation with the contract fields Evidence Summary and Requested Outcome; source mutations stay in their owning features.
- `ListTabs` — reusable 28px list tab strip with optional bare counts, icons, native title tips, overflow controls, and an optional `maxVisible` that folds the remaining tabs into a 「더보기」 menu; composed by `ListToolbar`.
- Internal `useHorizontalOverflow` (`@ap/ui`) — shared 1px scroll-edge state, resize observation, direct-child rebinding, and cleanup for `ListTabs` and `DetailPanelSectionNav`. Each consumer retains its active-item reveal, fade or scrollspy behavior, and component-specific layout rules.

## Status And Signal Catalog

```text
VOC Row Status Signals:
- Reporter-facing VOC Status: public progress shown to Reporter.
- VOC Triage State: internal workflow state for classification and follow-up decisions.
- Ownership State: unassigned, assigned user, or assigned team.
- Linked Execution Signal: linked Finding, Task Request, Task, or explicit no-follow-up-needed decision.
- These signals may appear in one row, but Reporter-facing VOC Status and VOC Triage State must be visually distinct and must not collapse into one generic status badge.

Reporter-facing VOC Status:
- 접수됨
- 검토 중
- 담당자 배정됨
- 처리 중
- 해결 준비 중
- 해결됨
- 다시 처리 중
- 종료됨

Task Status:
- Backlog
- Todo
- Doing
- Review
- Done
- Released
- Reopened

Task Request Status:
- pending_review
- approved
- rejected
- needs_more_evidence
- converted

Milestone Detail:
- Header with title, Primary Managed System, Analytics Area, owner, status, due date, and actions
- Overview section for why the milestone exists and source context
- Tasks section with child Task list
- Evidence section with linked Evidence Highlights and source objects
- Activity section with decisions, audit events, and updates

Milestone List Row:
- Title and source context
- Managed System and Analytics Area
- Owner, status, due date, and progress

Finding Status:
- draft
- active
- not_actionable
- converted
- archived

Permission Request Status:
- pending
- needs_more_info
- approved
- rejected
- expired
- revoked

Visibility:
- internal_only
- summary_visible
- visible_to_reporter
- admin_only
```

Rich content surfaces:

```text
- voc-description
- reporter-reply
- public-update
- internal-comment
```

Rich content constraints:

```text
- One shared WYSIWYG-first editor foundation across all rich-content surfaces.
- Surface-specific toolbar and rendering restrictions are required.
- Inline images are uploaded/stored as attachments and referenced from rich content.
- External image URLs and base64 body images are not allowed for inline rendering in MVP.
- Rich tables are editor nodes; large spreadsheets are file attachments.
```

## Visual State Requirements

```text
- Focus-visible must be visible on every surface (light canvas, tinted selected rows, cards).
- Selected row and hover row must be distinguishable.
- Disabled content must remain readable enough to explain why action is blocked.
- Invalid fields must show text and border/ring state, not color alone.
- Destructive actions must use destructive label and confirmation when irreversible.
- Loading and optimistic states must not erase user input.
- Permission-limited states must show PermissionBlockedPanel or summary-visible content.
```

### ListFrame and ListSection (application list composition)

`packages/feature/screens/src/components/ListFrame.tsx` places the parts of a list. A screen hands over what
`listView` said, its rows, one piece for each other state (waiting, failed, refused, empty) and the action of
the next page. `ListFrame` fills a screen through `ListShell`; `ListSection` stands in a page or pane, with a
scroll box of its own when it gets `scroll`. Both draw the same order: toolbar, tabs, `head`, the notice, then
the body and `ListLoadMore` last. The notice stays outside the scroll box. The next page control stays mounted
in every state but a refusal, so it can keep its focus when the rows are gone. A board column, a field of a form
and a record feed place their parts themselves; `list-body-guard.node.test.ts` names each with its reason.
They still take `more` from `listView`. Filter choices and counts go in as `beside` reads: the same notice tells
their failure, and one press asks each failed key once.
A refusal of one read takes only its own rows. The other lists stay in place while they are asked again, and a
failure of that read shows the notice over the rows.

A part that leaves with the focus in it hands the focus to the nearest named frame around it through
`useFocusHandOver`: a failed first read, and the board columns when every one of them is empty. A focus the
user has moved elsewhere stays there.

### ListLoadMore (application list composition)

`packages/feature/screens/src/ui/components/ListLoadMore.tsx` composes the existing ghost,
small Button with the Entity Link inventory's centred footer placement. Finding,
Task list, Task Request queue, Recovery queue, Evidence, Entity Link inventory, Task
board columns, the Triage queue, the Add VOC dialog, the survey pickers, survey participation,
notifications, progress notes, Inbox and the public VOC list consume it. A screen gives its
own words with `label` and takes the line above away with `divider={false}` where the rows
do not run on to it. It never moves focus, and a
change of focus never changes the layout. It is absent without another page, busy
while loading (`aria-disabled`, like the inventory's own control, so it keeps
keyboard focus and a press does nothing; it stays a pointer target, so a second click keeps the focus too;
a held Enter is one press), and offers
retry after a next-page failure without replacing loaded rows or counts. While the
whole list is read again, or has to be after a failure, it stays in place as
`unavailable`. When there is no next page while
the button has focus, it stays `aria-disabled` under the same name; switching to
another window is not leaving, because `document.activeElement` stays on the
button. Once focus leaves, the button goes and its place stays empty until there is
a page to ask for again: a press elsewhere takes focus at pointer down, and a footer
closing then would move the pressed control away. Without focus it leaves at once.
It never says that everything is loaded: a replaced list that has not answered or
that failed has no next page either. A list that wants focus on a newly loaded row moves it itself, as the public
VOC list does (`specs/voc.md` §8.2). Without `label`, copy reuses `HOME_INBOX_COPY`'s load-more;
loading and retry strings are always its own. Ordinary Button keyboard focus remains
available; permission-blocked and initial-error screens do not render the
control.

### PermissionScopeTargetFields (Site·공정 permission target)

`packages/feature/screens/src/components/PermissionScopeTargetFields.tsx` renders the
Site and 공정 `Select`s of the target of one capability (ADR-0154 decision 6):
`scope.read`, or a declared capability granted per Site (ADR-0192). The request
dialog, the requester's 권한 요청 page, the 권한 부여 form and department rules
consume it. Each host owns its scope-kind control and passes the result of
`evaluateScopeTarget` and a retry callback. Choices come only from
`GET /permission-requests/scope-candidates` (decision 5): `request` mode offers
what the caller does not hold yet, `grant` mode the whole catalog. The host
reads coverage for the capability (`?capability=`, absent for `scope.read`).
Grant forms require the result to be ready before sending. During refresh, an
offered draft stays visible while sending waits for confirmation. The 권한
요청 page and the 권한 부여 form put the shared `GroupedSelectionList` in single
mode above these fields only when such a declared capability is offered. Copy and
target labels live in `lib/copy/permission-scope.ts`.


### MyVocsRecoveryLink (blocked-state recovery link)

`packages/feature/screens/src/components/MyVocsRecoveryLink.tsx` is the single blocked-state
detour to 내 VOC (#1264): a secondary compact `Button` wrapping the
`/vocs?view=my` link with the `GLOSSARY.myVocs` label and a trailing arrow.
Task list, Task board, VOC Inbox, VOC Triage, Findings list and the Home
reporter layout consume it instead of per-screen links. A screen renders it
only in the permission-blocked states that already offered the detour.

### Recovery composition (Integration-owned, FO ADR-0067)

| Component/seam | Location | Contract |
| --- | --- | --- |
| `useRecoveryQueueCore` | `packages/feature/screens/src/features/integration/recovery/useRecoveryQueueCore.tsx` | ObjectRow/ListToolbar/ListLoadMore composition; bounded operational/actionable reads, hidden/history tabs and URL selection. |
| `RecoveryPanel` | `packages/feature/screens/src/features/integration/recovery/RecoveryPanel.tsx` | Existing PageShell detail slot; backend safe summaries/actions, personal presentation, independent loading/error/resolved states and keyboard close/focus. |
| `RecoveryFreshness` | `packages/feature/screens/src/features/integration/recovery/RecoveryFreshness.tsx` | One line for server computation time, last successful refresh and stale marker; queue/detail suppress matching page timestamps unless stale. Times use the host Kernel notation through `FeatureTimestamp` (summary; queue rows use list), viewer zone (#2587). Shared by Home, Integration and Coverage. |
| Integration public seam | `packages/feature/screens/src/features/integration/public.ts` | Home consumes recovery composition/freshness only through this module; Home/Integration routes inject `RenderRecoveryAccess` so Integration internals remain Admin-free. |
| Recovery invalidation | `packages/feature/screens/src/lib/query/recovery.ts` | Neutral recovery/summary query prefixes; presentation also refreshes owning source caches. Source mutation hooks own their source invalidation. |

The host retains PageShell ownership. Inbox unregisters Home's slot, resolved selections
stay readable, and late personal PATCH completion cannot close a newer selection.

### ResponsibilityEditor Actor candidates

The Task assignee and Task Request reviewer editors read Actor candidates for
the record's Primary Managed System through the same lookup as Task conversion.
An explicit Actor assignment requires a successful lookup. An ineligible saved
Actor remains visible as the current value and is excluded from the options.
A failed lookup offers retry. If a save rejects an Actor as ineligible, the
editor clears the selection, explains the required permission, and refreshes
the candidate list.

### ResponsibilityEditor stale-write recovery

Task detail supplies `onStaleWrite` to refetch its exact Task query. A rejected
409 stale write retains the assignment draft, clears the submission key, and waits
for the read before enabling another save. The next attempt uses the refreshed
Task version; ambiguous failures retain the existing key.
