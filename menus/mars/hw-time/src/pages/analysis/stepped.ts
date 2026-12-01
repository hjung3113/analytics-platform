import { orderRows, type ChartSeries, type OrderableRow, type PanelAddItem, type PanelOption, type PanelOptionValues, type PanelWorkspacePreset, type RowOrderSort } from '@ap/components';
import { HW_TIME_MOTION_COLORS, type HwTimeMatrix, type HwTimeMatrixCell, type HwTimeModuleType } from '../../endpoints';
import { HW_TIME_CATALOG_MESSAGES as C, HW_TIME_OVERVIEW_MESSAGES, HW_TIME_PANEL_MESSAGES as P, HW_TIME_STEPPED_MESSAGES as S, HW_TIME_WORKSPACE_MESSAGES } from '../../messages';
import { modulesForMotion } from '../../shared/hierarchy';
import type { HwTimeFilter } from '../../shared/useHwTimeFilter';
import { matrixRows } from './matrixRows';
import { disabledReason, panelDeclarations, workspacePanelContext } from './panelDeclaration';

export type Step = 1 | 2 | 3 | 4;
export const PREVIOUS_CHART_SHARE = 34;
export const DEFAULT_TREND_SHARE = 40;
export const DEFAULT_TREND_SLOT = 'default-trend';
export const HW_TIME_WORKSPACE_KEY = 'hw-time-v2';
export const CATALOG_IDS = Object.keys(panelDeclarations) as (keyof typeof panelDeclarations)[];
export type CatalogId = typeof CATALOG_IDS[number];
type Checks = ReturnType<HwTimeFilter['selectionFor']>;
export const rowLabel = (equipment: string, module: string) => `${equipment} · ${module}`;
export const stepOf = (type: string | null, motion: string | null, module: string | null): Step => {
  if (!type) return 1;
  if (!motion) return 2;
  return module ? 4 : 3;
};
/** Unknown parts remain unknown, including an empty selection. */
export function checkedSum(cell: HwTimeMatrixCell, motions: readonly string[]): number | null {
  return completeSum(motions.map(id => cell.motions[id]?.value ?? null));
}
function completeSum(values: readonly (number | null)[]): number | null {
  if (!values.length || values.some(value => value === null)) return null;
  return values.reduce<number>((sum, value) => sum + value!, 0);
}
export function stepPreset(step: Step, extras: readonly string[] = []): PanelWorkspacePreset {
  // Extra panels share the largest chart group; only the step-4 default trend owns another row.
  const currentPanels = ['current', ...extras.filter(id => id !== 'current' && !(step === 4 && id === 'trend'))];
  // The left hierarchy is about 220px in the approved 1440px desktop capture. The remaining space is 34:66.
  const charts = step === 1 ? { type: 'group' as const, panels: currentPanels }
    : { type: 'branch' as const, dir: 'row' as const, sizes: [PREVIOUS_CHART_SHARE, 100 - PREVIOUS_CHART_SHARE], children: [{ type: 'group' as const, panels: ['previous'] }, { type: 'group' as const, panels: currentPanels }] };
  const top = {
    type: 'branch', dir: 'row', sizes: [20, 80], children: [{ type: 'group', panels: ['tree'] }, charts],
  } satisfies PanelWorkspacePreset['layout'];
  const layout: PanelWorkspacePreset['layout'] = step === 4
    ? { type: 'branch', dir: 'column', sizes: [100 - DEFAULT_TREND_SHARE, DEFAULT_TREND_SHARE], children: [top, { type: 'group', panels: [DEFAULT_TREND_SLOT] }] } : top;
  return { id: 'step', label: HW_TIME_WORKSPACE_MESSAGES.defaultLayout, layout };
}
export function workspaceOptions(step: Step): PanelOption[] {
  return [
    { id: 'sort', kind: 'choice', pageKey: 'barsSort', label: S.sort, default: 'original', choices: [
      { value: 'original', label: S.original }, { value: 'total-desc', label: S.descending }, { value: 'total-asc', label: S.ascending },
    ] },
    { id: 'group', kind: 'choice', pageKey: 'barsGroup', label: S.group, default: 'equipment', hidden: step === 1 || step === 4,
      choices: [{ value: 'equipment', label: S.equipmentModule }, { value: 'module', label: S.moduleEquipment }] },
    { id: 'minMax', kind: 'toggle', pageKey: 'barsMinMax', label: S.minMax, on: S.on, off: S.off },
    { id: 'align', kind: 'toggle', pageKey: 'align', label: S.align, on: S.on, off: S.off },
  ];
}
type CatalogCategory = 'comparison' | 'trend' | 'distribution' | 'records' | 'composition';
/** How «패널 추가» groups and describes each item (#2744; the agreed table on #2761). `current`/`previous` are not add items. */
const CATALOG_PRESENTATION: Record<CatalogId, { category: CatalogCategory; kind: NonNullable<PanelAddItem['kind']>; description: keyof typeof C }> = {
  heatmap: { category: 'comparison', kind: 'heatmap', description: 'heatmapDescription' },
  moduleMotions: { category: 'comparison', kind: 'bar', description: 'moduleMotionsDescription' },
  trend: { category: 'trend', kind: 'line', description: 'trendDescription' },
  // Change over days is the point of the day heatmap, so it sits with the trends.
  equipmentDays: { category: 'trend', kind: 'heatmap', description: 'equipmentDaysDescription' },
  scatter: { category: 'distribution', kind: 'scatter', description: 'scatterDescription' },
  distribution: { category: 'distribution', kind: 'histogram', description: 'distributionDescription' },
  motionTable: { category: 'records', kind: 'table', description: 'motionTableDescription' },
  table: { category: 'records', kind: 'table', description: 'tableDescription' },
  boundHistory: { category: 'records', kind: 'history', description: 'boundHistoryDescription' },
  donut: { category: 'composition', kind: 'donut', description: 'donutDescription' },
  pareto: { category: 'composition', kind: 'pareto', description: 'paretoDescription' },
};

