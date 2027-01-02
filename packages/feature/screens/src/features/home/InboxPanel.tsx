import { fromConfirmed, useQueryReadResult, type Decided } from '../../lib/query/use-read';
import { actorLabelsById } from '../../lib/cross-system/actor-labels';
import { type DeclaredCapabilityItem, type NotificationDto, isCapability, isDeclaredCapabilityId } from '@ap/feature-shared';
import {
  Button,
  SkeletonRows,
  ToggleGroup,
  ToggleGroupItem,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
  isFocusUnclaimed,
} from '@ap/ui';
import { CancelledError, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, Check } from 'lucide-react';
import * as React from 'react';

import { RereadFailedNotice } from '../../components/RereadFailedNotice';
import { listView } from '../../lib/query/list-view';
import { ListLoadMore } from '../../components/ListLoadMore';
import { ListStateMessage } from '../../components/ListStateMessage';
import { useDeclaredCapabilities } from '../../lib/api/declared-capabilities';
import { resolveActors } from '../../lib/api/actors';
import { mapUnknownError } from '../../lib/api/errorMapper';
import {
  archiveNotification,
  fetchNotifications,
  markNotificationRead,
  notificationsQueryKey,
} from '../../lib/api/notifications';
import { fetchPermissionRequestOwnerDetail, permissionRequestOwnerDetailKey } from '../../lib/api/permission-requests';
import type { ApiError } from '../../lib/api/types';
import { getCapabilityDisplayLabel } from '../../lib/copy/capabilities';
import { HOME_INBOX_COPY, HOME_PERMISSION_COPY } from '../../lib/copy/home';
import { IMPROVEMENT_ITEM_STATUS_LABELS, permissionRequestStatusLabel, TASK_REQUEST_STATUS_LABELS, TASK_STATUS_LABELS, TRIAGE_STATE_LABELS } from '../../lib/copy/enum-labels';
import { REPORTER_STATUS_LABELS } from '../../lib/copy/reporter-status-labels';
import { FeatureTimestamp } from '../../components/FeatureTimestamp';
import { HostLink, useHostPermissionRequestReturn, useHostSeam } from '../../lib/host/host-seam';
import { PermissionReturnButton } from './PermissionReturnButton';
import { useInboxReadState } from './inboxReadState';

type InboxFilter = 'unread' | 'all';

const ACTOR_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function labelFrom<T extends Record<string, string>>(labels: T, value: unknown): string | null {
  if (typeof value !== 'string' || !Object.hasOwn(labels, value)) return null;
  const label = labels[value as keyof T];
  return typeof label === 'string' ? label : null;
}

function notificationStatusLabel(notification: NotificationDto): string | null {
  switch (notification.event_type) {
    case 'task_request.approved':
    case 'task_request.rejected':
    case 'task_request.needs_more_evidence':
      return labelFrom(TASK_REQUEST_STATUS_LABELS, notification.detail['status']);
    case 'task.assigned_to_me':
    case 'task.released':
      return labelFrom(TASK_STATUS_LABELS, notification.detail['status']);
    case 'improvement.assigned_to_me':
      return labelFrom(IMPROVEMENT_ITEM_STATUS_LABELS, notification.detail['status']);
    case 'permission_request.submitted':
    case 'permission_request.decided':
    case 'permission_grant.revoked':
      return labelFrom(permissionRequestStatusLabel, notification.detail['status']);
    case 'voc.public_update_posted':
    case 'voc.assigned_to_me':
    case 'voc.reporter_replied':
    case 'voc.severity_set_high_or_critical':
      return labelFrom(REPORTER_STATUS_LABELS, notification.detail['reporter_facing_status']);
    case 'voc.submitted':
      return labelFrom(TRIAGE_STATE_LABELS, notification.detail['triage_state']);
    default:
      return null;
  }
}

function notificationAnswerNumber(notification: NotificationDto): number | null {
  const value = notification.detail['public_update_number'];
  return notification.event_type === 'voc.public_update_posted' &&
    typeof value === 'number' && Number.isInteger(value) && value > 0
    ? value
    : null;
}

