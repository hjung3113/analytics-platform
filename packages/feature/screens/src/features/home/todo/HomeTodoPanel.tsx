// HomeTodoPanel — the platform home's `내 할 일` section (platform ADR-0070 decision 8, #657): one count line for
// accessible permission-review and VOC-triage queues, plus surveys to answer, my VOC updates, and my permission
// requests. It owns its reads, failures, retries and focus, and reports one word to Home when composed.
//
// Bridge-safe: no router, no `../../../lib/api` barrel, no `lib/auth`, no `sonner`; links go through the host seam.

import { notificationTarget } from '../InboxPanel';
import { useAnswerableSurveysFirstPage } from '../../surveys/hooks/useSurveys';
import { fetchNotifications, notificationsQueryKey } from '../../../lib/api/notifications';
import { fetchNavCounts } from '../../../lib/api/nav';
import { ApiError, isPermissionDenied, isRateLimited } from '../../../lib/api/types';
import { fetchPermissionRequestsMine, permissionRequestsMineAllKey } from '../../../lib/api/permission-requests';
import { fetchPermissionRequestsAllViaClient, type PermissionCheckResponse } from '../../../lib/api/permission-reads';
import { permissionRequestsReviewKey } from '../../admin/permissions/useDecidePermissionRequest';
import { getCapabilityDisplayLabel } from '../../../lib/copy/capabilities';
import { permissionRequestStatusText } from '../../../lib/copy/enum-labels';
import { useHomeTodoCopy } from '../../../lib/copy/home-todo';
import { readErrorMessage } from '../../../lib/copy/rate-limit';
import { FeatureTimestamp } from '../../../components/FeatureTimestamp';
import { HostLink, useHostLang, useHostSeam } from '../../../lib/host/host-seam';
import { adminSessionQuery, readAdminList, useWorkspaceAdmin, workspaceAdminApproved } from '../../../lib/api/admin-read-denial';
import { NAV_COUNTS_QUERY_KEY } from '../../../lib/query/navCounts';
import {
  type MinePermissionRequestRow,
  type NotificationDto,
  OPEN_PERMISSION_REQUEST_STATUSES,
  type PermissionRequestStatus,
} from '@ap/feature-shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, SkeletonRows, useRowRemoval } from '@ap/ui';
import { ChevronRight } from 'lucide-react';
import * as React from 'react';
import { HomeTodoLoadingCard } from './HomeTodoLoadingCard';
import {
  describeWorkSource,
  joinWorkSources,
  type WorkPrerequisiteInput,
  type WorkSource,
} from '../workSources';

const MAX_ROWS = 5;
const DECIDED_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const DECIDED_STATUSES: ReadonlySet<PermissionRequestStatus> = new Set([
  'approved',
  'rejected',
  'expired',
  'revoked',
]);
const PUBLIC_UPDATE_EVENT = 'voc.public_update_posted';
const SURVEYS_ALL = '/surveys/participate';
const NOTIFICATIONS_ALL = '/notifications';
const PERMISSION_REQUESTS_ALL = '/permission-requests';
// These destinations match their exact list tabs: VOC unassigned and permission review's default pending tab.
const TRIAGE_QUEUE_TO = '/vocs?view=triage&tab=unassigned';
const PERMISSION_REVIEW_QUEUE_TO = '/admin/permissions/requests';

export type HomeTodoState = 'reading' | 'none' | 'empty' | 'shown';

type Row = { key: string; to: string; title: string; meta: React.ReactNode };
type Group = { id: string; title: string; source: WorkSource<Row>; moreTo: string | null; hasOverflow?: boolean; retrying: boolean };

const isTerminalReadError = (error: unknown): boolean =>
  error instanceof ApiError && (error.status === 413 || error.detail?.retryable === false);

const retryIfRecoverable = (failed: boolean, error: unknown, refetch: (opts: { cancelRefetch: false }) => unknown) =>
  failed && !isTerminalReadError(error) ? () => { void refetch({ cancelRefetch: false }); } : undefined;

function useSurveyGroup(): Group {
  const COPY = useHomeTodoCopy();
  const lang = useHostLang();
  const query = useAnswerableSurveysFirstPage();
  const page = query.data;
  const items = page?.items ?? [];
  const rows = items.slice(0, MAX_ROWS).map((survey) => ({
    key: survey.survey_id,
    to: `/surveys/${encodeURIComponent(survey.survey_id)}/respond`,
    title: survey.title,
    meta: `${COPY.surveys} · ${survey.display_id}`,
  }));
  const refused = isPermissionDenied(query.error);
  const failed = query.isError && !refused;
  const retry = retryIfRecoverable(failed, query.error, query.refetch);
  const fetching = query.fetchStatus !== 'idle';
  const source = describeWorkSource<Row>({
    id: 'surveys',
    rows,
    pending: query.isPending,
    fetching,
    failed,
    refused,
    errorMessage: readErrorMessage(query.error, COPY.loadError, lang),
    retry,
  });
  return {
    id: 'surveys',
    title: COPY.surveys,
    source,
    retrying: retry !== undefined && fetching,
    moreTo: source.outcome === 'failed' || items.length > MAX_ROWS || page?.page.has_more === true ? SURVEYS_ALL : null,
  };
}

