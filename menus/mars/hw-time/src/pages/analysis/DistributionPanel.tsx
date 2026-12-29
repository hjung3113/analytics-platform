import { formatNumber } from '@ap/contracts';
import { AnalysisChart, QueryView, type HistogramSpec } from '@ap/components';
import { useI18n, useMenuQuery, useMessages } from '@ap/kernel';
import { HW_TIME_UNIT, hwTimeOverview, type HtmStatus } from '../../endpoints';
import { HW_TIME_OVERVIEW_MESSAGES, HW_TIME_PANEL_MESSAGES as P, HW_TIME_STEPPED_MESSAGES as S } from '../../messages';
import { resolveTrendTarget } from '../../shared/hierarchy';
import type { HwTimeFilter } from '../../shared/useHwTimeFilter';
import { EmptyPanelNotice, FilteredPanelNotice, PanelNotice, PanelSelectionNotice, filterExclusion } from './PanelNotice';
import { pointRequirement, unavailableHierarchyInput, type HierarchyInput } from './stepped';
import { panelDeclarations, panelRunTarget, projectQueryInputs } from './panelDeclaration';

type RunInput = { moduleType?: string | null; drillModule?: string | null; drillMotion?: string | null; trend?: string | null; verdict?: HtmStatus | null; date?: string | null };
type Link = { verdict?: HtmStatus; date?: string };
export function DistributionPanel({ input, filter, choose }: {
  input: RunInput; filter: Pick<HwTimeFilter, 'selectionFor' | 'types' | 'moduleType'>; choose?: (next: HierarchyInput) => void;
}) {
  const { tx } = useI18n();
  const projected = projectQueryInputs(panelDeclarations.distribution, input);
  const target = panelRunTarget('scatter', projected);
  const link: Link = { ...(projected.verdict ? { verdict: projected.verdict as HtmStatus } : {}), ...(projected.date ? { date: projected.date } : {}) };
  const typeId = input.moduleType ?? filter.moduleType?.id ?? null;
  if (!target) {
    const motionId = projected.drillMotion ?? null;
    const moduleId = projected.drillModule ?? null;
    const need = pointRequirement({ typeId, motionId, moduleId });
    const type = filter.types.find(item => item.id === typeId);
    const fact = unavailableHierarchyInput(need.next, type, motionId, moduleId);
    return fact ? <PanelNotice title={tx(fact)} /> : <PanelSelectionNotice next={need.next} alternateTrend={need.alternateTrend} choose={choose} />;
  }
  const resolved = resolveTrendTarget(filter.types, target, typeId);
  return resolved ? <DistributionQuery {...resolved} link={link} filter={filter} /> : <PanelNotice title={tx(P.noTarget)} />;
}

function DistributionQuery({ type, moduleId, motionId, link, filter }: NonNullable<ReturnType<typeof resolveTrendTarget>> & {
  link: Link; filter: Pick<HwTimeFilter, 'selectionFor' | 'types' | 'moduleType'>;
}) {
  const query = useMenuQuery(hwTimeOverview.distribution, { moduleType: type.id, drillModule: moduleId, drillMotion: motionId, ...link });
  const m = useMessages(S);
  const overview = useMessages(HW_TIME_OVERVIEW_MESSAGES);
  const { lang } = useI18n();
  const exclusion = filterExclusion(filter, type.id, moduleId, motionId);
  const hidden = exclusion !== undefined;
  return <>{exclusion && <FilteredPanelNotice exclusions={exclusion} />}<div hidden={hidden} className={hidden ? 'hidden' : 'flex h-full min-h-0 flex-col'}>
    <QueryView fill query={query}>{data => {
      const { lower, upper } = data.bounds;
      const referenceLines: NonNullable<HistogramSpec['referenceLines']> = [];
      if (upper !== null) referenceLines.push({ id: 'htm-upper', value: upper, label: m('distributionUpper', { value: String(upper), unit: HW_TIME_UNIT[lang] }), tone: 'danger' });
      if (lower !== null) referenceLines.push({ id: 'htm-lower', value: lower, label: m('distributionLower', { value: String(lower), unit: HW_TIME_UNIT[lang] }), tone: 'warning' });
      const spec: HistogramSpec = {
        kind: 'histogram', bins: data.bins, xUnit: HW_TIME_UNIT[lang], xLabel: m('distributionX'), referenceLines,
        binStatus: bin => {
          if (bin.count <= 0) return undefined;
          if (upper !== null && bin.start >= upper) return { tone: 'danger', label: overview('verdictOver') };
          if (lower !== null && bin.end <= lower) return { tone: 'warning', label: overview('verdictUnder') };
          return undefined;
        },
      };
      return <AnalysisChart chartId="hw-overview-distribution" title={m('distribution')} description={overview('synthetic')}
        emptyContent={<EmptyPanelNotice />} legendCaption={m('distributionCaption', { module: moduleId, motion: motionId, total: formatNumber(data.total, lang, { decimals: 0 }), equipment: formatNumber(data.equipment, lang, { decimals: 0 }) })}
        unit={m('distributionCount')} spec={spec} size="fill" legendPlacement="bottom" toolsReveal="always" />;
    }}</QueryView>
  </div></>;
}