function vocTarget(notification: NotificationDto, view = 'inbox'): string | null {
  const vocId = notification.detail['voc_id'];
  if (typeof vocId !== 'string') return null;
  return `/vocs?view=${view}&selected=${encodeURIComponent(vocId)}`;
}

export function notificationTarget(notification: NotificationDto): string | null {
  const subjectId = encodeURIComponent(notification.subject_id);
  switch (notification.event_type) {
    case 'voc.assigned_to_me':
    case 'voc.submitted':
    case 'voc.reporter_replied':
    case 'voc.severity_set_high_or_critical':
    case 'task.released':
      return vocTarget(notification);
    case 'voc.public_update_posted':
      return vocTarget(notification, 'my');
    case 'task.assigned_to_me':
      return `/tasks?view=board&param=${subjectId}`;
    case 'improvement.assigned_to_me':
      return `/improvement-items/${subjectId}`;
    case 'task_request.approved':
    case 'task_request.rejected':
    case 'task_request.needs_more_evidence':
      return `/tasks?view=requests&param=${subjectId}`;
    case 'permission_request.submitted':
      return `/admin/permissions/requests?tab=all&selected=${subjectId}`;
    case 'permission_request.decided':
    case 'permission_grant.revoked':
      return '/permission-requests';
  }
}

// Permission notifications carry the raw capability key as the subject title.
function subjectRefTitle(
  notification: NotificationDto,
  title: string,
  declared: readonly DeclaredCapabilityItem[],
): string {
  const carriesCapability =
    notification.subject_type === 'permission_request' ||
    notification.subject_type === 'permission_grant';
  return carriesCapability && (isCapability(title) || isDeclaredCapabilityId(title))
    ? getCapabilityDisplayLabel(title, declared)
    : title;
}