function vocRows(items: readonly NotificationDto[]): Row[] {
  const seen = new Set<string>();
  const rows: Row[] = [];
  const newestFirst = items
    .filter((item) => item.event_type === PUBLIC_UPDATE_EVENT)
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  for (const item of newestFirst) {
    const { voc_id: vocId } = item.detail;
    const to = notificationTarget(item);
    if (typeof vocId !== 'string' || to === null || seen.has(vocId)) continue;
    seen.add(vocId);
    const title =
      item.subject_ref?.visibility_state === 'allowed' ? item.subject_ref.title : item.summary;
    const meta = <>
      {item.subject_ref?.visibility_state === 'allowed' && `${item.subject_ref.display_id} · `}
      <FeatureTimestamp at={item.created_at} notation="feed" />
    </>;
    rows.push({ key: vocId, to, title, meta });
    if (rows.length === MAX_ROWS) break;
  }
  return rows;
}

function useVocGroup(): Group {
  const COPY = useHomeTodoCopy();
  const lang = useHostLang();
  const query = useQuery({
    queryKey: [...notificationsQueryKey, 'home-todo'] as const,
    queryFn: ({ signal, meta }) => fetchNotifications({ unread: true, limit: 100, signal, meta }),
    retry: false,
  });
  const rows = query.data ? vocRows(query.data.items) : [];
  const refused = isPermissionDenied(query.error);
  const failed = query.isError && !refused;
  const retry = retryIfRecoverable(failed, query.error, query.refetch);
  const fetching = query.fetchStatus !== 'idle';
  const moreTo = !refused && query.data?.page.has_more === true ? NOTIFICATIONS_ALL : null;
  const source = describeWorkSource<Row>({
    id: 'vocs',
    rows,
    pending: query.isPending,
    fetching,
    failed,
    refused,
    errorMessage: readErrorMessage(query.error, COPY.loadError, lang),
    retry,
  });
  return { id: 'vocs', title: COPY.vocs, source, moreTo, hasOverflow: moreTo === NOTIFICATIONS_ALL, retrying: retry !== undefined && fetching };
}

function permissionRows(requests: readonly MinePermissionRequestRow[], now: number, lang: 'ko' | 'en'): Row[] {
  const visible = requests.filter(
    (row) =>
      OPEN_PERMISSION_REQUEST_STATUSES.has(row.status) ||
      (DECIDED_STATUSES.has(row.status) && Date.parse(row.updated_at) >= now - DECIDED_WINDOW_MS),
  );
  const rank = (row: MinePermissionRequestRow): number =>
    OPEN_PERMISSION_REQUEST_STATUSES.has(row.status) ? 0 : 1;
  return visible
    .sort((a, b) => rank(a) - rank(b) || Date.parse(b.updated_at) - Date.parse(a.updated_at))
    .slice(0, MAX_ROWS)
    .map((row) => ({
      key: row.id,
      to: PERMISSION_REQUESTS_ALL,
      title: getCapabilityDisplayLabel(row.requested_capability, [], lang),
      meta: permissionRequestStatusText[row.status][lang],
    }));
}

function isVisibleCount(count: number | undefined): count is number {
  return typeof count === 'number' && Number.isSafeInteger(count) && count >= 0;
}

function usePermissionGroup(): Group {
  const COPY = useHomeTodoCopy();
  const lang = useHostLang();
  const query = useQuery({
    queryKey: permissionRequestsMineAllKey,
    queryFn: ({ signal }) => fetchPermissionRequestsMine({ status: 'all', signal }),
    retry: false,
  });
  const rows = query.data ? permissionRows(query.data.requests, Date.now(), lang) : [];
  const refused = isPermissionDenied(query.error);
  const failed = query.isError && !refused;
  const retry = retryIfRecoverable(failed, query.error, query.refetch);
  const fetching = query.fetchStatus !== 'idle';
  const source = describeWorkSource<Row>({
    id: 'permission-requests',
    rows,
    pending: query.isPending,
    fetching,
    failed,
    refused,
    errorMessage: readErrorMessage(query.error, COPY.loadError, lang),
    retry,
  });
  return { id: 'permission-requests', title: COPY.permissionRequests, source, moreTo: PERMISSION_REQUESTS_ALL, retrying: retry !== undefined && fetching };
}

