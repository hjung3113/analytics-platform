import { shortId } from '@ap/contracts';
import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, Clock3, Inbox } from 'lucide-react';
import { AccessRequestEntry, OutcomeView, PlatformDataTable, PlatformPage, StateMessage, useAccessRequestSlot, type InPlaceDetailRows, type PlatformColumn } from '@ap/components';
import {
  PlatformLink,
  useI18n,
  useMessages,
  usePlatform,
  useProtectedCursorList,
  useTimeNotation,
  type Lang,
  type PageProps,
} from '@ap/kernel';
import {
  Button,
  Callout,
  PermissionBlockedPanel,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  StatusBadge,
  useDetachFocusFallback,
} from '@ap/ui';
import { messages, ORDER_OPTION_KEY, REVIEW_KIND_KEY, WAITING_REASON_KEY } from '../messages';
import {
  MY_QUEUE_PERMISSION,
  vfMyQueue,
  VF_MY_QUEUE_ORDERS,
  VF_MY_QUEUE_INVALIDATED_BY,
  type VfMyQueueOrder,
  type VfMyQueueResponse,
  type VfMyQueueRow,
  type VfWaitingReason,
} from '../endpoints';
import { useVfItemDrawer } from './useVfItemDrawer';
import { reviewRowLabels } from '../review-row-labels';


const PROJECT_MENU = 'log-model-project';
const PAGE_LIMIT = 50;
const STACKS = ['queue'] as const;
const linkClass = 'min-w-0 text-accent-primary hover:underline';

const waitingReasonBadgeMeta: Record<VfWaitingReason, { tone: 'neutral' | 'warning'; Icon: typeof Clock3 }> = {
  undecided: { tone: 'neutral', Icon: Clock3 },
  binding_changed: { tone: 'warning', Icon: AlertTriangle },
};

