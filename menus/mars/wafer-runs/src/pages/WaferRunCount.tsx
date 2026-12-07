import { formatNumber } from '@ap/contracts';
import { useDrill, useI18n, useMenuQuery, useMessages } from '@ap/kernel';
import { AnalysisChartFrame, DataTrustIndicator, DrillLayout, PlatformPage, QueryView, type ChartSeries } from '@ap/components';
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from '@ap/ui';
import { DRILL_EQUIPMENT_KEY, waferRuns, type ModuleRunRow, type RunCount } from '../endpoints';
import { MESSAGES } from '../messages';

/** P5/P9: rows by count, most first; unmeasured rows (null) last, never as 0 (D10). */
function byRuns<T extends { runs: RunCount }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => (b.runs ?? -1) - (a.runs ?? -1));
}

function RunBars({ chartId, title, points, onDrill }: {
  chartId: string; title: string; points: [string, RunCount][]; onDrill?: (category: string) => void;
}) {
  const { lang } = useI18n();
  const m = useMessages(MESSAGES);
  const series: ChartSeries[] = [{ id: 'runs', name: m('series'), color: 'chart-series-1', points }];
  return <AnalysisChartFrame
    chartId={chartId} title={title} description={m('description')} series={series} unit={m('unit')}
    valueFormat={value => formatNumber(value, lang)} xType="category" orientation="horizontal"
    horizontal={{ rowLabelWidth: 'auto', valueLabels: 'total', emptyCategoryLabel: m('unmeasured') }}
    canApplyRange={false} reaggregation="none"
    pointActivation={onDrill ? { on: 'dblclick', onActivate: point => onDrill(point.x) } : undefined} />;
}

/** P7: the Module shares the bar cannot carry (§P shortage), as a small fully given read-only table. */
function ShareTable({ equipmentId, rows }: { equipmentId: string; rows: readonly ModuleRunRow[] }) {
  const { lang } = useI18n();
  const m = useMessages(MESSAGES);
  const count = (value: RunCount) => value === null ? m('unmeasured') : formatNumber(value, lang);
  const share = (row: ModuleRunRow) => {
    if (row.share !== null) return `${formatNumber(row.share, lang, { decimals: 1 })}%`;
    return m(row.runs === null ? 'unmeasured' : 'zeroTotalShare');
  };
  return <Table density="compact">
    <TableCaption>{m('shareCaption', { equipment: equipmentId })}</TableCaption>
    <TableHeader><TableRow>
      <TableHead>{m('moduleColumn')}</TableHead><TableHead align="end">{m('runsColumn')}</TableHead><TableHead align="end">{m('shareColumn')}</TableHead>
    </TableRow></TableHeader>
    <TableBody>{rows.map(row => <TableRow key={row.moduleId}>
      <TableCell>{row.moduleId}</TableCell>
      <TableCell align="end">{count(row.runs)}</TableCell>
      <TableCell align="end">{share(row)}</TableCell>
    </TableRow>)}</TableBody>
  </Table>;
}

// The Screen suffix keeps the component name clear of the imports above (review F5).
export default function WaferRunCountScreen() {
  const m = useMessages(MESSAGES);
  const drill = useDrill();
  const equipmentId = drill.levels.find(level => level.key === DRILL_EQUIPMENT_KEY)?.value ?? null;
  // P10: depth 1 reads the applied Context only; depth 2 adds the drilled equipment. A gap in the drill URL is closed by the Kernel gate.
  const equipmentQ = useMenuQuery(waferRuns.equipment, {}, equipmentId === null);
  const modulesQ = useMenuQuery(waferRuns.modules, { drillEquipment: equipmentId ?? '' }, equipmentId !== null);
  const modulesData = modulesQ.response?.outcome === 'ok' ? modulesQ.response.data : null;
  // P2: an equipment outside the applied population is reported by the drill path, not drawn as zeros.
  const notFound = equipmentId !== null && modulesData !== null && !modulesData.found ? { key: DRILL_EQUIPMENT_KEY, value: equipmentId } : undefined;
  const trustQuery = equipmentId === null ? equipmentQ : modulesQ;
  return <PlatformPage dataTrustSummary={<DataTrustIndicator query={trustQuery} summary />}>
    <DrillLayout notFound={notFound}>
      {equipmentId === null
        ? <QueryView query={equipmentQ} widgetName={m('equipmentWidget')}>{data => <RunBars
          chartId="wafer-runs-equipment" title={m('equipmentTitle')}
          points={byRuns(data.rows).map(row => [row.equipmentId, row.runs])}
          onDrill={value => drill.enter(DRILL_EQUIPMENT_KEY, value)} />}</QueryView>
        : <QueryView query={modulesQ} widgetName={m('modulesWidget')}>{data => data.found ? <div className="space-y-4">
          <RunBars chartId="wafer-runs-modules" title={m('modulesTitle', { equipment: data.equipmentId })}
            points={byRuns(data.rows).map(row => [row.moduleId, row.runs])} />
          <ShareTable equipmentId={data.equipmentId} rows={byRuns(data.rows)} />
        </div> : null}</QueryView>}
    </DrillLayout>
  </PlatformPage>;
}
