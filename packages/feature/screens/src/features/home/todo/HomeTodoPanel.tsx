// HomeTodoPanel — the platform home's `내 할 일` section (platform ADR-0070 decision 8, #657): one count line for
// accessible permission-review and VOC-triage queues, plus surveys to answer, my VOC updates, and my permission
// requests. Existing groups hide when empty; the card hides when it has no visible work and no queue errors.
//
// Bridge-safe: no router, no `../../../lib/api` barrel, no `lib/auth`, no `sonner`; links go through the host seam.

import { notificationTarget } from '../InboxPanel';
import { useAnswerableSurveysFirstPage } from '../../surveys/hooks/useSurveys';
import { fetchNotifications, notificationsQueryKey } from '../../../lib/api/notifications';
import { fetchNavCounts } from '../../../lib/api/nav';
import { isPermissionDenied, isRateLimited } from '../../../lib/api/types';
import { fetchPermissionRequestsMine, permissionRequestsMineAllKey } from '../../../lib/api/permission-requests';
import { fetchPermissionRequestsAllViaClient, type PermissionCheckResponse } from '../../../lib/api/permission-reads';
import { permissionRequestsReviewKey } from '../../admin/permissions/useDecidePermissionRequest';
import { getCapabilityDisplayLabel } from '../../../lib/copy/capabilities';
import { permissionRequestStatusLabel } from '../../../lib/copy/enum-labels';
import { HOME_TODO_COPY as COPY } from '../../../lib/copy/home-todo';
import { readErrorMessage } from '../../../lib/copy/rate-limit';
import { FeatureTimestamp } from '../../../components/FeatureTimestamp';
import { HostLink, useHostSeam } from '../../../lib/host/host-seam';
import { adminSessionQuery, readAdminList, useWorkspaceAdmin, workspaceAdminApproved } from '../../../lib/api/admin-read-denial';
import { NAV_COUNTS_QUERY_KEY } from '../../../lib/query/navCounts';
import {
  type MinePermissionRequestRow,
  type NotificationDto,
  OPEN_PERMISSION_REQUEST_STATUSES,
  type PermissionRequestStatus,
} from '@ap/feature-shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@ap/ui';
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

type Row = { key: string; to: string; title: string; meta: React.ReactNode };
type QueueCount = { id: string; label: string; to: string; count: number };
type Group = {
  id: string;
  title: string;
  source: WorkSource<Row>;
  moreTo: string | null;
  hasOverflow?: boolean;
};

function useSurveyGroup(): Group {
  const query = useAnswerableSurveysFirstPage();
  const page = query.data;
  const items = page?.items ?? [];
  const rows = items.slice(0, MAX_ROWS).map((survey) => ({
    key: survey.survey_id,
    to: `/surveys/${encodeURIComponent(survey.survey_id)}/respond`,
    title: survey.title,
    meta: survey.display_id,
  }));
  const refused = isPermissionDenied(query.error);
  const source = describeWorkSource<Row>({
    id: 'surveys',
    rows,
    pending: query.isPending,
    failed: query.isError && !refused,
    refused,
    errorMessage: readErrorMessage(query.error, COPY.loadError),
    retry: () => void query.refetch(),
  });
  return {
    id: 'surveys',
    title: COPY.surveys,
    source,
    moreTo:
      source.outcome === 'failed' || items.length > MAX_ROWS || page?.page.has_more === true
        ? SURVEYS_ALL
        : null,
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
  const query = useQuery({
    queryKey: [...notificationsQueryKey, 'home-todo'] as const,
    queryFn: ({ signal, meta }) => fetchNotifications({ unread: true, limit: 100, signal, meta }),
    retry: false,
  });
  const rows = query.data ? vocRows(query.data.items) : [];
  const refused = isPermissionDenied(query.error);
  const moreTo = !refused && query.data?.page.has_more === true ? NOTIFICATIONS_ALL : null;
  const source = describeWorkSource<Row>({
    id: 'vocs',
    rows,
    pending: query.isPending,
    failed: query.isError && !refused,
    refused,
    errorMessage: readErrorMessage(query.error, COPY.loadError),
    retry: () => void query.refetch(),
  });
  return {
    id: 'vocs',
    title: COPY.vocs,
    source,
    moreTo,
    hasOverflow: moreTo === NOTIFICATIONS_ALL,
  };
}

function permissionRows(requests: readonly MinePermissionRequestRow[], now: number): Row[] {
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
      title: getCapabilityDisplayLabel(row.requested_capability),
      meta: permissionRequestStatusLabel[row.status],
    }));
}

