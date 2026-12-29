import { AREA_REPORT_COPY as AREA_COPY } from '../../../lib/copy/area-report';
import { SCOPE_SELECTOR_COPY } from '../../../lib/copy/managed-system-scope';
import { useAnalyticsAreaFilterLabel } from '../../../lib/useAnalyticsAreaFilterLabel';
import {
  DASHBOARD_HOP_ROUTES,
  type DashboardActionQueueId,
  type DashboardCoverageId,
  type DashboardSummary,
} from '@ap/feature-shared';
import { TabsList, TabsTrigger } from '../../../ui/index';
import {
  ActiveFilterBar,
  Button,
  Label,
  PageShell,
  PanelSectionTitle,
  Popover,
  PopoverContent,
  PopoverTrigger,
  ProgressMeter,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SkeletonRows,
  Tabs,
  TabsContent,
} from '@ap/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useContentQuery } from '../../../lib/query/use-read';
import { Activity, AlertTriangle, Filter, RefreshCw, Shield } from 'lucide-react';
import * as React from 'react';
import { AnalyticsAreaReportPanel } from '../components/AnalyticsAreaReportPanel';
import { RecoveryFreshness } from '../recovery/RecoveryFreshness';
import { validateIntegrationCoverageSearch } from './integration-search';

import { fetchDashboardSummary } from '../../../lib/api/dashboard';
import { useMeBridge } from '../../../lib/api/me';
import { COVERAGE_METRIC_LABELS, COVERAGE_NO_DATA_LABEL } from '../../../lib/copy/coverage';
import { GLOSSARY } from '../../../lib/copy/glossary';
import { HOME_QUEUE_COPY } from '../../../lib/copy/home';
import { WORKSPACE_SETTINGS_COVERAGE_COPY } from '../../../lib/copy/workspace-settings';
import { analyticsAreasCatalogQuery } from '../../../lib/cross-system/analyticsAreasCatalog';
import { managedSystemsCatalogQuery } from '../../../lib/cross-system/useManagedSystemNames';
import { usePermissionCheckBridge } from '../../../lib/cross-system/usePermissionCheckBridge';
import { HostLink, useHostSeam } from '../../../lib/host/host-seam';
import { useHostSearchWriter } from '../../../lib/host/useHostSearchWriter';

type ByManagedSystemRow = DashboardSummary['by_managed_system'][number];
type ManagedSystemCoverageArea = NonNullable<ByManagedSystemRow['analytics_areas']>[number];
type PerSystemCoverageCell = NonNullable<ByManagedSystemRow['coverage']>['voc-task'];

type CoverageSearch = ReturnType<typeof validateIntegrationCoverageSearch>;

const SETTINGS_HREF = '/admin/settings#coverage';

// Coverage columns are the five rollup ratios; the queue columns are the five
// per-system queues. permission-requests-pending is workspace review, never a
// system row key (docs/architecture/platform-api/api/dashboard.md), so it has no column.
type SystemCoverageColumn = Exclude<DashboardCoverageId, 'milestone-outcome'>;
const COVERAGE_COLUMNS: SystemCoverageColumn[] = [
  'voc-task',
  'finding-execution',
  'high-followup',
  'released-update',
  'analytics-area',
];
const QUEUE_COLUMNS: DashboardActionQueueId[] = [
  'unassigned-voc',
  'high-severity-unlinked',
  'actionable-finding-no-execution',
  'released-task-unresolved-voc',
  'bad-outcome-no-followup',
];

// /admin/permissions/requests has no managedSystem search key — its hop is
// workspace-level and must not grow the param (routes-and-layout.md).
const HOPS_WITHOUT_MANAGED_SYSTEM: ReadonlySet<string> = new Set(['permission-requests-pending']);

// milestone-outcome is never emitted and has no hop; a future id without a map
// entry renders as a non-link row instead of inventing a route.
function hopRoute(id: DashboardCoverageId | DashboardActionQueueId): string | undefined {
  return (DASHBOARD_HOP_ROUTES as Record<string, string | undefined>)[id];
}