function WaitingReasonBadge({ reason }: { reason: VfWaitingReason }) {
  const m = useMessages(messages);
  const { tone, Icon } = waitingReasonBadgeMeta[reason];
  return (
    <StatusBadge tone={tone}>
      <Icon className="size-3" aria-hidden />
      {m(WAITING_REASON_KEY[reason])}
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
  const m = useMessages(messages);
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger density="compact" aria-label={m('sort')} className="w-auto">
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

const QUEUE_SIZE: Record<Lang, { item: number; waitingReason: number }> = {
  ko: { item: 132, waitingReason: 172 },
  en: { item: 156, waitingReason: 216 },
};

const rowId = (row: Pick<VfMyQueueRow, 'requestId' | 'itemId'>) => `${row.requestId}:${row.itemId}`;

export default function MyQueuePage(_props: PageProps) {
  const { resolveLink } = usePlatform();
  const { lang } = useI18n();
  const m = useMessages(messages);
  const title = m('title');
  const [order, setOrder] = useState<VfMyQueueOrder>('oldest');
  const list = useProtectedCursorList(vfMyQueue, {
    stacks: STACKS,
    empty: EMPTY_RESPONSE,
    // Sent decisions and issue writes invalidate the VF read even after their drawer generation ends.
    alsoInvalidatedBy: VF_MY_QUEUE_INVALIDATED_BY,
    params: ({ queue: cursor }) => ({ order, limit: PAGE_LIMIT, ...(cursor ? { cursor } : {}) }),
  });
  const cursor = list.cursor.queue;
  const answered = list.status === 'answered' ? list.data : null;
  const itemLabels = useMemo(
    () => reviewRowLabels(answered?.rows ?? [], { lang }),
    [answered, lang],
  );
  const listSettled = list.status !== 'loading' && list.status !== 'idle';
  const vfRows = useMemo<InPlaceDetailRows | null>(
    () => (listSettled ? { queue: answered?.rows.map(rowId) ?? [] } : null),
    [listSettled, answered],
  );
  const vfItem = useVfItemDrawer({ refresh: list.retry, rows: vfRows });
  const { itemControl } = vfItem;

  const handleOrderChange = (value: string) => {
    const match = VF_MY_QUEUE_ORDERS.find(option => option === value);
    if (match) setOrder(match);
  };

  const roundLink = useCallback((
    row: VfMyQueueRow,
    label: ReactNode,
    target: 'round' | 'item',
    { ariaLabel, wrap = false }: { ariaLabel?: string; wrap?: boolean } = {},
  ) => {
    const link = resolveLink(PROJECT_MENU, {
      params: { projectId: row.projectId },
      page: {
        round: row.roundId,
        stage: target === 'item' ? 'review' : 'validate',
        view: target === 'item' ? 'vf-review' : 'verify',
        request: row.requestId,
        attempt: row.attemptId,
        ...(target === 'item' ? { vfItem: row.itemId } : {}),
      },
      returnTo: true,
    });
    if (!(link.kind === 'link' && link.allowed)) return label;
    const control = target === 'item'
      ? itemControl('queue', rowId(row), { projectId: row.projectId, roundId: row.roundId, requestId: row.requestId, attemptId: row.attemptId, itemId: row.itemId })
      : {};
    return <PlatformLink className={wrap ? linkClass : `${linkClass} truncate`} href={link.href} aria-label={ariaLabel} {...control}>{label}</PlatformLink>;
  }, [resolveLink, itemControl]);

  const columns = useMemo<PlatformColumn<VfMyQueueRow>[]>(() => [
    {
      id: 'round',
      header: m('round'),
      size: 210,
      sortable: false,
      cell: row => (
        <span className="min-w-0">
          {roundLink(row, <><span className="font-mono text-xs">{row.modelCode}</span> · {m('roundNumber', { seq: row.roundSeq })}</>, 'round')}
          {` · ${m('roundCount', { count: row.roundPendingCount })}`}
        </span>
      ),
    },
    {
      id: 'item',
      header: m('item'),
      size: QUEUE_SIZE[lang].item,
      sortable: false,
      cell: row => {
        const plainItem = shortId(row.itemId);
        const { itemText, requestSuffix, collisionSuffix = '' } = itemLabels.get(row) ?? { itemText: row.title ?? plainItem, requestSuffix: '' };
        const suffix = requestSuffix + collisionSuffix;
        const wrap = itemText !== plainItem || Boolean(suffix);
        return <span className={wrap ? 'min-w-0 whitespace-normal wrap-anywhere' : 'min-w-0'}>
          {roundLink(row, <><span className="font-mono text-xs" title={row.itemId}>{itemText}</span>{suffix}</>, 'item', {
            ariaLabel: m('openItem', { itemId: itemText + suffix }), wrap,
          })}
        </span>;
      },
    },
    {
      id: 'kind',
      header: m('kind'),
      size: 112,
      sortable: false,
      cell: row => m(REVIEW_KIND_KEY[row.reviewKind]),
    },
    {
      id: 'waitingReason',
      header: m('waitingReason'),
      size: QUEUE_SIZE[lang].waitingReason,
      sortable: false,
      cell: row => <WaitingReasonBadge reason={row.waitingReason} />,
    },
    {
      id: 'waitingSince',
      header: m('waitingSince'),
      size: 164,
      sortable: false,
      cell: row => <WaitingTime at={row.waitingSince} />,
    },
  ], [roundLink, m, lang, itemLabels]);

  const orderOptions = useMemo(
    () => VF_MY_QUEUE_ORDERS.map((id): [VfMyQueueOrder, string] => [id, m(ORDER_OPTION_KEY[id])]),
    [m],
  );

  const regionRef = useRef<HTMLDivElement>(null);
  const watchRegion = useDetachFocusFallback(() => {
    regionRef.current?.focus({ preventScroll: true });
  }, { mode: 'region' });

  function renderContent() {
    if (list.status === 'idle') return null;
    if (list.status === 'error') {
      return <OutcomeView response={list.response} onRetry={list.retry} compact>{() => null}</OutcomeView>;
    }
    const data = list.status === 'answered' ? list.data : null;
    if (data && data.total === 0) {
      return (
        <StateMessage
          icon={<Inbox className="size-4" aria-hidden />}
          title={m('emptyTitle')}
          body={m('emptyBody')}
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
          activeRowId={vfItem.activeRowId('queue')}
          rows={data?.rows ?? []}
          rowsLoading={list.status === 'loading'}
          withholdRowsWhileLoading
          columns={columns}
          pageControls={controls}
          filterKey={JSON.stringify([order, cursor ?? null])}
            preferenceKey="log-my-queue"
            externalPagination={data ? {
              summary: m('pageSummary', { total: data.total, page: list.page.queue }),
              controls: (
                <div className="flex items-center justify-end gap-2 text-xs">
                  <Button
                    type="button"
                    variant="secondary"
                    size="toolbar"
                    disabled={!cursor}
                    onClick={() => list.prev('queue')}
                  >
                    {m('previous')}
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="toolbar"
                    disabled={!data.nextCursor}
                    onClick={() => { if (data.nextCursor) list.next('queue', data.nextCursor); }}
                  >
                    {m('next')}
                  </Button>
                </div>
              ),
            } : undefined}
          />
      </div>
    );
  }

  return (
    <PlatformPage title={title} description={m('scope')} layout="flow">
      <div ref={node => { regionRef.current = node; watchRegion(node); }} role="region" aria-label={title} tabIndex={-1} className="grid min-w-0 grid-cols-1 gap-4 break-keep outline-none">
        {list.status === 'denied' ? (
          <DeniedNotice />
        ) : (
          <div className="grid min-w-0 grid-cols-1 gap-4 break-keep" data-testid="vf-my-queue">
            {list.status === 'answered' && list.cursorReset ? <Callout size="compact" tone="blue" title={m('cursorReset')}>{null}</Callout> : null}
            {renderContent()}
          </div>
        )}
      </div>
      {vfItem.view}
    </PlatformPage>
  );
}

/**
 * The denial as the shell draws a menu denial (L-03, #3764): the same card, «권한 요청» and «홈으로». The request names this menu, so the
 * app fills it from the menu's `requiredCapability` declaration (the decide capability) and carries this screen's address. Without the app's request slot the card keeps the wording that names the permission to ask for.
 */
function DeniedNotice() {
  const { lang, t } = useI18n();
  const m = useMessages(messages);
  const { registry, resolveLink, route } = usePlatform();
  const slot = useAccessRequestSlot();
  const home = registry.platformHome ? resolveLink(registry.platformHome.id) : null;
  const exit = home?.allowed
    ? <Button asChild size="sm" variant="secondary"><PlatformLink href={home.href}>{t('goToHome')}</PlatformLink></Button>
    : null;
  const card = { layout: 'card', headingLevel: 2, announceBody: true, lang, category: m('deniedTitle'), exitAction: exit } as const;
  if (!slot) return <PermissionBlockedPanel {...card} state="blocked_not_requestable" description={m('deniedBody')} requestStatus="not-requestable" />;
  const menu = route?.menu;
  const permission = menu && menu.module === undefined ? menu.permission : MY_QUEUE_PERMISSION;
  return <AccessRequestEntry kind="link" slot={slot} emphasis="primary" target={{ kind: 'permission', permission }}
    renderPendingAction={href => href === null ? null : <Button asChild size="sm" variant="secondary"><PlatformLink href={href}>{t('accessRequestViewMine')}</PlatformLink></Button>}>
    {(state, action, request) => {
      const unavailable = state.requestHref === null && !state.pending;
      // No request can be made, but a direct grant (the app's slot decides who may) stays on the card: `action` then holds only that link.
      // While the read checks or after it failed the card says so; with a form link it asks for the request itself.
      let description = request.readMessage;
      if (description === undefined && !state.pending) description = m(typeof state.requestHref === 'string' ? 'deniedRequestBody' : 'deniedBody');
      let requestStatus: 'none' | 'pending' | 'not-requestable' = 'none';
      if (unavailable) requestStatus = 'not-requestable';
      else if (state.pending) requestStatus = 'pending';
      return <PermissionBlockedPanel {...card} state={unavailable ? 'blocked_not_requestable' : 'request_access'}
        description={description} missing={state.missing} requiredRole={state.requiredRole}
        requestStatus={requestStatus} requestAction={unavailable && state.grantHref === undefined ? null : action} />;
    }}
  </AccessRequestEntry>;
}