function isVisibleCount(count: number | undefined): count is number {
  return typeof count === 'number' && Number.isSafeInteger(count) && count >= 0;
}

function usePermissionGroup(): Group {
  const query = useQuery({
    queryKey: permissionRequestsMineAllKey,
    queryFn: ({ signal }) => fetchPermissionRequestsMine({ status: 'all', signal }),
    retry: false,
  });
  const rows = query.data ? permissionRows(query.data.requests, Date.now()) : [];
  const refused = isPermissionDenied(query.error);
  const source = describeWorkSource<Row>({
    id: 'permission-requests',
    rows,
    pending: query.isPending,
    failed: query.isError && !refused,
    refused,
    errorMessage: readErrorMessage(query.error, COPY.loadError),
    retry: () => void query.refetch(),
  });
  return {
    id: 'permission-requests',
    title: COPY.permissionRequests,
    source,
    moreTo: PERMISSION_REQUESTS_ALL,
  };
}

function TodoGroup({ group }: { group: Group }): React.ReactElement {
  const { source } = group;
  return (
    <div className="min-w-0" data-testid={`home-todo-${group.id}`}>
      <h3 className="mb-2 text-xs font-semibold text-text-muted">{group.title}</h3>
      {source.outcome === 'failed' && (
        <div role="alert" className="flex items-center gap-2">
          <p className="text-sm text-text-muted">{source.message}</p>
          <Button type="button" size="sm" variant="secondary" onClick={source.retry}>다시 시도</Button>
        </div>
      )}
      {source.rows.length > 0 && (
        <ul className="divide-y divide-border-subtle">
          {source.rows.map((row) => (
            <li key={row.key}>
              <HostLink
                to={row.to}
                className="flex items-baseline justify-between gap-3 py-2 text-sm font-medium text-text-primary hover:text-accent-primary hover:underline"
              >
                <span className="min-w-0 truncate" title={row.title}>
                  {row.title}
                </span>
                <span className="shrink-0 text-xs text-text-muted">{row.meta}</span>
              </HostLink>
            </li>
          ))}
        </ul>
      )}
      {group.moreTo !== null && (
        <HostLink
          to={group.moreTo}
          className="mt-1 inline-block text-xs text-text-secondary hover:text-text-primary"
        >
          {COPY.viewAll}
        </HostLink>
      )}
    </div>
  );
}