function TodoRow({
  row,
  controlRef,
}: {
  row: Row;
  controlRef?: React.RefCallback<HTMLElement>;
}) {
  return <li data-list-row>
    <HostLink
      ref={controlRef}
      to={row.to}
      className="flex min-h-11 w-full items-center gap-3 px-4 py-2 text-sm hover:bg-surface-row-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring"
    >
      <span className="min-w-0 flex-1 break-keep wrap-anywhere font-medium text-text-primary">{row.title}</span>
      <span className="min-w-0 break-keep wrap-anywhere text-right text-xs tabular-nums row-meta">{row.meta}</span>
      <ChevronRight className="size-4 shrink-0 text-text-muted" aria-hidden />
    </HostLink>
  </li>;
}

export function HomeTodoPanel({
  canAccessFeatures = false,
  canReviewPermissionRequests = false,
  onState,
}: {
  canAccessFeatures?: boolean;
  canReviewPermissionRequests?: boolean;
  onState?: (state: HomeTodoState) => void;
} = {}): React.ReactNode {
  const COPY = useHomeTodoCopy();
  const lang = useHostLang();
  const countText = (count: number) => lang === 'ko' ? `${count}건` : `${count} ${count === 1 ? 'item' : 'items'}`;
  const headingId = React.useId();
  const { canLink } = useHostSeam();
  const canLinkTriage = canAccessFeatures && canLink(TRIAGE_QUEUE_TO);
  const canLinkPermissionReview = canReviewPermissionRequests && canLink(PERMISSION_REVIEW_QUEUE_TO);

  const listRef = React.useRef<HTMLDivElement>(null);
  const panelFallbackRef = React.useMemo<React.RefObject<HTMLElement | null>>(() => ({
    get current() { return listRef.current?.closest('[data-home-work-panel]') as HTMLElement | null; },
  }), []);
  const removal = useRowRemoval(panelFallbackRef);

  const navCountsQuery = useQuery({
    queryKey: [...NAV_COUNTS_QUERY_KEY, undefined] as const,
    queryFn: ({ signal }) => fetchNavCounts({ signal }),
    enabled: canLinkTriage,
    retry: false,
  });
  const client = useQueryClient();
  const admin = useWorkspaceAdmin({ enabled: canLinkPermissionReview });
  const adminWasApproved = workspaceAdminApproved(
    adminSessionQuery(client)?.state.data as PermissionCheckResponse | undefined,
  );
  const reviewKey = [...permissionRequestsReviewKey, 'pending'] as const;
  const reviewRequestsQuery = useQuery({
    queryKey: reviewKey,
    queryFn: ({ signal }) => readAdminList(client, reviewKey,
      () => fetchPermissionRequestsAllViaClient({ status: 'pending', signal }), { signal }),
    enabled: canLinkPermissionReview && admin.listEnabled,
    retry: false,
  });
  const pendingReviewCount = reviewRequestsQuery.data
    ? new Set(reviewRequestsQuery.data.requests.map((request) => request.batch_id ?? request.id)).size
    : 0;
  const reviewRefused = isPermissionDenied(reviewRequestsQuery.error);
  const adminRetry = retryIfRecoverable(canLinkPermissionReview && admin.failed, admin.error, admin.refetch);
  const adminPrereq: WorkPrerequisiteInput = {
    id: 'workspace-admin',
    pending: admin.pending,
    fetching: admin.fetching,
    failed: admin.failed,
    refused: !admin.pending && !admin.failed && !admin.allowed,
    approved: adminWasApproved,
    errorMessage: readErrorMessage(admin.error, COPY.loadError, lang),
    retry: adminRetry,
  };
  const reviewFailed = admin.listEnabled && reviewRequestsQuery.isError && !reviewRefused;
  const reviewRetry = retryIfRecoverable(canLinkPermissionReview && reviewFailed, reviewRequestsQuery.error, reviewRequestsQuery.refetch);
  const permissionReviewSource = describeWorkSource<Row>({
    id: 'permission-review',
    rows: pendingReviewCount > 0 ? [{ key: 'permission-review', title: COPY.reviewPermissionRequests, to: PERMISSION_REVIEW_QUEUE_TO, meta: countText(pendingReviewCount) }] : [],
    pending: admin.listEnabled && reviewRequestsQuery.isPending,
    fetching: admin.listEnabled && reviewRequestsQuery.fetchStatus !== 'idle',
    failed: reviewFailed,
    refused: reviewRefused,
    errorMessage: readErrorMessage(reviewRequestsQuery.error, COPY.reviewPermissionRequestsLoadError, lang),
    retry: reviewRetry,
    prerequisite: adminPrereq,
  });

  const triageCount = navCountsQuery.data?.counts['voc.tab.unassigned'];
  const triageRefused = isPermissionDenied(navCountsQuery.error) || (navCountsQuery.isSuccess && triageCount === undefined);
  const triageFailed = navCountsQuery.isError && !triageRefused;
  const triageRetry = retryIfRecoverable(canLinkTriage && triageFailed, navCountsQuery.error, navCountsQuery.refetch);
  const triageSource = describeWorkSource<Row>({
    id: 'triage',
    rows: isVisibleCount(triageCount) && triageCount > 0 ? [{ key: 'triage', title: COPY.triageVocs, to: TRIAGE_QUEUE_TO, meta: countText(triageCount) }] : [],
    pending: navCountsQuery.isPending,
    fetching: navCountsQuery.fetchStatus !== 'idle',
    failed: triageFailed,
    refused: triageRefused,
    errorMessage: isRateLimited(navCountsQuery.error)
      ? `${COPY.triageVocs} · ${readErrorMessage(navCountsQuery.error, '', lang)}`
      : readErrorMessage(navCountsQuery.error, COPY.loadError, lang),
    retry: triageRetry,
  });

  const queueSources = [
    ...(canLinkPermissionReview ? [permissionReviewSource] : []),
    ...(canLinkTriage ? [triageSource] : []),
  ];
  const groups = [useSurveyGroup(), useVocGroup(), usePermissionGroup()];
  const retrying = (adminRetry !== undefined && admin.fetching)
    || (reviewRetry !== undefined && reviewRequestsQuery.fetchStatus !== 'idle')
    || (triageRetry !== undefined && navCountsQuery.fetchStatus !== 'idle')
    || groups.some((group) => group.retrying);

  const allSources = [...queueSources, ...groups.map((group) => group.source)];
  const panel = joinWorkSources(allSources);
  const anyRefused = allSources.some((source) => source.outcome === 'refused');
  const rows = [
    ...queueSources.flatMap((source) => source.rows.map((row) => ({ key: row.key, row }))),
    ...groups.flatMap((group) => {
      const groupRows = group.source.rows.map((row) => ({ key: `${group.id}-${row.key}`, row }));
      if (group.moreTo !== null && (groupRows.length > 0 || group.hasOverflow || group.source.outcome === 'failed')) {
        groupRows.push({ key: `${group.id}-more`, row: { key: 'more', to: group.moreTo, title: COPY.viewAll, meta: group.title } });
      }
      return groupRows;
    }),
  ];

  const hasContent = rows.length > 0 || panel.failure !== null || (Boolean(onState) && anyRefused);
  const state: HomeTodoState = hasContent ? 'shown' : panel.pending ? 'reading' : 'empty';

  React.useLayoutEffect(() => {
    onState?.(state);
  }, [onState, state]);

  const body = (
    <>
      {rows.length > 0 && (
        <ul className="divide-y divide-border-subtle">
          {rows.map(({ key, row }) => <TodoRow key={key} row={row} controlRef={removal.control(key)} />)}
        </ul>
      )}
      {panel.failure !== null && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
          <div className="space-y-1 text-sm text-text-secondary">
            {panel.failure.messages.map((message) => <p key={message}>{message}</p>)}
          </div>
          {panel.failure.canRetry && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              aria-busy={retrying || undefined}
              aria-disabled={retrying || undefined}
              className="aria-disabled:opacity-50"
              onClick={() => { if (!retrying) panel.failure?.retry(); }}
            >
              {COPY.retry}
            </Button>
          )}
        </div>
      )}
    </>
  );

  if (onState) {
    if (!hasContent) return null;
    return (
      <div ref={listRef}>
        {body}
        {anyRefused && <p className="px-4 py-3 text-sm text-text-secondary">{COPY.refused}</p>}
      </div>
    );
  }

  if (rows.length === 0 && panel.failure === null) {
    return panel.loading ? <HomeTodoLoadingCard /> : null;
  }
  return (
    <section ref={listRef} aria-labelledby={headingId} aria-busy={panel.pending || undefined} data-testid="home-todo">
      <h2 id={headingId} className="text-sm font-semibold text-text-primary">{COPY.title}</h2>
      {body}
      {panel.loading && (
        <div className="space-y-2 px-4 py-3" data-testid="home-todo-loading">
          <SkeletonRows count={2} size="compact" />
        </div>
      )}
    </section>
  );
}
