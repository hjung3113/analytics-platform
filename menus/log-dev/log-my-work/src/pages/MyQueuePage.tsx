import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, type ReactNode } from 'react';
import { AlertTriangle, Clock3, Inbox, LockKeyhole } from 'lucide-react';
import { PlatformDataTable, PlatformPage, StateMessage, type PlatformColumn } from '@ap/components';
import { isAnswered } from '@ap/contracts';
import {
  PlatformLink,
  useEndpointRefreshEpoch,
  useMenuFetch,
  usePlatform,
  usePlatformQuery,
  useTimeNotation,
  type PageProps,
} from '@ap/kernel';
import {
  Button,
  Callout,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  StatusBadge,
} from '@ap/ui';
import { copy } from '../copy';
import {
  vfMyQueue,
  VF_MY_QUEUE_ORDERS,
  type VfMyQueueOrder,
  type VfMyQueueParams,
  type VfMyQueueResponse,
  type VfMyQueueRow,
  type VfWaitingReason,
} from '../endpoints';

const ROUND_MENU = 'log-model-round';
const PAGE_LIMIT = 50;
const CURSOR_INVALID = 'cursor_invalid';
const linkClass = 'min-w-0 truncate text-accent-primary hover:underline';

type BrowseState = {
  order: VfMyQueueOrder;
  cursors: string[];
  read: number;
  denied: boolean;
  cursorResetNotice: boolean;
};

type BrowseEvent =
  | { type: 'order'; order: VfMyQueueOrder }
  | { type: 'next'; cursor: string }
  | { type: 'prev' }
  | { type: 'denied'; read: number }
  | { type: 'cursorInvalid'; read: number }
  | { type: 'retry' };

const initialBrowse: BrowseState = {
  order: 'oldest',
  cursors: [],
  read: 0,
  denied: false,
  cursorResetNotice: false,
};

function nextBrowse(state: BrowseState, event: BrowseEvent): BrowseState {
  if (event.type === 'denied') {
    return event.read === state.read && !state.denied ? { ...state, denied: true, cursorResetNotice: false } : state;
  }
  if (event.type === 'retry') {
    // Same page again: a pending cursor-reset notice stays until that first page answers.
    return { ...state, denied: false, read: state.read + 1 };
  }
  if (state.denied) return state;
  switch (event.type) {
    case 'order':
      return { ...state, order: event.order, cursors: [], cursorResetNotice: false, read: state.read + 1 };
    case 'next':
      return { ...state, cursors: [...state.cursors, event.cursor], cursorResetNotice: false, read: state.read + 1 };
    case 'prev':
      return state.cursors.length > 0
        ? { ...state, cursors: state.cursors.slice(0, -1), cursorResetNotice: false, read: state.read + 1 }
        : state;
    case 'cursorInvalid':
      return event.read === state.read
        ? { ...state, cursors: [], cursorResetNotice: true, read: state.read + 1 }
        : state;
  }
}

const waitingReasonBadgeMeta: Record<VfWaitingReason, { tone: 'neutral' | 'warning'; Icon: typeof Clock3 }> = {
  undecided: { tone: 'neutral', Icon: Clock3 },
  binding_changed: { tone: 'warning', Icon: AlertTriangle },
};

function WaitingReasonBadge({ reason }: { reason: VfWaitingReason }) {
  const { tone, Icon } = waitingReasonBadgeMeta[reason];
  return (
    <StatusBadge tone={tone}>
      <Icon className="size-3" aria-hidden />
      {copy.waitingReasonLabel[reason]}
    </StatusBadge>
  );
}

function WaitingTime({ at }: { at: string }) {
  const time = useTimeNotation();
  return <time dateTime={at} className="whitespace-nowrap tabular-nums">{time.list(at)}</time>;
}

