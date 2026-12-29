import type { HeatmapCategory, HeatmapCell } from '@ap/components';
import { HTM_STATUSES, rollUpHtm, type HtmJudgement, type HtmStatus, type HwTimeMatrix } from '../../endpoints';
import { HW_TIME_MESSAGES, HW_TIME_NEW_PANEL_MESSAGES as N } from '../../messages';
import { checkedHtmJudgement, htmEmphasisStatus, htmStatusText, htmStatusView } from '../../shared/htm';
import { modulesForMotion } from '../../shared/hierarchy';
import { excludedChecks, recoveryPlan, type FilterExclusion, type HwTimeFilter } from '../../shared/useHwTimeFilter';
import { matrixRows } from './matrixRows';
import { chartRows, checkedSum } from './stepped';

type Checks = ReturnType<HwTimeFilter['selectionFor']>;

/** Over marks the top edge of a cell and under the bottom edge, so the two stay apart without colour (#4647). */
export const VERDICT_CATEGORIES: readonly HeatmapCategory[] = [
  { id: 'normal', label: N.normal, tone: 'success' },
  { id: 'over', label: N.over, tone: 'danger', statusEdge: 'top', coversStatus: HW_TIME_MESSAGES.htmStatusOver },
  { id: 'under', label: N.under, tone: 'warning', statusEdge: 'bottom', coversStatus: HW_TIME_MESSAGES.htmStatusUnder },
  { id: 'unjudgeable', label: N.unjudgeable, tone: 'neutral' },
];

function selectedJudgements(matrices: Readonly<Record<string, HwTimeMatrix>>, selection: (type: string) => Checks) {
  return Object.entries(matrices).flatMap(([typeId, matrix]) => {
    const checks = selection(typeId);
    return matrix.cells.flatMap(cell => (checks.motionsByModule.get(cell.moduleId) ?? []).map(motion => ({
      id: `${cell.moduleId}/${motion}`, label: `${cell.moduleId} · ${motion}`, judgement: cell.motions[motion],
    })));
  });
}
export function verdictCounts(matrices: Readonly<Record<string, HwTimeMatrix>>, selection: (type: string) => Checks): Record<HtmStatus, number> {
  const counts = Object.fromEntries(HTM_STATUSES.map(status => [status, 0])) as Record<HtmStatus, number>;
  for (const { judgement } of selectedJudgements(matrices, selection)) counts[judgement?.status ?? 'unjudgeable']++;
  return counts;
}
/** Counts equipment–Module–Motion aggregate judgements, never sampled raw runs. */
export function paretoItems(matrices: Readonly<Record<string, HwTimeMatrix>>, selection: (type: string) => Checks) {
  const counts = new Map<string, { id: string; label: string; value: number }>();
  for (const item of selectedJudgements(matrices, selection)) {
    const entry = counts.get(item.id) ?? { id: item.id, label: item.label, value: 0 };
    if (item.judgement?.status === 'over') entry.value++;
    counts.set(item.id, entry);
  }
  return [...counts.values()].sort((a, b) => b.value - a.value || a.id.localeCompare(b.id));
}
/** A display exclusion is recoverable only when a returned cell belongs to a hidden applicable pair. */
export function hiddenMatrixPopulation(matrices: Readonly<Record<string, HwTimeMatrix>>, filter: HwTimeFilter, motion: string | null = null): FilterExclusion[] {
  const exclusions: FilterExclusion[] = [];
  for (const [typeId, matrix] of Object.entries(matrices)) {
    const type = filter.types.find(item => item.id === typeId);
    if (!type || matrix.cells.length === 0) continue;
    const checks = filter.selectionFor(typeId);
    const hasVisibleCell = matrix.cells.some(cell => {
      const motions = checks.motionsByModule.get(cell.moduleId);
      return motion ? motions?.includes(motion) : motions?.length;
    });
    if (hasVisibleCell) return [];
    const observedModules = new Set(matrix.cells.map(cell => cell.moduleId));
    const modules = new Set<string>();
    const motions = new Set<string>();
    for (const id of motion ? [motion] : type.motions) {
      for (const module of modulesForMotion(type, id)) {
        if (!observedModules.has(module)) continue;
        modules.add(module);
        motions.add(id);
      }
    }
    const hidden = excludedChecks(typeId, { modules: [...modules], motions: [...motions] }, checks);
    if (hidden) exclusions.push(hidden);
  }
  return exclusions;
}

