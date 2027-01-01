import {
  DASHBOARD_HOP_ROUTES,
  type DashboardSummary,
  type TaskDto,
  type TaskRequestDto,
} from '@ap/feature-shared';
import { Button, ProgressMeter, SkeletonRows } from '@ap/ui';
import { type QueryClient, useQuery } from '@tanstack/react-query';
import { ArrowRight, ChevronRight } from 'lucide-react';
import * as React from 'react';

import { RecoveryFreshness } from '../integration/recovery/RecoveryFreshness';
import { ScopedListDenialCard } from '../../components/ScopedListDenialCard';
import { fetchDashboardSummary } from '../../lib/api/dashboard';
import { ME_QUERY_KEY, useMeBridge } from '../../lib/api/me';
import {
  type MinePermissionRequestRow,
  fetchPermissionRequestsMine,
  permissionRequestsMineKey,
} from '../../lib/api/permission-requests';
import { fetchTaskRequests } from '../../lib/api/task-requests';
import { listTasks } from '../../lib/api/tasks';
import { isPermissionDenied } from '../../lib/api/types';
import { getCapabilityDisplayLabel } from '../../lib/copy/capabilities';
import { COVERAGE_METRIC_LABELS, COVERAGE_NO_DATA_LABEL } from '../../lib/copy/coverage';
import {
  TASK_REQUEST_STATUS_LABELS,
  TASK_STATUS_LABELS,
  permissionRequestStatusLabel,
} from '../../lib/copy/enum-labels';
import { GLOSSARY } from '../../lib/copy/glossary';
import { HOME_COPY, HOME_KPI_COPY, HOME_QUEUE_COPY, homeSeverityLabel } from '../../lib/copy/home';
import { PERMISSION_BLOCKED_REASONS } from '../../lib/copy/permission-reasons';
import { readErrorMessage } from '../../lib/copy/rate-limit';
import { useListDenial, useScopedEmptyListPermission } from '../../lib/cross-system/useListDenial';
import { FeatureTimestamp } from '../../components/FeatureTimestamp';
import { HostLink, useHostSeam } from '../../lib/host/host-seam';
import { AnswerableSurveysSection } from './AnswerableSurveysSection';
import { OwnerPermissionRequestDialog } from './OwnerPermissionRequestDialog';
import { hrefWithManagedSystem } from './href';

export const HOME_COVERAGE_HREF = '/integration/coverage';

/** Refreshes the dashboard summary (and retries a failed `/me` read); the platform's 새로고침 action and the standalone head button share it. */
export function refreshDashboard(client: QueryClient, managedSystemId?: string): void {
  void client.invalidateQueries({ queryKey: ['dashboard-summary', managedSystemId] });
  if (client.getQueryState(ME_QUERY_KEY)?.status === 'error') {
    void client.invalidateQueries({ queryKey: ME_QUERY_KEY });
  }
}

/**
 * The dashboard body: action queues, assigned work, coverage, open permission requests and answerable surveys,
 * or the reporter layout for an actor that holds no Tasks. No title, tabs or head buttons: the host frames it.
 * Bridge-safe (platform ADR-0071): links go through `HostLink`, toasts through the host seam, calls through
 * `client.ts`. Needs a `HostSeamProvider`.
 */
export function DashboardScreen({
  managedSystemId,
}: { managedSystemId?: string }): React.ReactElement {
  const me = useMeBridge();
  const data = useDashboardData(me, managedSystemId);
  const queues = data.summary.data?.action_queues;
  const coverage = data.summary.data?.coverage;
  // The standalone head carries this sentence as its subtitle; the platform head has no subtitle, so the body says it.
  const personalOnly = queues?.length === 0 && coverage?.length === 0;
  return (
    <>
      {personalOnly && (
        <p className="mb-4 text-sm text-text-muted" data-testid="home-scope-status">
          {HOME_COPY.subtitle(queues, coverage)}
        </p>
      )}
      <DashboardBody data={data} {...(managedSystemId !== undefined ? { managedSystemId } : {})} />
    </>
  );
}