type CatalogContext = { step: Step; typeId: string | null; motionId: string | null; moduleId: string | null; trend: string | null };
export type HierarchyInput = 'type' | 'motion' | 'module';
type PanelRequirement = {
  next: HierarchyInput;
  short: NonNullable<PanelAddItem['disabledReason']>;
  full: NonNullable<PanelAddItem['disabledReason']>;
  alternateTrend?: boolean;
};

export const hierarchyChoice = { type: P.chooseType, motion: P.chooseMotion, module: P.chooseModule };
const needsType: PanelRequirement = { next: 'type', short: P.shortType, full: S.needsType };
const needsMotion = { next: 'motion', short: P.shortMotion, full: P.motionOnly } as const;
const needsModule = { next: 'module', short: P.shortModule, full: S.needsModule } as const;

export function pointRequirement({ typeId, motionId, moduleId }: Pick<CatalogContext, 'typeId' | 'motionId' | 'moduleId'>): PanelRequirement {
  if (!typeId) return { ...needsType, full: P.typeMotionModule };
  if (motionId) return needsModule;
  return moduleId ? needsMotion : { ...needsMotion, short: P.shortPair, full: P.motionModule, alternateTrend: true };
}

export function pointMotions(type: HwTimeModuleType, moduleId: string | null) {
  return type.motions.filter(motion => {
    const modules = modulesForMotion(type, motion);
    return moduleId ? modules.includes(moduleId) : modules.length > 0;
  });
}

export function unavailableHierarchyInput(next: HierarchyInput, type: HwTimeModuleType | undefined, motionId: string | null, moduleId: string | null) {
  if (!type) return undefined;
  if (next === 'motion') {
    if (type.motions.length === 0) return P.noMotion;
    if (pointMotions(type, moduleId).length === 0) return P.noPair;
  }
  if (next === 'module' && motionId && modulesForMotion(type, motionId).length === 0) return P.noModule;
}

export function panelCatalog(input: CatalogContext) {
  const context = workspacePanelContext(input);
  return Object.values(panelDeclarations).map(panel => {
    const missing = disabledReason(panel, context);
    const requirement = missing && (panel.id === 'heatmap' ? needsType : pointRequirement(input));
    return {
      id: panel.id,
      category: { id: CATALOG_PRESENTATION[panel.id].category, title: C[CATALOG_PRESENTATION[panel.id].category] },
      kind: CATALOG_PRESENTATION[panel.id].kind,
      description: C[CATALOG_PRESENTATION[panel.id].description],
      title: panel.id === 'moduleMotions'
        ? { ko: panel.title.ko.replace('{module}', input.moduleId ?? 'Module'), en: panel.title.en.replace('{module}', input.moduleId ?? 'Module') }
        : panel.title,
      disabledReason: requirement?.full,
      shortDisabledReason: requirement?.short,
      requirement,
    };
  });
}

type ChartRowsArgs = { depth: Step; matrices: Readonly<Record<string, HwTimeMatrix | undefined>>; typeOrder?: readonly string[]; typeId: string | null; moduleType?: HwTimeModuleType; motionId: string | null; moduleId: string | null; selection: (type: string) => Checks; values?: PanelOptionValues; lang?: 'ko' | 'en'; allMotions?: boolean; hiddenSeriesIds?: ReadonlySet<string> };
export function projectBarData(data: HwTimeMatrix | undefined, checks: Checks, { depth, moduleId, motionId, allMotions }: Pick<ChartRowsArgs, 'depth' | 'moduleId' | 'motionId' | 'allMotions'>) {
  const motionsByModule = new Map<string, readonly string[]>();
  for (const [id, checkedMotions] of checks.motionsByModule) {
    if (depth === 4 && id !== moduleId) continue;
    const visible = depth === 2 || allMotions ? checkedMotions : checkedMotions.filter(id => id === motionId);
    if (visible.length) motionsByModule.set(id, visible);
  }
  const visibleMotions = new Set([...motionsByModule.values()].flat());
  return {
    motions: (data?.motions ?? []).filter(motion => visibleMotions.has(motion.id)),
    motionsByModule,
  };
}