type BarRows = Omit<Parameters<typeof chartRows>[0], 'selection' | 'hiddenSeriesIds'>;
/** A measured 0 is a bar; an unmeasured value is not. */
export const drawsBar = ({ series }: Pick<ReturnType<typeof chartRows>, 'series'>) => series.some(({ points }) => points.some(([, value]) => value !== null));
/** For bars that draw nothing: the unchecked pairs with a measured value, when turning them back on draws a bar. */
export function hiddenBars(rows: BarRows, filter: HwTimeFilter): FilterExclusion[] {
  const { depth, matrices, typeId, motionId, moduleId, allMotions } = rows;
  const exclusions = filter.types.flatMap(type => {
    if (depth > 1 && type.id !== typeId) return [];
    const scoped = type.motions.filter(motion => depth < 3 || allMotions || motion === motionId).map(motion => [motion, new Set(modulesForMotion(type, motion))] as const);
    const modules = new Set<string>();
    const motions = new Set<string>();
    for (const cell of matrices[type.id]?.cells ?? []) {
      if (depth === 4 && cell.moduleId !== moduleId) continue;
      for (const [motion, applicable] of scoped) {
        if (!applicable.has(cell.moduleId) || cell.motions[motion]?.value == null) continue;
        modules.add(cell.moduleId);
        motions.add(motion);
      }
    }
    return excludedChecks(type.id, { modules: [...modules], motions: [...motions] }, filter.selectionFor(type.id)) ?? [];
  });
  // Asks what the notice's own button leaves: with those checks the projection must have a measured value. The legend's on/off state is
  // the person's own choice on the chart: it is not read here and the button keeps it.
  return exclusions.length && drawsBar(chartRows({ ...rows, selection: filter.selectionAfterRestoring(recoveryPlan(exclusions, filter).restores) })) ? exclusions : [];
}

export function verdictEmphasis(judgement: HtmJudgement | undefined, verdict: HtmStatus | null, lang: 'ko' | 'en') {
  if (!verdict) return htmEmphasisStatus(htmStatusView(judgement, lang));
  if (judgement?.status !== verdict) return undefined;
  return htmStatusView(judgement, lang) ?? { tone: 'neutral' as const, label: `${N.verdict[lang]}: ${htmStatusText(judgement, lang)}` };
}

export function heatmapVerdict(judgement: HtmJudgement, verdict: HtmStatus | null, lang: 'ko' | 'en'): Pick<HeatmapCell, 'category' | 'status' | 'reading'> {
  const view = htmStatusView(judgement, lang);
  return {
    category: judgement.status,
    status: verdictEmphasis(judgement, verdict, lang),
    reading: view && { label: view.label, reason: view.reason, categoryCoversLabel: judgement.status === 'unjudgeable' },
  };
}

export function heatmapValues(data: HwTimeMatrix, checks: Checks, motion: string | null, verdict: HtmStatus | null, lang: 'ko' | 'en'): HeatmapCell[] {
  const modules = new Set<string>();
  for (const [id, checked] of checks.motionsByModule) {
    if (!motion || checked.includes(motion)) modules.add(id);
  }
  return matrixRows(data, modules).map(({ equipmentId, moduleId, observation: cell }) => {
    const checked = checks.motionsByModule.get(moduleId);
    if (!cell || !checked) return { x: moduleId, y: equipmentId, value: null, actionable: false, markSelectable: false };
    const value = motion ? cell.motions[motion]?.value ?? null : checkedSum(cell, checked);
    const judgedSet = motion ? [checkedHtmJudgement(cell.motions, motion)] : checked.map(id => checkedHtmJudgement(cell.motions, id));
    const judgement = rollUpHtm(value, judgedSet);
    return { x: moduleId, y: equipmentId, value, ...heatmapVerdict(judgement, verdict, lang) };
  });
}
