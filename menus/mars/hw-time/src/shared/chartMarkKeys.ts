export const CHART_MARK_KEYS = {
  dayDrill: 'markDayDrill',
  equipmentDays: 'markEquipmentDays',
  heatmap: 'markHeatmap',
  scatter: 'markScatter',
  donut: 'markDonut',
  pareto: 'markPareto',
} as const;

export const CHART_MARK_PAGE_KEYS = Object.values(CHART_MARK_KEYS);