// `'recent'` is the platform bell popover body (platform ADR-0071): the latest notifications, read and unread, no filter, no paging.
export function InboxPanel({
  variant = 'page',
}: {
  variant?: 'page' | 'recent';
} = {}): React.ReactElement {
  const recent = variant === 'recent';
  const [pageFilter, setFilter] = React.useState<InboxFilter>('unread');
  const filter: InboxFilter = recent ? 'all' : pageFilter;
  const [pendingActionCounts, setPendingActionCounts] = React.useState<Record<string, number>>({});
  const queryClient = useQueryClient();
  const readState = useInboxReadState();
  const bulk = readState.bulk;
  const { notifyError } = useHostSeam();
  const reportMutationError = (error: ApiError): void => {
    notifyError(mapUnknownError(error).message);
  };
  const listKey = [...notificationsQueryKey, 'list', recent ? 'recent' : filter] as const;
  const list = useInfiniteQuery({
    queryKey: listKey,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal, meta }) =>
      fetchNotifications({
        ...(recent ? { limit: 10 } : {}),
        ...(filter === 'unread' ? { unread: true } : {}),
        ...(pageParam !== undefined ? { cursor: pageParam } : {}),
        signal,
        meta,
      }),
    getNextPageParam: (lastPage) =>
      !recent && lastPage.page.has_more ? lastPage.page.cursor : undefined,
    retry: false,
  });
  const listRead = useQueryReadResult(list, { queryKey: listKey });
  const confirmedItems = { confirmed: listRead.confirmed?.pages.flatMap((page) => page.items) };
  const invalidateNotifications = (): Promise<void> =>
    queryClient.invalidateQueries({ queryKey: notificationsQueryKey }).then(() => undefined);
  const updatePendingActionCount = (id: string, change: number): void => {
    setPendingActionCounts((current) => {
      const nextCount = (current[id] ?? 0) + change;
      if (nextCount <= 0) {
        const next = { ...current };
        delete next[id];
        return next;
      }
      return { ...current, [id]: nextCount };
    });
  };
  const items = list.data?.pages.flatMap((page) => page.items) ?? [];
  const actorIds = [...new Set(items
    .map((notification) => notification.detail['actor_id'])
    .filter((actorId): actorId is string => typeof actorId === 'string' && ACTOR_ID_PATTERN.test(actorId)))].sort();
  const resolvedActors = useQuery({
    queryKey: ['notification-actors', ...actorIds],
    queryFn: ({ signal }) => resolveActors({ actorIds }, signal),
    enabled: actorIds.length > 0,
    retry: false,
  });
  const actorNames = actorLabelsById(resolvedActors.data?.actors);
  const sectionRef = React.useRef<HTMLElement>(null);
  const emptyRef = React.useRef<HTMLDivElement>(null);
  // Where the row that was just acted on sat; set by an action, consumed once focus has fallen to <body>.
  const focusAfterAction = React.useRef<{ id: string; index: number } | null>(null);
  const rememberFocus = (id: string): void => {
    focusAfterAction.current = { id, index: items.findIndex((item) => item.id === id) };
  };
  const forgetFocus = (): void => {
    focusAfterAction.current = null;
  };
  type SingleRead = NonNullable<ReturnType<typeof readState.beginSingleRead>>;
  const markRead = useMutation<NotificationDto, ApiError, { target: Decided<string>; read: SingleRead }>({
    mutationFn: ({ target: { value: id }, read }) => {
      if (!read.isCurrent()) throw new CancelledError();
      return markNotificationRead(id);
    },
    onMutate: ({ target }) => updatePendingActionCount(target.value, 1),
    onSettled: (_data, _error, { target: { value: id }, read }) => {
      updatePendingActionCount(id, -1);
      read.finish();
    },
    onSuccess: (_data, { read }) => read.isCurrent() ? invalidateNotifications() : undefined,
    onError: (error, { read }) => {
      forgetFocus();
      if (read.isCurrent()) reportMutationError(error);
    },
  });
  const view = listView({ reads: [list], rows: items.length });
  const unreadCount = list.data?.pages[0]?.unread_count ?? 0;
  const showMarkAllRead = readState.active || (view.notice === null && unreadCount > 0);
  const archive = useMutation<NotificationDto, ApiError, Decided<string>>({
    mutationFn: ({ value }) => archiveNotification(value),
    onMutate: ({ value }) => updatePendingActionCount(value, 1),
    onSettled: (_data, _error, { value }) => updatePendingActionCount(value, -1),
    onSuccess: invalidateNotifications,
    onError: (error) => {
      forgetFocus();
      reportMutationError(error);
    },
  });
  // A row action removes the row (or its own button) from the DOM and focus drops to <body>: keep the keyboard
  // user in the list — the same row's next action, else the next row, the previous one, or the empty state.
  // Runs after every render until focus is placed (the same row's buttons stay disabled while its action settles).
  React.useLayoutEffect(() => {
    const pending = focusAfterAction.current;
    if (pending === null) return;
    const active = document.activeElement;
    // The clicked button is still focused while it is disabled for the pending action: keep waiting until it unmounts or re-enables.
    if (
      active instanceof HTMLElement &&
      sectionRef.current?.contains(active) &&
      active.matches(':disabled')
    ) {
      return;
    }
    if (!isFocusUnclaimed()) {
      focusAfterAction.current = null;
      return;
    }
    const rows = Array.from(
      sectionRef.current?.querySelectorAll<HTMLElement>('li[data-notification-id]') ?? [],
    );
    if (rows.length === 0) {
      if (emptyRef.current === null) return;
      emptyRef.current.focus();
      focusAfterAction.current = null;
      return;
    }
    const sameRow = rows.find((row) => row.getAttribute('data-notification-id') === pending.id);
    const fallback = rows[Math.min(Math.max(pending.index, 0), rows.length - 1)];
    const target = (sameRow ?? fallback)?.querySelector<HTMLElement>(
      '[data-row-actions] button:not(:disabled)',
    );
    if (target === null || target === undefined) return;
    target.focus();
    focusAfterAction.current = null;
  });
  const rowActionPending = (id: string): boolean => readState.active || (pendingActionCounts[id] ?? 0) > 0;

  return (
    <section ref={sectionRef} tabIndex={-1} className="space-y-3" data-testid="home-inbox-list">
      {(!recent || showMarkAllRead) && (
        <div className="flex items-center justify-between gap-2">
          {!recent && (
            <ToggleGroup
              type="single"
              value={filter}
              onValueChange={(value) => {
                if (value === 'unread' || value === 'all') setFilter(value);
              }}
              variant="outline"
              size="sm"
              appearance="filter"
              className="w-fit"
              aria-label={HOME_INBOX_COPY.filterLabel}
            >
              <ToggleGroupItem value="unread" appearance="selected-filter">
                {HOME_INBOX_COPY.unread}
              </ToggleGroupItem>
              <ToggleGroupItem value="all" appearance="selected-filter">
                {HOME_INBOX_COPY.all}
              </ToggleGroupItem>
            </ToggleGroup>
          )}
          {showMarkAllRead && (
            <Button type="button" variant="subtle" size="sm" className="ml-auto"
              disabled={readState.active || readState.singleReads > 0 || Object.keys(pendingActionCounts).length > 0}
              onClick={() => void readState.startBulkRead()}>
              {readState.active ? HOME_INBOX_COPY.markAllReading : HOME_INBOX_COPY.markAllRead}
            </Button>
          )}
        </div>
      )}
      {bulk.kind === 'waiting' && <>
        <p role="status" className="text-sm text-text-secondary">{HOME_INBOX_COPY.markAllReadResume(bulk.seconds)}</p>
        {bulk.rows.length > 0 && <details className="text-sm text-text-secondary">
          <summary>{HOME_INBOX_COPY.markAllReadWaiting(bulk.rows.length)}</summary>
          <ul>{bulk.rows.map(row => <li key={row.id}>{row.summary}</li>)}</ul>
        </details>}
      </>}
      {bulk.kind === 'finished' && <div role="status" className="text-sm text-text-secondary">
        <p>{HOME_INBOX_COPY.markAllReadDone(bulk.succeeded)}</p>
        {bulk.failures.size > 0 && <ul>
          {[...bulk.failures].map(([message, count]) => <li key={message}>{HOME_INBOX_COPY.markAllReadFailed(count)} {message}</li>)}
        </ul>}
      </div>}
      {bulk.kind === 'error' && <p role="status" className="text-sm text-text-secondary">{bulk.message}</p>}

      {view.notice && <RereadFailedNotice failure={view.notice} detailRef={sectionRef} framed />}

      {view.body === 'waiting' ? (
        <div className="space-y-2" aria-busy="true" data-testid="home-inbox-loading">
          <SkeletonRows count={3} size="compact" />
        </div>
      ) : null}

      {view.body === 'failed' ? (
        <div className="flex items-center gap-3 py-5">
          <p className="text-sm text-accent-danger">{HOME_INBOX_COPY.error}</p>
          <Button variant="subtle" size="sm" onClick={view.retry}>
            {HOME_INBOX_COPY.retry}
          </Button>
        </div>
      ) : null}

      {view.body === 'empty' ? (
        <div ref={emptyRef} tabIndex={-1}>
          <ListStateMessage
            variant="empty"
            title={filter === 'unread' ? HOME_INBOX_COPY.emptyUnread : HOME_INBOX_COPY.emptyAll}
          />
        </div>
      ) : null}

      {items.length > 0 ? (
        <TooltipProvider delayDuration={400}>
          <ul
            className={
              recent
                ? 'bg-surface-card'
                : 'overflow-hidden rounded-md border border-border-subtle bg-surface-card'
            }
          >
            {items.map((notification) => {
              const target = fromConfirmed({ confirmedItems }, ({ confirmedItems: rows }) =>
                rows.find((row) => row.id === notification.id)?.id);
              return <NotificationRow
                key={notification.id}
                notification={notification}
                compact={recent}
                actorName={actorNames.get(String(notification.detail['actor_id'])) ?? null}
                actionsDisabled={rowActionPending(notification.id)}
                canWrite={target !== undefined}
                onMarkRead={() => {
                  if (!target) return;
                  const read = readState.beginSingleRead();
                  if (!read) return;
                  rememberFocus(notification.id);
                  markRead.mutate({ target, read });
                }}
                onArchive={() => {
                  if (!target) return;
                  rememberFocus(notification.id);
                  archive.mutate(target);
                }}
              />;
            })}
          </ul>
        </TooltipProvider>
      ) : null}

      <ListLoadMore
        {...view.more}
        divider={false}
        unavailable={list.isFetching || view.more.unavailable}
        onLoadMore={() => void list.fetchNextPage()}
      />
    </section>
  );
}