/** The "assigned to you" panel shows this many rows; the lists fetch one page of that size (first page, newest first). */
const MY_WORK_LIMIT = 4;
const TASK_LIST_CAPABILITY = 'finding.manage';

type MyWorkState = 'pending' | 'failed' | 'denied' | 'empty' | 'items';
type MeQueryState = {
  data?: { actor: { id: string } } | undefined;
  isPending: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => Promise<unknown>;
};

function classifyMyWorkState(input: {
  hasItems: boolean;
  mePending: boolean;
  meFailed: boolean;
  readsPending: boolean;
  readsFailed: boolean;
  scopeDenied: boolean;
  scopeChecking: boolean;
  scopeFailed: boolean;
}): MyWorkState {
  if (input.scopeDenied) return 'denied';
  if (input.hasItems) return 'items';
  if (input.meFailed || input.readsFailed || input.scopeFailed) return 'failed';
  if (input.mePending || input.readsPending || input.scopeChecking) return 'pending';
  return 'empty';
}

/**
 * The dashboard's reads and the reporter-layout decision. The standalone `HomeScreen` calls it above its tabs so the
 * observers outlive a tab round trip; `DashboardScreen` calls it itself on the platform.
 */
export function useDashboardData(me: MeQueryState, managedSystemId?: string) {
  const actorId = me.data?.actor.id;
  const summary = useQuery({
    queryKey: ['dashboard-summary', managedSystemId] as const,
    queryFn: ({ signal }) =>
      fetchDashboardSummary({
        signal,
        ...(managedSystemId !== undefined ? { managedSystemId } : {}),
      }),
    retry: false,
  });
  const myTasks = useQuery({
    queryKey: ['home-my-tasks', actorId, managedSystemId] as const,
    enabled: actorId !== undefined,
    queryFn: ({ signal }) =>
      listTasks({
        status_group: 'open',
        ...(actorId !== undefined ? { assignee: actorId } : {}),
        ...(managedSystemId === undefined ? {} : { managed_system_id: managedSystemId }),
        limit: MY_WORK_LIMIT,
        signal,
      }),
    retry: false,
  });
  const pendingRequests = useQuery({
    queryKey: ['home-pending-task-requests', actorId, managedSystemId] as const,
    enabled: actorId !== undefined,
    queryFn: ({ signal }) =>
      fetchTaskRequests({
        status: 'pending_review',
        reviewer: 'me',
        ...(managedSystemId === undefined ? {} : { managed_system_id: managedSystemId }),
        limit: MY_WORK_LIMIT,
        signal,
      }),
    retry: false,
  });
  const openPermissionRequests = useQuery({
    queryKey: permissionRequestsMineKey,
    queryFn: ({ signal }) => fetchPermissionRequestsMine({ signal }),
    retry: false,
  });
  const permissionRequests = openPermissionRequests.data?.requests ?? [];
  const assignedTasks = myTasks.data?.items ?? [];
  const assignedRequests = pendingRequests.data?.items ?? [];
  const hasPersonalAssignments = assignedTasks.length > 0 || assignedRequests.length > 0;
  // A User actor gets 403 from both personal-work queries: that actor holds no Tasks, so Home leads
  // with Survey and 내 VOC. Loading and other errors keep the operator layout.
  const personalWorkDenied =
    actorId !== undefined &&
    [myTasks, pendingRequests].every((query) => isPermissionDenied(query.error));
  const emptyForScopeCheck =
    !personalWorkDenied &&
    actorId !== undefined &&
    myTasks.isSuccess &&
    pendingRequests.isSuccess &&
    !hasPersonalAssignments;
  const scopedPermission = useScopedEmptyListPermission({
    capability: TASK_LIST_CAPABILITY,
    managedSystemId,
    empty: emptyForScopeCheck,
  });
  const myWorkError = me.isError
    ? me.error
    : myTasks.isError
      ? myTasks.error
      : pendingRequests.isError
        ? pendingRequests.error
        : null;
  const myWorkDenial = useListDenial({
    error: !personalWorkDenied ? myWorkError : null,
    forbidden: 'permission',
    scopedPermission,
    managedSystemId,
    identity: JSON.stringify(['home-my-work', actorId, managedSystemId]),
  });
  const readsPending = actorId !== undefined && (myTasks.isPending || pendingRequests.isPending);
  const readsFailed = actorId !== undefined && (myTasks.isError || pendingRequests.isError);
  const myWorkState = classifyMyWorkState({
    hasItems: hasPersonalAssignments,
    mePending: me.isPending,
    meFailed: me.isError,
    readsPending,
    readsFailed,
    scopeDenied: myWorkDenial.denied,
    scopeChecking: scopedPermission.state === 'checking',
    scopeFailed: scopedPermission.state === 'error',
  });
  const retryMyWork = () => {
    if (me.isError) void me.refetch();
    if (myTasks.isError) void myTasks.refetch();
    if (pendingRequests.isError) void pendingRequests.refetch();
    if (scopedPermission.state === 'error') scopedPermission.retry();
  };
  // Once a Permission Request has shown, its panel stays mounted so the withdraw focus fallback survives.
  const [sawPermissionRequests, setSawPermissionRequests] = React.useState(false);
  if (permissionRequests.length > 0 && !sawPermissionRequests) setSawPermissionRequests(true);
  return {
    summary,
    myTasks,
    pendingRequests,
    openPermissionRequests,
    assignedTasks,
    assignedRequests,
    myWorkState,
    myWorkPending: me.isPending || readsPending || scopedPermission.state === 'checking',
    myWorkError,
    myWorkDenialCardProps: myWorkDenial.cardProps,
    retryMyWork,
    permissionRequests,
    personalWorkDenied,
    sawPermissionRequests,
  };
}

