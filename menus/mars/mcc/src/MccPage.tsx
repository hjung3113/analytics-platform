import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, CircleHelp, TriangleAlert } from 'lucide-react';
import { formatDateTime, formatNumber, periodHours, wallClockEpochMs, type ApiResponse, type ColumnarRows } from '@ap/contracts';
import {
  DeclaredWorkspace, LoadingBlock, OutcomeView, PageKeyWarning, PlatformPage, QueryView, StateMessage, Timeline,
  declaredWorkspace, tabs, usePageKeyRules, useTimelineView,
} from '@ap/components';
import { useI18n, useMenuQuery, useMessages, usePageParam, usePlatformSelector, useProtectedChunks, useQueryContext } from '@ap/kernel';
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@ap/ui';
import { DEFAULT_MCC_BASIS, MCC_BASES, MCC_BASIS_KEY, isMccScreenBasis, type MccScreenBasis } from './basis';
import { mcc, type MccSummaryRow } from './endpoints';
import { MCC_MESSAGES } from './messages';
import { decodeMccBars, readMccSummary, type MccSummary, type MccSummaryPeriod } from './summary';
import { useTimelineLayers } from './timelineLayers';

const BASIS_RULES = [{ key: MCC_BASIS_KEY, label: MCC_MESSAGES.basis, valid: isMccScreenBasis }];
const UNREAD_CHUNK: ColumnarRows = { count: 0, columns: {} };
const EMPTY_RESPONSE: ApiResponse<never> = { outcome: 'empty', data: null, assessments: [], correlationId: '', trust: null };
const LAST_TWENTY_MINUTES = 20 * 60_000;

type QueryPeriod = MccSummaryPeriod & { fromMs: number; toMs: number };

export default function MccPage() {
  return <PlatformPage layout="fill"><MccBody /></PlatformPage>;
}

function MccBody() {
  const m = useMessages(MCC_MESSAGES);
  const { from, to, selection, scopeId } = useQueryContext();
  const revision = usePlatformSelector(platform => platform.revision);
  const equipment = selection?.length === 1 ? selection[0] : undefined;
  const { invalid, sentences, recover } = usePageKeyRules(BASIS_RULES);
  const period = useMemo(() => {
    const fromMs = from && wallClockEpochMs(from), toMs = to && wallClockEpochMs(to);
    return from && to && typeof fromMs === 'number' && typeof toMs === 'number' && fromMs < toMs ? { from, to, fromMs, toMs } : null;
  }, [from, to]);

  if (invalid) return <PageKeyWarning sentences={sentences} onRecover={recover} />;
  if (!equipment) return <StateMessage icon={<CircleHelp className="size-4" aria-hidden />} title={m('chooseEquipment')} />;
  const owner = JSON.stringify([equipment, from, to, scopeId, revision]);
  return <MccRead key={owner} owner={owner} period={period} />;
}

function MccRead({ owner, period }: { owner: string; period: QueryPeriod | null }) {
  const query = useMenuQuery(mcc.summary, {});
  const response = query.response;
  // Even a period with no Motion must have a version-bearing summary row for each chunk.
  if (response?.outcome === 'empty' && response.data === null) return <SummaryUnavailable refresh={query.refetch} />;
  const result = response?.outcome === 'empty' ? { ...query, response: { ...response, outcome: 'ok' as const } } : query;
  return <QueryView query={result} fill>
    {rows => period && <MccSummaryResult owner={owner} period={period} rows={rows} refresh={query.refetch} />}
  </QueryView>;
}

function SummaryUnavailable({ refresh }: { refresh: () => void }) {
  const m = useMessages(MCC_MESSAGES);
  return <StateMessage icon={<TriangleAlert className="size-4" aria-hidden />} tone="warning" title={m('malformedSummary')}
    action={<Button type="button" variant="outline" size="toolbar" onClick={refresh}>{m('refreshSummary')}</Button>} />;
}

function MccSummaryResult({ owner, period, rows, refresh }: {
  owner: string; period: QueryPeriod; rows: readonly MccSummaryRow[];
  refresh: () => void;
}) {
  const [accepted, setAccepted] = useState<{ rows: readonly MccSummaryRow[]; summary: MccSummary; count: number } | null>(null);
  if (accepted?.rows !== rows) {
    try {
      const summary = readMccSummary(rows, { period, previous: accepted?.summary ?? null });
      setAccepted({ rows, summary, count: rows.reduce((total, row) => total + row.started, 0) });
    } catch {
      return <SummaryUnavailable refresh={refresh} />;
    }
    return null;
  }
  return <MccTimeline owner={owner} period={period} summary={accepted.summary} count={accepted.count} refresh={refresh} />;
}

const timeText = (ms: number) => formatDateTime(new Date(ms));
const statusTime = (ms: number) => new Date(ms).toISOString().replace('T', ' ').replace(/(?:\.000)?Z$/u, '').replace(/:00$/u, '');

function statusTimes(from: number, to: number) {
  const start = statusTime(from), end = statusTime(to);
  return { from: start, to: start.slice(0, 4) === end.slice(0, 4) ? end.slice(5) : end };
}

function BasisControl({ basis }: { basis: MccScreenBasis }) {
  const m = useMessages(MCC_MESSAGES);
  const setPage = usePlatformSelector(platform => platform.setPage);
  return <DropdownMenu modal={false}>
    <DropdownMenuTrigger asChild>
      <Button type="button" variant="ghost" size="toolbar" padding="compact" spacing="compact" aria-label={m('basisChoice', { value: m(basis) })}>
        <span className="t-caption">{m('row')}</span><span className="t-chart-tool">{m(basis)}</span><ChevronDown className="size-3" aria-hidden />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="start" aria-label={m('basis')}>
      <DropdownMenuRadioGroup value={basis} onValueChange={value => setPage({ [MCC_BASIS_KEY]: value })}>
        {MCC_BASES.map(value => <DropdownMenuRadioItem key={value} value={value}>{m(value)}</DropdownMenuRadioItem>)}
      </DropdownMenuRadioGroup>
    </DropdownMenuContent>
  </DropdownMenu>;
}