function hopHref(
  route: string | undefined,
  rowId: string,
  managedSystem: string | undefined,
): string | undefined {
  if (route === undefined) return undefined;
  if (managedSystem === undefined || managedSystem === 'all') return route;
  if (HOPS_WITHOUT_MANAGED_SYSTEM.has(rowId)) return route;
  const url = new URL(route, 'http://localhost');
  url.searchParams.set('managedSystem', managedSystem);
  return `${url.pathname}?${url.searchParams.toString()}`;
}

// Absent key = em dash; a permitted empty result is present with zero. A
// total-zero cell is the neutral no-data state (FO ADR-0067 56-1/O2), not a red 0%.
function coverageCellText(cell: PerSystemCoverageCell): string {
  if (cell === undefined) return '—';
  return cell.status === 'no_data'
    ? COVERAGE_NO_DATA_LABEL
    : `${cell.value} / ${cell.total} · ${cell.percent}%`;
}

function queueCellText(count: number | undefined): string {
  return count === undefined ? '—' : String(count);
}

// The server's 75/40 good/warn/bad bands map directly to presentation.
// No client-side thresholds (plan-513: direction C is out). no_data keeps the
// row neutral: an empty denominator is absence of work, not a failure color.
const COVERAGE_STATUS_TONE: Record<
  DashboardSummary['coverage'][number]['status'],
  { text: string; meter: 'success' | 'warning' | 'danger' | null }
> = {
  good: { text: 'text-accent-success', meter: 'success' },
  warn: { text: 'text-accent-warn', meter: 'warning' },
  bad: { text: 'text-accent-danger', meter: 'danger' },
  no_data: { text: 'text-text-muted', meter: null },
};

const SEVERITY_TONE: Record<
  DashboardSummary['action_queues'][number]['severity'],
  { icon: React.ReactNode; text: string; chip: string }
> = {
  urgent: {
    icon: <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />,
    text: 'text-accent-danger',
    chip: 'bg-accent-danger/10 text-accent-danger',
  },
  warn: {
    icon: <Activity className="h-3.5 w-3.5" aria-hidden="true" />,
    text: 'text-accent-warn',
    chip: 'bg-accent-warn/10 text-accent-warn',
  },
  info: {
    icon: <Shield className="h-3.5 w-3.5" aria-hidden="true" />,
    text: 'text-accent-info',
    chip: 'bg-accent-info/10 text-accent-info',
  },
};

const ZERO_QUEUE_TONE = {
  icon: <Shield className="h-3.5 w-3.5" aria-hidden="true" />,
  text: 'text-text-muted',
  chip: 'bg-surface-canvas text-text-muted',
} as const;

/**
 * FE display hint only (FO ADR-0067 56-C): the settings route is server-gated by workspace.admin; the link shows
 * only for an authorized Admin (FO ADR-0056 capability-based Admin discovery) and stays hidden while the check is
 * pending, failed, or denied. Mounted only when the host can link the target, so a host that cannot (the
 * platform bridge, which has no `#coverage` route) never fires the permission request.
 */
function CoverageSettingsLink({ isAdmin }: { isAdmin: boolean }): React.ReactElement | null {
  const workspaceAdminCheck = usePermissionCheckBridge({ capability: 'workspace.admin' });
  const canAccessWorkspaceAdmin = workspaceAdminCheck.data?.state === 'approved';
  if (!(isAdmin && canAccessWorkspaceAdmin)) return null;
  return (
    <Button asChild variant="subtle" size="sm">
      <HostLink to={SETTINGS_HREF} data-testid="coverage-settings-link">
        {WORKSPACE_SETTINGS_COVERAGE_COPY.editBands}
      </HostLink>
    </Button>
  );
}

