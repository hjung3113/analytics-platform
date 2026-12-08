import { ListStateMessage } from '../../../components/ListStateMessage';
import { ScopedListDenialCard } from '../../../components/ScopedListDenialCard';
import { listMilestones } from '../../../lib/api/milestones';
import { GLOSSARY } from '../../../lib/copy/glossary';
import { PERMISSION_BLOCKED_REASONS } from '../../../lib/copy/permission-reasons';
import { MILESTONE_COPY } from '../../../lib/copy/tasks';
import { analyticsAreasCatalogQuery } from '../../../lib/cross-system/analyticsAreasCatalog';
import { useListDenial, useScopedEmptyListPermission } from '../../../lib/cross-system/useListDenial';
import { managedSystemsCatalogQuery } from '../../../lib/cross-system/useManagedSystemNames';
import { permissionCheckQueryKey } from '../../../lib/cross-system/usePermissionCheckBridge';
import { useWorkspaceActors } from '../../../lib/cross-system/useWorkspaceActors';
import { useHostNavigate, useHostPrimaryActionTarget, useHostSearch } from '../../../lib/host/host-seam';
import { HostPrimaryAction } from '../../../lib/host/HostPrimaryAction';
import { searchHref } from '../../../lib/host/search';
import type { MilestoneStatusFilter } from '@ap/feature-shared';
import {
  Button,
  DirtyConfirmation,
  Input,
  ListShell,
  ListToolbar,
  type ListToolbarTab,
} from '@ap/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Filter, Plus, Search } from 'lucide-react';
import * as React from 'react';
import { MilestoneRow } from '../components/MilestoneRow';
import {
  type MilestoneCreateParts,
  useMilestoneCreateParts,
} from '../components/milestone-detail/useMilestoneCreateParts';
import type { MilestoneCreatePanelProps } from '../components/milestone-detail/useMilestoneCreateParts';
import {
  type MilestoneDetailPanelProps,
  type MilestoneDetailParts,
  useMilestoneDetailParts,
} from '../components/milestone-detail/useMilestoneDetailParts';
import { validateTasksSearch } from './task-search';

// #514 B2c — /tasks?view=milestones list screen: toolbar (status tabs All /
// In progress / Planning / Released, local search, inert Filter), summary
// strip, and MilestoneRow rows, mirroring
// docs/design/history/feedbackops-prototype/screen-milestones.jsx MilestonesScreen. The detail
// panel is B2d; B2e wires New milestone to the same property block in a
// create state — no separate create screen. Slice C (per-row mini timeline,
// Gantt) is out of this slice, so the summary strip uses supported KPIs only.
// Selection rides `param` like every shipped Task view (design §7 item 8);
// there is no `selected` key on /tasks.
export type MilestonePanelParts = MilestoneDetailParts | MilestoneCreateParts;

export interface MilestonesScreenProps {
  /** The hosted menu's capability for scoped list reads. */
  capability?: string;
  /** The host's frame for the detail or create parts; rendered in place, so a host that wants a drawer registers it there. */
  renderDetail: (parts: MilestonePanelParts) => React.ReactNode;
}

function CreateSlot({
  renderDetail,
  ...props
}: MilestoneCreatePanelProps & Pick<MilestonesScreenProps, 'renderDetail'>) {
  return renderDetail(useMilestoneCreateParts(props));
}

function DetailSlot({
  renderDetail,
  ...props
}: MilestoneDetailPanelProps & Pick<MilestonesScreenProps, 'renderDetail'>) {
  return renderDetail(useMilestoneDetailParts(props));
}

type MilestoneTab = MilestoneStatusFilter | 'all';

// No Blocked tab: this slice has no backing blocked filter decision; Blocked
// still appears as a row badge (MilestoneStatusBadge).
const STATUS_TABS: Array<{ value: MilestoneTab; label: string }> = [
  { value: 'all', label: GLOSSARY.all },
  { value: 'in_progress', label: GLOSSARY.milestoneStatusInProgress },
  { value: 'planning', label: GLOSSARY.milestoneStatusPlanning },
  { value: 'released', label: GLOSSARY.milestoneStatusReleased },
];

