/** Host-only chart engine entry. */
export { chartTheme, EChart, token, type BrushCursor, type EChartProps } from './chart/EChart';
/** Host-only: the chart action list and its key rules, for the personal settings of the shell. Menus read no keys; `Timeline` does. */
export { CHART_ACTIONS, CHART_KEY_SET_LABELS, CHART_KEY_SETS, chartActionById, type ChartAction, type ChartActionId, type ChartKeySet } from './chart/input/chartActions';
export { bindingLabel, formatBinding, normalizeKeyCode, refusal } from './chart/input/chartBinding';
export {
  changedChartKeys, chartKeymap, chooseChartKeySet, conflictsOf, hasChartKeyChoices, readChartKeys, resetChartKeys, takeChartKey, turnOffChartKey, wantedBinding,
  type ChartKeymap, type ChartKeys,
} from './chart/input/chartKeymap';
/** Host-only: the settings window takes Escape before the timeline in it sees the key. */
export { escapeTimeline } from './chart/timeline/timelineView';
