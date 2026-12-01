import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, type ReactNode } from 'react';
import { AlertTriangle, Check, Inbox, Minus } from 'lucide-react';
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
  vfDefects,
  VF_DEFECTS_ORDERS,
  VF_DEFECTS_PERIODS,
  type VfApplyState,
  type VfDefectRow,
  type VfDefectsOrder,
  type VfDefectsParams,
  type VfDefectsPeriod,
  type VfDefectsResponse,
  type VfQueueRowBase,
  type VfReconfirmRow,
} from '../endpoints';

const ROUND_MENU = 'log-model-round';
const PAGE_LIMIT = 50;
const CURSOR_INVALID = 'cursor_invalid';
const linkClass = 'min-w-0 truncate text-accent-primary hover:underline';

type BrowseState = {
  /** Selected model id. Its label comes only from the current response's `modelCounts` (#3427 F2). */
  modelId: string | null;
  period: VfDefectsPeriod;
  order: VfDefectsOrder;
  cursors: string[];
  reconfirmCursors: string[];
  read: number;
  denied: boolean;
  cursorResetNotice: boolean;
};

type BrowseEvent =
  | { type: 'model'; modelId: string | null }
  | { type: 'period'; period: VfDefectsPeriod }
  | { type: 'order'; order: VfDefectsOrder }
  | { type: 'resetFilters' }
  | { type: 'defectsNext'; cursor: string }
  | { type: 'defectsPrev' }
  | { type: 'reconfirmNext'; cursor: string }
  | { type: 'reconfirmPrev' }
  | { type: 'denied'; read: number }
  | { type: 'cursorInvalid'; read: number }
  | { type: 'retry' };

const initialBrowse: BrowseState = {
  modelId: null,
  period: 'all',
  order: 'newest',
  cursors: [],
  reconfirmCursors: [],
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
    case 'model':
      return { ...state, modelId: event.modelId, cursors: [], reconfirmCursors: [], cursorResetNotice: false, read: state.read + 1 };
    case 'period':
      return { ...state, period: event.period, cursors: [], reconfirmCursors: [], cursorResetNotice: false, read: state.read + 1 };
    case 'order':
      return { ...state, order: event.order, cursors: [], reconfirmCursors: [], cursorResetNotice: false, read: state.read + 1 };
    case 'resetFilters':
      return { ...state, modelId: null, period: 'all', cursors: [], reconfirmCursors: [], cursorResetNotice: false, read: state.read + 1 };
    case 'defectsNext':
      return { ...state, cursors: [...state.cursors, event.cursor], cursorResetNotice: false, read: state.read + 1 };
    case 'defectsPrev':
      return state.cursors.length > 0
        ? { ...state, cursors: state.cursors.slice(0, -1), cursorResetNotice: false, read: state.read + 1 }
        : state;
    case 'reconfirmNext':
      return { ...state, reconfirmCursors: [...state.reconfirmCursors, event.cursor], cursorResetNotice: false, read: state.read + 1 };
    case 'reconfirmPrev':
      return state.reconfirmCursors.length > 0
        ? { ...state, reconfirmCursors: state.reconfirmCursors.slice(0, -1), cursorResetNotice: false, read: state.read + 1 }
        : state;
    case 'cursorInvalid':
      return event.read === state.read
        ? { ...state, cursors: [], reconfirmCursors: [], cursorResetNotice: true, read: state.read + 1 }
        : state;
  }
}

const applyBadgeMeta: Record<VfApplyState, { tone: 'success' | 'warning' | 'neutral'; Icon: typeof Check }> = {
  applied: { tone: 'success', Icon: Check },
  changed: { tone: 'warning', Icon: AlertTriangle },
  unapplied: { tone: 'neutral', Icon: Minus },
};

function ApplyBadge({ state }: { state: VfApplyState }) {
  const { tone, Icon } = applyBadgeMeta[state];
  return (
    <StatusBadge tone={tone}>
      <Icon className="size-3" aria-hidden />
      {copy.applyState[state]}
    </StatusBadge>
  );
}

function DefectTime({ at }: { at: string }) {
  const time = useTimeNotation();
  return <time dateTime={at} className="whitespace-nowrap tabular-nums">{time.list(at)}</time>;
}