function milestoneListKey(managedSystem: string | undefined, tab: MilestoneTab) {
  return ['milestones', 'list', managedSystem ?? null, tab] as const;
}

function milestoneCountKey(managedSystem: string | undefined) {
  return ['milestones', 'counts', managedSystem ?? null] as const;
}

export function MilestonesScreen({ capability = 'finding.manage', renderDetail }: MilestonesScreenProps) {
  const navigate = useHostNavigate();
  const primaryActionTarget = useHostPrimaryActionTarget();
  const { param: selectedParam, managedSystem } = validateTasksSearch(useHostSearch());
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = React.useState<MilestoneTab>('all');
  const [search, setSearch] = React.useState('');
  const [selectedId, setSelectedId] = React.useState<string | null>(selectedParam ?? null);
  // B2e — the create block is a state of the detail slot, not a route: while
  // it is open the same property block renders in a create state.
  const [creating, setCreating] = React.useState(false);
  // B2e fixup — a dirty create form must confirm before a selection (existing
  // row or changed URL param) discards it; the switch applies only on confirm.
  const [createDirty, setCreateDirty] = React.useState(false);
  // R3 — an edited unsaved title is guarded the same way: the detail panel
  // reports dirtiness and any panel replacement confirms first.
  const [detailTitleDirty, setDetailTitleDirty] = React.useState(false);
  const [pendingSelection, setPendingSelection] = React.useState<string | null>(null);
  const [pendingCreate, setPendingCreate] = React.useState(false);
  const [selectionConfirmOpen, setSelectionConfirmOpen] = React.useState(false);
  // R3 followup — set while the open confirmation was triggered by a URL param
  // change, so a decline can restore the URL to the retained selection.
  const pendingFromUrlRef = React.useRef(false);

  const prevParamRef = React.useRef(selectedParam);
  React.useEffect(() => {
    // Only an actual param change applies — the mount state is already in
    // sync, and reruns caused by the guard state below must not reopen the
    // confirmation for an unchanged URL.
    const changed = prevParamRef.current !== selectedParam;
    prevParamRef.current = selectedParam;
    if (!changed) return;
    // URL selection is authoritative in both directions: a param selects the
    // row, and Back to a param-less URL clears the stale highlight (F2).
    // B2e fixup — create mode never masks the change: a clean form switches
    // immediately, a dirty form waits for the discard confirmation.
    // R3 — an edited title waits for the same confirmation.
    if (creating) {
      if (createDirty) {
        pendingFromUrlRef.current = false;
        setPendingSelection(selectedParam ?? null);
        setSelectionConfirmOpen(true);
        return;
      }
      setCreating(false);
    }
    if (detailTitleDirty) {
      // R3 followup — remember the origin so a decline restores the URL
      // instead of leaving it diverged from the retained selection.
      pendingFromUrlRef.current = true;
      setPendingSelection(selectedParam ?? null);
      setSelectionConfirmOpen(true);
      return;
    }
    pendingFromUrlRef.current = false;
    setSelectedId(selectedParam ?? null);
  }, [selectedParam, creating, createDirty, detailTitleDirty]);

  const listQuery = useQuery({
    queryKey: milestoneListKey(managedSystem, activeTab),
    queryFn: ({ signal }) =>
      listMilestones({
        signal,
        ...(managedSystem !== undefined ? { managed_system_id: managedSystem } : {}),
        ...(activeTab !== 'all' ? { status: activeTab } : {}),
      }),
    staleTime: 30 * 1000,
  });

  // Tab badges and the summary strip read a real unfiltered list response so
  // counts never depend on the active status tab (LinksRoute count pattern).
  const countQuery = useQuery({
    queryKey: milestoneCountKey(managedSystem),
    queryFn: ({ signal }) =>
      listMilestones({
        signal,
        ...(managedSystem !== undefined ? { managed_system_id: managedSystem } : {}),
      }),
    staleTime: 30 * 1000,
  });

  const { actors } = useWorkspaceActors();
  // Opus P3-2 — the create contract accepts only an Admin or Developer as
  // owner_actor_id (a User owner is 422 validation.failed with out_of_scope),
  // so the create form's Owner options carry eligible actors only. Display
  // lookups below keep every actor so rows and panels resolve any owner's
  // name.
  const eligibleOwnerActors = React.useMemo(
    () =>
      (actors ?? []).filter(
        (actor) => actor.role_level === 'admin' || actor.role_level === 'developer',
      ),
    [actors],
  );
  const managedSystemsQuery = useQuery(managedSystemsCatalogQuery());
  // Area display lookup must resolve every linked Area: archived Areas stay
  // referenced by existing Milestones, and the endpoint paginates (default
  // page < catalog), so the catalog walks all pages instead of trusting one response (F4).
  const analyticsAreasQuery = useQuery(analyticsAreasCatalogQuery());

  const items = React.useMemo(() => listQuery.data?.items ?? [], [listQuery.data?.items]);
  const listReadSucceeded = listQuery.isSuccess && !listQuery.isPlaceholderData;
  const primarySettled = listReadSucceeded || listQuery.isError;
  const primaryEmpty = listReadSucceeded && items.length === 0;
  const countReadSucceeded = countQuery.isSuccess && !countQuery.isPlaceholderData;
  const countEmpty = countReadSucceeded && (countQuery.data?.items.length ?? 0) === 0;
  const scopedPermission = useScopedEmptyListPermission({
    capability,
    managedSystemId: managedSystem,
    empty: primarySettled && (primaryEmpty || countEmpty),
  });
  const scopeCheckFailed = primaryEmpty && scopedPermission.state === 'error';
  const { denied, cardProps } = useListDenial({
    error: listQuery.error,
    forbidden: 'permission',
    scopedPermission,
    managedSystemId: managedSystem,
    identity: activeTab,
    ...(!creating && !detailTitleDirty ? { drawer: { selectedId, close: closeMilestone } } : {}),
  });
  // The unfiltered counts can settle independently of the visible list.
  // Show values only after both reads and any scoped-empty permission check are usable.
  const listVerified = listReadSucceeded &&
    (scopedPermission.state === 'unchecked' || scopedPermission.state === 'allowed');
  const countsUnavailable = denied || !listVerified || !countReadSucceeded;
  const countItems = React.useMemo(
    () => (countsUnavailable ? [] : (countQuery.data?.items ?? [])),
    [countsUnavailable, countQuery.data?.items],
  );
  const actorNamesById = React.useMemo(
    () => new Map((actors ?? []).map((actor) => [actor.id, actor.display_name])),
    [actors],
  );
  const managedSystemNamesById = React.useMemo(
    () => new Map((managedSystemsQuery.data?.items ?? []).map((ms) => [ms.id, ms.name])),
    [managedSystemsQuery.data?.items],
  );
  const analyticsAreaNamesById = React.useMemo(
    () => new Map((analyticsAreasQuery.data?.items ?? []).map((area) => [area.id, area.name])),
    [analyticsAreasQuery.data?.items],
  );

  // Search filters the already-fetched rows locally; it never reaches the URL
  // or the API as a `q` param (no backing server-side filter in this slice).
  const shown = React.useMemo(() => {
    const needle = search.trim().toLowerCase();
    if (needle === '') return items;
    return items.filter((milestone) =>
      [milestone.title, milestone.display_id, milestone.why].some((field) =>
        field.toLowerCase().includes(needle),
      ),
    );
  }, [items, search]);
  const filterDescription = [
    ...(activeTab !== 'all'
      ? [STATUS_TABS.find((tab) => tab.value === activeTab)?.label ?? activeTab]
      : []),
    ...(search.trim() !== '' ? [`검색: ${search.trim()}`] : []),
  ].join(' · ');
  const countsConfirmEmpty =
    countQuery.isSuccess && !countQuery.isFetching && countQuery.data?.items.length === 0;
  const filteredEmpty =
    shown.length === 0 && filterDescription !== '' && (items.length > 0 || !countsConfirmEmpty);

  const summary = React.useMemo(
    () => ({
      inFlight: countItems.reduce((acc, milestone) => acc + milestone.progress.in_flight, 0),
    }),
    [countItems],
  );

  const tabs = React.useMemo<ListToolbarTab[]>(
    () =>
      STATUS_TABS.map((tab) => {
        // R5 — unavailable counts hide the badge instead of showing retained
        // or zero distributions (ListToolbar renders badgeCount only when set).
        if (countsUnavailable) return { ...tab };
        return {
          ...tab,
          badgeCount:
            tab.value === 'all'
              ? countItems.length
              : countItems.filter((milestone) => milestone.status === tab.value).length,
        };
      }),
    [countItems, countsUnavailable],
  );

  function applySelection(id: string): void {
    setSelectedId(id);
    // Preserve the current Managed System scope in the URL so selection never
    // broadens the list or summary (F1; routes-and-layout list-context rule).
    navigate(searchHref('/tasks', { view: 'milestones', param: id, managedSystem }));
  }

  function selectMilestone(id: string): void {
    // B2e fixup — accepting an existing row replaces create state; a dirty
    // create form confirms first and stays open with its draft while declined.
    // Re-selecting the prior row intentionally exits create and stays guarded.
    if (creating) {
      if (createDirty) {
        setPendingSelection(id);
        setSelectionConfirmOpen(true);
        return;
      }
      setCreating(false);
    } else if (id === selectedId) {
      // R3 followup (midreview P2) — the shown record re-selected: a no-op.
      // Running the confirm would clear the derived dirty flag while the
      // editor still holds its draft, silently disarming B/New protection.
      return;
    }
    // R3 — an edited unsaved title confirms before another record replaces
    // the panel; declining keeps the record, the editor, and the draft.
    if (detailTitleDirty) {
      setPendingSelection(id);
      setSelectionConfirmOpen(true);
      return;
    }
    applySelection(id);
  }

  function confirmSelectionChange(): void {
    const id = pendingSelection;
    const openCreate = pendingCreate;
    pendingFromUrlRef.current = false;
    setSelectionConfirmOpen(false);
    setPendingSelection(null);
    setPendingCreate(false);
    setDetailTitleDirty(false);
    setCreating(false);
    if (openCreate) {
      // R3 — confirming a dirty-title switch to the create block discards the
      // draft and opens the same property block in a create state.
      setCreating(true);
      return;
    }
    setSelectedId(id);
    if (id !== null && id !== selectedParam) applySelection(id);
  }

  // Close clears the selection (param drops from the URL) and never widens
  // the list: the Managed System scope rides along unchanged.
  function closeMilestone(): void {
    setSelectedId(null);
    navigate(searchHref('/tasks', { view: 'milestones', managedSystem }));
  }

  const createAction = (
    <HostPrimaryAction>
      <Button
        variant="primary"
        size="toolbar"
        onClick={() => {
          // R3 — an edited unsaved title confirms before the
          // create block replaces the detail panel.
          if (detailTitleDirty) {
            setPendingCreate(true);
            setPendingSelection(null);
            setSelectionConfirmOpen(true);
            return;
          }
          setCreating(true);
        }}
      >
        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
        {GLOSSARY.milestoneCreate}
      </Button>
    </HostPrimaryAction>
  );

  // R6 (Astra P2) — list loading/denied/error present INSIDE the list slot:
  // the shell and the detail slot keep their lifetime across tab refetches,
  // so uncached tab switches can no longer destroy create or title drafts.
  // Retained rows stay hidden on a settled list error, and the counts read
  // keeps its own independent suppression.
  return (
    <>
      <ListShell
        list={
          <>
            {/* Keep the hosted action mounted through loading so the denial
                focus handler can move focus when the button disappears. */}
            {!denied && primaryActionTarget !== null ? createAction : null}
            {!denied && <>
            {/* CP-pixel finding 1 (.review/pixel-514-findings.md): with detail
                open the list column is 708px. Keep the action side shrinkable
                so the search field yields width before Filter and New milestone,
                while the tabs keep the shared size. */}
            <ListToolbar
              className="gap-2 [&>div:last-child]:min-w-0 [&>div:last-child]:shrink"
              tabs={tabs}
              activeTab={activeTab}
              onTabChange={(next) => setActiveTab(next as MilestoneTab)}
              action={
                <div className="flex min-w-0 items-center gap-1.5">
                  <div className="relative w-36 min-w-0">
                    <Search
                      className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted"
                      aria-hidden="true"
                    />
                    <Input
                      aria-label={GLOSSARY.milestoneSearch}
                      inputSize="toolbar"
                      value={search}
                      onChange={(event) => setSearch(event.target.value)}
                      placeholder={GLOSSARY.milestoneSearchPlaceholder}
                      className={
                        // eslint-disable-next-line shadcn/no-restyle -- 32px left padding reserves the overlaid search icon and truncates long queries
                        'w-full truncate pl-8'
                      }
                    />
                  </div>
                  {/* Filter intentionally opens no menu in this slice. */}
                  <Button variant="subtle" size="toolbar">
                    <Filter className="h-3.5 w-3.5" aria-hidden="true" />
                    {GLOSSARY.filter}
                  </Button>
                  {/* B2e — opens the property block in a create state in the
                    detail slot; no separate create screen. */}
                  {primaryActionTarget === null ? createAction : null}
                </div>
              }
            />

            {/* Summary strip above the list; values come from the unfiltered list.
              Status totals are already in tabs. The B2c always-0 Evidence cell
              was removed (#1214): the list DTO carries no evidence field. */}
            <div
              className="flex items-stretch gap-4.5 border-b border-border-subtle bg-surface-canvas px-5 py-3"
              data-testid="milestones-summary"
            >
              <SummaryCell
                label={GLOSSARY.tasksInFlight}
                value={countsUnavailable ? null : summary.inFlight}
                valueClassName="text-accent-primary"
                testId="milestone-summary-in-flight"
              />
              <div className="flex-1" />
            </div>
            </>}

            <div className="min-h-0 flex-1 overflow-y-auto">
              {listQuery.isLoading || (primaryEmpty && scopedPermission.state === 'checking') ? (
                <div className="p-4 text-sm text-text-muted">{GLOSSARY.milestoneListLoading}</div>
              ) : denied ? (
                <ScopedListDenialCard
                  {...cardProps}
                  category={MILESTONE_COPY.listTitle}
                  reason={PERMISSION_BLOCKED_REASONS.milestoneList}
                  returnRouteIntent="/tasks?view=milestones"
                  capability={capability}
                  recoverToMyVocs
                />
              ) : scopeCheckFailed || listQuery.error ? (
                <ListStateMessage
                  variant="error"
                  title={MILESTONE_COPY.listError}
                  body="잠시 후 다시 시도하세요."
                  action={{
                    label: '다시 시도',
                    onClick: scopeCheckFailed ? scopedPermission.retry : () => void listQuery.refetch(),
                  }}
                />
              ) : (
                <>
                  {shown.map((milestone) => {
                    const areaName =
                      milestone.analytics_area_id !== null
                        ? analyticsAreaNamesById.get(milestone.analytics_area_id)
                        : undefined;
                    const ownerName = actorNamesById.get(milestone.owner_actor_id);
                    return (
                      <MilestoneRow
                        key={milestone.id}
                        milestone={milestone}
                        selected={milestone.id === selectedId}
                        managedSystemName={
                          managedSystemNamesById.get(milestone.primary_managed_system_id) ??
                          '시스템'
                        }
                        {...(areaName !== undefined ? { areaName } : {})}
                        {...(ownerName !== undefined ? { owner: { display_name: ownerName } } : {})}
                        onSelect={selectMilestone}
                      />
                    );
                  })}
                  {shown.length === 0 &&
                    (filteredEmpty ? (
                      <ListStateMessage
                        variant="filtered"
                        title={MILESTONE_COPY.filteredEmpty}
                        body={`선택한 조건: ${filterDescription}`}
                        action={{
                          label: '필터 초기화',
                          onClick: () => {
                            setActiveTab('all');
                            setSearch('');
                          },
                        }}
                      />
                    ) : (
                      // Prototype-verbatim copy retains this surface's lowercase spelling.
                      <ListStateMessage
                        variant="empty"
                        title={MILESTONE_COPY.emptyTitle}
                        body={MILESTONE_COPY.emptyBody}
                      />
                    ))}
                </>
              )}
            </div>
          </>
        }
      />
      {/* B2d: the selected row stays in the list; the detail fills the host's
          detail frame. B2e: the create block takes the same place until it is
          submitted or cancelled. Rendered in place, not through ListShell's
          detailPanel, which draws outside a bridge's host seam. */}
      {creating ? (
        <CreateSlot
          renderDetail={renderDetail}
          // Astra finding 4 — create offers active Managed Systems only
          // (an archived system is 409 conflict.parent_archived); the
          // unfiltered list stays in the display lookups above.
          managedSystems={(managedSystemsQuery.data?.items ?? [])
            .filter((ms) => ms.archived_at === null)
            .map(({ id, name }) => ({ id, name }))}
          // Create options carry ownership/archive metadata; the panel
          // filters to active areas of the selected system and clears an
          // incompatible selection when the system changes.
          analyticsAreas={(analyticsAreasQuery.data?.items ?? []).map((area) => ({
            id: area.id,
            name: area.name,
            managed_system_id: area.managed_system_id,
            archived: area.archived_at !== null,
          }))}
          actors={eligibleOwnerActors.map(({ id, display_name }) => ({
            id,
            display_name,
          }))}
          defaultManagedSystemId={
            managedSystem !== undefined && managedSystem !== 'all' ? managedSystem : null
          }
          onCreated={(createdId, createdSystemId) => {
            setCreating(false);
            void queryClient.invalidateQueries({ queryKey: ['milestones'] });
            const moveScope = managedSystem !== undefined && managedSystem !== 'all' &&
              managedSystem.toLowerCase() !== createdSystemId.toLowerCase();
            if (moveScope) {
              const queryKeys = [
                milestoneListKey(createdSystemId, activeTab),
                milestoneCountKey(createdSystemId),
                permissionCheckQueryKey({ capability, managedSystemId: createdSystemId }),
              ];
              for (const queryKey of queryKeys) queryClient.removeQueries({ queryKey, exact: true });
              // Let the new URL select the record after the scope changes.
              setSelectedId(null);
              navigate(searchHref('/tasks', { view: 'milestones', param: createdId, managedSystem: createdSystemId }));
              return;
            }
            applySelection(createdId);
          }}
          onDirtyChange={setCreateDirty}
          onCancel={() => {
            setCreating(false);
            // Opus P3-3 — a declined dirty-switch consumes the URL change
            // (prevParamRef advanced), so the param effect cannot rerun.
            // Closing the create must sync the selection with the URL as
            // it stands now, not with the stale pre-switch value.
            setSelectedId(selectedParam ?? null);
          }}
        />
      ) : selectedId ? (
        <DetailSlot
          key={selectedId}
          renderDetail={renderDetail}
          milestoneId={selectedId}
          listDenied={denied}
          onClose={closeMilestone}
          actorNamesById={actorNamesById}
          managedSystemNamesById={managedSystemNamesById}
          analyticsAreaNamesById={analyticsAreaNamesById}
          onTitleDirtyChange={setDetailTitleDirty}
        />
      ) : null}
      {/* B2e fixup + R3 — confirming the pending switch discards the dirty
          create or title draft and applies the requested record/create block;
          declining keeps the panel with its draft. */}
      <DirtyConfirmation
        open={selectionConfirmOpen}
        onConfirm={confirmSelectionChange}
        onCancel={() => {
          setSelectionConfirmOpen(false);
          setPendingSelection(null);
          setPendingCreate(false);
          // R3 followup (midreview P3) — a declined URL-driven switch restores
          // the URL to the retained selection (view and Managed System scope
          // preserved), reconciling prevParamRef so the restoration does not
          // re-open the dialog. Row/New-origin declines never moved the URL.
          if (pendingFromUrlRef.current) {
            pendingFromUrlRef.current = false;
            const retained = selectedId;
            prevParamRef.current = retained ?? undefined;
            navigate(
              searchHref('/tasks', {
                view: 'milestones',
                param: retained ?? undefined,
                managedSystem,
              }),
            );
          }
        }}
      />
    </>
  );
}

function SummaryCell({
  label,
  value,
  valueClassName = '',
  testId,
}: {
  label: string;
  /** R5 — null renders the missing-value em dash: counts unavailable is
      distinct from a genuine zero. */
  value: number | null;
  valueClassName?: string;
  testId: string;
}) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-xs uppercase tracking-wide text-text-muted">{label}</span>
      <span
        className={`text-base font-semibold tabular-nums ${valueClassName}`}
        data-testid={testId}
      >
        {value === null ? '—' : value}
      </span>
    </div>
  );
}