export function chartRows({ depth, matrices, typeOrder = Object.keys(matrices), typeId, moduleType, motionId, moduleId, selection, values = {}, lang = 'ko', allMotions = false, hiddenSeriesIds }: ChartRowsArgs) {
  const data = typeId ? matrices[typeId] : undefined;
  let series: ChartSeries[];
  let rows: Omit<OrderableRow, 'total'>[];
  let moduleCount = 0;
  if (depth === 1) {
    const categories = [...new Set(typeOrder.flatMap(id => matrices[id]?.equipment ?? []))];
    series = typeOrder.flatMap((typeId, index) => {
      const matrix = matrices[typeId];
      if (!matrix) return [];
      const checks = selection(typeId);
      const equipmentWithType = new Set(matrix.equipment);
      const notApplicable = new Set(categories.filter(equipment => !equipmentWithType.has(equipment)));
      return [{ id: typeId, name: typeId, color: HW_TIME_MOTION_COLORS[index % HW_TIME_MOTION_COLORS.length]!, kind: 'bar' as const,
        ...(notApplicable.size ? { notApplicable } : {}),
        points: categories.map((equipment): ChartSeries['points'][number] => {
          if (notApplicable.has(equipment)) return [equipment, null];
          const sums = Array.from(checks.motionsByModule, ([module, motions]) => {
            const cell = matrix.cells.find(cell => cell.equipmentId === equipment && cell.moduleId === module);
            return cell ? checkedSum(cell, motions) : null;
          });
          const sum = completeSum(sums);
          return [equipment, sum === null ? null : sum / sums.length];
        }) }];
    });
    rows = categories.map(category => ({ category, levels: [category, ''] }));
  } else {
    const { motions, motionsByModule } = projectBarData(data, selection(typeId!), { depth, moduleId, motionId, allMotions });
    const domain = data ? matrixRows(data, new Set(motionsByModule.keys())) : [];
    moduleCount = motionsByModule.size;
    rows = domain.map(({ equipmentId, moduleId }) => ({
      category: depth === 4 ? equipmentId : rowLabel(equipmentId, moduleId),
      levels: [equipmentId, moduleId],
    }));
    series = motions.map(motion => {
      const modules = moduleType && new Set(modulesForMotion(moduleType, motion.id));
      const notApplicable = new Set<string>();
      const points = domain.map(({ moduleId, observation }, index): ChartSeries['points'][number] => {
        const { category } = rows[index]!;
        if (modules && !modules.has(moduleId)) {
          notApplicable.add(category);
          return [category, null];
        }
        const checked = motionsByModule.get(moduleId)!.includes(motion.id);
        return [category, checked ? observation?.motions[motion.id]?.value ?? null : null];
      });
      return { id: motion.id, name: motion.id, color: motion.color, kind: 'bar', points,
        ...(notApplicable.size ? { notApplicable } : {}) };
    });
  }
  const sort = (values.sort ?? 'original') as RowOrderSort;
  const shown = series.filter(item => !hiddenSeriesIds?.has(item.id));
  const sortableRows = rows.map((row, index) => {
    if (sort === 'original') return { ...row, total: null };
    let total: number | null = null;
    // Projections align at this index. Structural absence and unmeasured values both have null geometry.
    for (const item of shown) {
      const value = item.points[index]?.[1];
      if (value != null) total = (total ?? 0) + value;
    }
    return { ...row, total };
  });
  const ordered = orderRows(sortableRows, {
    sort, swap: depth > 1 && depth < 4 && values.group === 'module',
    levelLabels: depth > 1 && depth < 4 ? [HW_TIME_OVERVIEW_MESSAGES.equipment[lang], HW_TIME_OVERVIEW_MESSAGES.modules[lang]] : undefined,
  });
  series = series.map(item => {
    const byCategory = new Map(item.points);
    return { ...item, points: ordered.rows.map(row => [row.category, byCategory.get(row.category) ?? null]) };
  });
  return { series, visibleSeriesIds: shown.map(item => item.id), rowGroups: ordered.groups, equipmentCount: depth === 1 ? rows.length : data?.equipment.length ?? 0, moduleCount };
}