function ToolbarSelect({ label, value, options, onChange }: {
  label: string;
  value: string;
  options: readonly (readonly [string, string])[];
  onChange(value: string): void;
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger density="compact" aria-label={label} className="w-auto">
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

type DefectsReadProps = {
  params: VfDefectsParams;
  paged: boolean;
  /** Shown only together with an answered response, never beside the loading or error state. */
  notice: ReactNode;
  onDenied(): void;
  onCursorInvalid(): void;
  onRetry(): void;
  children(data: VfDefectsResponse): ReactNode;
};

const EMPTY_RESPONSE: VfDefectsResponse = {
  rows: [],
  total: 0,
  nextCursor: null,
  modelCounts: [],
  reconfirm: { rows: [], total: 0, nextCursor: null, closedTotal: 0 },
};

/**
 * Protected per-instance read for `logLifecycle.vfDefects` (ADR-0181, Q7). The page keys each instance on the browse step and
 * the endpoint refresh epoch, so paging back or an invalidation never shows an earlier answer — including while the new
 * read is paused offline. No option refetches an instance's key in place.
 */
function DefectsRead({ params, paged, notice, onDenied, onCursorInvalid, onRetry, children }: DefectsReadProps) {
  const { ready, fetch } = useMenuFetch(vfDefects);
  const query = usePlatformQuery(
    signal => fetch(params, signal),
    { pageInputs: [vfDefects.id, params], enabled: ready },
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

const rowId = (row: Pick<VfQueueRowBase, 'requestId' | 'itemId'>) => `${row.requestId}:${row.itemId}`;

export default function DefectsPage(_props: PageProps) {
  const { resolveLink } = usePlatform();
  const [browse, dispatch] = useReducer(nextBrowse, initialBrowse);
  const refreshEpoch = useEndpointRefreshEpoch([vfDefects.id]);

  const cursor = browse.cursors.at(-1);
  const reconfirmCursor = browse.reconfirmCursors.at(-1);
  const paged = cursor !== undefined || reconfirmCursor !== undefined;
  const filtered = browse.modelId !== null || browse.period !== 'all';

  const params = useMemo<VfDefectsParams>(() => ({
    ...(browse.modelId ? { modelId: browse.modelId } : {}),
    period: browse.period,
    order: browse.order,
    limit: PAGE_LIMIT,
    ...(cursor ? { cursor } : {}),
    ...(reconfirmCursor ? { reconfirmCursor } : {}),
  }), [browse.modelId, browse.period, browse.order, cursor, reconfirmCursor]);

  const handleDenied = useCallback(() => dispatch({ type: 'denied', read: browse.read }), [browse.read]);
  const handleCursorInvalid = useCallback(() => dispatch({ type: 'cursorInvalid', read: browse.read }), [browse.read]);
  const handleRetry = useCallback(() => dispatch({ type: 'retry' }), []);

  const roundLink = useCallback((
    row: VfQueueRowBase,
    label: ReactNode,
    target: 'round' | 'item' | 'issue',
    ariaLabel?: string,
  ) => {
    const link = resolveLink(ROUND_MENU, {
      params: { projectId: row.projectId, roundId: row.roundId },
      page: {
        request: row.requestId,
        attempt: row.attemptId,
        ...(target === 'item' ? { vfItem: row.itemId } : {}),
        ...(target === 'issue' && row.validationIssueId ? { issue: row.validationIssueId } : {}),
      },
    });
    return link.kind === 'link' && link.allowed
      ? <PlatformLink className={linkClass} href={link.href} aria-label={ariaLabel}>{label}</PlatformLink>
      : label;
  }, [resolveLink]);

  const defectColumns = useMemo<PlatformColumn<VfDefectRow>[]>(() => [
    {
      id: 'round',
      header: copy.round,
      size: 164,
      sortable: false,
      cell: row => (
        <span className="min-w-0">
          {roundLink(row, <><span className="font-mono text-xs">{row.modelCode}</span> · Round {row.roundSeq}</>, 'round')}
        </span>
      ),
    },
    {
      id: 'item',
      header: copy.item,
      size: 108,
      sortable: false,
      cell: row => (
        <span className="min-w-0">
          {roundLink(row, <span className="font-mono text-xs">{row.itemId}</span>, 'item', copy.openItem(row.itemId))}
        </span>
      ),
    },
    {
      id: 'reason',
      header: copy.reason,
      size: 224,
      sortable: false,
      cell: row => <span className="block min-w-0 truncate" title={row.reason}>{row.reason}</span>,
    },
    {
      id: 'sw',
      header: copy.software,
      size: 68,
      sortable: false,
      cell: row => row.softwareLabel ?? copy.noneValue,
    },
    {
      id: 'applied',
      header: copy.applied,
      size: 112,
      sortable: false,
      cell: row => <ApplyBadge state={row.applyState} />,
    },
    {
      id: 'actor',
      header: copy.confirmedBy,
      size: 96,
      sortable: false,
      cell: row => row.confirmation.actor.displayName || copy.unknownActor,
    },
    {
      id: 'at',
      header: copy.confirmedAt,
      size: 142,
      sortable: false,
      cell: row => <DefectTime at={row.confirmation.recordedAt} />,
    },
    {
      id: 'issue',
      header: copy.issue,
      size: 100,
      sortable: false,
      cell: row => row.validationIssueId ? roundLink(row, copy.viewIssue, 'issue') : copy.noneValue,
    },
  ], [roundLink]);

  const reconfirmColumns = useMemo<PlatformColumn<VfReconfirmRow>[]>(() => [
    {
      id: 'round',
      header: copy.round,
      size: 164,
      sortable: false,
      cell: row => (
        <span className="min-w-0">
          {roundLink(row, <><span className="font-mono text-xs">{row.modelCode}</span> · Round {row.roundSeq}</>, 'round')}
        </span>
      ),
    },
    {
      id: 'item',
      header: copy.item,
      size: 108,
      sortable: false,
      cell: row => (
        <span className="min-w-0">
          {roundLink(row, <span className="font-mono text-xs">{row.itemId}</span>, 'item', copy.openItem(row.itemId))}
        </span>
      ),
    },
    {
      id: 'status',
      header: copy.reconfirmStatus,
      size: 100,
      sortable: false,
      cell: row => (
        <StatusBadge tone={row.roundClosed ? 'neutral' : 'warning'}>
          {row.roundClosed ? copy.reconfirmReadOnly : copy.reconfirmPending}
        </StatusBadge>
      ),
    },
    {
      id: 'reason',
      header: copy.reason,
      size: 212,
      sortable: false,
      cell: row => <span className="block min-w-0 truncate" title={row.reason}>{row.reason}</span>,
    },
    {
      id: 'sw',
      header: copy.software,
      size: 68,
      sortable: false,
      cell: row => row.softwareLabel ?? copy.noneValue,
    },
    {
      id: 'applied',
      header: copy.applied,
      size: 112,
      sortable: false,
      cell: row => <ApplyBadge state={row.applyState} />,
    },
    {
      id: 'actor',
      header: copy.previousConfirmedBy,
      size: 96,
      sortable: false,
      cell: row => row.previousDecision.actor.displayName || copy.unknownActor,
    },
    {
      id: 'at',
      header: copy.previousConfirmedAt,
      size: 142,
      sortable: false,
      cell: row => <DefectTime at={row.previousDecision.recordedAt} />,
    },
  ], [roundLink]);

  const periodOptions = useMemo(
    () => VF_DEFECTS_PERIODS.map((id): [string, string] => [id, copy.periodOption[id]]),
    [],
  );
  const orderOptions = useMemo(
    () => VF_DEFECTS_ORDERS.map((id): [string, string] => [id, copy.orderOption[id]]),
    [],
  );

  return (
    <PlatformPage title={copy.title} description={copy.scope} layout="flow">
      {browse.denied ? (
        <Callout
          size="compact"
          tone="red"
          title={copy.denied}
          action={<Button type="button" variant="secondary" size="toolbar" onClick={handleRetry}>{copy.retry}</Button>}
        >
          {null}
        </Callout>
      ) : (
        <div className="grid min-w-0 grid-cols-1 gap-4 break-keep" data-testid="vf-defects-queue">
          <DefectsRead
            key={`${browse.read}:${refreshEpoch}`}
            params={params}
            paged={paged}
            notice={browse.cursorResetNotice ? <Callout size="compact" tone="blue" title={copy.cursorReset}>{null}</Callout> : null}
            onDenied={handleDenied}
            onCursorInvalid={handleCursorInvalid}
            onRetry={handleRetry}
          >
            {data => {
              const selectedAbsent = browse.modelId !== null && !data.modelCounts.some(m => m.modelId === browse.modelId);
              const modelOptions: [string, string][] = [
                ['all', copy.allModels],
                ...(browse.modelId !== null && selectedAbsent ? [[browse.modelId, copy.selectedModelEmpty] as [string, string]] : []),
                ...data.modelCounts.map((m): [string, string] => [m.modelId, copy.modelOption(m.modelCode, m.count)]),
              ];
              const handleModelChange = (value: string) => {
                dispatch({ type: 'model', modelId: value === 'all' ? null : value });
              };
              const handlePeriodChange = (value: string) => {
                const match = VF_DEFECTS_PERIODS.find(option => option === value);
                if (match) dispatch({ type: 'period', period: match });
              };
              const handleOrderChange = (value: string) => {
                const match = VF_DEFECTS_ORDERS.find(option => option === value);
                if (match) dispatch({ type: 'order', order: match });
              };

              const controls = (
                <div className="flex min-w-0 flex-wrap items-center gap-2" role="group" aria-label={copy.title}>
                  <ToolbarSelect label={copy.model} value={browse.modelId ?? 'all'} options={modelOptions} onChange={handleModelChange} />
                  <ToolbarSelect label={copy.period} value={browse.period} options={periodOptions} onChange={handlePeriodChange} />
                  <ToolbarSelect label={copy.sort} value={browse.order} options={orderOptions} onChange={handleOrderChange} />
                  {data.reconfirm.total > 0 ? (
                    <span className="flex flex-wrap items-center gap-1.5 text-xs text-text-secondary">
                      {copy.reconfirmHeading(data.reconfirm.total)}
                      {data.reconfirm.rows.map(row => (
                        <span key={rowId(row)}>
                          {roundLink(row, row.itemId, 'item', copy.openItem(row.itemId))}
                        </span>
                      ))}
                    </span>
                  ) : null}
                </div>
              );

              if (data.total === 0 && data.reconfirm.total === 0 && !filtered) {
                return <StateMessage icon={<Inbox className="size-4" aria-hidden />} title={copy.emptyDefects} />;
              }

              return (
                <>
                  {data.total === 0 ? (
                    <div className="grid min-w-0 grid-cols-1 gap-3">
                      {controls}
                      <StateMessage
                        icon={<Inbox className="size-4" aria-hidden />}
                        title={copy.emptyDefects}
                        action={filtered ? (
                          <Button type="button" variant="secondary" size="toolbar" onClick={() => dispatch({ type: 'resetFilters' })}>
                            {copy.resetFilters}
                          </Button>
                        ) : undefined}
                      />
                    </div>
                  ) : (
                    <div className="grid min-w-0 grid-cols-1" data-testid="vf-defects-table">
                      <PlatformDataTable
                        title={copy.title}
                        hideTitle
                        ariaLabel={copy.title}
                        getRowId={rowId}
                        rows={data.rows}
                        columns={defectColumns}
                        pageControls={controls}
                        filterKey={JSON.stringify([browse.modelId, browse.period, browse.order, cursor ?? null])}
                        preferenceKey="log-defects"
                        externalPagination={{
                          summary: copy.pageSummary(data.total, browse.cursors.length + 1),
                          controls: (
                            <div className="flex items-center justify-end gap-2 text-xs">
                              <Button
                                type="button"
                                variant="secondary"
                                size="toolbar"
                                disabled={!cursor}
                                onClick={() => dispatch({ type: 'defectsPrev' })}
                              >
                                {copy.previous}
                              </Button>
                              <Button
                                type="button"
                                variant="secondary"
                                size="toolbar"
                                disabled={!data.nextCursor}
                                onClick={() => { if (data.nextCursor) dispatch({ type: 'defectsNext', cursor: data.nextCursor }); }}
                              >
                                {copy.next}
                              </Button>
                            </div>
                          ),
                        }}
                      />
                    </div>
                  )}

                  {data.reconfirm.total > 0 ? (
                    <section
                      className="grid min-w-0 grid-cols-1 gap-2"
                      aria-label={copy.reconfirmHeading(data.reconfirm.total)}
                      data-testid="vf-defects-reconfirm"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-sm font-semibold text-text-primary">
                          {copy.reconfirmHeading(data.reconfirm.total)}
                        </h2>
                        {data.reconfirm.closedTotal > 0 ? (
                          <span className="text-xs text-text-secondary">
                            {copy.reconfirmClosedCount(data.reconfirm.closedTotal)}
                          </span>
                        ) : null}
                      </div>
                      <PlatformDataTable
                        title={copy.reconfirmHeading(data.reconfirm.total)}
                        hideTitle
                        ariaLabel={copy.reconfirmHeading(data.reconfirm.total)}
                        getRowId={rowId}
                        rows={data.reconfirm.rows}
                        columns={reconfirmColumns}
                        filterKey={JSON.stringify([browse.modelId, browse.period, browse.order, reconfirmCursor ?? null])}
                        preferenceKey="log-defects-reconfirm"
                        externalPagination={{
                          summary: copy.pageSummary(data.reconfirm.total, browse.reconfirmCursors.length + 1),
                          controls: (
                            <div className="flex items-center justify-end gap-2 text-xs">
                              <Button
                                type="button"
                                variant="secondary"
                                size="toolbar"
                                disabled={!reconfirmCursor}
                                onClick={() => dispatch({ type: 'reconfirmPrev' })}
                              >
                                {copy.previous}
                              </Button>
                              <Button
                                type="button"
                                variant="secondary"
                                size="toolbar"
                                disabled={!data.reconfirm.nextCursor}
                                onClick={() => {
                                  if (data.reconfirm.nextCursor) dispatch({ type: 'reconfirmNext', cursor: data.reconfirm.nextCursor });
                                }}
                              >
                                {copy.next}
                              </Button>
                            </div>
                          ),
                        }}
                      />
                    </section>
                  ) : null}
                </>
              );
            }}
          </DefectsRead>
        </div>
      )}
    </PlatformPage>
  );
}
