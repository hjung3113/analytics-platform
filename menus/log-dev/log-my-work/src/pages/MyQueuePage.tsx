import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { AlertTriangle, Clock3, Inbox, LockKeyhole } from 'lucide-react';
import { PlatformDataTable, PlatformPage, StateMessage, type PlatformColumn } from '@ap/components';
import {
  PlatformLink,
  useI18n,
  usePlatform,
  useProtectedCursorList,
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
  type VfMyQueueResponse,
  type VfMyQueueRow,
  type VfWaitingReason,
} from '../endpoints';

const ROUND_MENU = 'log-model-round';
const PAGE_LIMIT = 50;
const STACKS = ['queue'] as const;
const linkClass = 'min-w-0 truncate text-accent-primary hover:underline';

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

const EMPTY_RESPONSE: VfMyQueueResponse = {
  rows: [],
  total: 0,
  nextCursor: null,
};

const rowId = (row: Pick<VfMyQueueRow, 'requestId' | 'itemId'>) => `${row.requestId}:${row.itemId}`;

export default function MyQueuePage(_props: PageProps) {
  const { resolveLink } = usePlatform();
  const { tx } = useI18n();
  const title = tx(copy.title);
  const [order, setOrder] = useState<VfMyQueueOrder>('oldest');
  const list = useProtectedCursorList(vfMyQueue, {
    stacks: STACKS,
    empty: EMPTY_RESPONSE,
    params: ({ queue: cursor }) => ({ order, limit: PAGE_LIMIT, ...(cursor ? { cursor } : {}) }),
  });
  const cursor = list.cursor.queue;

  const handleOrderChange = (value: string) => {
    const match = VF_MY_QUEUE_ORDERS.find(option => option === value);
    if (match) setOrder(match);
  };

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

  function renderContent() {
    if (list.status === 'loading') return <p role="status" className="text-sm text-text-secondary">{copy.loading}</p>;
    if (list.status === 'error') {
      return (
        <Callout
          size="compact"
          tone="red"
          title={copy.loadError}
          action={<Button type="button" variant="secondary" size="toolbar" onClick={list.retry}>{copy.retry}</Button>}
        >
          {null}
        </Callout>
      );
    }
    if (list.status !== 'answered') return null;
    const { data } = list;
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
      <div className="flex min-w-0 flex-wrap items-center gap-2" role="group" aria-label={title}>
        <OrderSelect value={order} options={orderOptions} onChange={handleOrderChange} />
      </div>
    );

    return (
      <div className="grid min-w-0 grid-cols-1" data-testid="vf-my-queue-table">
        <PlatformDataTable
          title={title}
          hideTitle
          ariaLabel={title}
          getRowId={rowId}
          rows={data.rows}
          columns={columns}
          pageControls={controls}
          filterKey={JSON.stringify([order, cursor ?? null])}
          preferenceKey="log-my-queue"
          externalPagination={{
            summary: copy.pageSummary(data.total, list.page.queue),
            controls: (
              <div className="flex items-center justify-end gap-2 text-xs">
                <Button
                  type="button"
                  variant="secondary"
                  size="toolbar"
                  disabled={!cursor}
                  onClick={() => list.prev('queue')}
                >
                  {copy.previous}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="toolbar"
                  disabled={!data.nextCursor}
                  onClick={() => { if (data.nextCursor) list.next('queue', data.nextCursor); }}
                >
                  {copy.next}
                </Button>
              </div>
            ),
          }}
        />
      </div>
    );
  }

  return (
    <PlatformPage title={title} description={copy.scope} layout="flow">
      {list.status === 'denied' ? (
        <StateMessage
          icon={<LockKeyhole className="size-4" aria-hidden />}
          tone="danger"
          title={copy.deniedTitle}
          body={copy.deniedBody}
          action={<Button type="button" variant="secondary" size="toolbar" onClick={list.retry}>{copy.retry}</Button>}
        />
      ) : (
        <div className="grid min-w-0 grid-cols-1 gap-4 break-keep" data-testid="vf-my-queue">
          {list.status === 'answered' && list.cursorReset ? <Callout size="compact" tone="blue" title={copy.cursorReset}>{null}</Callout> : null}
          {renderContent()}
        </div>
      )}
    </PlatformPage>
  );
}
