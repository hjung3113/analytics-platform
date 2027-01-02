# Feature Frontend UI Design System

## Purpose

This document is the frontend implementation contract for feature UI.

It is limited to UI design, component behavior, states, layout, responsive behavior, and accessibility. It does not define backend APIs, data ownership, or domain rules.

Visual foundation:

```text
packages/feature/screens/docs/tokens.md
```

Product UI intent:

```text
docs/product/features/12-ui-ux-principles.md
```

## Relationship To The Token Seed

`packages/feature/screens/docs/tokens.md` is the visual reference and token seed:

```text
- light Samsung One UI aesthetic
- color palette
- typography
- spacing
- radius
- shadows
- base button/card/input/badge styling
```

Implementation precedence:

```text
- packages/feature/screens/docs/tokens.md owns raw visual token seed.
- packages/feature/screens/docs/ui-design-system.md owns reusable UI pattern contracts.
- packages/feature/screens/docs/component-inventory.md owns component inventory and required states.
- packages/feature/screens/docs/routes-and-layout.md owns route and URL state behavior.
- packages/feature/screens/docs/interaction-patterns.md owns workflow-level UX transitions.
- App code should consume semantic tokens, not raw color tokens directly.
```

This document fills the frontend gaps:

```text
- component anatomy
- variants
- interaction states
- layout contracts
- responsive behavior
- accessibility behavior
- feature-specific UI patterns
```

## Global Layout Contracts

### Three Route Shells (FO ADR-0020)

Every AppShell route classifies as one of three shells (FO ADR-0020): `PageShell` for page-body routes, `ListShell` for filter/list/detail routes, and `WorkbenchShell` for work surfaces that are not simple object lists. Do not introduce a fourth shell; extend one of these three when a route needs a new layout pattern.

### AppShell

Purpose:

```text
The persistent application frame for all internal feature screens.
```

Anatomy:

```text
- AppRail + AppSidebar
- ManagedSystemScopeSwitcher when applicable (built as the AppSidebar scope control)
- MainRegion
- RightDetailPanel optional
- CommandMenu overlay
- ToastRegion
```