export type DashboardData = ReturnType<typeof useDashboardData>;

/**
 * `DashboardScreen` without its own reads, plus the one thing only the standalone `HomeScreen` supplies: the
 * Integration recovery queue, which sits inside the layout (deferred on the platform, #763). Not exported through the entry.
 */
export function DashboardBody({
  data,
  managedSystemId,
  recoveryQueue,
}: {
  data: DashboardData;
  managedSystemId?: string;
  recoveryQueue?: React.ReactNode;
}): React.ReactElement {
  const {
    summary,
    openPermissionRequests,
    assignedTasks,
    assignedRequests,
    myWorkState,
    myWorkPending,
    myWorkError,
    myWorkDenialCardProps,
    retryMyWork,
    permissionRequests,
    personalWorkDenied,
    sawPermissionRequests,
  } = data;
  const openRequestsError = openPermissionRequests.isError ? openPermissionRequests.error : null;
  const retryOpenRequests = () => {
    void openPermissionRequests.refetch();
  };
  const hasPersonalAssignments = assignedTasks.length > 0 || assignedRequests.length > 0;
  const hasSummaryActivity =
    summary.data !== undefined &&
    (summary.data.action_queues.some((queue) => queue.count > 0) ||
      summary.data.coverage.length > 0 ||
      Object.values(summary.data.kpis ?? {}).some((count) => count !== undefined && count > 0));

  return (
    <>
      <RecoveryFreshness
        computedAt={summary.data?.computed_at}
        failed={summary.isError}
        updatedAt={summary.dataUpdatedAt}
      />
      {personalWorkDenied ? (
        <div className="space-y-7" data-testid="home-reporter-layout">
          <AnswerableSurveysSection />
          <MyVocsHostLink />
          {(permissionRequests.length > 0 || sawPermissionRequests || openPermissionRequests.isError) && (
            <OpenRequestsPanel
              requests={permissionRequests}
              pending={openPermissionRequests.isPending}
              error={openRequestsError}
              onRetry={retryOpenRequests}
            />
          )}
          {summary.isError && (
            <div role="alert" className="flex items-center gap-2">
              <p className="text-sm text-accent-danger">{HOME_COPY.summaryError}</p>
              <Button type="button" size="sm" variant="secondary" onClick={() => void summary.refetch()}>다시 시도</Button>
            </div>
          )}
          {hasSummaryActivity && (
            <HomeSummary
              summary={summary.data}
              {...(managedSystemId !== undefined ? { managedSystemId } : {})}
            />
          )}
          {summary.data !== undefined && summary.data.coverage.length > 0 && (
            <CoveragePanel
              coverage={summary.data.coverage}
              {...(managedSystemId !== undefined ? { managedSystemId } : {})}
            />
          )}
          {recoveryQueue}
        </div>
      ) : (
        <>
          {hasPersonalAssignments && (
            <div className="mb-9">
              <MyWorkPanel
                tasks={assignedTasks}
                requests={assignedRequests}
                state={myWorkState}
                pending={myWorkPending}
                error={myWorkError}
                denialCardProps={myWorkDenialCardProps}
                onRetry={retryMyWork}
              />
            </div>
          )}
          {summary.isError && (
            <div role="alert" className="mb-5 flex items-center gap-2">
              <p className="text-sm text-accent-danger">{HOME_COPY.summaryError}</p>
              <Button type="button" size="sm" variant="secondary" onClick={() => void summary.refetch()}>다시 시도</Button>
            </div>
          )}
          {summary.data !== undefined && (
            <HomeSummary
              summary={summary.data}
              {...(managedSystemId !== undefined ? { managedSystemId } : {})}
            />
          )}
          {(!hasPersonalAssignments || (summary.data?.coverage.length ?? 0) > 0) && (
            <div
              className={`mt-9 grid gap-7 ${
                !hasPersonalAssignments && (summary.data?.coverage.length ?? 0) > 0
                  ? 'grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]'
                  : 'grid-cols-1'
              }`}
            >
              {!hasPersonalAssignments && (
                <MyWorkPanel
                  tasks={assignedTasks}
                  requests={assignedRequests}
                  state={myWorkState}
                  pending={myWorkPending}
                  error={myWorkError}
                  denialCardProps={myWorkDenialCardProps}
                  onRetry={retryMyWork}
                />
              )}
              {summary.data !== undefined && summary.data.coverage.length > 0 && (
                <CoveragePanel
                  coverage={summary.data.coverage}
                  {...(managedSystemId !== undefined ? { managedSystemId } : {})}
                />
              )}
            </div>
          )}
          <div className="mt-9">
            <OpenRequestsPanel
              requests={permissionRequests}
              pending={openPermissionRequests.isPending}
              error={openRequestsError}
              onRetry={retryOpenRequests}
            />
          </div>
          {recoveryQueue}
          <div className="mt-9">
            <AnswerableSurveysSection />
          </div>
        </>
      )}
    </>
  );
}

