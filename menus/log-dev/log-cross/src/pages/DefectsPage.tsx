import { disambiguateLabels, labelComparisonKey, personFallbackLabel, shortId, shortestUniqueIdSuffix } from '@ap/contracts';
import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, Check, Inbox, Minus } from 'lucide-react';
import { OutcomeView, PlatformDataTable, PlatformPage, StateMessage, type InPlaceDetailRows, type PlatformColumn } from '@ap/components';
import {
  PlatformLink,
  usePlatform,
  useI18n,
  useMessages,
  useProtectedCursorList,
  useTimeNotation,
  type Lang,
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
  useDetachFocusFallback,
} from '@ap/ui';
import { APPLY_STATE_KEY, messages, ORDER_OPTION_KEY, PERIOD_OPTION_KEY } from '../messages';
import {
  vfDefects,
  VF_DEFECTS_ORDERS,
  VF_DEFECTS_PERIODS,
  type VfApplyState,
  type VfDefectRow,
  type VfDefectsOrder,
  type VfDefectsPeriod,
  type VfDefectsResponse,
  type VfQueueRowBase,
  type VfReconfirmRow,
} from '../endpoints';
import { useVfItemDrawer } from './useVfItemDrawer';


const PROJECT_MENU = 'log-model-project';
const PAGE_LIMIT = 50;
const STACKS = ['defects', 'reconfirm'] as const;
const linkClass = 'min-w-0 text-accent-primary hover:underline';

type Filters = {
  /** The selected model label comes from the current response's `modelCounts` (#3427 F2). */
  modelId: string | null;
  period: VfDefectsPeriod;
  order: VfDefectsOrder;
};

const initialFilters: Filters = { modelId: null, period: 'all', order: 'newest' };

const applyBadgeMeta: Record<VfApplyState, { tone: 'success' | 'warning' | 'neutral'; Icon: typeof Check }> = {
  applied: { tone: 'success', Icon: Check },
  changed: { tone: 'warning', Icon: AlertTriangle },
  unapplied: { tone: 'neutral', Icon: Minus },
};