ToastRegion: the desktop bottom offset is `calc(var(--panel-footer-max) + 16px)` (sonner bottom-centred toaster). Footers are not height-capped; one taller than `--panel-footer-max` (a wrapping Finding footer) can be overlapped by a toast while it shows (#867, accepted).

Desktop layout:

```text
- LeftSidebar width: 240px default
- LeftSidebar collapsed width: 56px
- MainRegion: fills remaining width
- RightDetailPanel width: 440px default
- RightDetailPanel min width: 360px
- RightDetailPanel max width: 520px
```

Rules:

```text
- MainRegion remains usable when RightDetailPanel is open.
- Opening a detail panel should not navigate away from the list context.
- Object creation from a selected object should prefer inline panel or drawer over full-page redirect.
- Avoid full-screen modals for routine workflow actions.
- AppSidebar renders route-owned navigation entries. Admin discovery entries use the approved
  `workspace.admin` capability as a display hint; Admin route `PermissionGate`s remain authoritative.
- ManagedSystemScopeSwitcher is built as the AppSidebar scope control: it is rendered whenever the sidebar is expanded, `All` is always offered, Managed Systems outside the actor's grants are dimmed and marked `범위 밖`, and the control is disabled on Admin and Survey respondent routes (routes-and-layout.md "Managed System Scope Switcher").
- Switching Managed System scope updates URL state and list queries; it must not navigate to a duplicated per-Managed-System app tree.
- `All` in ManagedSystemScopeSwitcher means the actor's effective Managed System scope union; only Admin sees true workspace-wide all.
```

### Managed System catalog state

The shared `fetchManagedSystems` catalog read follows offsets to the response `total`,
including callers with an explicit page-size limit. It preserves the archive flag and
AbortSignal, and rejects incomplete reads instead of returning a partial catalog.
Compose, public VOC, Area filters, Cluster/Survey creation, Registry, Area administration,
name catalogs and permission requests all use this read.

The sidebar scope control shows a loading status before the catalog arrives. A failed
catalog read shows an error and `다시 시도`, including when a background refresh failed;
it does not present an empty picker. After a successful empty read it offers the usual
all-systems value. System names and scope flags (by the list's capability, default `voc.read`) remain separate.

### Responsive Behavior

Desktop (≥1024px) only is built; the tablet/mobile rules below are the target contract, out of scope until responsive lands — `packages/feature/screens/AGENTS.md`.

Breakpoints:

```text
- mobile: < 768px
- tablet: 768px - 1023px
- desktop: >= 1024px
```

Mobile:

```text
- LeftSidebar becomes drawer navigation.
- RightDetailPanel becomes full-screen drill-in panel.
- Dense tables become stacked object rows.
- Primary action remains sticky at bottom when form-like.
```

Tablet:

```text
- LeftSidebar may collapse by default.
- RightDetailPanel overlays MainRegion unless there is enough width.
- Object rows remain list-first.
```

Desktop:

```text
- Sidebar, list, and detail panel can be visible together.
- Bulk actions appear in toolbar after selection.
```

## Core Components

Component names in this section are design-time names; see `packages/feature/screens/docs/component-inventory.md` "Built Mapping" for what shipped.

### Shared Component Variants

These opt-in props encode repeated caller treatments. Their default values preserve each component's existing appearance; variant classes are applied before `className` so a caller can still supply layout-specific classes.

| Component | Opt-in props | Appearance contract |
| --- | --- | --- |
| Button | `size=toolbar`, `icon-sm`, `icon-xs`; `spacing=compact`; `padding=compact`; `wrapText` (size `sm` only: it sets a 32px minimum height) | Toolbar and icon dimensions, compact icon spacing/padding, or multiline labels |
| FieldRow | `inset=none`; `layout=property` | Remove horizontal inset or use the two-column milestone property layout |
| FieldLabel | `appearance=section`; `tone=secondary` | Muted uppercase section heading or secondary label color |
| EmptyState | `density=compact`; `padding=wide` | Compact empty state or 24px horizontal padding |
| Card / CardContent | `Card padding=compact`; `CardContent padding=none` | Compact Card padding or remove CardContent padding |
| SelectTrigger | `appearance=canvas`, `field`; `density=compact` | Canvas or form-field skin, or compact trigger dimensions |
| DatePicker | `appearance=detail` | Detail-surface background |
| DialogFooter | `spacing=compact` | Compact action spacing |
| PanelTitleBlock | `inset=none` | Remove title-block inset |
| PanelSectionTitle | `inset=panel`; `size=tiny`; heading DOM props and ref | Align section heading with panel content or render milestone-sized typography; `tabIndex=-1` supports programmatic focus |
| RichContentRenderer | `size=sm` | Small rich-text rendering |
| Skeleton | `shape=rounded` | Smaller-radius placeholder (`rounded`, 4px instead of the default `rounded-md` 6px) |
| TooltipContent | `size=sm` | Small tooltip text |
| RadioGroup / RadioGroupItem | `appearance=segmented`; `RadioGroup spacing=compact` | Source-context segmented track and triggers, with radio semantics preserved; compact 4px gap between options |
| PopoverContent | `padding=compact`, `none` (default `p-4`) | 4px padding for option menus, or no padding when the content draws its own sections |
| ToggleGroup | `appearance=filter` | Compact card-surface track for filter choices |
| ToggleGroupItem | `appearance=selected-filter` | Selected filter uses the selected border, row background, text, and weight |
| `ProgressMeter` | `size=thin`, `normal`; `clip` (clip the fill to the rounded track; off by default); primary, success, warning, danger tones; unannotated by default, decorative, or labeled `meter` / `progressbar` semantics | Value is expressed as fill width; decorative mode hides the track and fill from assistive technology |
| `StatusBadgeFrame` | `reporter`, `task`, `severity`, `compact`, `compact-identity`, `compact-outline`, `link`, `plain` (no fill, for ordinary states in a list); shared success, warning, muted, danger, and internal status tones | Shared geometry and token classes; tone plus token uses the exact `rgb(var(--token) / 0.12)` tint; each domain retains its own label and status-to-tone map |
| `ManagedSystemMark` | 16, 18, 22, 28px | Decorative square initial mark with caller-provided label and identity color |
| `SkeletonRows` | `size=compact`, `regular`; caller-owned count | Repeated list placeholders without owning caller spacing |
| `SkeletonBlocks` | `line`, `title`, `body`, `badge` | Named detail-panel placeholder shapes |
| `KeyboardShortcut` | compact shortcut hint | Shared keyboard-hint geometry; caller supplies platform label |
| `ToolbarKicker` | label, divider, route name | Inline route identity for dense workbench toolbars |

Picker option grids are feature-local in VOC triage: `PickerOptionGrid` applies the shared owner and severity column templates to the existing button, preserving its interaction and accessibility semantics.

### ObjectList

Purpose:

```text
Shared list pattern for VOC Triage/Inbox, Integration Findings, Tasks, Task intake, Surveys, and Home/Integration queues.
```

Anatomy:

```text
- ListToolbar (composes the reusable ListTabs strip)
- ListTabs: compact 28px strip with optional bare counts, decorative icons, native title tips, and overflow controls
- FilterViewTabs
- ObjectRow[] or ListTable with aligned columns and responsive facts
- `ListStateMessage` for application list states, wrapping `@ap/ui` `EmptyState` with `empty`,
  `filtered`, and `error` variants
- LoadingState
- ErrorState
- BulkActionBar when rows selected
```

The `ListToolbar` main block (`data-list-toolbar-main`, `basis-[22rem]`) renders only when `tabs` or `title` is given; with `action` only, the actions sit on the single 50px row, and a fully empty toolbar keeps its 50px bar frame (#1364).

Finding uses [ListTable](routes-and-layout.md#finding-list-layout-4765) for the two-line layout.

ObjectRow anatomy:

```text
- selection checkbox optional
- object icon
- title
- primary status badge
- secondary signal badges
- metadata line
- owner/avatar optional
- linked entity count optional
- next action slot optional
- overflow menu
```

Sizing:

```text
- compact row min height: 44px
- default row min height: 60px
- expanded row min height: 96px
- row horizontal padding: 20px
- row column gap: 12px
```

States:

```text
- default
- hover
- selected
- active/open in detail panel
- disabled
- permission-limited
- loading skeleton
- error
```

Rules:

```text
- Clicking the row opens the RightDetailPanel.
- Inline controls must not accidentally trigger row open.
- Multi-select enables BulkActionBar.
- Rows should remain scannable without reading descriptions.
```

### InboxList

Purpose:

```text
Specialized ObjectList for VOC triage.
```

Required row fields:

```text
- VOC title
- severity
- reporter-facing status
- owner
- analytics area
- created time
- no per-row same-Managed-System peer indicator; show that count in detail and triage copy instead
- linked Finding / Task indicator
- next action
```

VOC creation required fields:

```text
- title
- description using the shared RichContentEditor foundation
- Managed System required
- Analytics Area optional, limited to the selected Managed System
- Source Context optional, defaulting to Direct Use
```

Rules:

```text
- Do not ask the reporter for Severity at creation.
- Managed System cannot be changed by the reporter after creation.
- Analytics Area can be corrected during triage by an authorized Developer or Admin.
- When Source Context is Proxy Report, the description prompt should ask who or which team the Reporter is reporting for and the situation observed.
- Analytics Area appears as secondary metadata under Primary Managed System, not as a primary identity or permission indicator.
```

VOC next action examples:

```text
- Triage
- Link Analytics Area
- Add to Cluster
- Create Finding
- Request Task
- Write Public Update
```

VOC next actions must be rendered from backend-provided `next_actions`.
Frontend components must not infer whether actions are allowed by combining
status badges, Role Level labels, or linked-object indicators.

Status: only Survey result and outcome follow-up `next_actions` are populated today; VOC detail returns `[]`
(`docs/architecture/platform-api/api/next-actions.md`), so the VOC action examples above are target vocabulary, not shipped ids.

### DataTable

Purpose:

```text
Dense tabular display for operational lists where column comparison matters.
```

Required behavior:

```text
- sticky header
- sortable columns
- filterable columns
- column visibility optional
- row selection
- keyboard navigation
- empty/loading/error states
```

Rules:

```text
- Use ObjectList over DataTable when workflow action is more important than column comparison.
- Do not use wide tables on mobile; transform rows into stacked ObjectRow layout.
```

### DetailPanel

Purpose:

```text
Preserve list context while inspecting or editing an object.
```

Anatomy:

```text
- PanelHeader
- IdentityBlock
- StatusBlock
- FieldSections
- EvidenceBlock optional
- LinkedEntitiesBlock optional
- ActivityBlock optional
- PublicUpdateBlock optional
- NextActionBlock
- StickyActionFooter optional
```

PanelHeader:

```text
- one shared kind chip with the kind accent, tint, and dot
- object id optional
- close button
- overflow menu
- open full page optional
- secondary navigation such as the Finding VOC return link may use the header extras slot
```

Rules:

```text
- The most important next action appears above the fold.
- Evidence and source context should be visible without deep navigation.
- Internal status and reporter-facing status must be visually separate.
- Permission-hidden content should show a PermissionBlockedPanel, not disappear silently.
- Unsaved edits show dirty state and confirm before close.
- Keep the 4px kind accent stripe on every header except Milestone.
- Omit the id until the record is available; render it in mono when present.
- Panel section navigation follows the Korean labels recorded in FO ADR-0057 A2; keep the approved domain nouns and anchor ids.
```

### LinkedEntityTrail

Purpose:

```text
Make VOC, Evidence, Finding, Task, Survey, and Outcome feel connected.
```

Anatomy:

```text
- source node
- evidence node optional
- finding node optional
- task request node optional
- task or milestone node optional
- outcome survey node optional
```

Rules:

```text
- Each node has object type, title, status, and jump action.
- Missing expected link is shown as a dashed placeholder with CTA only when policy or workflow configuration expects it.
- Permission-hidden node uses summary-visible contract when available.
- `iconTone` defaults to `default`; `iconTone="quiet"` lowers the node icon weight (font-medium badge) so trail marks stop competing with surrounding text — the VOC detail trail section opts in.
- Compact surfaces use LinkedEntityTrail as preview only; full linked-object details belong in the linked object's DetailPanel or route.
```

Example:

```text
VOC → optional Evidence → optional Finding → optional Task Request → optional Task → optional Outcome Survey
```

### Managed System Identity Mark

Managed System marks use `managedSystemMarkColor(slug)` from `src/ui`, which
maps `tableau`, `power-bi`, `looker`, and `metabase` to their identity tokens.
Unknown slugs use the neutral `--managed-system-default` token. Keep the
Managed System name visible next to its mark.

### EvidenceHighlight

Purpose:

```text
Show the exact evidence fragment behind a Finding or Task.
```

Anatomy:

```text
- quote_or_summary
- source type
- source title
- customer/account optional
- sentiment optional
- importance optional
- analytics area optional
- created by
```

Variants:

```text
- VOC evidence
- Survey response evidence
- Manual note evidence
- permission-limited evidence
```

Rules:

```text
- Quotes should be visually distinct from generated summaries.
- Evidence source must be visible.
- If source is hidden by permission, show restricted summary state.
```

### StatusBadge

Purpose:

```text
Represent lifecycle status without mixing internal and reporter-facing meanings.
```

Families:

```text
- internal-task-status
- reporter-facing-voc-status
- task-request-status
- finding-status
- survey-status
- permission-request-status
```

Survey status labels (`packages/feature/screens/src/lib/copy/enum-labels.ts`):

```text
- draft → 초안 (neutral)
- open → 진행 중 (accent)
- closed → 종료됨 (muted-strong)
```

Rules:

```text
- Internal Task Status and Reporter-facing VOC Status must use different badge shapes or prefixes.
- Do not use Neon Lime for ordinary status badges.
- Neon Lime is reserved for primary action and selected/focus emphasis.
- Status badges must include text, not color alone.
```

Recommended visual distinction:

```text
- internal-task-status: square-ish 4px radius, muted border
- reporter-facing-voc-status: pill shape, public-facing icon
- severity: compact chip with stronger color
- confidence: neutral chip with signal icon
```

### SignalBadge

Purpose:

```text
Represent non-lifecycle signals.
```

Variants:

```text
- severity: low / medium / high / critical
- confidence: low / medium / high
- priority: low / medium / high / urgent
- permission: allowed / blocked / requested
- visibility: internal_only / summary_visible / visible_to_reporter / admin_only
- link-state: linked / unlinked / stale
- archive-state: active / archived
```

Rules:

```text
- Signal badges are secondary unless they represent urgent action.
- Critical and blocked states must remain distinguishable for color-blind users through icon or label.
- Use the shared UnassignedBadge for missing owners and reviewers. The default label is `담당자 없음` and the reviewer label is `검토자 없음`. The danger tint pairs with danger label text, or primary text on a selected row. Reserve the bordered `tone="neutral"` badge for Inbox `tab=unassigned` and Triage `activeTab=unassigned`.
```

### RichContentEditor

Purpose:

```text
Shared WYSIWYG-first rich input foundation for VOC description, Reporter Reply, Public Update, and Internal Comment.
```

Surface variants:

```text
- voc-description
- reporter-reply
- public-update
- internal-comment
```

Rules:

```text
- Non-developer users must not need Markdown or HTML knowledge to write rich content.
- Each surface may restrict toolbar actions, embeds, and rendering.
- Pasted, dropped, or uploaded images appear inline but are stored as governed attachments.
- Do not store base64 body images.
- Do not render external image URLs inline in MVP.
- Rich Table support is spike-gated in MVP; when enabled, tables are stored as rich table nodes.
- Large spreadsheet-like data belongs in file attachments.
```

### PublicUpdateComposer

Purpose:

```text
Separate internal notes from reporter-visible communication.
```

Anatomy:

```text
- reporter-facing status selector
- public update RichContentEditor surface
- recipient scope
- preview
- send/save action
```

Rules:

```text
- Public update copy must be clearly marked as reporter-visible.
- Internal comments must never share the same input area as public updates.
- Bulk update candidates show affected reporters before confirmation.
```

### ConversationComposer

Purpose:

```text
Keep Public Update, Reporter Reply, and Internal Comment visibly separate in VOC detail.
```

Rules:

```text
- Reporter Reply belongs to the public VOC conversation and uses the reporter-reply editor surface.
- Public Update is authored by an Admin or same Managed System Developer and uses the public-update editor surface.
- Internal Comment is private operational discussion and uses a separate internal-comment editor surface.
- Internal Comment must never share the same input, submit action, or default visibility as Public Update.
- Public Update and Reporter Reply render in a public timeline; Internal Comment renders in a separate internal timeline.
- MVP conversation does not include real-time chat, reactions, read receipts, threaded replies, or general message editing.
- In the VOC conversation, mentions are supported only in the Internal Comment surface (picker-button insertion, no inline `@` autocomplete).
- Cluster update candidates must show selected target VOCs before applying; applying creates individual Public Updates and does not change Reporter-facing VOC Status automatically.
```

### ReporterSummaryBlock

Purpose:

```text
Show public-safe linked-work progress to the Reporter without exposing internal execution detail.
```

May show:

```text
- public title
- reporter-facing VOC status
- owning team public name
- expected resolution date when public
- last public update time
- public update excerpt
```

Must not show:

```text
- raw Task Status values such as Backlog, Todo, Doing, Review, Done, Released, or Reopened
- internal comments
- priority
- developer discussion
- severity or confidence
- internal due dates or root-cause analysis detail
```

### ActionQueueRow

Purpose:

```text
Home or Integration row that explains a local ownership gap, configured follow-up gap, or stale workflow state and offers the next repair action.
```

Anatomy:

```text
- queue reason
- source object preview
- missing expected link or stale state
- owner/status
- recommended action
- secondary actions
```

Examples:

```text
- Unassigned VOC in configured Managed System scope
- High Severity VOC eligible for follow-up and currently unlinked
- Finding marked actionable without Task Request or linked Task
- Released Task with unresolved Reporter-facing VOC Status
- Bad Outcome Survey without configured follow-up
```

Rules:

```text
- The row must answer: what is wrong, why it matters, what to do next.
- Primary action opens inline flow or detail panel, not a disconnected page.
```

### PermissionBlockedPanel

Purpose:

```text
Explain restricted content and offer a permission request path.
```

Anatomy:

```text
- blocked content summary
- reason access is restricted
- request access CTA when allowed
- required permission/scope
- fallback public summary optional
```

Rules:

```text
- Never show blank space where restricted linked content exists.
- Do not leak internal details in the blocked-state copy.
- Render request access CTA when the backend marks the state request_access or blocked_requestable. A revoked or expired grant is also requestable; preserve its state copy and use the existing request-access action (FO ADR-0061, #767).
- If the backend marks linked content hidden, render nothing and do not show a placeholder.
- If the backend marks linked content denied, show non-requestable restricted copy unless policy allows appeal.
- Summary-visible linked content must use backend-provided safe summary fields only.
```

### CommandMenu

Purpose:

```text
Fast keyboard-driven actions and navigation.
```

Trigger:

```text
Cmd/Ctrl + K
```

Sections:

```text
- Navigate
- Create
- Current Selection Actions (not built — first version, #611)
- Recent Objects (not built — first version, #611)
- Admin / Settings when allowed
```

Shipped as `CommandPalette` with the groups `이동`, `생성`, and `열기`; see `packages/feature/screens/docs/routes-and-layout.md` "Global command palette (#611)".

Command row anatomy:

```text
- icon
- verb + object
- shortcut optional
- scope/context
- disabled reason optional
```

Rules:

```text
- Command verbs must match visible UI actions.
- Permission-blocked commands can appear disabled with reason (not built — first version, #611).
- Commands should be context-aware based on current screen, selected object, and Managed System scope (not built — first version, #611).
- Command results must be filtered by the current effective workspace/Managed System scope.
- Blocked commands may appear only with backend-provided disabled reasons (not built — first version, #611).
```

### ActionToolbar

Purpose:

```text
Expose common actions for current view or selected rows.
```

Rules:

```text
- One dominant primary action maximum.
- Secondary actions use subtle buttons or icon buttons.
- Destructive actions go in overflow unless they are the only purpose of the view.
- Bulk actions appear only after selection.
```

### Forms

Required field components:

```text
- TextInput
- Textarea
- RichContentEditor
- Select
- DatePicker
- Combobox
- MultiSelect
- Checkbox
- RadioGroup
- SegmentedControl
- UserPicker
- AnalyticsAreaPicker
```

Form rules:

```text
- Labels appear above fields in forms and as compact inline labels in detail panels.
- Required fields use text marker and validation, not color alone.
- Validation appears after blur or submit.
- DatePicker validity remains live for submit gating; non-native submit handlers use `onValidityChange` to block invalid drafts.
- Save failure preserves user input.
- Dirty forms warn before close.
- Feature code uses the shared `Select` and `DatePicker`; do not use native `<select>` or `type="date"` controls.
```

### Modal / Drawer / InlineCreatePanel

Usage rules:

```text
- InlineCreatePanel: preferred for creating linked objects from current context.
- Drawer: use for multi-step creation while preserving current screen.
- Modal: use for confirmation, destructive actions, or short focused tasks.
- Full page: use only for complex builders, such as Survey Builder.
```

## State Contracts

### Empty State

Required content:

```text
- title
- short reason
- primary action when useful
- secondary action optional
```

Rules:

```text
- Empty states should be operational, not decorative.
- Do not use large illustration-led empty states in dense work surfaces.
```

### Loading State

Rules:

```text
- Lists use skeleton rows. Skeleton placeholder fill: bg-surface-blocked (visible on canvas, card, and detail surfaces).
- DetailPanel uses skeleton sections.
- Home and Integration queues show independent loading per queue when possible.
- Avoid full-page spinners after the app shell is loaded.
```

### Error State

Rules:

```text
- Preserve user context.
- Explain what failed.
- Offer retry when possible.
- For failed mutations, keep user-entered content.
```

### Permission-Limited State

Rules:

```text
- Show PermissionBlockedPanel.
- Use summary-visible data when permitted.
- Provide Request Access CTA when the user can request permission.
```

### Optimistic Update State

Rules:

```text
- Small status changes may update optimistically.
- Cross-system creation should show pending state until link creation succeeds.
- On failure, rollback visual state and show retry.
```

## Semantic Tokens (shipped in `@ap/ui/styles/tokens.css`)

The semantic token set is defined in `@ap/ui/styles/tokens.css`; `packages/feature/screens/docs/tokens.md` is the seed and documents the `-label` text pairs under "Semantic Text Label Tokens". Application code consumes these groups, not the raw color tokens:

```text
Text: --text-*
Surfaces: --surface-*
Borders and focus: --border-*, --focus-ring, --focus-ring-danger
Workflow: --status-internal-*, --status-reporter-*, --severity-*, --confidence-*
Layout: see `Layout tokens` in `@ap/ui/styles/tokens.css`
```

## Motion

Use motion only to preserve continuity when something appears, leaves, or moves and its
absence feels broken (FO ADR-0063). Never add decorative page/tab transitions, staggered rows,
count-ups, or hover lifts. Sonner toasts keep their existing behavior.

Values live in `@ap/ui/styles/tokens.css`; `@ap/ui/styles/theme.css` exposes their Tailwind aliases:

| Token | Value |
| --- | --- |
| `--motion-duration-fast` | `110ms` |
| `--motion-duration-base` | `150ms` |
| `--motion-duration-slow` | `200ms` |
| `--motion-ease-standard` | `cubic-bezier(0.2, 0.7, 0.25, 1)` |
| `--motion-ease-enter` | `cubic-bezier(0.15, 0.65, 0.25, 1)` |
| `--motion-ease-exit` | `cubic-bezier(0.35, 0, 0.65, 1)` |

`readMotionTiming(duration, easing)` exported from `@ap/ui` is the one JS entry to these
CSS tokens for Web Animations, auto-animate, and dnd-kit. It reads the root computed style
at call time, parses `ms`/`s`, and returns zero duration for missing/invalid timing, SSR,
or reduced motion. Never repeat token literals in JS.

Task Board keeps a dimmed source card and an `aria-hidden`, non-interactive `DragOverlay`
copy that follows the pointer or keyboard drag. A drop requesting a different status skips
return motion; same-column, no-target, and non-status-group drops return to the source using
slow/enter timing. Escape cancellation uses return timing freshly read at drag start, including
the current reduced-motion preference. Zero-duration timing disables that animation, and
switching to reduced motion completes a running return immediately. Source
opacity restores immediately at return completion; colour and shadow transitions remain.
Horizontal auto-scroll is gated by the board scroller's live edges, while column vertical
auto-scroll remains eligible. Keyboard Left/Right moves exactly one column per press: the board tracks a column index
(seeded from the dragged Task's status, reset on drag start, end, cancel and any
scope, grouping or filter change), advances or clamps it per press against the live
left-to-right column rects, and centres the card horizontally on that column. It never
re-derives the current column from `over` or the collision rect, which lag the auto-scroll
a press can trigger, so no column is skipped and none is snapped back to.
Up/Down does nothing because card order is not persisted. Keyboard sensor ancestor scrolling
is instant (`auto`); during an active keyboard drag only, all four arrow keys prevent their
native default so browser scrolling cannot compete. The listener is removed on end, cancel,
and unmount. Keyboard overlay movement uses fast/standard timing. Server rejection uses the existing optimistic rollback and toast,
with no return animation. Screen-reader instructions and pickup, over, drop, and cancel
announcements use Korean chrome, the Task display ID, and `TASK_STATUS_LABELS` column names
(English workflow statuses); unknown Tasks fall back to their raw ID. Enabled cards use the
role description `끌 수 있는 Task`; disabled cards have no role description. Initial over
announcements for the pickup column do not overwrite pickup; after reaching a different
column, returning to the origin is announced normally. After a keyboard move, the route waits
(a destination column whose first page is still loading is loaded before the move writes)
for the optimistic destination card to render, then focuses it only if focus
is on the body or still inside the board. Focus moved outside the board is respected;
same-column drops and Escape keep focus on the card. Pointer drops do not change focus.
After a failed full read, the column keeps its available cards visible and shows a
retry. Retained cards still open on selection and can move in status grouping.
When a focused retry disappears, focus returns to its column.
The route disables dnd-kit's scheduled focus restoration and owns the active copy and per-drop
animation choice. Its route-lifetime `useTaskBoardKeyboardFocus` hook owns pending keyboard
focus recovery, with its scope (grouping, Managed System, `public_update`, `q` and the
personal filters) memoized on primitive inputs separately from loaded-card availability
across all columns. A rejected keyboard move follows that Task's
rendered card through rollback and the following refetch, in any status column, only if focus
is on the body or inside the board and no newer drag has started. Recovery retires when the post-rejection refetches settle, after the
focus attempt or outside-focus guard declines. Newer drags, scope changes, unmount, and another
route status mutation of the same Task clear keyboard focus ownership and pending recovery;
an older move's failure cannot clear a newer drag's request.
`useTaskStatusTransition` continues to own cache writes and rollback: a move removes the
Task from its source column pages, inserts it at the destination's first-page top and
adjusts both first-page totals by one; a failure undoes only that invocation's membership and
count delta, so a later move of another Task is never overwritten. A second move can start
while a save is pending. Each drag sends the displayed card's version as `If-Match`.
The Board drawer's next-status action advances the displayed card when available and
sends that card's version. A Task outside the loaded Board uses its detail response.
Settlement invalidates lists
immediately but defers active list refetches until no status move remains pending or the oldest
deferred settlement has waited 1,500 ms, whichever comes first. One timer per board is cleared
on flush and unmount; same-session unmount and scope, grouping or filter changes flush immediately.
Transition preparation, completion callbacks, and scheduled reconciliation use the feature
session captured by the hook; once that session ends, they stop cache reads and writes.
Board reconciliation re-reads the touched columns or open set, all three summary totals,
and the active detail for each moved Task. A move settling after a same-session context change
includes the affected keys in the current board. A current-session stale-write conflict or a
move settling after a same-session unmount re-reads all active Task lists. Reconciliation restarts
affected in-flight reads. Deadline
reads rebase outstanding per-invocation deltas on fresh pages so later rollback
still undoes only that move. Per-Task tokens guard rollback. Rejected keyboard recovery stays
alive while reconciliation is queued and until that flush's reads settle.
A detail fallback changes column membership and totals only when it matches the current board
population. Excluded fallbacks still send the status write and refresh detail/lists. Unloaded
matching Tasks keep the same total adjustments and mounted destination card; a server-only
predicate that the detail cannot establish (`public_update`) waits for the server refresh.

Layout regions open and close without width transitions (#996): the detail panel, its
fullscreen toggle, and the sidebar collapse switch width in one frame. A width transition
re-lays out the list behind it every frame (about 15 ms per frame at 1,000 loaded rows),
and here it only produced a two-step jump, a blank closing strip, or squished sidebar labels.
Attach `useListMotion` only to lists whose growth the user drives page by page or that
are naturally small. The Task Request queue animates its user-driven load-more pages by
the #994 decision; never attach it to infinite or auto-loading lists.

`useListMotion()` returns a ref callback for user-paged or naturally small lists,
using auto-animate with base/standard timing. It also keeps what the reader sees in place when rows
come or leave above. The list is the box that scrolls by default; when the rows stand in a table
inside that box, pass `{ scroller: 'ancestor' }` and give the ref to `ListTable` as `bodyRef`. Missing tokens or reduced motion skip
initialisation entirely. Switching to reduced motion or detaching destroys the controller. Screens import only
this hook. Only in-place insertion, removal, and reorder within the same context animate.
Key only the animated DOM boundary on tab/filter/scope/resource changes, including
pending/error/empty/rows phase changes where that boundary renders those states. Keep
selection, toolbars, controllers, and ancestor scroll owners mounted. Triage keys by
queue context plus phase; Task Request keys by tab plus Managed System plus rendered phase
(`cached` for both cached rows and cached empty results until that context first settles,
then `empty`/`rows`). Reset this settlement latch only on a context change, including
returning to a visited context; same-context invalidation and load-more preserve the
boundary and scroll while rows remain. Async arrivals after a context switch do not animate;
the last-row removal shows the empty phase immediately. Recommendations
key by source VOC; Survey questions keep a stable unkeyed inner list. The last
recommendation/question removal still shows the existing empty/onboarding branch at once.
Stock auto-animate insert/remove easings and native Survey drag reorder remain unchanged.
Upgrade `@formkit/auto-animate` only together with `patches/@formkit__auto-animate@0.10.0.patch`, preserving its teardown and removed-row polling cleanup.

The shared `DialogContent` forwards `forceMount` to its portal as well as its content,
so a caller can preserve focused content until a successful-close focus handoff completes.
Without `forceMount`, existing open/close presence and animation behavior is unchanged.

Existing transitions use fast/standard through the Tailwind default aliases. Overlay
animations use `animation-duration-base|slow` and `ease-enter` with `tw-animate-css`.
Overlays are enter-only: exit Presence keeps a closed Radix layer registered and swallowing Escape, including in nested stacks (FO ADR-0063, #1127).
The overlay motion constants exported by `@ap/ui` are the only overlay motion seam;
wrappers and the command palette compose them without inline motion classes:

- `POPPER_CONTENT_MOTION`: popover, dropdown (including sub-content), hover card, and tooltip;
  fade in place at base/enter.
  Enter covers `open`, `delayed-open`, and `instant-open` states.
- `SELECT_CONTENT_MOTION`: the same enter-only popper motion;
  closing retains its existing lifecycle.
- `DIALOG_CONTENT_MOTION`: dialog, alert dialog, and command palette content fade in place at
  base/enter.
- `SCRIM_MOTION`: fade only, entering at base/enter.
- `SHEET_CONTENT_MOTION`: slide from each sheet side, entering at slow/enter.

The global rule in `compat.css` follows the OS before JavaScript runs. The profile menu can
explicitly enable or reduce motion for the account. The reduced-motion rule applies to `*, ::before,
::after`: animation and transition duration become `0.01ms !important`, animation iteration
count becomes `1 !important`, and scroll behavior becomes `auto !important`. The nonzero
animation duration preserves animation completion events; overlays unmount immediately on close.
This also stops spinner and skeleton motion. JS-driven scrolling reads `prefersReducedMotion()`
to choose instant or smooth scrolling and completes an active scroll if reduced motion takes effect.

List motion (#994, `@formkit/auto-animate` behind `useListMotion`) consumes the same tokens
and reduced-motion policy as board drag motion (#995).

## Accessibility Rules

```text
- All interactive controls must have visible focus states.
- Status and severity cannot rely on color alone.
- CommandMenu and menus must be keyboard navigable.
- DetailPanel close, save, and destructive actions must be reachable by keyboard.
- Icon-only buttons require accessible labels and tooltips.
- Error messages must be associated with fields.
- Respect reduced motion settings through the global `compat.css` rule and `prefersReducedMotion()` for JS motion.
- Touch targets should be at least 40px on mobile (target contract; mobile is not built).
```

Input baseline (owner decision, 2026-10-11):

- Users are on Windows. Design and verify keyboard behaviour, shortcut labels, and
  screen-reader claims for Windows first. Visible shortcut hints use `shortcutLabel()`
  (`Ctrl K`, `⌘K` on macOS only), never a hard-coded `⌘`. A macOS check does not prove
  Windows screen-reader behaviour.
- The default actor has both a keyboard and a mouse. The FO ADR-0016 WCAG 2.2 AA keyboard
  baseline still applies: every control is reachable and operable with Tab, Enter, Space,
  and Escape, and a pointer gesture such as drag keeps a non-drag path.
- Add a keyboard shortcut only when it makes a frequent task faster for that default actor.
  Do not add shortcuts, keyboard-only modes, or on-screen keyboard hints only for
  keyboard-only use when the baseline path already completes the task.

## Screen Mapping

VOC Inbox:

```text
AppShell + InboxList + DetailPanel + StatusBadge + SignalBadge + RichContentEditor + PublicUpdateComposer + ConversationComposer + ReporterSummaryBlock + LinkedEntityTrail
```

Finding Detail:

```text
DetailPanel + EvidenceHighlight + LinkedEntityTrail + SignalBadge + ActionToolbar
```

Task Request Queue:

```text
ObjectList + ActionQueueRow pattern + DetailPanel + StatusBadge + ActionToolbar
```

Task Request UI labels:

```text
- Source follow-up CTA: Request Task.
- Review conversion CTA: Convert to Task.
- Do not use Create Task for VOC, Finding, or Survey follow-up.
```

The English action names above are the canonical semantics; rendered copy is Korean per FO ADR-0057 A2 (`packages/feature/screens/src/lib/copy/*`).

Task Board:

```text
ObjectList/KanbanBoard + DetailPanel + StatusBadge + SignalBadge + ActionToolbar
```

Rule:

```text
Task Board is execution work only. VOC owner assignment is not Task assignee/kanban assignment.
The board is bounded: status columns are separate paged reads with exact totals and a load-more control; other groupings show the open set only, with a one-line note that Done and Released are excluded. Task Board cards show title, status, assignee, priority, due date, Managed System, and linked-context indicators only. Source VOC, Finding, Survey, Evidence, Reporter Summary, and Public Update candidates belong in Task Detail or the source object's route.
```

Task Detail:

```text
DetailPanel + StatusBadge + optional EvidenceHighlight + optional LinkedEntityTrail
```

Survey Result:

```text
DataTable/ObjectList + ResultSummaryBlock + EvidenceHighlight + ActionToolbar
```

Home / Integration Action Queue:

```text
ActionQueueRow + ObjectList + SignalBadge + LinkedEntityTrail + DetailPanel
```

Permission Requests:

```text
ObjectList + DetailPanel + PermissionBlockedPanel + StatusBadge + ActionToolbar
```

Permission Request surfaces:

```text
Requester form:
- requested permission or capability
- requested scope
- blocked source object/action safe summary when available
- reason
- requested expiration or duration when supported

Admin review detail:
- requester identity and current role/scope
- requested capability and requested scope
- source object/action and safe source summary
- reason
- risk indicators
- requested expiration
- explicit deny state
- decision actions
```

## Implementation Guidance

```text
- Build reusable components from this document before building domain screens.
- Prefer composition over one-off screen-specific components.
- If a screen needs a new status, signal, or row pattern, add it here before implementing.
- Keep packages/feature/screens/docs/tokens.md as the visual token reference; do not duplicate full token tables here.
```