function NotificationReturnAction({ notification, disabled, below, onMarkRead }: {
  notification: NotificationDto;
  disabled: boolean;
  /** Render on its own line under the body, aligned with the body text (narrow lists). */
  below: boolean;
  onMarkRead: () => void;
}): React.ReactElement | null {
  const resolveReturn = useHostPermissionRequestReturn();
  const subjectId = notification.subject_id;
  // The decision notification does not carry the return address today, so every approved row reads the
  // requester's own detail once; a payload address, if the server adds one, skips that read.
  const payloadIntent = notification.detail['return_route_intent'];
  const intent = typeof payloadIntent === 'string' ? payloadIntent : null;
  const ownerDetail = useQuery({
    queryKey: permissionRequestOwnerDetailKey(subjectId),
    queryFn: ({ signal }) => fetchPermissionRequestOwnerDetail(subjectId, signal),
    enabled: resolveReturn !== null && intent === null,
    retry: false,
  });
  const ownerIntent = ownerDetail.isSuccess && ownerDetail.data.status === 'approved'
    ? ownerDetail.data.return_route_intent : null;
  const returnAction = resolveReturn?.(intent ?? ownerIntent);
  if (!returnAction) return null;
  const button = (
    <PermissionReturnButton
      label={HOME_PERMISSION_COPY.returnToScreen}
      selectionNotice={returnAction.selectionNotice}
      disabled={disabled}
      onClick={() => {
        // Same as following the row's own link: opening the notification's subject reads it.
        if (notification.read_at === null) onMarkRead();
        returnAction.navigate();
      }}
    />
  );
  // pl-9 = row padding (pl-4) + unread dot (w-2) + gap (gap-3): the button starts where the body text starts.
  return below ? <div className="basis-full pb-2 pl-9" data-testid="home-inbox-return-below">{button}</div> : button;
}