function ApplyBadge({ state }: { state: VfApplyState }) {
  const m = useMessages(messages);
  const { tone, Icon } = applyBadgeMeta[state];
  return (
    <StatusBadge tone={tone}>
      <Icon className="size-3" aria-hidden />
      {m(APPLY_STATE_KEY[state])}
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

const EMPTY_RESPONSE: VfDefectsResponse = {
  rows: [],
  total: 0,
  nextCursor: null,
  modelCounts: [],
  reconfirm: { rows: [], total: 0, nextCursor: null, closedTotal: 0 },
};

const DEFECT_SIZE: Record<Lang, { item: number; reason: number; applied: number; actor: number; issue: number }> = {
  ko: { item: 108, reason: 224, applied: 112, actor: 96, issue: 100 },
  en: { item: 152, reason: 166, applied: 168, actor: 118, issue: 124 },
};

const RECONFIRM_SIZE: Record<Lang, { item: number; status: number; reason: number; applied: number; actor: number; at: number }> = {
  ko: { item: 108, status: 100, reason: 212, applied: 112, actor: 96, at: 142 },
  en: { item: 152, status: 134, reason: 130, applied: 168, actor: 148, at: 148 },
};

const rowId = (row: Pick<VfQueueRowBase, 'requestId' | 'itemId'>) => `${row.requestId}:${row.itemId}`;

function duplicateItemLabels(rows: readonly VfQueueRowBase[]) {
  const byLabel = new Map<string, VfQueueRowBase[]>();
  for (const row of rows) {
    const label = labelComparisonKey(row.title ?? shortId(row.itemId));
    const group = byLabel.get(label) ?? [];
    group.push(row);
    byLabel.set(label, group);
  }

  const titlePairs = new Set(rows.flatMap(row => row.title === undefined ? [] : [JSON.stringify([row.itemId, row.title])]));
  const itemLabels = disambiguateLabels(
    rows.map(row => ({ id: row.itemId, text: row.title ?? shortId(row.itemId) })),
    {
      suffix: shortestUniqueIdSuffix,
      shouldSuffix: entry => titlePairs.has(JSON.stringify([entry.id, entry.text])),
    },
  );

  const labels = new Map<string, string>();
  const occupied = new Set(byLabel.keys());
  const requestLabels = new Map<string, { row: VfQueueRowBase; label: string }>();
  rows.forEach((row, index) => {
    const group = byLabel.get(labelComparisonKey(row.title ?? shortId(row.itemId)));
    if (row.title === undefined || !group || group.length < 2) return;

    const itemLabel = itemLabels[index] ?? row.title;
    const repeatedItem = group.some(other => other.itemId === row.itemId && other.requestId !== row.requestId);
    if (!repeatedItem) {
      occupied.add(labelComparisonKey(itemLabel));
      labels.set(rowId(row), itemLabel);
      return;
    }
    const requestIds = new Set(group.map(other => other.requestId));
    const distinctShortRequests = new Set([...requestIds].map(id => shortId(id))).size === requestIds.size;
    const request = distinctShortRequests ? shortId(row.requestId) : row.requestId;
    requestLabels.set(`${row.itemId}:${row.requestId}`, { row, label: `${itemLabel} · ${request}` });
  });

  // View-local request qualifiers must leave the shared item labels available.
  const sorted = [...requestLabels].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
  for (const [, { row, label: candidate }] of sorted) {
    let label = candidate;
    for (let counter = 2; occupied.has(labelComparisonKey(label)); counter++) {
      label = `${candidate} · ${counter}`;
    }
    occupied.add(labelComparisonKey(label));
    labels.set(rowId(row), label);
  }
  return labels;
}

export default function DefectsPage(_props: PageProps) {
  const { resolveLink } = usePlatform();
  const { lang } = useI18n();
  const m = useMessages(messages);
  const title = m('title');
  const [filters, setFilters] = useState(initialFilters);
  const list = useProtectedCursorList(vfDefects, {
    stacks: STACKS,
    empty: EMPTY_RESPONSE,
    // Sent decisions and issue writes invalidate the VF read even after their drawer generation ends.
    alsoInvalidatedBy: ['logLifecycle.vfReviewItems'],
    params: ({ defects: cursor, reconfirm: reconfirmCursor }) => ({
      ...(filters.modelId ? { modelId: filters.modelId } : {}),
      period: filters.period,
      order: filters.order,
      limit: PAGE_LIMIT,
      ...(cursor ? { cursor } : {}),
      ...(reconfirmCursor ? { reconfirmCursor } : {}),
    }),
  });
  const { defects: cursor, reconfirm: reconfirmCursor } = list.cursor;
  const filtered = filters.modelId !== null || filters.period !== 'all';
  const answered = list.status === 'answered' ? list.data : null;
  const defectItemLabels = useMemo(() => duplicateItemLabels(answered?.rows ?? []), [answered]);
  const reconfirmItemLabels = useMemo(() => duplicateItemLabels(answered?.reconfirm.rows ?? []), [answered]);
  const listSettled = list.status !== 'loading' && list.status !== 'idle';
  const vfRows = useMemo<InPlaceDetailRows | null>(() => {
    if (!listSettled) return null;
    const reconfirm = answered?.reconfirm.rows.map(rowId) ?? [];
    return { defects: answered?.rows.map(rowId) ?? [], reconfirm, reconfirmSummary: reconfirm };
  }, [listSettled, answered]);
  const vfItem = useVfItemDrawer({ refresh: list.retry, rows: vfRows });
  const { itemControl } = vfItem;

  const roundLink = useCallback((
    row: VfQueueRowBase,
    label: ReactNode,
    target: 'round' | 'item' | 'issue',
    ariaLabel?: string,
    /** Which list the item link sits in, so a closed drawer returns focus within that list. */
    itemScope = 'defects',
    wrap = false,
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
        ...(target === 'issue' && row.validationIssueId ? { issue: row.validationIssueId } : {}),
      },
    });
    if (!(link.kind === 'link' && link.allowed)) return label;
    const control = target === 'item'
      ? itemControl(itemScope, rowId(row), { projectId: row.projectId, roundId: row.roundId, requestId: row.requestId, attemptId: row.attemptId, itemId: row.itemId })
      : {};
    return <PlatformLink className={wrap ? linkClass : `${linkClass} truncate`} href={link.href} aria-label={ariaLabel} {...control}>{label}</PlatformLink>;
  }, [resolveLink, itemControl]);

  const itemLink = useCallback((row: VfQueueRowBase, itemScope: 'defects' | 'reconfirm' | 'reconfirmSummary') => {
    const labels = itemScope === 'defects' ? defectItemLabels : reconfirmItemLabels;
    const duplicateLabel = labels.get(rowId(row));
    const label = duplicateLabel ?? row.title ?? shortId(row.itemId);
    const className = itemScope === 'reconfirmSummary' ? '' : 'font-mono text-xs';
    return roundLink(
      row,
      <span className={duplicateLabel ? `${className} wrap-anywhere` : className} title={row.itemId}>{label}</span>,
      'item',
      m('openItem', { itemId: label }),
      itemScope,
      duplicateLabel !== undefined,
    );
  }, [defectItemLabels, reconfirmItemLabels, roundLink, m]);

  const defectColumns = useMemo<PlatformColumn<VfDefectRow>[]>(() => [
    {
      id: 'round',
      header: m('round'),
      size: 164,
      sortable: false,
      cell: row => (
        <span className="min-w-0">
          {roundLink(row, <><span className="font-mono text-xs">{row.modelCode}</span> · {m('roundNumber', { seq: row.roundSeq })}</>, 'round')}
        </span>
      ),
    },
    {
      id: 'item',
      header: m('item'),
      size: DEFECT_SIZE[lang].item,
      sortable: false,
      cell: row => (
        <span className="min-w-0">
          {itemLink(row, 'defects')}
        </span>
      ),
    },
    {
      id: 'reason',
      header: m('reason'),
      size: DEFECT_SIZE[lang].reason,
      sortable: false,
      cellKind: 'longText',
    },
    {
      id: 'sw',
      header: m('software'),
      size: 68,
      sortable: false,
      cell: row => row.softwareLabel ?? m('noneValue'),
    },
    {
      id: 'applied',
      header: m('applied'),
      size: DEFECT_SIZE[lang].applied,
      sortable: false,
      cell: row => <ApplyBadge state={row.applyState} />,
    },
    {
      id: 'actor',
      header: m('confirmedBy'),
      size: DEFECT_SIZE[lang].actor,
      sortable: false,
      cell: row => personFallbackLabel({ ...row.confirmation.actor, unavailableText: m('unknownActor') }),
    },
    {
      id: 'at',
      header: m('confirmedAt'),
      size: 142,
      sortable: false,
      cell: row => <DefectTime at={row.confirmation.recordedAt} />,
    },
    {
      id: 'issue',
      header: m('issue'),
      size: DEFECT_SIZE[lang].issue,
      sortable: false,
      cell: row => row.validationIssueId ? roundLink(row, m('viewIssue'), 'issue') : m('noneValue'),
    },
  ], [itemLink, roundLink, m, lang]);

  const reconfirmColumns = useMemo<PlatformColumn<VfReconfirmRow>[]>(() => [
    {
      id: 'round',
      header: m('round'),
      size: 164,
      sortable: false,
      cell: row => (
        <span className="min-w-0">
          {roundLink(row, <><span className="font-mono text-xs">{row.modelCode}</span> · {m('roundNumber', { seq: row.roundSeq })}</>, 'round')}
        </span>
      ),
    },
    {
      id: 'item',
      header: m('item'),
      size: RECONFIRM_SIZE[lang].item,
      sortable: false,
      cell: row => (
        <span className="min-w-0">
          {itemLink(row, 'reconfirm')}
        </span>
      ),
    },
    {
      id: 'status',
      header: m('reconfirmStatus'),
      size: RECONFIRM_SIZE[lang].status,
      sortable: false,
      cell: row => (
        <StatusBadge tone={row.roundClosed ? 'neutral' : 'warning'}>
          {row.roundClosed ? m('reconfirmReadOnly') : m('reconfirmPending')}
        </StatusBadge>
      ),
    },
    {
      id: 'reason',
      header: m('reason'),
      size: RECONFIRM_SIZE[lang].reason,
      sortable: false,
      cellKind: 'longText',
    },
    {
      id: 'sw',
      header: m('software'),
      size: 68,
      sortable: false,
      cell: row => row.softwareLabel ?? m('noneValue'),
    },
    {
      id: 'applied',
      header: m('applied'),
      size: RECONFIRM_SIZE[lang].applied,
      sortable: false,
      cell: row => <ApplyBadge state={row.applyState} />,
    },
    {
      id: 'actor',
      header: m('previousConfirmedBy'),
      size: RECONFIRM_SIZE[lang].actor,
      sortable: false,
      cell: row => personFallbackLabel({ ...row.previousDecision.actor, unavailableText: m('unknownActor') }),
    },
    {
      id: 'at',
      header: m('previousConfirmedAt'),
      size: RECONFIRM_SIZE[lang].at,
      sortable: false,
      cell: row => <DefectTime at={row.previousDecision.recordedAt} />,
    },
  ], [itemLink, roundLink, m, lang]);

  const periodOptions = useMemo(
    () => VF_DEFECTS_PERIODS.map((id): [string, string] => [id, m(PERIOD_OPTION_KEY[id])]),
    [m],
  );
  const orderOptions = useMemo(
    () => VF_DEFECTS_ORDERS.map((id): [string, string] => [id, m(ORDER_OPTION_KEY[id])]),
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
    if (data && data.total === 0 && data.reconfirm.total === 0 && !filtered) {
      return <StateMessage icon={<Inbox className="size-4" aria-hidden />} title={m('emptyDefects')} />;
    }

    const loading = list.status === 'loading';
    const selectedAbsent = data !== null && filters.modelId !== null && !data.modelCounts.some(entry => entry.modelId === filters.modelId);
    const modelOptions: [string, string][] = data
      ? [
          ['all', m('allModels')],
          ...(filters.modelId !== null && selectedAbsent ? [[filters.modelId, m('selectedModelEmpty')] as [string, string]] : []),
          ...data.modelCounts.map((entry): [string, string] => [entry.modelId, m('modelOption', { code: entry.modelCode, count: entry.count })]),
        ]
      : [
          ['all', m('allModels')],
          ...(filters.modelId !== null ? [[filters.modelId, m('selectedModel')] as [string, string]] : []),
        ];
    const handleModelChange = (value: string) => {
      setFilters({ ...filters, modelId: value === 'all' ? null : value });
    };
    const handlePeriodChange = (value: string) => {
      const match = VF_DEFECTS_PERIODS.find(option => option === value);
      if (match) setFilters({ ...filters, period: match });
    };
    const handleOrderChange = (value: string) => {
      const match = VF_DEFECTS_ORDERS.find(option => option === value);
      if (match) setFilters({ ...filters, order: match });
    };

    const controls = (
      <div className="flex min-w-0 flex-wrap items-center gap-2" role="group" aria-label={title}>
        <ToolbarSelect label={m('model')} value={filters.modelId ?? 'all'} options={modelOptions} onChange={handleModelChange} />
        <ToolbarSelect label={m('period')} value={filters.period} options={periodOptions} onChange={handlePeriodChange} />
        <ToolbarSelect label={m('sort')} value={filters.order} options={orderOptions} onChange={handleOrderChange} />
        {data && data.reconfirm.total > 0 ? (
          <span className="flex flex-wrap items-center gap-1.5 text-xs text-text-secondary">
            {m('reconfirmHeading', { total: data.reconfirm.total })}
            {data.reconfirm.rows.map(row => (
              <span key={rowId(row)}>
                {itemLink(row, 'reconfirmSummary')}
              </span>
            ))}
          </span>
        ) : null}
      </div>
    );

    return (
      <>
        <div className="grid min-w-0 grid-cols-1" data-testid="vf-defects-table">
          <PlatformDataTable
            title={title}
            hideTitle
            ariaLabel={title}
            getRowId={rowId}
            activeRowId={vfItem.activeRowId('defects')}
            rows={data?.rows ?? []}
            rowsLoading={loading}
            withholdRowsWhileLoading
            columns={defectColumns}
            pageControls={controls}
            emptyText={data && data.total === 0 ? m('emptyDefects') : undefined}
            emptyAction={data && data.total === 0 && filtered ? (
              <Button type="button" variant="secondary" size="toolbar" onClick={() => setFilters({ ...filters, modelId: null, period: 'all' })}>
                {m('resetFilters')}
              </Button>
            ) : undefined}
            filterKey={JSON.stringify([filters.modelId, filters.period, filters.order, cursor ?? null])}
            preferenceKey="log-defects"
            externalPagination={data && data.total > 0 ? {
              summary: m('pageSummary', { total: data.total, page: list.page.defects }),
              controls: (
                <div className="flex items-center justify-end gap-2 text-xs">
                  <Button
                    type="button"
                    variant="secondary"
                    size="toolbar"
                    disabled={!cursor}
                    onClick={() => list.prev('defects')}
                  >
                    {m('previous')}
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="toolbar"
                    disabled={!data.nextCursor}
                    onClick={() => { if (data.nextCursor) list.next('defects', data.nextCursor); }}
                  >
                    {m('next')}
                  </Button>
                </div>
              ),
            } : undefined}
          />
        </div>

        {data && data.reconfirm.total > 0 ? (
          <section
            className="grid min-w-0 grid-cols-1 gap-2"
            aria-label={m('reconfirmHeading', { total: data.reconfirm.total })}
            data-testid="vf-defects-reconfirm"
          >
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-text-primary">
                {m('reconfirmHeading', { total: data.reconfirm.total })}
              </h2>
              {data.reconfirm.closedTotal > 0 ? (
                <span className="text-xs text-text-secondary">
                  {m('reconfirmClosedCount', { closedTotal: data.reconfirm.closedTotal })}
                </span>
              ) : null}
            </div>
            <PlatformDataTable
              title={m('reconfirmHeading', { total: data.reconfirm.total })}
              hideTitle
              ariaLabel={m('reconfirmHeading', { total: data.reconfirm.total })}
              getRowId={rowId}
              activeRowId={vfItem.activeRowId('reconfirm') ?? vfItem.activeRowId('reconfirmSummary')}
              rows={data.reconfirm.rows}
              columns={reconfirmColumns}
              filterKey={JSON.stringify([filters.modelId, filters.period, filters.order, reconfirmCursor ?? null])}
              preferenceKey="log-defects-reconfirm"
              externalPagination={{
                summary: m('pageSummary', { total: data.reconfirm.total, page: list.page.reconfirm }),
                controls: (
                  <div className="flex items-center justify-end gap-2 text-xs">
                    <Button
                      type="button"
                      variant="secondary"
                      size="toolbar"
                      disabled={!reconfirmCursor}
                      onClick={() => list.prev('reconfirm')}
                    >
                      {m('previous')}
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="toolbar"
                      disabled={!data.reconfirm.nextCursor}
                      onClick={() => {
                        if (data.reconfirm.nextCursor) list.next('reconfirm', data.reconfirm.nextCursor);
                      }}
                    >
                      {m('next')}
                    </Button>
                  </div>
                ),
              }}
            />
          </section>
        ) : null}
      </>
    );
  }

  return (
    <PlatformPage title={title} description={m('scope')} layout="flow">
      <div ref={node => { regionRef.current = node; watchRegion(node); }} role="region" aria-label={title} tabIndex={-1} className="grid min-w-0 grid-cols-1 gap-4 break-keep outline-none">
        {list.status === 'denied' ? (
          <OutcomeView response={list.response} onRetry={list.retry} compact>{() => null}</OutcomeView>
        ) : (
          <div className="grid min-w-0 grid-cols-1 gap-4 break-keep" data-testid="vf-defects-queue">
            {list.status === 'answered' && list.cursorReset ? <Callout size="compact" tone="blue" title={m('cursorReset')}>{null}</Callout> : null}
            {renderContent()}
          </div>
        )}
      </div>
      {vfItem.view}
    </PlatformPage>
  );
}
