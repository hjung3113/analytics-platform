import { useId } from 'react';
import { X } from 'lucide-react';
import { formatNumber, formatWallClock } from '@ap/contracts';
import { AnalysisChart, DataTrustIndicator, LoadingBlock, QueryView, type ScatterSpec } from '@ap/components';
import { useI18n, useMenuQuery, useMessages, type QueryState } from '@ap/kernel';
import { Button, Tabs, TabsContent, TabsList, TabsTrigger } from '@ap/ui';
import { HW_TIME_UNIT, hwTimeOverview, type HwTimeMatrix } from '../../endpoints';
import { HW_TIME_EQUIPMENT_COMPARISON_MESSAGES, HW_TIME_OVERVIEW_MESSAGES } from '../../messages';
import { formatSeconds } from '../../shared/format';
import type { EquipmentComparisonTarget } from '../../shared/workbenchAddress';
import { EmptyPanelNotice } from './PanelNotice';

type EquipmentComparisonSource = EquipmentComparisonTarget & { value: number; from: string; to: string };
export type EquipmentComparisonTab = { target: EquipmentComparisonTarget; query: QueryState<HwTimeMatrix>; value?: number };

const subjectLabel = ({ equipmentId, params }: EquipmentComparisonTarget) =>
  `${equipmentId} · ${params.drillModule} · ${params.drillMotion}`;

export function EquipmentComparisonPanel({ subjects, active, from, to, onSelect, onClose }: {
  subjects: ReadonlyMap<string, EquipmentComparisonTab>;
  active: string;
  from: string;
  to: string;
  onSelect: (id: string) => void;
  onClose: () => void;
}) {
  const m = useMessages(HW_TIME_EQUIPMENT_COMPARISON_MESSAGES);
  const overview = useMessages(HW_TIME_OVERVIEW_MESSAGES);
  const headingId = useId();
  const source = subjects.get(active);
  if (!source) return null;
  const period = `${formatWallClock(from, 'second')} ~ ${formatWallClock(to, 'second')}`;
  return <section aria-labelledby={headingId} className="shrink-0 rounded-md border border-border-card bg-surface-card">
    <Tabs value={active} onValueChange={onSelect}>
      <div className="flex flex-wrap items-center gap-2 border-b border-border-subtle px-2 py-1">
        <h2 id={headingId} className="t-card-title">{m('action')}</h2>
        <TabsList className="w-auto min-w-0 max-w-full" aria-label={m('action')}>
          {[...subjects].map(([id, subject]) => <TabsTrigger key={id} value={id}>{subjectLabel(subject.target)}</TabsTrigger>)}
        </TabsList>
        <span className="t-caption text-text-secondary">{period} · {overview('synthetic')}</span>
        <Button type="button" variant="ghost" size="icon-xs" className="ml-auto" aria-label={m('close')} onClick={onClose}>
          <X className="size-3.5" aria-hidden />
        </Button>
      </div>
      <TabsContent value={active} className="mt-0">
        {source.value === undefined
          ? <QueryView query={source.query} skeletonHeight={160}>{() => <LoadingBlock height={160} />}</QueryView>
          : <EquipmentComparisonChart source={{ ...source.target, value: source.value, from, to }} />}
      </TabsContent>
    </Tabs>
  </section>;
}

function EquipmentComparisonChart({ source }: { source: EquipmentComparisonSource }) {
  const { equipmentId, from, to, value, params } = source;
  const query = useMenuQuery(hwTimeOverview.runs, params);
  const m = useMessages(HW_TIME_EQUIPMENT_COMPARISON_MESSAGES);
  const overview = useMessages(HW_TIME_OVERVIEW_MESSAGES);
  const { lang, t } = useI18n();
  const unit = HW_TIME_UNIT[lang];
  const reference = m('reference', { value: formatSeconds(value, lang), unit });
  return <QueryView query={query} skeletonHeight={160}>{(data, response) => {
    const points = data.points.filter(point => point.moduleId === params.drillModule && point.motion === params.drillMotion
      && point.at >= from && point.at < to && Number.isFinite(point.seconds)).map(point => ({
      id: point.id, x: null, y: point.seconds, category: point.equipmentId,
      group: point.equipmentId === equipmentId ? 'source' : 'peers',
    }));
    if (!points.length) return <EmptyPanelNotice />;
    const categories = [...new Set(points.map(point => point.category))];
    const peers = categories.filter(id => id !== equipmentId).length;
    const number = (n: number) => formatNumber(n, lang, { decimals: 0 });
    const spec: ScatterSpec = {
      kind: 'scatter', density: 'quiet', xUnit: '', xLabel: overview('equipment'), yLabel: m('duration'),
      xCategories: { order: categories, jitter: 0.25 }, points,
      groups: [
        { id: 'source', label: m('source'), color: 'chart-blue' },
        { id: 'peers', label: m('peers'), color: 'chart-remainder' },
      ],
      referenceLines: [{ axis: 'y', value, label: reference }],
    };
    return <AnalysisChart chartId="hw-equipment-comparison" title={m('chart')} unit={unit} height={208}
      chrome="standard" legendPlacement="side" toolsReveal="always" spec={spec}
      legendCaption={<div className="flex flex-col gap-1">
        <span>{reference}</span>
        <span>{m('coverage', { peers: number(peers), shown: number(points.length), total: number(data.total) })}</span>
        {(response.trust || response.assessments?.length) ? <span className="inline-flex items-center gap-1">
          {t('dataTrust')}<DataTrustIndicator query={query} showWithoutTrust />
        </span> : null}
      </div>} />;
  }}</QueryView>;
}
