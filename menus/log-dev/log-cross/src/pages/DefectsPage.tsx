import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { AlertTriangle, Check, Inbox, Minus } from 'lucide-react';
import { PlatformDataTable, PlatformPage, StateMessage, type PlatformColumn } from '@ap/components';
import {
  PlatformLink,
  useCursorPaging,
  usePlatform,
  useProtectedCursorRead,
  useTimeNotation,
  type CursorPaging,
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
const linkClass = 'min-w-0 truncate text-accent-primary hover:underline';

type Filters = {
  /** Selected model id. Its label comes only from the current response's `modelCounts` (#3427 F2). */
  modelId: string | null;
  period: VfDefectsPeriod;
  order: VfDefectsOrder;
};

const initialFilters: Filters = { modelId: null, period: 'all', order: 'newest' };

/** Two independently paged lists in one response: confirmed defects and the reconfirm section. */
const STACKS = ['defects', 'reconfirm'] as const;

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
  paging: CursorPaging<(typeof STACKS)[number]>;
  /** Shown only together with an answered response, never beside the loading or error state. */
  notice: ReactNode;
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
 * Protected per-instance read for `logLifecycle.vfDefects` (ADR-0181, Q7). The page keys each instance on `paging.readKey`,
 * so paging back or an invalidation never shows an earlier answer — including while the new read is paused offline. No
 * option refetches an instance's key in place.
 */
function DefectsRead({ params, paging, notice, children }: DefectsReadProps) {
  const read = useProtectedCursorRead(vfDefects, params, paging, { empty: EMPTY_RESPONSE });
  if (read.status === 'denied' || read.status === 'restarting') return null;
  if (read.status === 'loading') return <p role="status" className="text-sm text-text-secondary">{copy.loading}</p>;
  if (read.status === 'error') {
    return (
      <Callout
        size="compact"
        tone="red"
        title={copy.loadError}
        action={<Button type="button" variant="secondary" size="toolbar" onClick={paging.retry}>{copy.retry}</Button>}
      >
        {null}
      </Callout>
    );
  }
  return <>{notice}{children(read.data)}</>;
}

const rowId = (row: Pick<VfQueueRowBase, 'requestId' | 'itemId'>) => `${row.requestId}:${row.itemId}`;

export default function DefectsPage(_props: PageProps) {
  const { resolveLink } = usePlatform();
  const [filters, setFilters] = useState<Filters>(initialFilters);
  const paging = useCursorPaging(STACKS, { endpointIds: [vfDefects.id] });
  const { restart } = paging;
  const changeFilters = useCallback((change: Partial<Filters>) => {
    setFilters(current => ({ ...current, ...change }));
    restart();
  }, [restart]);

  const { defects: cursor, reconfirm: reconfirmCursor } = paging.cursor;
  const filtered = filters.modelId !== null || filters.period !== 'all';

  const params = useMemo<VfDefectsParams>(() => ({
    ...(filters.modelId ? { modelId: filters.modelId } : {}),
    period: filters.period,
    order: filters.order,
    limit: PAGE_LIMIT,
    ...(cursor ? { cursor } : {}),
    ...(reconfirmCursor ? { reconfirmCursor } : {}),
  }), [filters.modelId, filters.period, filters.order, cursor, reconfirmCursor]);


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
      {paging.denied ? (
        <Callout
          size="compact"
          tone="red"
          title={copy.denied}
          action={<Button type="button" variant="secondary" size="toolbar" onClick={paging.retry}>{copy.retry}</Button>}
        >
          {null}
        </Callout>
      ) : (
        <div className="grid min-w-0 grid-cols-1 gap-4 break-keep" data-testid="vf-defects-queue">
          <DefectsRead
            key={paging.readKey}
            params={params}
            paging={paging}
            notice={paging.cursorResetNotice ? <Callout size="compact" tone="blue" title={copy.cursorReset}>{null}</Callout> : null}
          >
            {data => {
              const selectedAbsent = filters.modelId !== null && !data.modelCounts.some(m => m.modelId === filters.modelId);
              const modelOptions: [string, string][] = [
                ['all', copy.allModels],
                ...(filters.modelId !== null && selectedAbsent ? [[filters.modelId, copy.selectedModelEmpty] as [string, string]] : []),
                ...data.modelCounts.map((m): [string, string] => [m.modelId, copy.modelOption(m.modelCode, m.count)]),
              ];
              const handleModelChange = (value: string) => {
                changeFilters({ modelId: value === 'all' ? null : value });
              };
              const handlePeriodChange = (value: string) => {
                const match = VF_DEFECTS_PERIODS.find(option => option === value);
                if (match) changeFilters({ period: match });
              };
              const handleOrderChange = (value: string) => {
                const match = VF_DEFECTS_ORDERS.find(option => option === value);
                if (match) changeFilters({ order: match });
              };

              const controls = (
                <div className="flex min-w-0 flex-wrap items-center gap-2" role="group" aria-label={copy.title}>
                  <ToolbarSelect label={copy.model} value={filters.modelId ?? 'all'} options={modelOptions} onChange={handleModelChange} />
                  <ToolbarSelect label={copy.period} value={filters.period} options={periodOptions} onChange={handlePeriodChange} />
                  <ToolbarSelect label={copy.sort} value={filters.order} options={orderOptions} onChange={handleOrderChange} />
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
                          <Button type="button" variant="secondary" size="toolbar" onClick={() => changeFilters({ modelId: null, period: 'all' })}>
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
                        filterKey={JSON.stringify([filters.modelId, filters.period, filters.order, cursor ?? null])}
                        preferenceKey="log-defects"
                        externalPagination={{
                          summary: copy.pageSummary(data.total, paging.page.defects),
                          controls: (
                            <div className="flex items-center justify-end gap-2 text-xs">
                              <Button
                                type="button"
                                variant="secondary"
                                size="toolbar"
                                disabled={!cursor}
                                onClick={() => paging.prev('defects')}
                              >
                                {copy.previous}
                              </Button>
                              <Button
                                type="button"
                                variant="secondary"
                                size="toolbar"
                                disabled={!data.nextCursor}
                                onClick={() => { if (data.nextCursor) paging.next('defects', data.nextCursor); }}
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
                        filterKey={JSON.stringify([filters.modelId, filters.period, filters.order, reconfirmCursor ?? null])}
                        preferenceKey="log-defects-reconfirm"
                        externalPagination={{
                          summary: copy.pageSummary(data.reconfirm.total, paging.page.reconfirm),
                          controls: (
                            <div className="flex items-center justify-end gap-2 text-xs">
                              <Button
                                type="button"
                                variant="secondary"
                                size="toolbar"
                                disabled={!reconfirmCursor}
                                onClick={() => paging.prev('reconfirm')}
                              >
                                {copy.previous}
                              </Button>
                              <Button
                                type="button"
                                variant="secondary"
                                size="toolbar"
                                disabled={!data.reconfirm.nextCursor}
                                onClick={() => {
                                  if (data.reconfirm.nextCursor) paging.next('reconfirm', data.reconfirm.nextCursor);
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