function NotificationRow({
  notification,
  compact,
  actorName,
  actionsDisabled,
  canWrite,
  onMarkRead,
  onArchive,
}: {
  notification: NotificationDto;
  /** Narrow list (the bell popover): the return button moves under the body so the title keeps its width. */
  compact: boolean;
  actorName: string | null;
  actionsDisabled: boolean;
  canWrite: boolean;
  onMarkRead: () => void;
  onArchive: () => void;
}): React.ReactElement {
  const host = useHostSeam();
  // ADR-0157: a declared capability's display name comes from the server read; loaded only for such a title.
  const declared = useDeclaredCapabilities(
    notification.subject_ref?.visibility_state === 'allowed' && isDeclaredCapabilityId(notification.subject_ref.title),
  );
  const target = notificationTarget(notification);
  const linkTarget = target !== null && host.canLink(target) ? target : null;
  // The host has a target for this row but cannot open it: the body promises nothing; read/archive stay on their buttons.
  const hostCannotLink = target !== null && linkTarget === null;
  const subjectTitle =
    notification.subject_ref?.visibility_state === 'allowed'
      ? subjectRefTitle(notification, notification.subject_ref.title, declared)
      : null;
  const summary = actorName === null
    ? notification.summary
    : HOME_INBOX_COPY.notificationActorSummary(actorName, notification.summary);
  const statusLabel = notificationStatusLabel(notification);
  const answerNumber = notificationAnswerNumber(notification);
  const titleTooltipOnArchive =
    subjectTitle !== null &&
    linkTarget === null &&
    (notification.read_at !== null || hostCannotLink);
  const mainClassName = [
    'flex min-w-0 flex-1 items-center gap-3 pl-4 pr-2 text-left',
    notification.subject_ref ? 'py-1' : 'py-3',
  ].join(' ');
  const interactiveClassName = `${mainClassName} hover:bg-surface-row-hover`;
  const mainContent = (
    <>
      <span
        className={
          notification.read_at === null
            ? 'h-2 w-2 shrink-0 rounded-full bg-accent-primary'
            : 'h-2 w-2 shrink-0 rounded-full bg-transparent'
        }
        aria-hidden="true"
      />
      {notification.read_at === null && <span className="sr-only">{HOME_INBOX_COPY.unread}</span>}
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="shrink-0 text-caption font-medium tracking-wide text-text-muted">
            {HOME_INBOX_COPY.categories[notification.subject_type]}
          </span>
          <span className="truncate text-sm text-text-primary">{summary}</span>
          {statusLabel !== null || answerNumber !== null ? (
            <span className="shrink-0 text-xs text-text-muted">
              {statusLabel}
              {answerNumber === null ? '' : ` · ${HOME_INBOX_COPY.answerNumber(answerNumber)}`}
            </span>
          ) : null}
        </span>
        {notification.subject_ref ? (
          <span className="mt-0.5 flex min-w-0 items-center gap-2 text-xs text-text-muted">
            {notification.subject_ref.visibility_state === 'allowed' ? (
              <>
                <span className="shrink-0 font-mono text-caption text-text-muted">
                  {notification.subject_ref.display_id}
                </span>
                <span className="truncate">{subjectTitle}</span>
              </>
            ) : (
              <span>{HOME_INBOX_COPY.subjectUnavailable}</span>
            )}
          </span>
        ) : null}
      </span>
      <FeatureTimestamp at={notification.created_at} notation="feed" className="shrink-0 text-xs text-text-muted" />
      {linkTarget === null && !hostCannotLink && notification.read_at === null && (
        <span className="sr-only"> — {HOME_INBOX_COPY.markAsRead}</span>
      )}
    </>
  );
  const onMainClick = (): void => {
    if (notification.read_at === null) onMarkRead();
  };
  const mainControl: React.ReactElement =
    linkTarget !== null ? (
      <HostLink to={linkTarget} className={interactiveClassName} onClick={onMainClick}>
        {mainContent}
      </HostLink>
    ) : notification.read_at === null && !hostCannotLink ? (
      <button type="button" className={interactiveClassName} disabled={actionsDisabled || !canWrite} onClick={onMainClick}>
        {mainContent}
      </button>
    ) : (
      <div className={mainClassName}>{mainContent}</div>
    );
  const archiveButton = (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={HOME_INBOX_COPY.archive}
      disabled={actionsDisabled || !canWrite}
      onClick={onArchive}
    >
      <Archive className="h-4 w-4" />
    </Button>
  );

  const returnAction =
    notification.event_type === 'permission_request.decided' &&
    notification.subject_type === 'permission_request' &&
    notification.detail['status'] === 'approved' ? (
      <NotificationReturnAction
        notification={notification}
        disabled={actionsDisabled}
        below={compact}
        onMarkRead={onMarkRead}
      />
    ) : null;

  return (
    <li
      className="flex min-h-row-default flex-wrap items-center border-b border-border-subtle last:border-b-0"
      data-testid={`home-inbox-row-${notification.id}`}
      data-notification-id={notification.id}
    >
      {subjectTitle === null || titleTooltipOnArchive ? (
        mainControl
      ) : (
        <Tooltip>
          <TooltipTrigger asChild>{mainControl}</TooltipTrigger>
          <TooltipContent>{subjectTitle}</TooltipContent>
        </Tooltip>
      )}
      <span className="flex shrink-0 items-center gap-1 px-2" data-row-actions="">
        {compact ? null : returnAction}
        {notification.read_at === null && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={HOME_INBOX_COPY.markAsRead}
            disabled={actionsDisabled || !canWrite}
            onClick={onMarkRead}
          >
            <Check className="h-4 w-4" />
          </Button>
        )}
        {titleTooltipOnArchive && subjectTitle !== null ? (
          <Tooltip>
            <TooltipTrigger asChild>{archiveButton}</TooltipTrigger>
            <TooltipContent>{subjectTitle}</TooltipContent>
          </Tooltip>
        ) : (
          archiveButton
        )}
      </span>
      {compact ? returnAction : null}
    </li>
  );
}