/** The blocked-state detour to 내 VOC (#1264), through the host seam instead of the router. */
function MyVocsHostLink(): React.ReactElement | null {
  const { canLink } = useHostSeam();
  if (!canLink('/vocs?view=my')) return null;
  return (
    <Button asChild variant="secondary" size="sm" spacing="compact">
      <HostLink to="/vocs?view=my">
        {GLOSSARY.myVocs}
        <ArrowRight className="h-4 w-4" aria-hidden="true" />
      </HostLink>
    </Button>
  );
}

function OpenRequestsPanel({
  requests,
  pending,
  error,
  onRetry,
}: {
  requests: MinePermissionRequestRow[];
  pending: boolean;
  error: unknown;
  onRetry: () => void;
}): React.ReactElement {
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const rowRefs = React.useRef(new Map<string, HTMLButtonElement>());
  const headingRef = React.useRef<HTMLHeadingElement>(null);
  const openedIndex = React.useRef(0);
  const [returnFocus, setReturnFocus] = React.useState<{
    id: string;
    removed: boolean;
  } | null>(null);

  function openRequest(id: string): void {
    openedIndex.current = requests.findIndex((request) => request.id === id);
    setReturnFocus(null);
    setSelectedId(id);
  }

  // Every close path returns focus to the row that opened the dialog. A
  // withdrawn row is gone by close time, so the row at its former index (or
  // the heading when the list emptied) takes focus instead.
  function closeDialog(closedId: string | null, removed = false): void {
    if (closedId === null) {
      setSelectedId(null);
      return;
    }
    setReturnFocus({ id: closedId, removed });
    setSelectedId(null);
  }

  React.useEffect(() => {
    if (selectedId !== null || returnFocus === null) return;
    setReturnFocus(null);
    const row = returnFocus.removed ? undefined : rowRefs.current.get(returnFocus.id);
    if (row) {
      row.focus();
      return;
    }
    // The removed row can still sit in a stale requests render; skip it before
    // applying the captured open index.
    const remaining = requests.filter((request) => request.id !== returnFocus.id);
    const next = remaining[Math.min(openedIndex.current, remaining.length - 1)];
    if (next) rowRefs.current.get(next.id)?.focus();
    else headingRef.current?.focus();
  }, [selectedId, returnFocus, requests]);

  return (
    <section>
      {selectedId ? (
        <OwnerPermissionRequestDialog
          key={selectedId}
          id={selectedId}
          onClose={(options) => closeDialog(selectedId, options?.removed === true)}
        />
      ) : null}
      <div className="mb-3 flex items-center justify-between">
        <h2
          ref={headingRef}
          tabIndex={-1}
          className="text-xs font-semibold uppercase tracking-wide text-text-muted outline-hidden"
        >
          {HOME_COPY.openRequests}
        </h2>
      </div>
      {requests.length > 0 && (
        <ul
          className="overflow-hidden rounded-md border border-border-subtle bg-surface-card"
          data-testid="home-open-requests-list"
        >
          {requests.map((request) => (
            <li key={request.id} className="border-b border-border-subtle last:border-b-0">
              <button
                type="button"
                data-testid={`home-open-request-${request.id}`}
                ref={(node) => {
                  if (node) rowRefs.current.set(request.id, node);
                  else rowRefs.current.delete(request.id);
                }}
                onClick={() => openRequest(request.id)}
                className="flex min-h-row-default w-full items-center gap-3 px-4 text-left hover:bg-surface-row-hover"
              >
                <span
                  className={`h-4 w-row-accent shrink-0 rounded-pill ${
                    request.status === 'needs_more_info' ? 'bg-accent-warn' : 'bg-accent-info'
                  }`}
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-text-primary">
                    {getCapabilityDisplayLabel(request.requested_capability)}
                  </span>
                  <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-text-muted">
                    {request.status === 'needs_more_info' ? (
                      <span className="shrink-0 rounded bg-accent-warn/10 px-1.5 py-0.5 text-caption font-medium text-text-warning-label">
                        {permissionRequestStatusLabel[request.status]}
                      </span>
                    ) : (
                      <span>{permissionRequestStatusLabel[request.status]}</span>
                    )}
                    <span>·</span>
                    <span className="truncate"><FeatureTimestamp at={request.created_at} notation="list" /></span>
                  </span>
                </span>
                <ChevronRight className="h-4 w-4 shrink-0 text-text-muted" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {error !== null ? (
        <div
          role="alert"
          className={`${requests.length > 0 ? 'mt-2 ' : ''}flex items-center justify-between gap-2 rounded-md border border-border-subtle bg-surface-card px-4 py-3`}
        >
          <p className="text-sm text-text-muted">
            {readErrorMessage(error, HOME_COPY.openRequestsLoadError)}
          </p>
          <Button type="button" size="sm" variant="secondary" onClick={onRetry}>
            다시 시도
          </Button>
        </div>
      ) : requests.length === 0 && pending ? (
        <div
          aria-busy="true"
          className="space-y-2 rounded-md border border-border-subtle bg-surface-card p-4"
        >
          <SkeletonRows count={2} size="compact" />
        </div>
      ) : requests.length === 0 ? (
        <div className="rounded-md border border-border-subtle bg-surface-card">
          <p className="px-4 py-5 text-sm text-text-muted">{HOME_COPY.noOpenRequests}</p>
        </div>
      ) : null}
    </section>
  );
}

function HomeSummary({
  summary,
  managedSystemId,
}: {
  summary: DashboardSummary | undefined;
  managedSystemId?: string;
}): React.ReactElement {
  const kpis = summary?.kpis;
  const queues = summary?.action_queues ?? [];
  const activeQueues = queues.filter((queue) => queue.count > 0);
  const zeroQueues = queues.filter((queue) => queue.count === 0);
  const { canLink } = useHostSeam();
  const kpiKeys = Object.keys(HOME_KPI_COPY) as Array<keyof typeof HOME_KPI_COPY>;
  const visibleKpiKeys = kpiKeys.filter((key) => kpis?.[key] !== undefined);
  return (
    <>
      {visibleKpiKeys.length > 0 && (
        <div className="mb-8 flex flex-wrap gap-2" data-testid="home-kpis">
          {visibleKpiKeys.map((key) => {
            const value = kpis?.[key];
            return (
              <div
                key={key}
                className="rounded-full border border-border-subtle bg-surface-card px-2.5 py-1 text-xs text-text-secondary"
                data-testid={`home-kpi-${key}`}
              >
                <span>{HOME_KPI_COPY[key]}</span>
                <span
                  className={
                    key === 'pending_request'
                      ? 'ml-1.5 font-semibold tabular-nums text-accent-warn'
                      : 'ml-1.5 font-semibold tabular-nums text-text-primary'
                  }
                >
                  {value}
                </span>
              </div>
            );
          })}
        </div>
      )}
      {/* #521 follows empty-state AC over the populated docs/design/history/feedbackops-prototype/screen-home.jsx example. */}
      {summary !== undefined && activeQueues.length > 0 && (
        <>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-text-muted">
              {HOME_COPY.queueHeading}
            </h2>
          </div>
          <div className="flex flex-col gap-2" data-testid="home-action-queues">
            {activeQueues.map((queue) => (
              <ActionQueueRow
                key={queue.id}
                queue={queue}
                {...(managedSystemId !== undefined ? { managedSystemId } : {})}
              />
            ))}
          </div>
        </>
      )}
      {zeroQueues.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2" data-testid="home-zero-queues">
          <span className="text-xs text-text-muted">{HOME_COPY.noZeroQueueItems}</span>
          {zeroQueues.map((queue) => (
            <HostLink
              className={`inline-flex items-center rounded-full border border-border-subtle bg-surface-card px-2 py-1 text-xs text-text-secondary ${
                canLink(hrefWithManagedSystem(queue.next_action.route, managedSystemId))
                  ? 'hover:text-text-primary'
                  : ''
              }`}
              data-testid={`home-zero-queue-${queue.id}`}
              to={hrefWithManagedSystem(queue.next_action.route, managedSystemId)}
              key={queue.id}
            >
              {HOME_QUEUE_COPY[queue.id].title} 0
            </HostLink>
          ))}
        </div>
      )}
    </>
  );
}

function ActionQueueRow({
  queue,
  managedSystemId,
}: {
  queue: DashboardSummary['action_queues'][number];
  managedSystemId?: string;
}): React.ReactElement {
  const copy = HOME_QUEUE_COPY[queue.id];
  const { canLink } = useHostSeam();
  const primaryHref = hrefWithManagedSystem(queue.next_action.route, managedSystemId);
  const secondaryHref =
    queue.secondary_action && hrefWithManagedSystem(queue.secondary_action.route, managedSystemId);
  const countClass =
    queue.severity === 'urgent'
      ? 'text-accent-danger'
      : queue.severity === 'warn'
        ? 'text-accent-warn'
        : 'text-accent-info';
  const chipClass =
    queue.severity === 'urgent'
      ? 'bg-accent-danger/10 text-text-danger-label'
      : queue.severity === 'warn'
        ? 'bg-accent-warn/10 text-text-warning-label'
        : 'bg-accent-info/10 text-text-info-label';
  return (
    <article
      className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 rounded-md border border-border-subtle bg-surface-card px-3 py-2"
      data-testid={`home-queue-${queue.id}`}
    >
      <div className="flex min-w-0 items-center gap-3">
        <span
          className={`shrink-0 text-2xl font-semibold tabular-nums ${countClass}`}
          data-testid={`home-queue-count-${queue.id}`}
        >
          {queue.count}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <h3 className="truncate text-sm font-semibold text-text-primary">{copy.title}</h3>
            <span
              className={`shrink-0 rounded px-1.5 py-0.5 text-caption font-medium uppercase tracking-wide ${chipClass}`}
            >
              {homeSeverityLabel(queue.severity)}
            </span>
          </div>
          <p className="truncate text-xs leading-5 text-text-muted">{copy.detail}</p>
        </div>
      </div>
      <footer
        className={[
          'flex flex-wrap items-center justify-end gap-3',
          'max-sm:col-span-2 max-sm:justify-between',
        ].join(' ')}
      >
        {queue.secondary_action && copy.secondaryAction ? (
          <HostLink
            className={`text-xs text-text-secondary ${
              secondaryHref && canLink(secondaryHref) ? 'hover:text-text-primary' : ''
            }`}
            to={secondaryHref ?? ''}
          >
            {copy.secondaryAction}
          </HostLink>
        ) : (
          <span />
        )}
        {canLink(primaryHref) ? (
          <Button asChild variant="primary" size="sm" wrapText className="max-w-full">
            <HostLink to={primaryHref}>
              <span className="min-w-0 wrap-break-word">{copy.primaryAction}</span>
              <ArrowRight className="h-3.5 w-3.5 shrink-0" />
            </HostLink>
          </Button>
        ) : (
          <span className="max-w-full text-xs text-text-muted">{copy.primaryAction}</span>
        )}
      </footer>
    </article>
  );
}

function MyWorkPanel({
  tasks,
  requests,
  state,
  pending,
  error,
  denialCardProps,
  onRetry,
}: {
  tasks: TaskDto[];
  requests: TaskRequestDto[];
  state: MyWorkState;
  pending: boolean;
  error: unknown;
  denialCardProps: DashboardData['myWorkDenialCardProps'];
  onRetry: () => void;
}): React.ReactElement {
  // Pending reviews lead this bounded preview so assigned Tasks cannot hide them.
  const rows = [
    ...requests.map((request) => ({
      id: request.id,
      label: `${request.display_id} — ${request.requested_outcome}`,
      meta: TASK_REQUEST_STATUS_LABELS[request.status],
      href: `/tasks?view=requests&param=${request.id}`,
    })),
    ...tasks.map((task) => ({
      id: task.id,
      label: `${task.display_id} — ${task.title}`,
      meta: TASK_STATUS_LABELS[task.status],
      href: `/tasks?view=board&param=${task.id}`,
    })),
  ].slice(0, MY_WORK_LIMIT);
  const { canLink } = useHostSeam();
  return (
    <section>
      <PanelHeading title={HOME_COPY.assignedToYou} />
      <div
        aria-busy={state === 'pending' || (state === 'items' && pending) ? true : undefined}
        className="overflow-hidden rounded-md border border-border-subtle bg-surface-card"
        data-testid="home-my-work"
      >
        {state === 'denied' ? (
          <div className="p-4">
            <ScopedListDenialCard
              {...denialCardProps}
              category="Task 목록"
              reason={PERMISSION_BLOCKED_REASONS.taskList}
              returnRouteIntent="/tasks?view=my"
              capability={TASK_LIST_CAPABILITY}
              recoverToMyVocs
            />
          </div>
        ) : (
          <>
            {rows.map((row) => (
              <HostLink
                key={row.id}
                to={row.href}
                className={`flex min-h-row-default items-center gap-3 border-b border-border-subtle px-4 last:border-b-0 ${
                  canLink(row.href) ? 'hover:bg-surface-row-hover' : ''
                }`}
              >
                <span className="h-4 w-row-accent rounded-pill bg-accent-warn" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-text-primary">
                    {row.label}
                  </span>
                  <span className="block truncate text-xs text-text-muted">{row.meta}</span>
                </span>
                {canLink(row.href) && <ChevronRight className="h-4 w-4 text-text-muted" />}
              </HostLink>
            ))}
            {state === 'failed' || error !== null ? (
              <div
                role="alert"
                className={`${rows.length > 0 ? 'border-t border-border-subtle ' : ''}flex items-center justify-between gap-2 px-4 py-3`}
              >
                <p className="text-sm text-text-muted">
                  {readErrorMessage(error, HOME_COPY.assignedWorkLoadError)}
                </p>
                <Button type="button" size="sm" variant="secondary" onClick={onRetry}>
                  다시 시도
                </Button>
              </div>
            ) : state === 'pending' ? (
              <div className="space-y-2 p-4">
                <SkeletonRows count={2} size="compact" />
              </div>
            ) : state === 'empty' ? (
              <p className="px-4 py-5 text-sm text-text-muted">현재 내게 배정된 작업이 없습니다.</p>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}

function coverageHopHref(
  id: DashboardSummary['coverage'][number]['id'],
  managedSystemId: string | undefined,
): string | undefined {
  if (id === 'milestone-outcome') return undefined;
  return hrefWithManagedSystem(DASHBOARD_HOP_ROUTES[id], managedSystemId);
}

// #1087 UX: value text follows the band colour like Coverage does, so a real
// red 0% never reads like the neutral no-data row.
const HOME_COVERAGE_VALUE_TONE: Record<DashboardSummary['coverage'][number]['status'], string> = {
  good: 'text-accent-success',
  warn: 'text-accent-warn',
  bad: 'text-accent-danger',
  no_data: 'text-text-muted',
};

function CoverageMetricRow({
  item,
  href,
}: { item: DashboardSummary['coverage'][number]; href: string | undefined }): React.ReactElement {
  // FO ADR-0067 56-1/O2: total zero is neutral 집계 대상 없음, not a green 0/0 · 0%.
  const noData = item.status === 'no_data';
  const body = (
    <>
      <div className="flex justify-between gap-2 text-xs">
        <span className="text-text-primary">{COVERAGE_METRIC_LABELS[item.id]}</span>
        {noData ? (
          <span className="shrink-0 text-text-muted">{COVERAGE_NO_DATA_LABEL}</span>
        ) : (
          <span className={`shrink-0 tabular-nums ${HOME_COVERAGE_VALUE_TONE[item.status]}`}>
            {item.value} / {item.total} · {item.percent}%
          </span>
        )}
      </div>
      {!noData && (
        <ProgressMeter
          value={item.percent}
          size="thin"
          tone={item.status === 'bad' ? 'danger' : item.status === 'warn' ? 'warning' : 'success'}
          className="mt-2 w-full"
          trackTone="row-selected"
        />
      )}
    </>
  );
  return href === undefined ? (
    <div data-testid={`home-coverage-row-${item.id}`}>{body}</div>
  ) : (
    <HostLink to={href} className="block" data-testid={`home-coverage-row-${item.id}`}>
      {body}
    </HostLink>
  );
}

function CoveragePanel({
  coverage,
  managedSystemId,
}: { coverage: DashboardSummary['coverage']; managedSystemId?: string }): React.ReactElement {
  return (
    <section>
      <PanelHeading
        title={HOME_COPY.coverage}
        action={HOME_COPY.viewCoverage}
        href={HOME_COVERAGE_HREF}
      />
      <div
        className="space-y-4 rounded-md border border-border-subtle bg-surface-card p-4"
        data-testid="home-coverage"
      >
        {coverage.map((item) => (
          <CoverageMetricRow
            key={item.id}
            item={item}
            href={coverageHopHref(item.id, managedSystemId)}
          />
        ))}
      </div>
    </section>
  );
}

function PanelHeading({
  title,
  action,
  href,
  disabled = false,
}:
  | { title: string; action?: undefined; href?: string; disabled?: boolean }
  | { title: string; action: string; href: string; disabled?: boolean }): React.ReactElement {
  const { canLink } = useHostSeam();
  return (
    <div className="mb-3 flex items-center justify-between">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-text-muted">{title}</h2>
      {action !== undefined &&
        (disabled || !canLink(href) ? (
          <span className="text-xs text-text-secondary">{action}</span>
        ) : (
          <HostLink to={href} className="text-xs text-text-secondary hover:text-text-primary">
            {action} <ArrowRight className="inline h-3 w-3" />
          </HostLink>
        ))}
    </div>
  );
}
