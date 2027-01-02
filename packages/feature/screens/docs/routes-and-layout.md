# Routes And Layout

Current platform entry and navigation are owned by [ADR-0100](../../../../docs/adr/0100-feature-navigation-and-independent-access.md). Operator features are in the operations console; personal features use global My Activity and platform entry points. Routes in this document describe feature intents interpreted by the platform bridge, not a separate application or product space.

## Purpose

This document defines retained semantic screen URL state and list/detail behavior. #597 retires the standalone host. Paths below are screen intents consumed by the bridge, not deployed standalone routes or a redirect table. Actual platform menu URLs live in the feature suite menu packages under `platform/` and `packages/feature/bridge/src/feature/*-routes.ts`. Old Home tabs, app rail/sidebar, login/bootstrap and file-route registration are retired; the platform owns those compositions. Test-local adapters may still exercise screen state through a memory router.

Product UI intent lives in `docs/product/features/12-ui-ux-principles.md`.
Reusable component contracts live in `packages/feature/screens/docs/ui-design-system.md`.

## Route Contract

```text
/
/home?tab=dashboard|inbox&managedSystem=:managedSystemId
/vocs?view=triage&tab=unassigned&managedSystem=:managedSystemId|all&selected=:vocId
/vocs?view=inbox&managedSystem=:managedSystemId|all&selected=:vocId
/vocs?view=my&selected=:vocId
/voc-clusters?managedSystem=:managedSystemId|all&selected=:clusterId
/voc-clusters/:clusterId
/surveys?managedSystem=:managedSystemId|all&selected=:surveyId
/surveys/:surveyId?managedSystem=:managedSystemId|all&filter.analytics_area=:areaId|unset&status=open&follow_up=needed&builder=true&returnTo=:encodedQueueUrl
/surveys/:surveyId/results
/surveys/:surveyId/follow-up
/surveys/participate
/surveys/:surveyId/respond
/tasks?view=my&q=:query&managedSystem=:managedSystemId|all&param=:taskId
/tasks?view=inbox&managedSystem=:managedSystemId|all
/tasks?view=requests&managedSystem=:managedSystemId|all&param=:requestId
/tasks?view=backlog&q=:query&managedSystem=:managedSystemId|all&param=:taskId
/tasks?view=board&q=:query&managedSystem=:managedSystemId|all&param=:taskId&public_update=missing
/tasks?view=milestones&managedSystem=:managedSystemId|all&param=:milestoneId
/integration?managedSystem=:managedSystemId|all
/findings?q=:query&managedSystem=:managedSystemId|all&selected=:findingId&execution=none&assignment=assigned|unassigned&filter.analytics_area=:areaId|unset&status=active&returnTo=:encodedVocUrl
/findings?selected=:findingId (semantic selected-record intent)
/integration/evidence?managedSystem=:managedSystemId|all&source=voc|survey_response|note&q=:query&selected=:highlightId&cursor=:opaqueCursor
/integration/coverage?managedSystem=:managedSystemId|all
/integration/links?managedSystem=:managedSystemId|all&status=active|stale|detached|revoked&type=related_to&q=:query
/admin/managed-systems
/admin/analytics-areas?managedSystem=:managedSystemId&includeArchived=true&selected=:analyticsAreaId
/admin/permissions/requests?tab=:tab&selected=:requestId
/admin/permissions/grants?tab=denies&selected=:permissionId
/admin/settings
```

| Deep-link route | Search keys | Omitted defaults |
|---|---|---|
| `/findings` | `q`, `managedSystem`, `selected`, `execution`, `assignment`, `filter.analytics_area`, `status`, `returnTo` | `managedSystem` for the caller's effective scope union (`all` is also accepted); `selected` when none is selected; `execution`, `assignment`, `filter.analytics_area` and `status` when unfiltered; `returnTo` unless the selected Finding was opened from a VOC flow |
| `/vocs` | `view`, `tab`, `q`, `managedSystem`, `selected`, `filter.severity`, `filter.reporterStatus`, `filter.owner`, `filter.analytics_area`, `sort`, `action`, `returnTo` | `view` for the Inbox default; `action` unless the create form is open; `returnTo` unless opened from a recovery queue; `tab`, `q`, `selected`, filters and `sort` when unset (`sort` defaults to `created_at:desc`; Triage has no `sort` or `q`); `managedSystem` for the caller's effective scope union (`all` is also accepted). There is no `cursor` key: paging state never enters the URL. |
| `/findings/:findingId` | `returnTo` | Retired standalone redirect; use the selected-record intent with `returnTo` |
| `/surveys` | `managedSystem`, `selected`, `filter.analytics_area`, `status`, `follow_up` | `managedSystem` for the caller's effective scope union (`all` is also accepted); `selected` when none is selected; `filter.analytics_area`, `status` (`open`) and `follow_up` (`needed`) when unfiltered |
| `/surveys/:surveyId` | `managedSystem`, `filter.analytics_area`, `status`, `follow_up`, `builder`, `returnTo` | Same list-filter omissions as `/surveys`. Selection is the path `surveyId`, not a search key. `builder` unless the builder is open; `returnTo` unless opened from a recovery queue. The detail toolbar matches the index list (title, create, chips). Row selection and chip removal stay on `/surveys/:surveyId` and keep unrelated search. Close returns to `/surveys` with the remaining list context and drops `builder` and `returnTo`. |
| `/surveys/:surveyId/follow-up` | `returnTo` | `returnTo` unless opened from a recovery queue |
| `/surveys/participate` | — | No search state |
| `/surveys/:surveyId/respond` | — | No search state; respondent surfaces do not carry Managed System scope |
| `/voc-clusters` | `managedSystem`, `selected` | `managedSystem` for the caller's effective scope union (`all` is also accepted); `selected` when none is selected |
| `/voc-clusters/:clusterId` | — | No search state; the cluster id is the path param and the cluster list stays as the list context |
| `/tasks` | `q`, `view`, `param`, `managedSystem`, `public_update`, `filter.analytics_area`, `status`, `status_group`, `overdue`, `reporter_update`, `returnTo` | `view` for the backlog list; `param` when none is selected; `managedSystem` for the caller's effective scope union (`all` is also accepted); `public_update` (`missing`) unless filtering the board, backlog or My list to Released Tasks missing a public update (the board shows it as a removable `ActiveFilterBar` chip); `filter.analytics_area`, `status`, `status_group` (`in-flight`), `overdue` (`true`) and `reporter_update` (`needed`) when unfiltered — these apply to backlog and My only, not the board |
| `/home` | `managedSystem`, `tab`, `category`, `selected`, `presentation`, `history`, `returnTo`, `cursor` | Dashboard tab, visible presentation, history=false and absent filters/selection/return/cursor; Home scope is a UUID when explicit |
| `/integration` | `managedSystem`, `category`, `selected`, `presentation`, `history`, `returnTo`, `cursor` | `managedSystem` for the caller's effective scope union (`all` is also accepted); visible presentation, history=false and absent filters/selection/return/cursor |
| `/integration/evidence` | `managedSystem`, `source`, `q`, `selected`, `cursor` | omit unfiltered defaults; selection uses a local highlight UUID; cursor is opaque |
| `/integration/links` | `managedSystem`, `status`, `type`, `q` | `managedSystem` for the caller's effective scope union; `status` and `type` when unfiltered; `q` (trimmed, at most 200 characters, omitted when empty) searches endpoint display IDs and titles the caller can read |
| `/admin/analytics-areas` | `managedSystem`, `includeArchived`, `selected` | `managedSystem` for all Managed Systems; `includeArchived` when archived records are hidden; `selected` when none is selected |
| `/admin/permissions/requests` | `tab`, `selected`, `returnTo` | `tab` for the pending tab; `selected` when none is selected; `returnTo` unless opened from a recovery queue |
| `/admin/permissions/grants` | `tab`, `selected` | `tab` for grants; `selected` when none is selected |