export function HomeTodoPanel({
  canAccessFeatures = false,
  canReviewPermissionRequests = false,
}: {
  canAccessFeatures?: boolean;
  canReviewPermissionRequests?: boolean;
} = {}): React.ReactElement | null {
  const headingId = React.useId();
  const { canLink } = useHostSeam();
  const canLinkTriage = canAccessFeatures && canLink(TRIAGE_QUEUE_TO);
  const canLinkPermissionReview = canReviewPermissionRequests && canLink(PERMISSION_REVIEW_QUEUE_TO);
  const navCountsQuery = useQuery({
    queryKey: [...NAV_COUNTS_QUERY_KEY, undefined] as const,
    queryFn: ({ signal }) => fetchNavCounts({ signal }),
    enabled: canLinkTriage,
    retry: false,
  });
  const client = useQueryClient();
  const admin = useWorkspaceAdmin({ enabled: canLinkPermissionReview });
  // Only the display of a cached count during a transient check refresh looks at the last
  // approved check; `useWorkspaceAdmin().allowed` stays strict for all other callers.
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
    ? new Set(reviewRequestsQuery.data.requests.map((request) => request.batch_id ?? request.id))
        .size
    : 0;
  const reviewRefused = isPermissionDenied(reviewRequestsQuery.error);
  const adminPrereq: WorkPrerequisiteInput = {
    pending: admin.pending,
    failed: admin.failed,
    refused: !admin.pending && !admin.failed && !admin.allowed,
    approved: adminWasApproved,
    errorMessage: readErrorMessage(admin.error, COPY.loadError),
    retry: () => void admin.refetch(),
  };
  const permissionReviewSource = describeWorkSource<QueueCount>({
    id: 'permission-review',
    rows: pendingReviewCount > 0
      ? [{
          id: 'permission-requests',
          label: COPY.reviewPermissionRequests,
          to: PERMISSION_REVIEW_QUEUE_TO,
          count: pendingReviewCount,
        }]
      : [],
    pending: admin.listEnabled && reviewRequestsQuery.isPending,
    failed: reviewRequestsQuery.isError && !reviewRefused,
    refused: reviewRefused,
    errorMessage: readErrorMessage(reviewRequestsQuery.error, COPY.reviewPermissionRequestsLoadError),
    retry: () => void reviewRequestsQuery.refetch(),
    prerequisite: adminPrereq,
  });

  const triageCount = navCountsQuery.data?.counts['voc.tab.unassigned'];
  const triageRefused = isPermissionDenied(navCountsQuery.error);
  const triageSource = describeWorkSource<QueueCount>({
    id: 'triage',
    rows: isVisibleCount(triageCount) && triageCount > 0
      ? [{
          id: 'vocs',
          label: COPY.triageVocs,
          to: TRIAGE_QUEUE_TO,
          count: triageCount,
        }]
      : [],
    pending: navCountsQuery.isPending,
    failed: navCountsQuery.isError && !triageRefused,
    refused: triageRefused,
    errorMessage: isRateLimited(navCountsQuery.error)
      ? `${COPY.triageVocs} · ${readErrorMessage(navCountsQuery.error, '')}`
      : readErrorMessage(navCountsQuery.error, COPY.loadError),
    retry: () => void navCountsQuery.refetch(),
  });

  const queueSources: WorkSource<QueueCount>[] = [
    ...(canLinkPermissionReview ? [permissionReviewSource] : []),
    ...(canLinkTriage ? [triageSource] : []),
  ];
  const queue = joinWorkSources(queueSources);

  const groups = [useSurveyGroup(), useVocGroup(), usePermissionGroup()];
  const panelSources: WorkSource<unknown>[] = [
    ...queueSources,
    ...groups.map((group) =>
      group.hasOverflow && group.source.rows.length === 0
        ? { ...group.source, rows: [group.moreTo] }
        : group.source,
    ),
  ];
  const panel = joinWorkSources(panelSources);
  const shown = groups.filter(
    (group) => group.source.rows.length > 0 || group.hasOverflow === true || group.source.outcome === 'failed',
  );
  if (panel.rows.length === 0 && panel.failure === null) {
    return panel.loading ? <HomeTodoLoadingCard /> : null;
  }
  return (
    <section
      aria-labelledby={headingId}
      aria-busy={panel.pending || undefined}
      className="rounded-lg border border-border-subtle bg-surface-card elevation-panel p-4"
      data-testid="home-todo"
    >
      <h2
        id={headingId}
        className={`${queue.rows.length > 0 ? 'mb-2' : 'mb-3'} text-base font-semibold text-text-primary`}
      >
        {COPY.title}
      </h2>
      {queue.rows.length > 0 && (
        <p
          className="mb-3 flex flex-wrap items-center gap-x-2 text-sm text-text-secondary"
          data-testid="home-todo-queue-counts"
        >
          {queue.rows.map((item, index) => (
            <React.Fragment key={item.id}>
              {index > 0 && <span aria-hidden="true"> · </span>}
              <HostLink
                to={item.to}
                className="font-medium text-accent-primary hover:underline"
              >
                {item.label} {item.count}
              </HostLink>
            </React.Fragment>
          ))}
        </p>
      )}
      {queue.failure !== null && (
        <div role="alert" className="mb-3 flex flex-wrap items-center gap-2">
          <div className="space-y-1">
            {queue.failure.messages.map((message, index) => (
              <p
                key={message}
                className="text-sm text-text-muted"
                data-testid={index === 0 ? 'home-todo-queue-counts-error' : undefined}
              >
                {message}
              </p>
            ))}
          </div>
          <Button type="button" size="sm" variant="secondary" onClick={queue.failure.retry}>
            다시 시도
          </Button>
        </div>
      )}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(16rem,1fr))] gap-4">
        {shown.map((group) => (
          <TodoGroup key={group.id} group={group} />
        ))}
      </div>
    </section>
  );
}