function OrderSelect({ value, options, onChange }: {
  value: VfMyQueueOrder;
  options: readonly (readonly [VfMyQueueOrder, string])[];
  onChange(value: string): void;
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger density="compact" aria-label={copy.sort} className="w-auto">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map(([id, text]) => (
          <SelectItem key={id} value={id}>{text}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

type MyQueueReadProps = {
  params: VfMyQueueParams;
  paged: boolean;
  /** Shown only together with an answered response, never beside loading or error states. */
  notice: ReactNode;
  onDenied(): void;
  onCursorInvalid(): void;
  onRetry(): void;
  children(data: VfMyQueueResponse): ReactNode;
};

const EMPTY_RESPONSE: VfMyQueueResponse = {
  rows: [],
  total: 0,
  nextCursor: null,
};

/**
 * Protected per-instance read for `logLifecycle.vfMyQueue` (ADR-0181, M8, E1). The page keys each instance on the browse
 * step and the endpoint refresh epoch, so return navigation, paging back, or an invalidation mounts a fresh read instance
 * and never shows an earlier answer — including while the new read is paused offline.
 */
function MyQueueRead({ params, paged, notice, onDenied, onCursorInvalid, onRetry, children }: MyQueueReadProps) {
  const { ready, fetch } = useMenuFetch(vfMyQueue);
  const query = usePlatformQuery(
    signal => fetch(params, signal),
    { pageInputs: [vfMyQueue.id, params], enabled: ready },
  );
  // A kept prior answer is never shown for a protected read, should any in-place refetch reach this instance.
  const response = query.status === 'refreshing' ? undefined : query.response ?? undefined;
  const answered = response ? isAnswered(response.outcome) : false;
  const denied = response?.outcome === 'forbidden';
  const code = response && !answered ? response.message : undefined;
  const cursorExpired = paged && response?.outcome === 'error' && code === CURSOR_INVALID;

  useLayoutEffect(() => {
    if (denied) onDenied();
  }, [denied, onDenied]);

  useEffect(() => {
    if (cursorExpired) onCursorInvalid();
  }, [cursorExpired, onCursorInvalid]);

  if (denied || cursorExpired) return null;
  if (!response) return <p role="status" className="text-sm text-text-secondary">{copy.loading}</p>;
  const data = response.outcome === 'empty' ? (response.data ?? EMPTY_RESPONSE) : response.data;
  if (!answered || !data) {
    return (
      <Callout
        size="compact"
        tone="red"
        title={copy.loadError}
        action={<Button type="button" variant="secondary" size="toolbar" onClick={onRetry}>{copy.retry}</Button>}
      >
        {null}
      </Callout>
    );
  }
  return <>{notice}{children(data)}</>;
}

const rowId = (row: Pick<VfMyQueueRow, 'requestId' | 'itemId'>) => `${row.requestId}:${row.itemId}`;

export default function MyQueuePage(_props: PageProps) {
  const { resolveLink } = usePlatform();
  const [browse, dispatch] = useReducer(nextBrowse, initialBrowse);
  const refreshEpoch = useEndpointRefreshEpoch([vfMyQueue.id]);

  const cursor = browse.cursors.at(-1);
  const paged = cursor !== undefined;

  const params = useMemo<VfMyQueueParams>(() => ({
    order: browse.order,
    limit: PAGE_LIMIT,
    ...(cursor ? { cursor } : {}),
  }), [browse.order, cursor]);

  const handleDenied = useCallback(() => dispatch({ type: 'denied', read: browse.read }), [browse.read]);
  const handleCursorInvalid = useCallback(() => dispatch({ type: 'cursorInvalid', read: browse.read }), [browse.read]);
  const handleRetry = useCallback(() => dispatch({ type: 'retry' }), []);

  const handleOrderChange = useCallback((value: string) => {
    const match = VF_MY_QUEUE_ORDERS.find(option => option === value);
    if (match) dispatch({ type: 'order', order: match });
  }, []);

  const roundLink = useCallback((
    row: VfMyQueueRow,
    label: ReactNode,
    target: 'round' | 'item',
    ariaLabel?: string,
  ) => {
    const link = resolveLink(ROUND_MENU, {
      params: { projectId: row.projectId, roundId: row.roundId },
      page: {
        request: row.requestId,
        attempt: row.attemptId,
        ...(target === 'item' ? { vfItem: row.itemId } : {}),
      },
      returnTo: true,
    });
    return link.kind === 'link' && link.allowed
      ? <PlatformLink className={linkClass} href={link.href} aria-label={ariaLabel}>{label}</PlatformLink>
      : label;
  }, [resolveLink]);

  const columns = useMemo<PlatformColumn<VfMyQueueRow>[]>(() => [
    {
      id: 'round',
      header: copy.round,
      size: 210,
      sortable: false,
      cell: row => (
        <span className="min-w-0">
          {roundLink(row, <><span className="font-mono text-xs">{row.modelCode}</span> · Round {row.roundSeq}</>, 'round')}
          {` · ${copy.roundCount(row.roundPendingCount)}`}
        </span>
      ),
    },
    {
      id: 'item',
      header: copy.item,
      size: 132,
      sortable: false,
      cell: row => (
        <span className="min-w-0">
          {roundLink(row, <span className="font-mono text-xs">{row.itemId}</span>, 'item', copy.openItem(row.itemId))}
        </span>
      ),
    },
    {
      id: 'kind',
      header: copy.kind,
      size: 112,
      sortable: false,
      cell: row => copy.reviewKind[row.reviewKind],
    },
    {
      id: 'waitingReason',
      header: copy.waitingReason,
      size: 172,
      sortable: false,
      cell: row => <WaitingReasonBadge reason={row.waitingReason} />,
    },
    {
      id: 'waitingSince',
      header: copy.waitingSince,
      size: 164,
      sortable: false,
      cell: row => <WaitingTime at={row.waitingSince} />,
    },
  ], [roundLink]);

  const orderOptions = useMemo(
    () => VF_MY_QUEUE_ORDERS.map((id): [VfMyQueueOrder, string] => [id, copy.orderOption[id]]),
    [],
  );

  return (
    <PlatformPage title={copy.title} description={copy.scope} layout="flow">
      {browse.denied ? (
        <StateMessage
          icon={<LockKeyhole className="size-4" aria-hidden />}
          tone="danger"
          title={copy.deniedTitle}
          body={copy.deniedBody}
          action={<Button type="button" variant="secondary" size="toolbar" onClick={handleRetry}>{copy.retry}</Button>}
        />
      ) : (
        <div className="grid min-w-0 grid-cols-1 gap-4 break-keep" data-testid="vf-my-queue">
          <MyQueueRead
            key={`${browse.read}:${refreshEpoch}`}
            params={params}
            paged={paged}
            notice={browse.cursorResetNotice ? <Callout size="compact" tone="blue" title={copy.cursorReset}>{null}</Callout> : null}
            onDenied={handleDenied}
            onCursorInvalid={handleCursorInvalid}
            onRetry={handleRetry}
          >
            {data => {
              if (data.total === 0) {
                return (
                  <StateMessage
                    icon={<Inbox className="size-4" aria-hidden />}
                    title={copy.emptyTitle}
                    body={copy.emptyBody}
                  />
                );
              }

              const controls = (
                <div className="flex min-w-0 flex-wrap items-center gap-2" role="group" aria-label={copy.title}>
                  <OrderSelect value={browse.order} options={orderOptions} onChange={handleOrderChange} />
                </div>
              );

              return (
                <div className="grid min-w-0 grid-cols-1" data-testid="vf-my-queue-table">
                  <PlatformDataTable
                    title={copy.title}
                    hideTitle
                    ariaLabel={copy.title}
                    getRowId={rowId}
                    rows={data.rows}
                    columns={columns}
                    pageControls={controls}
                    filterKey={JSON.stringify([browse.order, cursor ?? null])}
                    preferenceKey="log-my-queue"
                    externalPagination={{
                      summary: copy.pageSummary(data.total, browse.cursors.length + 1),
                      controls: (
                        <div className="flex items-center justify-end gap-2 text-xs">
                          <Button
                            type="button"
                            variant="secondary"
                            size="toolbar"
                            disabled={!cursor}
                            onClick={() => dispatch({ type: 'prev' })}
                          >
                            {copy.previous}
                          </Button>
                          <Button
                            type="button"
                            variant="secondary"
                            size="toolbar"
                            disabled={!data.nextCursor}
                            onClick={() => { if (data.nextCursor) dispatch({ type: 'next', cursor: data.nextCursor }); }}
                          >
                            {copy.next}
                          </Button>
                        </div>
                      ),
                    }}
                  />
                </div>
              );
            }}
          </MyQueueRead>
        </div>
      )}
    </PlatformPage>
  );
}
