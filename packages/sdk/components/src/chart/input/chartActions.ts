import type { Text } from '@ap/contracts';

export type ChartActionTakes = 'wheel' | 'drag' | 'key';

export const CHART_KEY_SETS = ['ctrl', 'letters'] as const;
export type ChartKeySet = (typeof CHART_KEY_SETS)[number];

export const CHART_KEY_SET_LABELS: Record<ChartKeySet, Text> = {
  ctrl: { ko: 'Ctrl 묶음', en: 'Ctrl set' },
  letters: { ko: '글자 묶음', en: 'Letter set' },
};

export type ChartActionSpec<Id extends string = string> = {
  readonly id: Id;
  readonly label: Text;
  readonly takes: ChartActionTakes;
  readonly defaults: Readonly<Record<ChartKeySet, string | null>>;
};

export const CHART_ACTIONS = [
  {
    id: 'time.zoom',
    label: { ko: '시간 확대·축소', en: 'Zoom time' },
    takes: 'wheel',
    defaults: { ctrl: 'Mod+Wheel', letters: 'KeyX+Wheel' },
  },
  {
    id: 'rows.zoom',
    label: { ko: '행 높이', en: 'Row height' },
    takes: 'wheel',
    defaults: { ctrl: 'Mod+Shift+Wheel', letters: 'KeyY+Wheel' },
  },
  {
    id: 'both.zoom',
    label: { ko: '시간과 행 함께', en: 'Zoom time and rows' },
    takes: 'wheel',
    defaults: { ctrl: null, letters: 'KeyZ+Wheel' },
  },
  {
    id: 'time.pan',
    label: { ko: '좌우 이동', en: 'Pan horizontally' },
    takes: 'wheel',
    defaults: { ctrl: 'Shift+Wheel', letters: 'Shift+Wheel' },
  },
  {
    id: 'range.pick',
    label: { ko: '구간 고르기', en: 'Select range' },
    takes: 'drag',
    defaults: { ctrl: 'Drag', letters: 'Drag' },
  },
  {
    id: 'view.drag',
    label: { ko: '끌어서 이동', en: 'Drag to pan' },
    takes: 'drag',
    defaults: { ctrl: 'Shift+Drag', letters: 'Shift+Drag' },
  },
  {
    id: 'time.zoomIn',
    label: { ko: '확대', en: 'Zoom in' },
    takes: 'key',
    defaults: { ctrl: 'Plus', letters: 'Plus' },
  },
  {
    id: 'time.zoomOut',
    label: { ko: '축소', en: 'Zoom out' },
    takes: 'key',
    defaults: { ctrl: 'Minus', letters: 'Minus' },
  },
  {
    id: 'rows.taller',
    label: { ko: '행 높게', en: 'Taller rows' },
    takes: 'key',
    defaults: { ctrl: 'Shift+ArrowUp', letters: 'Shift+ArrowUp' },
  },
  {
    id: 'rows.shorter',
    label: { ko: '행 낮게', en: 'Shorter rows' },
    takes: 'key',
    defaults: { ctrl: 'Shift+ArrowDown', letters: 'Shift+ArrowDown' },
  },
  {
    id: 'view.back',
    label: { ko: '보기 되돌리기', en: 'Undo view' },
    takes: 'key',
    defaults: { ctrl: 'Shift+KeyZ', letters: 'Shift+KeyZ' },
  },
  {
    id: 'view.all',
    label: { ko: '전체 시간', en: 'Full time range' },
    takes: 'key',
    defaults: { ctrl: null, letters: null },
  },
] as const satisfies readonly ChartActionSpec[];

export type ChartAction = (typeof CHART_ACTIONS)[number];
export type ChartActionId = ChartAction['id'];

const ACTION_BY_ID: Record<ChartActionId, ChartAction> = Object.fromEntries(
  CHART_ACTIONS.map((action) => [action.id, action]),
) as Record<ChartActionId, ChartAction>;

export function isChartActionId(id: string): id is ChartActionId {
  return Object.hasOwn(ACTION_BY_ID, id);
}

export function chartActionById(id: ChartActionId): ChartAction {
  return ACTION_BY_ID[id];
}