VOC scope accepts only a UUID or `all`. The host validates it before mounting Inbox or Triage. Inbox severity, reporter-status and owner comma lists use the shared list-query schemas; invalid values remain in the address with the rejection warning and send no list request. The platform Triage route carries scope, tab, focus and Analytics Area; it does not declare those three Inbox filter keys.

**Standalone return removed (#597).** `platformReturn`, `/me.platform_return_origins` and `PLATFORM_RETURN_ORIGINS` are retired. The platform keeps bounded internal `returnTo`; its URL/permission contract and retained feature filters are unchanged. Historical FO ADR-0071 describes the removed standalone design.

Route naming rules:

```text
- Home is the user-facing navigation label for `/home`; `/` is an entry-only redirect.
- Findings routes at top-level `/findings`. Feature code lives in `features/findings/`, not under Integration.
- Evidence, Coverage, and Links are shipped under `/integration/*` (FO ADR-0065).
- Task Requests are Tasks intake routes, not top-level routes.
- Analytics Areas, Permission Requests, and active grants/denies are Admin routes,
  not top-level work routes.
- Managed Systems are MVP scope, filters, defaults, and dashboard grouping; they do not create per-Managed-System route trees.
- Managed System registration and re-registration close the submitting dialog as soon as the write succeeds. Registration of the submitted
  slug stays disabled while the registry has no answer or still displays an answer from a read started before the acknowledgement.
  Other slugs can be submitted.
  Registry reads supply the rows, labels, and counts.

For these registrations and manual same-System VOC Cluster creation, the screen supplies each governing query and the answer it uses to
draw an action or reconcile selection. The save takes effect over each answer until a successful full read started after the write acknowledgement
replaces it. The rule applies when the new answer is equal, omits the saved record, or gives it a different value. A failed or cancelled
read, a late answer from an earlier read, a cache write, and a page extension keep that query's prior full-read age. The screen retires its
save intents on exit or session end. A read refusal withdraws the refused content.
- Analytics Area is secondary classification under Managed System; it may appear as filter, column, detail metadata, Admin catalog item, or nested dashboard breakdown, but not as top-level navigation.
- `managedSystem=all` means the actor's effective Managed System scope union. It is workspace-wide only for Admin.
- Work Initiatives may group execution work after triage, but they are not VOC scope owners.
- Work Initiative routes are future routes and are not part of the MVP route contract.
- `/my-work` is not an MVP route (FO ADR-0038, FO ADR-0040). No route is registered. `packages/feature/screens/src/features/my-work/` is the future implementation location only.
```

## Document Titles

The standalone `DocumentTitleProvider` and its route-to-title table are retired (#1130). The platform host owns
`document.title` from the menu labels; feature screens do not write it. A detail still shows a record only after its
matching read succeeds for the current viewer; loading, blocked, failed, not-found, and cleared selections never render
a stale record.

VOC route views:

```text
- `/vocs?view=inbox` is the open-processing workspace for newly submitted, recently updated, waiting reporter, and follow-up-needed VOCs.
- `/vocs?view=triage` is the structured decision workspace for ownership, severity, Analytics Area, similar VOC, follow-up, and no-follow-up decisions.
- Inbox and Triage share the `/vocs` route family and list/detail mechanics, but Triage must not be implemented as only an Inbox filter.
- Broader browsing is served by sidebar saved views (`packages/feature/screens/src/lib/api/saved-views.ts`, `docs/architecture/platform-api/api/saved-views.md`); `/vocs?view=list` is not a registered route. Saved views are surface-scoped: the sidebar lists only the active surface's views, and a domain without a saved-view surface (Home, Surveys, Integration, Admin) lists none (#870).
- `/voc-clusters` owns cluster-specific list/detail behavior.
- The global VOC rail uses loaded navigation counts for its landing: a `voc.inbox` key, including zero, links to `/vocs?view=inbox`; an omitted key links to `/vocs?view=my`. While counts are loading or unavailable after an error, keep the Inbox destination. This landing hint does not replace route or backend authorization.
```

Task route views:

```text
- `/tasks?view=requests` is Task Requests. `/tasks?view=board` is the board.
- `/tasks?view=backlog`, `/tasks?view=inbox`, and `/tasks` with no `view` render `TaskListRoute` in backlog mode. `/tasks?view=my` also renders `TaskListRoute`, filtered to Tasks assigned to the current actor (`assignee=me`). The Task sidebar labels that destination `내 Task`.
- `managedSystem` and `param` on that URL are the list's scope and selection, not a personal filter.
```

## Capability-Based Admin Navigation Contract

Navigation is a discovery surface; backend permission checks remain authoritative (FO ADR-0056).

```text
- Domain destinations (Home, VOC, Findings, Tasks, Integration, Surveys) stay visible to every Actor.
  Their route data and actions remain permission-gated by their owning contracts.
- The Admin rail entry and `관리자` sidebar entries (Managed Systems, Analytics Areas, Permission requests,
  Workspace settings) appear only after `workspace.admin` is approved by `/me/permissions/check`.
- Keep those Admin entries hidden while the capability check is pending, failed, or not approved.
- Direct links to Admin routes still render their route-level blocked panel when the Actor is not approved; navigation visibility does not replace `PermissionGate`.
```

Platform navigation, global command palette, identity bootstrap, login/logout and unknown-route/error composition belong to the platform Kernel/shell and application assembly. The retired standalone `NAV_TREE`, rail/sidebar, command palette and authenticated file-route guard are no longer runtime entry points. Backend session/OIDC and permission enforcement remain active.

Count badges use the retained backend nav aggregation through the platform `@ap/feature-bridge/nav-counts` slot. Managed System selection uses `@ap/feature-bridge/scope-control` and the router-free `ManagedSystemScopePicker`; the host owns URL writes. Direct screen access still renders allowed content, summary-visible content, request-access, not-found or permission-denied states according to the backend and platform menu gates.

Search validation drops invalid and unrecognized fields independently, preserves valid fields and clears dropped values from the host URL. Test-local memory routers exercise this behavior without restoring the standalone host.

## Home Queue Contract

The retained Dashboard body uses one shared composition. It must not fork into separate
role-specific products. The backend provides the queue groups and summary-safe
items the actor may see.

```text
User Home:
- Own submitted VOCs
- Reporter Reply requested from the actor
- Surveys the actor can answer

Developer Home:
- Assigned VOC triage or follow-up
- Task Requests awaiting the actor's review or action
- Assigned Tasks
- Summary-safe recovery items within effective Managed System scope when the actor can act on them

Admin Home:
- Workspace or Managed System operational gaps
- Permission Requests
- Unassigned queues
- Policy-driven recovery queues that need administrative action
```

The Dashboard's `내게 배정됨` preview fetches up to four open Tasks for the
current assignee (`status_group=open`) and up to four pending Task Requests
assigned to the current reviewer (`reviewer=me`). It displays at most four rows,
with review requests first and Tasks filling the remaining rows. Done and Released
Tasks are excluded by the Task-owned open-status predicate.

The work Dashboard lists only queues returned by the server. The row opens its primary destination and a separate info button exposes the queue description. Secondary destinations with the same address share the row link.

`/home?tab=inbox` (tab label `수신함`) is the Actor's notification inbox
(`packages/feature/screens/src/features/home/InboxPanel.tsx`; contract
`docs/architecture/platform-api/api/notifications.md`), with an `읽지 않음` / `전체` filter. The
global rail's bell links to it and shows an unread count badge. The Dashboard
tab is the default and omits `tab`.

The Home Surveys panel shows up to five backend-provided answerable surveys and
links to the full participation list. Its list, loading, empty, and retry states
use the same answerable-surveys query as `/surveys/participate`.

Home may show the same recovery item as Dashboard or Integration only when the
current actor can personally act on it now, such as owner, reviewer, assignee,
or scoped actor with the required capability. It uses the same recovery identity
as the other surfaces.

## URL State Rules

```text
- List filters, view tabs, sort, and selected object must be representable in URL state.
- VOC, Survey, Task, Integration, and Home views may include `managedSystem=:managedSystemId|all` as URL state.
- For Developers, `all` must query only their effective Managed System scope union. For Users, own-work views should not expose `all` as a workspace-wide choice.
- The global Managed System switcher sets default Managed System context but must not create separate per-Managed-System navigation.
- Managed System filters refine lists and defaults; they do not create separate VOC, Survey, Task, or Integration route trees.
- Desktop selection opens RightDetailPanel without losing list context.
- Dashboard recovery item selection opens a Dashboard-scoped recovery detail in
  RightDetailPanel. Source-object jump actions navigate to the owning route
  while preserving the Dashboard filters in browser history.
- In `view=milestones`, desktop selection opens Milestone Detail in RightDetailPanel; the list remains the primary context.
- Mobile selection uses a drill-in route (target contract, not built); back returns to the previous list filters.
- Browser refresh on a selected URL restores AppShell, list context, and selected detail when data is accessible.
- Finding, Task list, Task Request queue, VOC Inbox and 내 VOC screens load cursor pages of 50 rows
  using the shipped load-more control. Finding and Task counts use the first
  page's exact total. With reviewer filters active, Task Request's five badges
  (`전체` and the four status tabs) use one filtered `limit=1` summary with the
  same scope and reviewer filters as the list. The global-empty state uses a
  separate summary without reviewer filters; active-tab pages send the server
  status filter. Badges stay unknown until the current-filter summary succeeds.
  The Task board is bounded (#1178):
  grouped by status, each of the seven status columns runs its own paged read
  (`status`, `limit=50`, cursor) with the board's scope, `q`, `public_update` and
  personal filters, shows that read's exact first-page total in its header, and ends
  with the shipped load-more control (`더 불러오기`, that column's cursor only). Grouped
  by priority, Managed System or assignee, the board reads the open set once
  (`status_group=open`, same filters, no `limit`) and shows `완료·배포된 Task는 제외됩니다.
  상태별 보기에서 확인하세요.`; Done and Released Tasks appear only under the status
  grouping. The personal priority, Milestone and assignee filters are server filters on
  every one of those reads; their options come from the priority enum, the scope's
  Milestones and the workspace actors (teams are not filter options). The stat strip
  (`전체 Task`, `미배정`, `진행 중`) is three `limit=1` totals using scope, `q` and
  `public_update` only, never the personal filters, and shows `—` until each succeeds;
  the title badge is the sum of the column totals (the open-set size outside status
  grouping).
  VOC Inbox and 내 VOC append pages under the rows with the same control and never put the
  cursor in the URL. VOC Triage also appends cursor pages of 50 through its queue's
  load-more control; a partial-list notice states the loaded count. Its queue is one page
  chain of server pages per Managed System, tab and filters. A visit starts at one page and
  draws up to its requested depth. A re-read replays cached pages, checking for an eligible
  reader before each send. If the server list grows again, reading continues to the visit's
  requested depth. Changing scope or receiving a refusal starts a new visit. A failed More
  retains loaded rows and offers Retry to the visit that requested the page. Selection keeps
  the visit's depth. Once the drawn pages settle, a selected VOC missing from them gets a
  separate scoped list read and is drawn once at the top if confirmed by the server. A transient failure of it, or an answer without the VOC, stays in the selection panel. A 403 from either list read clears the Triage family.
- Outside Triage, a selected ID absent from loaded pages resolves through its detail endpoint;
  page membership does not prove deletion. Detail 404 or the screen's active
  scope/filter rule reconciles selection. VOC Cluster selections (`/voc-clusters?selected=` and
  `/voc-clusters/:clusterId`) follow this rule: a detail 404 keeps the URL and shows the not-found
  notice in the detail panel, and no other Cluster opens; a resolved Cluster outside the active
  Managed System scope or tab is reconciled away. Task Request explicit selections never fall back
  to another row while unresolved. Review decisions refresh page and
  summary caches while keeping the current tab. Approval keeps the approved
  request selected across refresh even when it leaves the current tab; the panel
  offers conversion and a separate next-request action. Rejection and additional
  evidence select the next loaded row in visible order, otherwise the preceding
  row. If no loaded rows remain, fetch remaining cursor pages before claiming
  emptiness; preserve loading/error/retry until that read settles. The all tab
  (or any matching-status tab) keeps a request that still belongs.
- Without an explicit `param`, changing the Task list view or either Task screen's
  Managed System scope, or switching a Task Request status tab, resets the panel
  selection to the new context's first row (or none when empty). An explicit
  `param` remains authoritative; approval retains the approved request's `param`,
  while rejection and additional-evidence completion replace it with the next
  current-tab selection (or clear it while remaining pages reconcile). Explicit
  deep links still align to a request's status tab once; manual tab changes persist.
- Task Request row selection pushes `param` while preserving the current search
  context. Task list row selection also pushes `param` while preserving the current
  search context, including `view` and `managedSystem`.
  Panel close and detail 404/out-of-scope cleanup remove `param` with
  replace; only the current selection's detail can trigger cleanup. On both screens,
  closing a panel keeps it closed until row selection, a tab/view or scope change,
  or a new defined `param`. Closing either Task screen's panel returns keyboard
  focus to the row that was selected when the close started; when that row is
  not shown, focus does not move. A detail 404/out-of-scope link shows the not-found notice
  in the detail-panel area and opens no row, including after URL cleanup or refetch. On the
  board, a selected Task that no loaded column page contains resolves through
  `GET /tasks/:id` under the same 404 and explicit-Managed-System rules; the board never
  auto-selects a first card, and the detail panel's `다음 상태로 이동` works on that fallback
  Task (its unloaded source column only has its total adjusted).
  The notice clears on row selection, a tab/view or scope change, or a new defined
  `param`; removing `param` during cleanup does not clear it. First-row auto-selection
  stays local and runs only without an explicit `param`, a closed panel, or the notice.
  Rejection and additional-evidence decisions replace `param` with the
  current-tab selection, reconciling it after refetch so refresh restores that
  selection. Approval keeps the approved request URL-selected until the reviewer
  chooses `다음 요청` or navigates away.
- Task Request status tabs stay mounted during initial load, uncached-tab loading,
  cached refresh, and ordinary queue errors. A list denial hides the toolbar and
  shows the blocked card. If the denial removes the focused control and leaves
  focus on the page body, focus moves to the card. Empty/rows motion boundaries keep
  their existing context keys.
  A manual tab or scope change still reconciles selection by the rules above.
- Rejection/additional-evidence completion retains the old panel and successful
  dialog content until the newly selected current-tab row (or a confirmed
  empty-state heading with `tabIndex=-1`) receives focus while the content is
  still connected. Approval closes its dialog after success, retains the approved
  panel, and focuses `Task로 전환`; opening conversion focuses the prefilled title.
  `다음 요청` is disabled with a visible reason when no other request is waiting.
  The dialog releases its trap before handoff, respects its exit animation, and
  reconciles deferred close autofocus. A failed remaining-page read during
  rejection or additional-evidence handoff offers retry in the retained dialog.
  Cancel/Escape keep
  opener restoration; newer openings, selections, and manual tabs own focus.
  Action-specific success copy names the decision; approval explains that Task
  conversion is a separate next step. Automatic conversion uses successful reads
  from the current automatic opening for the Managed System, Analytics Areas, and
  any needed assignee candidates. It previews an eligible default actor or expected
  unassignment. Otherwise it says the assignee will be determined during conversion.
  The preview does not gate submission. The success notice reports the returned Task's
  actual actor/team/unassigned recipient with a Task link. Finding request registration
  keeps a persistent, dismissible toast with an action to `/tasks?view=requests&param=:requestId`.
  The `본인 승인` property describes actual self/peer approval for approved or
  converted requests; other statuses use a neutral not-yet-approved value.
  Pending dialog submit controls stay focusable with `aria-disabled` and keep their loading
  spinner; repeated submissions and dismissal are guarded, and cancel stays disabled.
- Restoring a Task Request `param` follows its in-scope status tab once per URL-param
  occurrence, including Back/Forward. A matching status or the `all` tab also consumes
  the occurrence; later manual tab changes persist while the same `param` stays.
  Statuses without a dedicated tab (`converted`) use `all`.
- Finding creation from a selected VOC may carry `returnTo` with the same-origin `/vocs` URL; the selected Finding detail offers an action that restores the VOC view, scope, filters, and selection.
- The `/findings/$findingId` deep link redirects to `/findings?selected=:findingId`, preserving `returnTo` when supplied.
- Closing a detail panel preserves filters, sort, and scroll position when possible.
- CommandMenu actions must route to the same panel, drawer, or page as visible UI buttons.
```

## Managed System Scope Switcher

`managedSystem=all` is a scope value, not a workspace bypass.

```text
- Admin: `all` means true workspace-wide scope on Admin, Dashboard, VOC, Tasks, Surveys, and Integration views where the backend allows it.
- Developer: `all` means the union of the actor's effective Managed System scopes.
- User: own-work views return only actor-safe own work; the backend rejects `managed_system_id=all` for VOC `view=my`.
- Survey respondent surfaces do not carry Managed System scope; the control is disabled there.
- `/surveys/participate` lists answerable Surveys and the current Actor's
  response history; `/surveys/:surveyId/respond` renders the respondent form.
```

The platform bridge supplies `ManagedSystemScopeControl` over `ManagedSystemScopePicker`:

```text
- The host controls availability by surface; it is disabled on Admin and Survey respondent surfaces.
- `All` ("전체 Managed System") is always offered; choosing it removes `managedSystem` from the URL.
- Every workspace Managed System is listed. Systems outside the actor's scope for the list's capability (`GET /me/permissions/scope`), including Admin denies, are dimmed and marked `범위 밖`, with a note that names are workspace-visible and access is requested separately (#282). Both the sidebar and the page-owned picker read the active menu's declaration ([Kernel §5](../../../../docs/contract/kernel/05-00-menu-extension-contract.md#5-menu-extension-contract), #2641). The picker defaults to `voc.read` when no capability is supplied. Option and selected names follow the shared label rule (`managedSystemLabels`): the name alone, `이름 (slug)` only where names are shared.
- The list is a real `listbox` of `option`s (`aria-selected` on the current value). ArrowUp/ArrowDown/Home/End move focus (no wrap), Enter/Space select, Esc closes (from the list or the trigger), Tab or a click elsewhere closes; selecting or Esc returns focus to the trigger. With a visible label (the platform `목록 범위`) the trigger's accessible name starts with it.
- Opening focuses the current value's option. The `전체` option's name is `전체 Managed System`; its helper (`워크스페이스 전체` / `내 담당 n / m`) is its description.
- The picker matches a `managedSystem` UUID case-insensitively. A UUID absent from the loaded list shows `알 수 없는 Managed System` (glyph `?`, no `범위 밖` badge, no option selected). After a successful empty catalog read the picker keeps `전체 Managed System`.
```

Changing Managed System scope updates URL state and list queries. It must not
change the top-level route tree or imply that Managed Systems are separate app
instances.

## Linked Context Navigation

Linked-object jump actions navigate inside the same AppShell to the linked
object’s owning route. They do not inline the full linked object inside the
current compact surface.

```text
- List, board, queue, and summary linked-object clicks route to the linked object's route with selected id when available.
- DetailPanel linked-object clicks route to the owning route and restore the target object's detail panel or drill-in view.
- If the current panel or form has unsaved changes, confirm before navigation.
- If there are no unsaved edits, navigate directly and preserve as much prior list state as practical in browser history.
- CommandMenu linked-object commands use the same route intents as visible jump actions.
```

## Primary Layout Grammar

```text
- List-first + RightDetailPanel is the default operating grammar for scannable work objects.
- This default applies to VOC, VOC Cluster, Finding, Evidence, Task Request, Task, Milestone, Permission Request, and operational queue items when the main job is scanning records and acting on one selected object.
- A route may use another primary layout only when the user's main job is not scanning records and acting on one selected object.
- Allowed exceptions:
  - builder-first: complex creation flows such as Survey Builder.
  - board-first: execution management surfaces such as Tasks board view.
  - action queue-first: Home, Dashboard, and Integration recovery queues where the next action is primary.
  - result summary-first: Survey result summaries and coverage summaries where aggregate interpretation is primary.
  - settings/form-first: Admin configuration, Managed System Registry, Analytics Areas, workspace settings, and policy configuration.
- Exceptions must still preserve AppShell navigation, permission states, URL-restorable context, and deep links to the relevant object or action.
```

## Integration And Home Deep Links

Home, Dashboard, and Integration are all action queue-first surfaces, but they
answer different user questions:

```text
- Home: What can I personally act on now?
- Dashboard: Where is this Managed System or workspace operationally stuck?
- Integration: Where is source evidence, synthesis, execution, or validation disconnected?
```

The Dashboard queue links shown on Home and Integration are aggregate list routes, not per-record links. Each
queue's `next_action` and `secondary_action` carry `label`, `route`, and an `intent` string
(`packages/feature/shared/src/dashboard.ts`). Navigation uses `route` only; `intent` maps to the Integration button label
(`packages/feature/screens/src/lib/copy/dashboard-actions.ts`) and is not a URL search key, so no `action=` intent is carried on these links. Each route is the filtered
source list the queue count promises (#1179). Home and Integration append
`managedSystem=<id>` to a queue route when a specific Managed System is selected
(`hrefWithManagedSystem` in `packages/feature/screens/src/features/home/href.ts`);
with no selection or `all`, the bare route is used and the destination applies the
caller's effective scope. Shipped queue routes:

```text
/vocs?view=inbox&tab=unassigned
/vocs?view=inbox&tab=high-no-link
/findings?execution=none
/tasks?view=backlog&reporter_update=needed
/surveys?follow_up=needed
/admin/permissions/requests
```

## Task And Milestone Layout Rules

```text
- Tasks views remain list-first or board-first operational surfaces.
- `view=milestones` shows a compact Milestone list with source, scope, owner, status, due date, and progress.
- Selecting a Milestone opens RightDetailPanel as Milestone Detail.
- A confirmed Milestone list denial hides the create action and moves focus to the denial card if the create button held focus.
- Milestone Detail presents Overview, Tasks, Evidence, and Activity.
- Reporter-safe summaries derived from Milestone or Task work use explicit public-safe fields and do not expose internal Task status, backlog priority, private due dates, or Developer discussion.
```

## AppShell Layout

Desktop (≥1024px) only is built; the tablet/mobile rules below are the target contract, out of scope until responsive lands — `packages/feature/screens/AGENTS.md`.

```text
Desktop >= 1024px:
- LeftSidebar: 240px default; collapsing hides it and leaves only the rail.
- MainRegion: fills remaining width.
- RightDetailPanel: 440px default, 360px min, 520px max.

Tablet 768px-1023px:
- LeftSidebar may collapse by default.
- RightDetailPanel overlays MainRegion when space is limited.

Mobile < 768px:
- LeftSidebar becomes drawer navigation.
- DetailPanel becomes full-screen drill-in.
- Dense tables become stacked ObjectRow layouts.
```

## Scroll Ownership

```text
- AppShell owns viewport height.
- LeftSidebar scrolls independently when needed.
- MainRegion owns list scroll.
- RightDetailPanel owns detail scroll.
- Sticky list toolbars stay inside MainRegion.
- Sticky action footers stay inside the panel or drawer that owns the form.
```

## Creation Surface Rules

```text
- InlineCreatePanel: preferred for single-step linked object creation.
- Drawer: use for multi-step creation while preserving current context.
- Modal: use for confirmation, destructive actions, or short focused tasks.
- Full page: use for complex builders such as Survey Builder.
```

## Permission close-out composition (FO ADR-0066)

The operations-console grant form's 시스템 kind and the requester page's 기능
kind use `GroupedSelectionList` multiple selection with compact rows and selected
chips (#2420). The grant form folds disabled candidates behind a toggle that names
why they cannot be granted. One selected candidate uses the existing single
endpoint; two or more use the atomic batch endpoint, with one reason and expiry
and a visible, submit-blocking 50-item limit. Site·공정 targets remain single.
The requester's shared Managed System applies only to selected capabilities that
take it; any required-system capability makes that field required. A non-available grant
preflight blocks the selection; a denied read prerequisite only shows its
deny-list link and does not block. Any selected governance
candidate requires confirmation. Missing `voc.read` may be selected through an
explicit action; batches never trigger the single-grant follow-up. A row-indexed
batch rejection marks that row `거절됨`, shows its name and mapped error under
the list, and preserves the draft for deselection and retry. Single-known-capability
request buttons and owner dialogs remain single.

Permission groups (#2408, ADR-0163) are named capability sets with no system or
Site scope; the system is picked when requesting or granting. The operations
console «권한 그룹» screen lists operator and personal groups in two tabs, with a
detail drawer and create, edit and archive. On the requester page, picking an
operator group or one of the requester's own groups checks those capabilities in
the same selection list, and capabilities that cannot be requested show as one
«빠짐» line; requesters can create, edit and share their own groups. A group
request is one row in request review: approval is a confirmation list where
unchecked capabilities are rejected with one reason, while reject and
request-more-info apply to the whole request; rows the requester already holds
are disabled and unchecked. The grant form's operator-group button picks the
system, then checks the capabilities, and the grant records its origin (권한 그룹
«name»). API: [permissions](../../../../docs/architecture/platform-api/api/permissions.md#permission-groups-adr-0163-2408).

No new frontend route is required. `/home` own open-request rows open owner-scoped
detail/dialog with edit, withdrawal or supplementation as permitted by the server.
Do not send requesters to an Admin-only console. Preserve Home context on close;
withdrawal confirmation is distinct from unsaved-form close. The feature-local
`OwnerPermissionRequestDialog` uses owner detail and server actions/candidates.
Reopening waits for a fresh selected read. Stale/error responses preserve inputs
and focus; a stale request needs explicit reconciliation against latest values,
and a failed refetch stays blocked. Edit/supplement omit unchanged fields and
use explicit null to clear expiry; neither command changes capability/source/return intent.

`/admin/permissions/requests` keeps `tab`/`selected` and Back/Forward restoration,
but fetches selected detail rather than relying only on list rows. `cancelled`
belongs in all-history with label `철회` and no decisions. Selection or revision
changes clear decision/risk drafts; stale conflicts refetch, latch an inline
review notice above the form until the Admin picks a new action, and require fresh
review, never auto-submit. `selected-permission-request-detail.tsx` uses a per-ID selected query;
the initial load retains URL selection. A transient failure keeps the single or
batch review body and draft with retry. The decision controls require successful
detail reads for every member. A refusal withdraws the affected review body. Drafts,
mutation state and intent keys start fresh on ID or revision change; an unchanged
background refetch (same ID and revision) must preserve them. A successful review
refreshes to a new revision, which starts the next draft fresh. When a same-ID
revision refetch resets a non-empty Admin draft, the decision area shows an inline
reset notice and the discarded reason as read-only text. The notice covers every
revision not caused by the viewer's own successful decision. Every other revision
shows the notice, including one that lands while the viewer's decision is pending or
after it failed. Starting a new decision
or selecting another request dismisses the notice.
If a list refetch moves the selected request out of the active status tab, keep
the URL selection and detail mounted; the existing stale-submit guard requires
review of the latest revision. Explicit tab changes retain their keep/reselect rule.
Identical retries reuse a key; a changed reviewed body/revision uses a new key.
Completion invalidates the submitted ID even if selection changed during the call.
Managed System choices and the approval preview show `Name (slug)` for concrete
systems. The preview follows the selected approval scope. If a concrete target's
name cannot be resolved, the reviewer can retry the catalog read before approving.
No client-side risk computation and no source/privacy bypass. Risk presentation
and direct-grant composition below remain separate FO ADR-0066 implementation items.
Admin risk review presents supplied signals (or the successful zero-signals message)
before compact current-access and review-authority facts. Signal evidence shares
its title line; self-approval facts share one row on the reviewer's own request.
Current-access expiry is labelled and shown only for allowed access; empty effective
scope is omitted. Terminal requests retain the section with
`현재 상태 기준`: these are current facts, not a snapshot of the original decision.

`/admin/permissions/grants` stays `ListShell` with its existing grants/denies tabs.
Revocation and deny lift require a successful read of the relevant list and
its selected record. A grant returned by direct creation can appear in the
list before a read confirms it. A failed re-read keeps the visible record and reason draft
with retry. Its `권한 부여` primary action opens a feature-local form; direct-grant success
selects the actual returned grant in the grants tab while preserving URL/history
semantics. Server options, explicit workspace administrative governance,
`permission_self_approval`, reason and optional expiry govern submission. When
the chosen `voc.triage` candidate's `voc.read` prerequisite is `missing`, the
form warns `이 권한만으로는 VOC를 볼 수 없습니다. VOC 조회 권한도 필요합니다.`
and still submits that one grant. After success, the selected grant offers
`VOC 조회 권한도 부여`, which reopens the same dialog prefilled for a separate
`voc.read` grant (same recipient, Managed System, expiry, and reason). A
`denied` prerequisite shows the deny-lift link and no follow-up; `held` shows
no notice. Use workspace Actor display names, never email; retain input/focus
on errors.

Canonical copy owners are `packages/feature/screens/src/lib/copy/home.ts` and
`packages/feature/screens/src/lib/copy/admin-permissions.ts`; update them in implementation.
Verify desktop 1440, keyboard focus and existing visual fixtures before delivery.

## Close-out recovery and responsibility URL contract (FO ADR-0067)

Both `/integration` and `/home` validate `category`, `selected`
(stable recovery ID), `presentation` (`visible` default/`hidden`), `history` (boolean,
false default), and validated same-origin `returnTo`, preserving existing `managedSystem`
and Home `tab`. Recovery selection opens the Integration-owned compact shared detail via
`features/integration/public.ts`, even on Home; no new shell or duplicate source workflow.
Coverage may jump to `/integration` carrying category/scope/selected/return intent; only
an authorized Admin gets a Settings link for bands.

Omit optional default search values; category is one of the six emitted IDs. Invalid/
unrecognized values follow the existing cleanup rule. Selection/Escape/back/refresh
preserves list scope/category/view and restores readable detail; close clears selection
and returns focus. Resolved readable selection stays open with metadata; unknown/unreadable
identity shows the standard not-found state. Source jumps preserve queue context in history.
VOC, Task, Permission Request and Survey source URLs also accept bounded recovery queue
`returnTo`; VOC repair
opens `view=triage` with the repair Managed System, Task selection uses `param`, and Finding
selection uses `selected`.
Personal hiding offers 1-day/7-day snooze, current-occurrence mute, hidden-items and restore
with Korean labels explaining `내 화면`; reopen returns the occurrence automatically.
History is three calendar months, currently permission-filtered.

`cursor` restores an opaque bounded page; category, Managed System, presentation and history
navigation producers clear it when creating a new filter/scope/view URL; Back/Forward retains
compatible cursor/filter pairs. Load-more appends pages within the current query. Recovery IDs
validate the opaque `r1_` shape and are never decoded. Queue `returnTo` is limited to internal Home,
Integration and Coverage URLs, at most 2048 characters; foreign, protocol-relative,
backslash and control-character forms are discarded.

Home registers the existing `PageShell.detailPanel` slot only on Dashboard. Inbox and
unmount unregister it while retaining URL selection for Dashboard/Back restoration.
Closing returns focus to the clicked row (including an individual history occurrence),
then to the queue heading if that row disappeared. Escape respects nested overlays,
prevented events and fullscreen. Hook-level pending PATCH completion invalidates queries
after unmount without closing or focusing a newer selection or scope.

Shared `lib/query/recovery.ts` invalidates recovery list/detail/history and all summary
scopes after presentation or source repairs; each owning mutation also refreshes its source
queries. Summary freshness is shown on Home, Integration and Coverage, with the last server
`computed_at`, last successful browser refresh and a failed-refresh marker. Queue and detail
show independent clocks; these reads do not form an atomic snapshot.


Survey response selection/actions/history remain on `/surveys/:surveyId/follow-up` under
FO ADR-0055's personal seam, never generic response-derived URL identities for non-holders.
Home item queues require current action capability; operational summary counts stay scope-wide.
Task Request URL `reviewer` (Actor UUID/`me`) and `reviewerTeam` (team UUID)
map to backend assigned-reviewer filters in `view=requests`; omitted means full authorized
review queue. Home's personal request panel sends `reviewer=me`; team membership is not
inferred. Source assignment display/edit/filter stays VOC/Finding/Tasks-owned.

## Coverage Analytics Area tab and report destinations (FO ADR-0069)

Status: Accepted 2026-10-13 by the owner (MVP close-out decisions).
The `/vocs`, `/findings`, `/tasks` and `/surveys` destination filters and active-filter controls are
implemented by #1077 (parts a/b). Coverage extensions below are implemented by #1079. FR-DASH-002 in
`docs/product/features/08-dashboard-system.md` owns metric meanings and UI acceptance.

- `/integration/coverage`: existing PageShell; overview is the default (omit `view`),
  `view=areas` selects `Analytics Area별 현황`. Keep `managedSystem=<uuid|all>` and add
  `filter.analytics_area=<uuid|unset>` plus opaque `cursor` for report paging.
  Omitted scope means the actor's effective scope union. Default report page size is 50.
  Scope changes clear incompatible Area and pagination; Area changes clear pagination.
  Back/Forward/refresh restore tab, filters and page. No new rail or Admin report route.
- Implemented: Integration's Coverage card has a secondary link to `view=areas` preserving Managed System;
  Home's existing Coverage entry still reaches the same page. Catalog administration remains separate.
- Implemented: `/vocs`, `/findings`, `/tasks` and `/surveys` accept `filter.analytics_area=<uuid|unset>` in their
  strict browser schemas and typed clients. VOC forwards the same dot key; the other clients map
  it to backend `analytics_area_id`.
  Report links always retain the row's Managed System UUID.
  For these destinations, switching to a specific Managed System clears a UUID
  `filter.analytics_area`; switching to all/unscoped keeps it. `unset` always remains.
- VOC total/unassigned/high-follow-up/unlinked inspection use `view=inbox`, with omitted tab,
  `tab=unassigned`, `tab=high-no-link`, or `tab=no-task` respectively.
- Implemented Finding links carry `status=active` or `execution=none`. Implemented Task links carry `view=backlog`
  plus single `status`, `status_group=in-flight`, `overdue=true`, `public_update=missing`, or
  `reporter_update=needed`; Survey links carry `status=open` or `follow_up=needed`.
  Task backlog/my lists apply all six filters; the board keeps only its existing `public_update` behavior, shown as a removable `ActiveFilterBar`
  chip (`공개 업데이트 없음`; `필터 초기화` drops it).
  These are source membership filters, not `action=` intents. All combinations intersect.
- VOC/Finding/Task/Survey render `ActiveFilterBar` below the list toolbar. Area UUID labels resolve through
  the paged authorized catalog including archived Areas; unresolved labels disclose no existence.
  VOC removal/reset drops only Area; Finding reset drops Area/status/execution/assignment.
  Task reset drops Area/status/status_group/overdue/public_update/reporter_update;
  Survey reset drops Area/status/follow_up and clears the local status tab and search text.
  Each chip removes its own URL key; resets keep
  scope, view and selection. Survey's local status/search filters intersect the server
  filters and tab counts use the fetched array. URL-filtered empty states name active
  conditions and use the filter bar as the sole reset control.
  Show active filters with explicit clear actions. Selection and panel close preserve them;
  restore them with navigation history. Counts reevaluate on arrival and after owning repair.
  A count must not link to a destination that drops its filter during strict validation.
- Task Request review is `/tasks?view=requests&managedSystem=<system>` only, labeled
  `Task Request 검토`, explicitly the whole Managed System queue with no Area count/filter.
- The report uses its own typed query/cache key including scope, Area, page and session lifecycle.
  Scope/permission changes clear stale counts; loading/error/denial do not render zero.
  No eager source detail/personal Survey reads. Tab and positive-count links support keyboard
  operation and visible focus. Source actions remain on source routes with fresh permissions.

## Close-out assistance (FO ADR-0068; Cluster review shipped #1098, preview shipped #1100)

No new domain route/shell is added. The existing `/voc-clusters` ListShell owns a
separate suggestion review section with feature-local selection, not a fake
`selected` Cluster ID or `/voc-clusters/:clusterId` detail. Preserve existing
Cluster URL/search restoration. `/vocs` create ships the optional explicit-click
semantic preview (#1100) above its separate recent-peer panel only after
`GET /vocs/similarity-preview/availability` returns `available:true`; otherwise
no card or placeholder renders (provider-free MVP, FO ADR-0068 amendment 2026-10-14). Only `유사 VOC 확인`
sends the merged `POST /vocs/similarity-preview` (#1099), after transmission
disclosure. Actual text/MS changes clear and cancel the check; unchanged values
and unrelated rerenders preserve it. Candidate UUID navigation retains the
unsaved-change blocker and never creates a relationship. Preview states never
block submit or send automatic requests.
`/admin/settings` owns the default-off suggestion-generation opt-in. Both suggestion
surfaces are omitted until the existing suggestion read succeeds with `available:true`;
loading/errors/provider-disabled responses preserve existing layout. The fourth tab is
Admin/Developer-only; its selection, undo and notices end on tab/route/context exit.
Existing Cluster selection/default reconciliation pauses while the fourth tab is active.
Availability loss returns to the default tab without writing Cluster URL state;
automatic fallback keeps reconciliation/defaulting paused until a user selects a
Cluster or changes an ordinary filter.
Confirm stays on the tab and offers a Cluster link; discard has an inline five-minute
server-deadline undo independent of refetched pending rows. Cluster panel drafts reset
when switching to the suggestion panel.

## Evidence inventory (FO ADR-0065; implemented by #1107)

`/integration/evidence` uses ListShell/ListToolbar, compact rows and the existing
ListShell detail-panel slot. Strict URL keys: `managedSystem` (UUID or `all`), `source`
(`voc|survey_response|note`), `q` (trimmed max 200 characters), `selected` (local
highlight UUID), `cursor` (opaque). Omit unfiltered defaults; drop invalid keys
independently. Clients map scope/source to `managed_system_id`/`source_type`.

The host stores the requested page depth and chain root in `pagePosition`. Back and Forward restore each entry's position. A re-read preserves the requested position, displays the last available page when the list gets shorter, and replaces the current entry's cursor when it changes. A copied state address includes `pagePosition`, so pasting it restores the sender's chain root and requested depth. In v1, `pagePosition` stays in history state, so a pasted v1 address starts a new chain at its cursor.
A next page interrupted by a re-read is read again once the re-read has answered. A chain that
starts at a later cursor offers compact `처음부터 보기` above the rows. The action
pushes the same filters and selection with the paging position cleared. Scope/source/
search changes clear cursor and reconcile selection against safe detail/current
filters. Resolve explicit selection directly via `GET /evidence-highlights/:id`;
page absence alone never clears it. Missing/unreadable selection shows not-found
and opens no substitute row. Close removes selection with replace, preserves list
context and returns row focus where possible. Session/scope/permission changes
clear stale content. Primary `Finding 보기` opens `/findings?selected=<findingId>`;
Back restores Evidence context. Sidebar and dashboard entries preserve Managed System scope.

Render loading, permission block, genuinely empty, filtered-empty, withheld,
selected-not-found, first-page failure and load-more failure distinctly; retry
load-more without discarding successful rows. A first-page `422` with cursor field
code `invalid_cursor` removes `cursor` with replace and reloads the first page,
retaining filters and selection. Manual refresh keeps current rows visible while
reads are pending, then reconciles the authorized responses; session/scope and
permission invalidation still clears stale content. A denied list read shows only
the list blocked card («목록 막힘 카드», `ScopedListDenialCard`): source tabs, search, refresh and the description row are hidden.
A denied selected detail keeps the list controls (#2677). A confirmed list denial clears an open selection in
Evidence, Findings, VOC Inbox, VOC Clusters, Task list, Task board and Milestones while keeping the selected Managed System and
filters. Milestones retains an open create form. An unsaved Milestone title keeps its selection through a list or
detail denial. The detail slot shows the blocked state and restores the editor and its save version when reads resume.
A pending status write keeps title Save disabled through recovery. If it succeeds against the draft's version,
the next title save uses the version returned by that write.
If closing detail leaves focus on the page body, focus moves to the
list blocked card's first available action or to the card itself. A later explicit VOC Inbox selection still goes through the
independently authorized detail read. When a scoped empty-list permission check shows the shared blocked card («막힘 카드»),
returning window focus rechecks that permission. The Finding and Evidence cards show `확인 중` in place of the request action
until the recheck settles. A failed check offers retry and keeps the request action unavailable.
Findings, Evidence, VOC Clusters, the Task list (including My Tasks), the Task board, and
Milestones use the same list blocked card, as does the Integration recovery queue: its denied
card replaces the section title (h2, card named by that title when focus returns to it) and keeps the
optional session retry under the card. On the platform the page's own return row carries the way back
(`hostCarriesReturn`); the card-local `returnTo` link appears only in the screen test host. A requestable denial offers the request
or its status. A role denial names the required Developer role, and other denials
show the required permission where applicable. The action row ends with
`홈으로` and `내 VOC` when Home is available. If a redraw removes the focused
action, focus moves to the first available action or to the card. The same focus
destination applies when a recovery queue denial removes the focused list control
and focus falls to the page body.

After VOC Cluster or Milestone creation, an explicitly scoped list moves to the new record's Primary Managed System
and selects the record in the same URL update. The destination list checks fresh permission and list data.
A VOC Cluster scope change after creation opens the «전체» tab so the new draft stays visible.
For manual same-System VOC Cluster creation, the dialog closes and the host selects the returned ID on acknowledgement, using the
submitted System. The older answers behind a scoped empty-list denial cannot clear that selection. The detail read authorizes and
supplies the drawer content. A current list refusal or an empty-list denial confirmed by fresh reads can still clear the selection.
An in-flight create takes priority over the first list's automatic selection. A later explicit record selection or System change
takes priority over the create. Closing the drawer or choosing another record takes effect immediately and a later refresh does not reopen the created record.
The effective scope union stays selected when the URL omits the System
or uses `all`.
Rows use the default compact Integration density: snippet title plus one truncated
metadata line containing Finding identity, source and classification. Withheld
row titles and panel text are muted and italic. A readable VOC's panel source label
links to its authorized `source.route` as a secondary action; notes and withheld
sources have no source jump. Explain `Finding에 저장된 Evidence를 찾습니다.`
No editing, standalone creation, Unlinked tab, count/coverage KPI or execution
control. Use FO ADR-0060's prototype reference only for this new surface and shipped
Integration patterns for density/copy/scroll; verify desktop 1440 and keyboard focus.

#### Finding list layout (#4765)

`전체 Finding` uses a two-line `ListTable` with 제목, 심각도, 상태 and 담당자 columns.
The lower line reads ID, 신뢰도 (including 신뢰도 없음), evidence count and creation date.
The list width controls layout with the same breakpoints when the detail is open.
Below 42rem, severity and status move to the lower line and severity gains the visible
심각도 label. At 56rem and above, the facts stay under the title column.
Finding owners appear as text without avatars. The 담당자 없음 badge becomes plain
muted text for 조치 불필요, 보관됨 and Task 전환됨.

Finding responsibility (#1090): the source-owned list uses persisted owner fields for its
owner display and `assignment=assigned|unassigned` URL filter. Owner-only detail edits preserve
workflow status, refetch detail/list/Home/navigation counts after success, and keep the editor
open on failure without retrying a mutation. The creator is displayed separately as provenance.
The editor reads selectable people from [Finding owner candidates](../../../../docs/architecture/platform-api/api/findings.md#get-findingsidowner-candidates).
During loading or a failed refresh, the editor offers no people and preserves the current
owner label, the existing team choice, and unassignment. A failed read offers retry.
An empty result explains that no person can be assigned. If an owner save returns
403 while the initiating editor is open, that editor withdraws people and disables
saving until a fresh `finding.manage` check for the Finding's Managed System allows
editing again. An editor opened later keeps its own candidate and permission reads.
When the workspace directory cannot supply the saved person's name, the detail
can retain the name from that successful selection for display.

Finding saves refresh their affected reads while the originating feature session
is current, including after navigation within that session. See the
[Finding save and re-read contract](../../../../docs/product/features/05-finding-insight-system.md#fr-find-003-convert-finding-to-execution-candidate)
for completion, busy controls, read failure and Undo.

Task responsibility UI (#1091) keeps assigned reviewers distinct from actual decision Actors.
Task Request properties and Task detail edit the source Actor/team/null pair through their
owned APIs; backend authority remains canonical. Conversion starts in automatic mode and
omits both keys; deliberate unassignment sends both null, and Actor/team modes send only one
non-null destination. Responsibility draft state resets with the existing conversion
item/scope/form lifecycle. Team labels remain teams, including board grouping/filtering and
unassigned counts; no personal member is selected. Reviewer URL changes preserve Managed
System and other search context, clear the old selection and restore through browser history.

### Task and Finding list search (#1177)

Task backlog, `내 Task`, Task board, and Findings expose `SearchInput` with
placeholder `제목 또는 ID`. The route-lifetime shared
`packages/feature/screens/src/lib/useCommittedSearchDraft.ts` restores URL `q`, keeps a local
draft, and commits on Enter/blur or debounce (300 ms; Hangul-final text 700 ms).
Blank search omits `q`; the strict route schemas use the same trimmed, max-100
query contract as the API. Each search changes the list query key and starts
from page one without a cursor; the board's column pages, open-set read and summary
totals include `q` too.
Pending/error/empty Task list bodies preserve the shell and focused search draft.
While a search is pending, Task list/board and Findings retain previous rows and
counts only when that query differs by `q` alone and the previous query
succeeded. A Managed System, view, filter, or status change, or a previous
error, shows the loading state with no previous rows. A normalized write that
does not change the committed `q` settles the draft immediately, so a later
reset can clear it. Normalized URL acknowledgements still preserve newer raw
typing. Task and Findings lists show a `제목 또는 ID: …` chip;
removing it clears `q`, and clear-all resets `q` with the other filters.
No matches show `검색 결과가 없습니다.` with a reset action.

`내 Task` exposes a status selector for individual `status` values or
`status_group=in-flight` (Todo/Doing/Review), preserving the `assignee=me` request.
Findings exposes `execution=none` and `status=active` checkboxes alongside owner
assignment. Their URL filters have removable ActiveFilterBar chips and reset.
The board's per-column query keys, request parameters and keyboard-recovery scope include
`q` (and the personal filters, except in the summary totals); changing search or a filter
abandons pending keyboard focus recovery while preserving grouping, local filters and the
existing selection policy.
