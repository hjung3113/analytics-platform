import { useMemo } from 'react';
import { formatNumber } from '@ap/contracts';
import { useI18n, useMenuFetch, useMessages } from '@ap/kernel';
import { LoadingBlock, OutcomeView, PlatformDataTable, type PlatformColumn } from '@ap/components';
import { Button } from '@ap/ui';
import { HW_TIME_UNIT, hwTimeOverview, type HwTimeRunParams, type HwTimeRunRow, type HwTimeRunSelection } from '../../endpoints';
import { HW_TIME_OVERVIEW_MESSAGES as O, HW_TIME_RUN_SOURCE_MESSAGES as R } from '../../messages';
import { formatSeconds } from '../../shared/format';
import { htmStatusText } from '../../shared/htm';
import { MotionRangeFailure, useMotionPopulation, type MotionDaysQuery } from './MotionRangePanels';
import type { MotionRangeLink } from './motionRangeSelection';
import { useRunPeriod } from './SelectionSummary';

export function RunSourceTable({ link, query, params, onBack }: {
  link: MotionRangeLink;
  query: MotionDaysQuery;
  params: HwTimeRunParams & HwTimeRunSelection;
  onBack: () => void;
}) {
  const m = useMessages(R);
  const o = useMessages(O);
  const { lang } = useI18n();
  const pages = useMenuFetch(hwTimeOverview.runRows);
  const { range, dragUpdate, loading, failure, equipment, response } = useMotionPopulation(query, link);
  const period = useRunPeriod(range, params.date);
  const population = equipment === undefined ? period : `${m('equipment', { count: formatNumber(equipment, lang) })} · ${period}`;
  const request = { ...params, ...(range && { fromDate: range.from, toDate: range.to }) };
  const key = JSON.stringify(request);
  const columns = useMemo<PlatformColumn<HwTimeRunRow>[]>(() => [
    { id: 'equipmentId', header: o('equipment'), size: 145 },
    { id: 'moduleId', header: 'Module', size: 95 },
    { id: 'motion', header: 'Motion', size: 95 },
    { id: 'at', header: m('at'), size: 205, cell: row => <time dateTime={row.at}>{row.at.replace('T', ' ')}</time> },
    { id: 'seconds', header: `${m('duration')} (${HW_TIME_UNIT[lang]})`, align: 'right', cellKind: 'number', cell: row => formatSeconds(row.seconds, lang), size: 120 },
    { id: 'judgement', header: m('verdict'), sortable: false, cell: row => htmStatusText(row.judgement, lang), size: 240 },
  ], [lang, m, o]);
  return <section aria-label={m('source')} className="flex h-full min-h-0 flex-col">
    <header className="flex shrink-0 justify-end px-2 py-1">
      <Button variant="ghost" size="toolbar" onClick={onBack}>{m('back')}</Button>
    </header>
    {failure ? <MotionRangeFailure failure={failure} />
      : dragUpdate || loading || !pages.ready ? <LoadingBlock />
      : response && response.outcome !== 'ok' && response.outcome !== 'empty'
        ? <OutcomeView compact response={response} onRetry={query.refetch}>{() => null}</OutcomeView>
        : <PlatformDataTable<HwTimeRunRow> key={key} fill compact title={m('source')} ariaLabel={m('rows')} columns={columns}
          getRowId={row => row.id} preferenceKey="hw-time-run-rows" pageSize={25} resultSummaryText={population}
          loadPage={(page, signal) => pages.fetch({ ...request, ...page }, signal)} />}
  </section>;
}