export function CoverageScreen(): React.ReactElement {
  const { canLink } = useHostSeam();
  const { search, write } = useHostSearchWriter(
    '/integration/coverage',
    validateIntegrationCoverageSearch,
  );
  const isAreas = search.view === 'areas';
  const area = search['filter.analytics_area'];
  const me = useMeBridge();
  const isAdmin = me.data?.actor.role_level === 'admin';
  const queryClient = useQueryClient();
  const managedSystem = search.managedSystem;
  // all-scope convention: 'all' and an absent key both query WITHOUT
  // managed_system_id (apiClient defaults it to 'all').
  const managedSystemId =
    managedSystem !== undefined && managedSystem !== 'all' ? managedSystem : undefined;

  const areaLabel = useAnalyticsAreaFilterLabel(isAreas ? area : undefined, managedSystemId);
  const scopedAreas = useContentQuery({
    ...analyticsAreasCatalogQuery(managedSystemId),
    enabled: isAreas && managedSystemId !== undefined,
    retry: false,
  });

  const summary = useContentQuery({
    queryKey: ['dashboard-summary', managedSystemId] as const,
    enabled: !isAreas,
    queryFn: ({ signal }) =>
      fetchDashboardSummary({
        signal,
        ...(managedSystemId !== undefined ? { managedSystemId } : {}),
      }),
    retry: false,
  });
  const systemsQuery = useContentQuery(managedSystemsCatalogQuery());
  const areasQuery = useContentQuery({ ...analyticsAreasCatalogQuery(), enabled: !isAreas });

  const systemsById = React.useMemo(() => {
    const out: Record<string, string> = {};
    for (const system of systemsQuery.data?.items ?? []) out[system.id] = system.name;
    return out;
  }, [systemsQuery.data]);

  const areasById = React.useMemo(() => {
    const out: Record<string, string> = {};
    for (const area of areasQuery.data?.items ?? []) out[area.id] = area.name;
    return out;
  }, [areasQuery.data]);

  function handleFilterChange(value: string): void {
    write((previous) => {
      const { managedSystem: _dropped, cursor: _cursor, ...remaining } = previous;
      const { 'filter.analytics_area': previousArea, ...withoutArea } = remaining;
      const rest = value !== 'all' && previousArea !== 'unset' ? withoutArea : remaining;
      // Defaults are omitted from the URL (routes-and-layout.md); the schema
      // still accepts an explicit all for deep links.
      return value === 'all'
        ? rest
        : { ...rest, managedSystem: value as NonNullable<CoverageSearch['managedSystem']> };
    });
  }

  function handleAreaChange(value: string): void {
    write((previous) => {
      const { 'filter.analytics_area': _area, cursor: _cursor, ...rest } = previous;
      return value === 'all'
        ? rest
        : {
            ...rest,
            'filter.analytics_area': value as NonNullable<CoverageSearch['filter.analytics_area']>,
          };
    });
  }
  function handlePage(cursor: string | undefined): void {
    write((previous) => {
      const { cursor: _cursor, ...rest } = previous;
      return cursor ? { ...rest, cursor } : rest;
    });
  }
  const handleInvalidCursor = React.useCallback(() => {
    write(
      (previous) => {
        const { cursor: _cursor, ...rest } = previous;
        return rest;
      },
      { replace: true },
    );
  }, [write]);
  function handleTab(view: string): void {
    write((previous) => {
      if (view === 'areas') return { ...previous, view: 'areas' };
      const { view: _view, 'filter.analytics_area': _area, cursor: _cursor, ...rest } = previous;
      return rest;
    });
  }

  const refresh = (): void => {
    void queryClient.invalidateQueries({
      queryKey: ['dashboard-area-report', me.data?.workspace_id, me.data?.actor.id],
    });
    void queryClient.invalidateQueries({ queryKey: ['dashboard-summary', managedSystemId] });
  };

  const systemName = (id: string): string => systemsById[id] ?? id.slice(0, 8);

  // A successful response whose projections are all omitted is an
  // availability state, not an empty result set of zeros
  // (docs/architecture/platform-api/api/dashboard.md: absence is not zero).
  const isEmptySummary =
    summary.data !== undefined &&
    summary.data.coverage.length === 0 &&
    summary.data.action_queues.length === 0 &&
    summary.data.by_managed_system.length === 0;

  return (
    <PageShell contentClassName="max-w-none">
      <section data-testid="integration-coverage">
        <h1 className="sr-only">{GLOSSARY.coverage}</h1>
        <div className="mb-3 flex flex-wrap justify-end gap-2">
          <div className="flex shrink-0 gap-2">
            {canLink(SETTINGS_HREF) && <CoverageSettingsLink isAdmin={isAdmin} />}
            <Popover>
              <PopoverTrigger asChild>
                <Button variant="subtle" size="sm" data-testid="coverage-filter-button">
                  <Filter className="h-3.5 w-3.5" aria-hidden="true" />
                  {GLOSSARY.filter}
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end">
                <div className="space-y-1.5">
                  <Label htmlFor="coverage-filter-managed-system">시스템</Label>
                  <Select value={managedSystem ?? 'all'} onValueChange={handleFilterChange}>
                    <SelectTrigger
                      id="coverage-filter-managed-system"
                      data-testid="coverage-filter-managed-system"
                    >
                      <SelectValue placeholder={SCOPE_SELECTOR_COPY.allLabel} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">{SCOPE_SELECTOR_COPY.allLabel}</SelectItem>
                      {(systemsQuery.data?.items ?? []).map((system) => (
                        <SelectItem key={system.id} value={system.id}>
                          {system.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {isAreas && managedSystemId && (
                  <div className="mt-3 flex flex-col gap-1.5">
                    <Label htmlFor="coverage-filter-area">분석 영역</Label>
                    <Select value={area ?? 'all'} onValueChange={handleAreaChange}>
                      <SelectTrigger id="coverage-filter-area">
                        <SelectValue placeholder={AREA_COPY.allAreas} />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          <SelectItem value="all">{AREA_COPY.allAreas}</SelectItem>
                          <SelectItem value="unset">{AREA_COPY.unset}</SelectItem>
                          {(scopedAreas.data?.items ?? []).map((item) => (
                            <SelectItem key={item.id} value={item.id}>
                              {item.name}
                              {item.archived_at ? ` · ${AREA_COPY.archived}` : ''}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </div>
                )}
              </PopoverContent>
            </Popover>
            <Button variant="subtle" size="sm" onClick={refresh} data-testid="coverage-refresh">
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              {GLOSSARY.refresh}
            </Button>
          </div>
        </div>
        <Tabs value={isAreas ? 'areas' : 'overview'} onValueChange={handleTab}>
          <TabsList>
            <TabsTrigger value="overview">{AREA_COPY.overview}</TabsTrigger>
            <TabsTrigger value="areas">{AREA_COPY.tab}</TabsTrigger>
          </TabsList>
          <TabsContent value="areas">
            {isAreas && (
              <>
                <ActiveFilterBar
                  items={
                    area
                      ? [{ key: 'area', label: areaLabel, onRemove: () => handleAreaChange('all') }]
                      : []
                  }
                  onClearAll={() => handleAreaChange('all')}
                />
                <AnalyticsAreaReportPanel
                  managedSystemId={managedSystemId}
                  area={area}
                  cursor={search.cursor}
                  onPage={handlePage}
                  onInvalidCursor={handleInvalidCursor}
                />
              </>
            )}
          </TabsContent>
          <TabsContent value="overview">
            <RecoveryFreshness
              computedAt={summary.data?.computed_at}
              failed={summary.isError || summary.reread != null}
              updatedAt={summary.dataUpdatedAt}
            />
            {summary.isError && (
              <p className="mb-5 text-sm text-accent-danger">커버리지 요약을 불러올 수 없습니다.</p>
            )}

            {summary.isPending ? (
              <div className="space-y-2 p-4" data-testid="coverage-pending">
                <SkeletonRows count={4} size="compact" />
              </div>
            ) : summary.data === undefined ? null : isEmptySummary ? (
              <div
                className="rounded-md border border-border-subtle bg-surface-card p-8 text-center"
                data-testid="coverage-empty"
              >
                <p className="text-sm font-medium text-text-primary">표시할 커버리지가 없습니다</p>
                <p className="mt-2 text-sm text-text-muted">
                  이 범위에 대한 커버리지 또는 연결 없음 항목이 대시보드에 없습니다. 받을 수 없는
                  항목은 생략됩니다 — 0과 같지 않습니다.
                </p>
              </div>
            ) : (
              <>
                <PanelSectionTitle>커버리지 신호</PanelSectionTitle>
                <div
                  className="mb-8 overflow-hidden rounded-md border border-border-subtle bg-surface-card"
                  data-testid="coverage-signals"
                >
                  {/* #1087 UX: no-data rows need no action, so they sort after rows
              with a denominator; ties keep the server order (stable sort). */}
                  {[...(summary.data?.coverage ?? [])]
                    .sort((a, b) => Number(a.status === 'no_data') - Number(b.status === 'no_data'))
                    .map((item) => {
                      const href = hopHref(hopRoute(item.id), item.id, managedSystem);
                      const tone = COVERAGE_STATUS_TONE[item.status];
                      const linked = href !== undefined && canLink(href);
                      const CoverageRowLink: React.ElementType = linked ? HostLink : 'a';
                      return (
                        <CoverageRowLink
                          key={item.id}
                          {...(linked ? { to: href } : {})}
                          data-testid={`coverage-row-${item.id}`}
                          className={`grid grid-cols-(--coverage-row-columns) items-center gap-4 border-b border-border-subtle px-4 py-3.5 last:border-b-0 hover:bg-surface-row-hover${linked ? '' : ' pointer-events-none'}`}
                          style={
                            {
                              '--coverage-row-columns': 'minmax(0, 1fr) 110px minmax(0, 1fr) 88px',
                            } as React.CSSProperties
                          }
                        >
                          <div className="min-w-0">
                            <div className="truncate text-sm font-medium text-text-primary">
                              {COVERAGE_METRIC_LABELS[item.id]}
                            </div>
                          </div>
                          <div className="text-right text-xs tabular-nums text-text-muted">
                            {item.value} / {item.total}
                          </div>
                          <ProgressMeter
                            data-testid={`coverage-bar-fill-${item.id}`}
                            value={item.percent}
                            {...(tone.meter !== null ? { tone: tone.meter } : {})}
                            className="w-full"
                            trackTone="row-selected"
                          />
                          <div
                            data-testid={`coverage-percent-${item.id}`}
                            className={`whitespace-nowrap text-right text-sm font-semibold tabular-nums ${tone.text}`}
                          >
                            {item.status === 'no_data'
                              ? COVERAGE_NO_DATA_LABEL
                              : `${item.percent}%`}
                          </div>
                        </CoverageRowLink>
                      );
                    })}
                </div>

                <PanelSectionTitle>연결 없음 항목</PanelSectionTitle>
                <div
                  className="mb-8 overflow-hidden rounded-md border border-border-subtle bg-surface-card"
                  data-testid="coverage-queues"
                >
                  {(summary.data?.action_queues ?? []).map((queue) => {
                    const tone =
                      queue.count === 0 ? ZERO_QUEUE_TONE : SEVERITY_TONE[queue.severity];
                    const href = hopHref(hopRoute(queue.id), queue.id, managedSystem);
                    const linked = href !== undefined && canLink(href);
                    const CoverageQueueLink: React.ElementType = linked ? HostLink : 'a';
                    return (
                      <CoverageQueueLink
                        key={queue.id}
                        {...(linked ? { to: href } : {})}
                        data-testid={`coverage-queue-row-${queue.id}`}
                        className="flex items-center gap-3 border-b border-border-subtle px-4 py-3 last:border-b-0 hover:bg-surface-row-hover"
                      >
                        <span
                          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md ${tone.chip}`}
                        >
                          {tone.icon}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-medium text-text-primary">
                            {HOME_QUEUE_COPY[queue.id].title}
                          </div>
                          <div className="truncate text-xs text-text-muted">
                            {HOME_QUEUE_COPY[queue.id].detail}
                          </div>
                        </div>
                        <div className="shrink-0 text-right">
                          <div className={`text-lg font-semibold tabular-nums ${tone.text}`}>
                            {queue.count}
                          </div>
                          <div className="text-xs text-text-muted">건</div>
                        </div>
                      </CoverageQueueLink>
                    );
                  })}
                </div>

                <PanelSectionTitle>시스템별 커버리지</PanelSectionTitle>
                <div
                  className="overflow-x-auto rounded-md border border-border-subtle bg-surface-card"
                  data-testid="coverage-by-system"
                >
                  <table
                    className="w-full border-collapse text-left text-xs"
                    data-testid="coverage-table"
                  >
                    <thead>
                      <tr className="border-b border-border-subtle text-caption tracking-wide text-text-muted">
                        <th scope="col" className="px-4 py-2 font-medium">
                          시스템
                        </th>
                        {COVERAGE_COLUMNS.map((id) => (
                          <th
                            key={id}
                            scope="col"
                            data-testid={`coverage-col-${id}`}
                            className="px-3 py-2 text-right font-medium"
                          >
                            {COVERAGE_METRIC_LABELS[id]}
                          </th>
                        ))}
                        {QUEUE_COLUMNS.map((id) => (
                          <th
                            key={id}
                            scope="col"
                            data-testid={`coverage-queue-col-${id}`}
                            className="px-3 py-2 text-right font-medium"
                          >
                            {HOME_QUEUE_COPY[id].sidebarLabel}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {(summary.data?.by_managed_system ?? []).flatMap((row) => {
                        const systemRow = (
                          <tr
                            key={row.managed_system_id}
                            data-testid={`coverage-system-row-${row.managed_system_id}`}
                            className="border-b border-border-subtle last:border-b-0"
                          >
                            <td className="px-4 py-2.5 text-sm font-medium text-text-primary">
                              {systemName(row.managed_system_id)}
                            </td>
                            {COVERAGE_COLUMNS.map((id) => (
                              <td
                                key={id}
                                data-testid={`coverage-cell-${row.managed_system_id}-${id}`}
                                className="break-keep px-3 py-2.5 text-right tabular-nums text-text-secondary"
                              >
                                {coverageCellText(row.coverage?.[id])}
                              </td>
                            ))}
                            {QUEUE_COLUMNS.map((id) => (
                              <td
                                key={id}
                                data-testid={`coverage-queue-cell-${row.managed_system_id}-${id}`}
                                className="px-3 py-2.5 text-right tabular-nums text-text-secondary"
                              >
                                {queueCellText(row.action_queues?.[id])}
                              </td>
                            ))}
                          </tr>
                        );
                        const areaRows = (row.analytics_areas ?? []).map(
                          (area: ManagedSystemCoverageArea) => (
                            <tr
                              key={area.analytics_area_id}
                              data-testid={`coverage-area-row-${area.analytics_area_id}`}
                              className="border-b border-border-subtle bg-surface-canvas/60 text-text-muted last:border-b-0"
                            >
                              <td
                                data-testid={`coverage-area-name-${area.analytics_area_id}`}
                                className="pl-8 pr-3 py-2 text-sm text-text-secondary"
                              >
                                ↳{' '}
                                {areasById[area.analytics_area_id] ??
                                  area.analytics_area_id.slice(0, 8)}
                              </td>
                              {COVERAGE_COLUMNS.map((id) => (
                                <td
                                  key={id}
                                  data-testid={`coverage-cell-${area.analytics_area_id}-${id}`}
                                  className="break-keep px-3 py-2 text-right tabular-nums"
                                >
                                  {coverageCellText(
                                    area.coverage?.[id as 'voc-task' | 'high-followup'],
                                  )}
                                </td>
                              ))}
                              {QUEUE_COLUMNS.map((id) => (
                                <td
                                  key={id}
                                  data-testid={`coverage-queue-cell-${area.analytics_area_id}-${id}`}
                                  className="px-3 py-2 text-right tabular-nums"
                                >
                                  {queueCellText(
                                    area.action_queues?.[
                                      id as 'unassigned-voc' | 'high-severity-unlinked'
                                    ],
                                  )}
                                </td>
                              ))}
                            </tr>
                          ),
                        );
                        return [systemRow, ...areaRows];
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </TabsContent>
        </Tabs>
      </section>
    </PageShell>
  );
}