function MccTimeline({ owner, period, summary, count, refresh }: {
  owner: string; period: QueryPeriod; summary: MccSummary; count: number; refresh: () => void;
}) {
  const m = useMessages(MCC_MESSAGES);
  const { lang } = useI18n();
  const rawBasis = usePageParam(MCC_BASIS_KEY);
  const statusRef = useRef<HTMLDivElement>(null);
  const basis = rawBasis && isMccScreenBasis(rawBasis) ? rawBasis : DEFAULT_MCC_BASIS;
  const domain = useMemo<[number, number]>(() => [period.fromMs, period.toMs], [period]);
  const initialTime = useMemo(() => [Math.max(domain[0], domain[1] - LAST_TWENTY_MINUTES), domain[1]] as const, [domain]);
  const view = useTimelineView({ initial: { time: initialTime } });
  const [first, setFirst] = useState<readonly [string, string]>(() => [timeText(initialTime[0]), timeText(initialTime[1])]);
  useEffect(() => view.subscribe(({ time }) => {
    const [from, to] = time ?? domain;
    const next = [timeText(from), timeText(to)] as const;
    setFirst(previous => previous[0] === next[0] && previous[1] === next[1] ? previous : next);
  }, { when: 'settled' }), [view, domain]);
  const chunks = useProtectedChunks(mcc.bars, {
    chunks: summary.chunks,
    first,
    decode: (data, params) => {
      // The hook supplies this fallback only for an empty envelope without a body. This screen needs a version-checked answer.
      if (data === UNREAD_CHUNK) throw new Error('MCC chunk answer has no columnar body');
      return decodeMccBars(data, params, summary);
    },
    empty: UNREAD_CHUNK,
  });
  const layers = useTimelineLayers(chunks.status === 'open' ? chunks.parts : undefined, summary, domain, owner, basis, lang);

  if (chunks.status === 'denied') return <OutcomeView response={chunks.response} onRetry={() => chunks.retry()}>{() => null}</OutcomeView>;
  const empty = layers.data.chunks.length === summary.chunks.length && layers.data.chunks.every(chunk => chunk.start.length === 0) && !layers.data.gaps?.length;
  const gap = layers.gaps[0];
  const gapText = gap && [
    m('gap'),
    m('gapDetail', { module: gap.module ?? m('allModules'), ...statusTimes(gap.from, gap.to) }),
    layers.gaps.length > 1 && m('moreGaps', { count: formatNumber(layers.gaps.length - 1, lang) }),
  ].filter(Boolean).join(' · ');
  const failure = layers.failure;
  // The chunk hook locally retries failed reads even when the source omitted recovery guidance.
  const failedRead = failure && failure.outcome !== 'too_large' && failure.recovery?.retryable === undefined
    ? { ...failure, recovery: { ...failure.recovery, retryable: true } }
    : failure;
  const seconds = Math.round((periodHours(period) ?? 0) * 3_600);
  const span = [
    [Math.floor(seconds / 3_600), 'hours'],
    [Math.floor(seconds / 60) % 60, 'minutes'],
    [seconds % 60, 'seconds'],
  ] as const;
  const duration = span.flatMap(([n, unit]) => n ? [m(unit, { count: formatNumber(n, lang) })] : []).join(' ');
  const status = <div ref={statusRef} role="status" tabIndex={-1} className="mb-2 flex shrink-0 flex-wrap gap-x-4 gap-y-1 text-xs text-text-secondary">
    <span>{m('period', { ...statusTimes(period.fromMs, period.toMs), duration })}</span>
    <span>{m('count', { count: formatNumber(count, lang) })}</span>
    {gapText && <span className="text-text-warning-label">{gapText}</span>}
  </div>;
  if (chunks.status !== 'open' || (!layers.data.chunks.length && !layers.data.failed?.length)) return <>{status}<LoadingBlock /></>;
  const chart = <div className="flex h-full min-h-0 flex-col">
    {chunks.outdated && <StateMessage compact tone="warning" icon={<TriangleAlert className="size-4" aria-hidden />}
      title={m('changedChunk')} action={<Button type="button" variant="outline" size="toolbar" onClick={() => {
        statusRef.current?.focus({ preventScroll: true });
        refresh();
      }}>{m('refreshSummary')}</Button>} />}
    {failedRead && <OutcomeView compact response={failedRead} onRetry={() => {
      statusRef.current?.focus({ preventScroll: true });
      chunks.retry();
    }}>{() => null}</OutcomeView>}
    {empty
      ? <OutcomeView response={EMPTY_RESPONSE} emptyText={m('empty')} onRetry={refresh}>{() => null}</OutcomeView>
      : <Timeline ariaLabel={m('timeline')} {...layers.timeline} view={view}
          fill overview showBarTable={false} leastSpan={1_000} rowHeader={<BasisControl basis={basis} />} />}
  </div>;
  return <>
    {status}
    <DeclaredWorkspace {...declaredWorkspace({
      key: 'mcc-timeline', label: MCC_MESSAGES.timeline, mode: 'fit',
      primary: 'timeline', roles: { timeline: { title: MCC_MESSAGES.timeline, render: () => chart } },
      layout: tabs('timeline'),
    })} />
  </>;
}
