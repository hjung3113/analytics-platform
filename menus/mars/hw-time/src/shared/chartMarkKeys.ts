export const CHART_MARK_KEYS = {
  dayDrill: 'markDayDrill',
  equipmentDays: 'markEquipmentDays',
  heatmap: 'markHeatmap',
  scatter: 'markScatter',
  donut: 'markDonut',
  pareto: 'markPareto',
} as const;

export const FRAME_MARK_KEY = 'markFrame';
export const CHART_MARK_PAGE_KEYS = [...Object.values(CHART_MARK_KEYS), FRAME_MARK_KEY];
