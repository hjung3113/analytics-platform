import type { ThemeColorToken } from '@ap/ui/theme';
import type { HeatmapCategory, HeatmapCell, HeatmapSpec } from './AnalysisChart';
import type { CHART_MARKS } from './chartMarks';
import { HEATMAP_CATEGORY_TOKENS, UNKNOWN_HEATMAP_CATEGORY_TOKENS } from './heatmapCategories';

type ScaleId<Kind> = Kind extends 'sequential' ? 'rest' : Kind extends string ? `scale-${Kind}` : never;
type ScaleState = ScaleId<NonNullable<HeatmapSpec['scale']>['type']>;
type StatusDisplayState = `verdict-${NonNullable<HeatmapSpec['statusDisplay']>}`;

// Cell flags, category presence, selection and viewport geometry are computed branches,
// with samples built from their props rather than a separate source state union.
export type HeatmapState =
  | 'hover'
  | 'hover-on-selected'
  | 'unknown'
  | StatusDisplayState
  | 'unknown+verdict'
  | 'darkest+selected'
  | 'unknown+selected'
  | 'verdict+selected'
  | 'selected+drag'
  | 'adjacent-selected'
  | 'compact-selected'
  | 'compact-adjacent'
  | 'cell-label-overflow'
  | 'ramp-narrow'
  | ScaleState
  | 'scale-flat'
  | 'scale-diverging-reversed'
  | 'categorical'
  | 'categorical-unknown'
  | 'sparse-empty-coord'
  | 'controlled-vs-local'
  | 'non-actionable'
  | 'unshareable'
  | 'scroll-viewport'
  | 'table-view'
  | 'table-view-initial-unknown'
  | 'table-view-updated-unknown'
  | 'brush-mode'
  | 'empty'
  | 'error';

type HeatmapUnrenderedId = 'error';
export type HeatmapRenderedId = Exclude<HeatmapState, HeatmapUnrenderedId>;

type HeatmapCoordinate = { x: string; y: string };

export type HeatmapReachStep =
  | { kind: 'open-table' }
  | { kind: 'close-table' }
  | { kind: 'enable-brush' }
  | ({ kind: 'select' } & HeatmapCoordinate)
  | ({ kind: 'update-value'; value: HeatmapCell['value'] } & HeatmapCoordinate);

export type HeatmapSample = {
  title: string;
  unit: string;
  spec: HeatmapSpec;
  height?: number;
  layout?: 'narrow-ramp' | 'compact-box' | 'scroll-box';
  bindMarkSelection?: boolean;
  activation?: 'execute' | 'execute-and-details';
  steps?: readonly HeatmapReachStep[];
};

const selectInTable = (cells: readonly HeatmapCoordinate[], { closeTable }: { closeTable: boolean }): HeatmapReachStep[] => [
  { kind: 'open-table' },
  ...cells.map(cell => ({ kind: 'select' as const, ...cell })),
  ...(closeTable ? [{ kind: 'close-table' as const }] : []),
];

type HeatmapStateBase = {
  label: string;
  expected: string;
  interaction?: string;
  marks: readonly (keyof typeof CHART_MARKS)[];
  tokens: readonly ThemeColorToken[];
};

export type HeatmapRenderedState = HeatmapStateBase & {
  sample: HeatmapSample;
};

export type HeatmapUnrenderedState = HeatmapStateBase & {
  reason: string;
};

export type HeatmapStateDesign = HeatmapRenderedState | HeatmapUnrenderedState;

type HeatmapStateDefinitions = Record<HeatmapRenderedId, HeatmapRenderedState>
  & Record<HeatmapUnrenderedId, HeatmapUnrenderedState>;

export const heatmapSharedMeanings = {
  selection:
    '확정 선택은 chart-selection-outline 바깥선(selectionRingWidth + heatmapSelectionOffset, 좁은 칸은 heatmapCompactSelectionWidth + surface-card halo)·선택 요약·표 체크박스로 표시한다. 호버(heatmapHoverWidth, heatmapHoverOpacity)와 끌기 점선(heatmapBrushWidth)은 확정 선택을 덮지 않는다.',
  focus:
    '캔버스는 키보드 정지점이 아니며 minRowHeight 스크롤 영역만 tabIndex={0}이고 캔버스 클릭은 preventDefault()로 원치 않는 초점 링을 막는다. 키보드 초점은 «표로 보기» 체크박스와 요약·실행 버튼이 소유한다.',
  valuePreservation:
    '셀 채움은 불투명(opacity: 1)으로 범례와 일치시키고 0·null(«미확인»)·좌표 빈자리를 구분한다. 끌기·호버·선택만으로 데이터 값·전역 Context·실행을 바꾸지 않는다.',
} as const;

const SEQUENTIAL_DOMAIN: [number, number] = [0, 100];
const DANGER_STATUS: NonNullable<HeatmapCell['status']> = { tone: 'danger', label: '경고', reason: '상한 초과' };
const SAMPLE_CATEGORIES: readonly HeatmapCategory[] = [
  { id: 'ok', label: { ko: '정상', en: 'OK' }, tone: 'success' },
  { id: 'warn', label: { ko: '주의', en: 'Warn' }, tone: 'warning' },
  { id: 'crit', label: { ko: '이상', en: 'Critical' }, tone: 'danger' },
  { id: 'idle', label: { ko: '대기', en: 'Idle' }, tone: 'neutral' },
  { id: 'info', label: { ko: '참고', en: 'Info' }, tone: 'info' },
];
const ALL_CATEGORY_TOKENS: readonly ThemeColorToken[] = Object.values(HEATMAP_CATEGORY_TOKENS).flatMap(
  pair => [pair.fill, pair.text],
);
const textToken = (utility: `text-${ThemeColorToken}`): ThemeColorToken => utility.slice(5) as ThemeColorToken;

const COMPACT_LABELS = ['A', 'B', 'C', 'D', 'E'];

/** Design evidence for chart.heatmap tests and Storybook state collection. Kept out of the chart's runtime graph. */
export const heatmapStates: HeatmapStateDefinitions = {
  rest: {
    label: '기본 셀 (순차 스케일)',
    expected: '셀 채움이 불투명(opacity: 1)이고 범례 토큰(chart-heat-seq-0..4)과 일치하며 둥근 사각형 간격(heatmapGap, heatmapGapPitchShare, heatmapRadius)을 유지한다.',
    marks: ['heatmapGap', 'heatmapGapPitchShare', 'heatmapRadius'],
    tokens: ['chart-heat-seq-0', 'chart-heat-seq-4'],
    sample: {
      title: '기본 순차 히트맵',
      unit: 's',
      spec: {
        kind: 'heatmap',
        scale: { type: 'sequential', domain: SEQUENTIAL_DOMAIN },
        xLabels: ['A', 'B'],
        yLabels: ['SYN'],
        cells: [
          { x: 'A', y: 'SYN', value: 0 },
          { x: 'B', y: 'SYN', value: 100 },
        ],
      },
    },
  },
  hover: {
    label: '포인터 호버',
    expected: '선택되지 않은 셀 위에 포인터를 올리면 heatmapHoverWidth·heatmapHoverOpacity의 chart-selection-outline Rect가 그려지고, mouseout/globalout에서 제거된다.',
    interaction: '선택되지 않은 셀 위로 포인터를 올렸다 내린다.',
    marks: ['heatmapHoverWidth', 'heatmapHoverOpacity', 'heatmapRadius'],
    tokens: ['chart-selection-outline'],
    sample: {
      title: '호버 미리보기',
      unit: 's',
      spec: {
        kind: 'heatmap',
        scale: { type: 'sequential', domain: SEQUENTIAL_DOMAIN },
        xLabels: ['A', 'B'],
        yLabels: ['SYN'],
        cells: [
          { x: 'A', y: 'SYN', value: 20 },
          { x: 'B', y: 'SYN', value: 80 },
        ],
      },
    },
  },
  'hover-on-selected': {
    label: '선택 셀 위 호버 억제',
    expected: '이미 선택된 셀에 포인터를 올려도 호버 Rect를 덧그리지 않아 확정 선택선이 유지된다.',
    interaction: '선택된 셀(A · SYN) 위로 포인터를 올린다.',
    marks: ['selectionRingWidth', 'heatmapSelectionOffset', 'heatmapHoverWidth', 'heatmapHoverOpacity'],
    tokens: ['chart-selection-outline'],
    sample: {
      title: '선택 셀 호버 억제',
      unit: 's',
      spec: {
        kind: 'heatmap',
        scale: { type: 'sequential', domain: SEQUENTIAL_DOMAIN },
        xLabels: ['A', 'B'],
        yLabels: ['SYN'],
        cells: [
          { x: 'A', y: 'SYN', value: 100 },
          { x: 'B', y: 'SYN', value: 20 },
        ],
        selectedCell: { x: 'A', y: 'SYN' },
      },
    },
  },
  unknown: {
    label: '비선택 결측 (null)',
    expected: '오늘 동작: value: null 셀은 chart-no-data 채움, 셀 크기에 맞춰 heatmapUnknownWidth 이하로 조정한 chart-no-data-pattern 점선 테두리, «미확인» 라벨·툴팁·표로 표시된다. 후속 결정: «미확인»/«미측정» 용어 통일과 빗금 전환은 별도 단계.',
    marks: ['heatmapUnknownWidth', 'heatmapRadius'],
    tokens: ['chart-no-data', 'chart-no-data-pattern'],
    sample: {
      title: '결측 셀',
      unit: 's',
      spec: {
        kind: 'heatmap',
        scale: { type: 'sequential', domain: SEQUENTIAL_DOMAIN },
        xLabels: ['A', 'B'],
        yLabels: ['SYN'],
        cells: [
          { x: 'A', y: 'SYN', value: null },
          { x: 'B', y: 'SYN', value: 50 },
        ],
      },
    },
  },
  'verdict-marker': {
    label: '비선택 판정 (marker 기본)',
    expected: '오늘 동작: statusDisplay 기본값(marker)은 안쪽 상태 테두리(__statusOutline, 대비와 셀 크기에 따라 surface-card 또는 전경색 __statusBacking)와 셀 안 {status|■} 배지(heatmapStatusLabelGap)를 함께 그린다. 후속 결정: 셀 사유 읽기 문구 정리는 별도 단계.',
    marks: ['heatmapStatusLabelGap', 'heatmapRadius'],
    tokens: ['chart-heat-seq-1', 'chart-status-critical', 'surface-card'],
    sample: {
      title: '판정 셀 (marker)',
      unit: 's',
      spec: {
        kind: 'heatmap',
        scale: { type: 'sequential', domain: SEQUENTIAL_DOMAIN },
        statusDisplay: 'marker',
        xLabels: ['A', 'B'],
        yLabels: ['SYN'],
        cells: [
          { x: 'A', y: 'SYN', value: 25, status: DANGER_STATUS },
          { x: 'B', y: 'SYN', value: 0 },
        ],
      },
    },
  },
  'verdict-border': {
    label: '비선택 판정 (border 전용)',
    expected: 'statusDisplay: "border"는 안쪽 상태 테두리와 대비 받침·툴팁·범례·표 텍스트를 유지하면서 셀 안 반복 {status|...} 기호만 생략한다.',
    marks: ['heatmapRadius'],
    tokens: ['chart-heat-seq-1', 'chart-status-critical', 'surface-card'],
    sample: {
      title: '판정 셀 (border)',
      unit: 's',
      spec: {
        kind: 'heatmap',
        scale: { type: 'sequential', domain: SEQUENTIAL_DOMAIN },
        statusDisplay: 'border',
        xLabels: ['A', 'B'],
        yLabels: ['SYN'],
        cells: [
          { x: 'A', y: 'SYN', value: 25, status: DANGER_STATUS },
          { x: 'B', y: 'SYN', value: 0 },
        ],
      },
    },
  },
  'unknown+verdict': {
    label: '결측 + 판정',
    expected: '오늘 동작: value: null에 status가 함께 있으면 __missingOutline을 생략하고 __statusOutline을 점선(dashed)으로 그린다. 후속 결정: neutral border 구분 및 선 규칙 정리는 별도 단계.',
    marks: ['heatmapStatusLabelGap', 'heatmapRadius'],
    tokens: ['chart-no-data', 'chart-status-critical', 'surface-card'],
    sample: {
      title: '결측 + 판정',
      unit: 's',
      spec: {
        kind: 'heatmap',
        scale: { type: 'sequential', domain: SEQUENTIAL_DOMAIN },
        xLabels: ['A', 'B'],
        yLabels: ['SYN'],
        cells: [
          { x: 'A', y: 'SYN', value: null, status: DANGER_STATUS },
          { x: 'B', y: 'SYN', value: 50 },
        ],
      },
    },
  },
  'darkest+selected': {
    label: '최고 농도 + 선택',
    expected: '넉넉한 칸에서 chart-heat-seq-4 불투명 채움 바깥에 heatmapSelectionOffset 간격을 두고 selectionRingWidth의 chart-selection-outline 실선을 그린다(surface-card halo 미사용).',
    marks: ['selectionRingWidth', 'heatmapSelectionOffset', 'heatmapRadius'],
    tokens: ['chart-heat-seq-4', 'chart-selection-outline'],
    sample: {
      title: '최고 농도 선택',
      unit: 's',
      spec: {
        kind: 'heatmap',
        scale: { type: 'sequential', domain: SEQUENTIAL_DOMAIN },
        xLabels: ['A', 'B'],
        yLabels: ['SYN'],
        cells: [
          { x: 'A', y: 'SYN', value: 100 },
          { x: 'B', y: 'SYN', value: 0 },
        ],
        selectedCell: { x: 'A', y: 'SYN' },
      },
    },
  },
  'verdict+selected': {
    label: '판정 + 선택',
    expected: '최고 농도 채움(chart-heat-seq-4) 안쪽의 상태 테두리·surface-card 배지 바깥으로 heatmapSelectionOffset + selectionRingWidth의 chart-selection-outline을 그려 판정과 선택이 겹치지 않는다.',
    marks: ['selectionRingWidth', 'heatmapSelectionOffset', 'heatmapRadius', 'heatmapStatusLabelGap'],
    tokens: ['chart-heat-seq-4', 'chart-status-critical', 'chart-selection-outline', 'surface-card'],
    sample: {
      title: '판정 + 선택',
      unit: 's',
      spec: {
        kind: 'heatmap',
        scale: { type: 'sequential', domain: SEQUENTIAL_DOMAIN },
        xLabels: ['A', 'B'],
        yLabels: ['SYN'],
        cells: [
          { x: 'A', y: 'SYN', value: 100, status: DANGER_STATUS },
          { x: 'B', y: 'SYN', value: 0 },
        ],
        selectedCell: { x: 'A', y: 'SYN' },
      },
    },
  },
  'unknown+selected': {
    label: '결측 + 선택',
    expected: '오늘 동작: 제어 선택(selectedCell)과 넉넉한 칸 로컬 선택은 실선 바깥선, 좁은 칸 단독 로컬 선택은 점선 바깥선(dashed)을 그리며 안쪽 __missingOutline(heatmapUnknownWidth 이하의 점선)을 유지한다. 후속 결정: 모든 칸 크기에서 unknown+selected 실선 통일은 별도 단계.',
    marks: ['heatmapUnknownWidth', 'selectionRingWidth', 'heatmapSelectionOffset', 'heatmapRadius'],
    tokens: ['chart-no-data', 'chart-no-data-pattern', 'chart-selection-outline'],
    sample: {
      title: '결측 + 선택',
      unit: 's',
      spec: {
        kind: 'heatmap',
        scale: { type: 'sequential', domain: SEQUENTIAL_DOMAIN },
        xLabels: ['A', 'B'],
        yLabels: ['SYN'],
        cells: [
          { x: 'A', y: 'SYN', value: null },
          { x: 'B', y: 'SYN', value: 50 },
        ],
        selectedCell: { x: 'A', y: 'SYN' },
      },
    },
  },
  'selected+drag': {
    label: '선택 유지 중 끌기',
    expected: '끌기 테두리는 투명 채움 + heatmapBrushWidth 점선이며, 끌기가 진행 중이거나 빈 끌기가 취소되어도 기존 확정 선택이 보존된다.',
    interaction: '선택 상태에서 범위 선택 끌기를 시작하거나 빈 영역에서 취소한다.',
    marks: ['heatmapBrushWidth', 'selectionRingWidth', 'heatmapSelectionOffset'],
    tokens: ['chart-selection-outline'],
    sample: {
      title: '선택 중 범위 끌기',
      unit: 's',
      steps: [{ kind: 'enable-brush' }],
      spec: {
        kind: 'heatmap',
        scale: { type: 'sequential', domain: SEQUENTIAL_DOMAIN },
        xLabels: ['A', 'B'],
        yLabels: ['SYN'],
        cells: [
          { x: 'A', y: 'SYN', value: 100 },
          { x: 'B', y: 'SYN', value: 0 },
        ],
        selectedCell: { x: 'A', y: 'SYN' },
      },
    },
  },
  'adjacent-selected': {
    label: '인접 셀 다중 선택 (넉넉한 칸)',
    expected: '넉넉한 칸에서 인접한 두 셀을 선택하면 각 셀 바깥에 heatmapSelectionOffset + selectionRingWidth의 분리된 둥근 링이 한 경로로 그려진다(surface-card halo 미사용).',
    interaction: '표 또는 끌기로 인접한 두 셀(A, B)을 함께 선택한다.',
    marks: ['selectionRingWidth', 'heatmapSelectionOffset', 'heatmapRadius'],
    tokens: ['chart-selection-outline'],
    sample: {
      title: '인접 셀 선택',
      unit: 's',
      steps: selectInTable([{ x: 'A', y: 'SYN' }, { x: 'B', y: 'SYN' }], { closeTable: true }),
      spec: {
        kind: 'heatmap',
        scale: { type: 'sequential', domain: SEQUENTIAL_DOMAIN },
        xLabels: ['A', 'B'],
        yLabels: ['SYN'],
        cells: [
          { x: 'A', y: 'SYN', value: 100 },
          { x: 'B', y: 'SYN', value: 60 },
        ],
      },
    },
  },
  'compact-selected': {
    label: '조밀 셀 단독 선택 (compact halo)',
    expected: '짧은 변이 heatmapCompactSelectionMinSide 미만이거나 간격이 좁으면 heatmapCompactSelectionWidth 바깥선 아래에 heatmapCompactSelectionHalo surface-card halo를 깔아 어두운 이웃과 3:1 이상 분리한다.',
    marks: [
      'heatmapCompactSelectionMinSide',
      'heatmapCompactSelectionWidth',
      'heatmapCompactSelectionHalo',
      'heatmapGap',
      'heatmapGapPitchShare',
      'heatmapRadius',
    ],
    tokens: ['chart-heat-seq-4', 'chart-selection-outline', 'surface-card'],
    sample: {
      title: '조밀 셀 단독 선택',
      unit: 's',
      height: 180,
      layout: 'compact-box',
      spec: {
        kind: 'heatmap',
        scale: { type: 'sequential', domain: SEQUENTIAL_DOMAIN },
        xLabels: Array.from({ length: 24 }, (_, index) => `X${index + 1}`),
        yLabels: ['R1', 'R2', 'R3'],
        cells: ['R1', 'R2', 'R3'].flatMap(y =>
          Array.from({ length: 24 }, (_, index) => ({ x: `X${index + 1}`, y, value: 100 })),
        ),
        selectedCell: { x: 'X12', y: 'R2' },
      },
    },
  },
  'compact-adjacent': {
    label: '조밀 셀 인접·구멍·분리 선택',
    expected: '조밀 영역에서 인접 선택의 공유 경계는 생략하고 구멍과 떨어진 셀의 외곽선을 heatmapCompactSelectionWidth + surface-card halo로 유지한다.',
    interaction: '조밀 격자의 데이터가 있는 부분에서 가운데 구멍과 떨어진 셀을 함께 선택한다.',
    marks: ['heatmapCompactSelectionMinSide', 'heatmapCompactSelectionWidth', 'heatmapCompactSelectionHalo'],
    tokens: ['chart-heat-seq-4', 'chart-selection-outline', 'surface-card'],
    sample: {
      title: '조밀 영역 인접·구멍 선택',
      unit: 's',
      height: 180,
      layout: 'compact-box',
      steps: selectInTable([
        { x: 'A', y: 'A' }, { x: 'B', y: 'A' }, { x: 'C', y: 'A' },
        { x: 'A', y: 'B' }, { x: 'C', y: 'B' },
        { x: 'A', y: 'C' }, { x: 'B', y: 'C' }, { x: 'C', y: 'C' }, { x: 'E', y: 'E' },
      ], { closeTable: true }),
      spec: {
        kind: 'heatmap',
        scale: { type: 'sequential', domain: SEQUENTIAL_DOMAIN },
        xLabels: [...COMPACT_LABELS, ...Array.from({ length: 40 }, (_, index) => `X${index + 1}`)],
        yLabels: COMPACT_LABELS,
        cells: COMPACT_LABELS.flatMap(y => COMPACT_LABELS.map(x => ({ x, y, value: 100 }))),
      },
    },
  },
  'cell-label-overflow': {
    label: '좁은 셀 라벨 숨김',
    expected: '셀 폭이 heatmapLabelPadding 포함 텍스트 폭보다 좁으면 내부 «미확인» 라벨을 비우고(__missingOutline과 툴팁 «미확인»은 유지), 충분한 폭에서 다시 표시한다.',
    marks: ['heatmapLabelPadding', 'heatmapUnknownWidth'],
    tokens: ['chart-no-data', 'chart-no-data-pattern'],
    sample: {
      title: '좁은 셀 라벨 생략',
      unit: 's',
      spec: {
        kind: 'heatmap',
        scale: { type: 'sequential', domain: SEQUENTIAL_DOMAIN },
        xLabels: ['A', 'B'],
        yLabels: ['SYN'],
        cells: [
          { x: 'A', y: 'SYN', value: null },
          { x: 'B', y: 'SYN', value: 0 },
        ],
      },
    },
  },
  'ramp-narrow': {
    label: '좁은 범례 눈금 배치',
    expected: '범례 양 끝값과 기준 문구의 위치는 고정한다. 표시하는 라벨 사이는 8px 이상 띄운다. 기준 양옆의 경계값은 자기 눈금을 덮고 띠 안에 머무는 가장 가까운 위치로 옮길 수 있다. 나머지 중간 값은 자기 눈금에 가운데를 맞춘다. 자리가 부족한 라벨은 숨기고 aria-label에는 전체 값을 남긴다.',
    marks: [],
    tokens: ['chart-heat-seq-0', 'chart-heat-seq-1', 'chart-heat-seq-2', 'chart-heat-seq-3', 'chart-heat-seq-4'],
    sample: {
      title: '좁은 범례',
      unit: 's',
      layout: 'narrow-ramp',
      spec: {
        kind: 'heatmap',
        scale: { type: 'sequential', domain: SEQUENTIAL_DOMAIN },
        xLabels: ['A'],
        yLabels: ['SYN'],
        cells: [{ x: 'A', y: 'SYN', value: 25 }],
      },
    },
  },
  'scale-diverging': {
    label: '양극 스케일 (diverging)',
    expected: '기준값(pivot) 대칭 5단계가 chart-heat-div-0..4 불투명 채움과 HeatmapRamp 범례·기준 표식에 일치한다.',
    marks: ['heatmapGap', 'heatmapRadius'],
    tokens: ['chart-heat-div-0', 'chart-heat-div-1', 'chart-heat-div-2', 'chart-heat-div-3', 'chart-heat-div-4'],
    sample: {
      title: '양극 스케일 히트맵',
      unit: 's',
      spec: {
        kind: 'heatmap',
        scale: { type: 'diverging', pivot: 0, domain: [-20, 20], pivotLabel: '기준 0' },
        xLabels: ['X1', 'X2', 'X3', 'X4', 'X5'],
        yLabels: ['SYN'],
        cells: [-20, -10, 0, 10, 20].map((value, index) => ({ x: `X${index + 1}`, y: 'SYN', value })),
      },
    },
  },
  'scale-diverging-reversed': {
    label: '양극 스케일 (lowerIsBetter: false)',
    expected: 'lowerIsBetter: false이면 chart-heat-div-4부터 chart-heat-div-0까지의 역순을 셀 채움과 HeatmapRamp 범례에 똑같이 적용한다.',
    marks: ['heatmapGap', 'heatmapRadius'],
    tokens: ['chart-heat-div-0', 'chart-heat-div-1', 'chart-heat-div-2', 'chart-heat-div-3', 'chart-heat-div-4'],
    sample: {
      title: '양극 스케일 히트맵',
      unit: 's',
      spec: {
        kind: 'heatmap',
        scale: { type: 'diverging', lowerIsBetter: false, pivot: 0, domain: [-20, 20], pivotLabel: '기준 0' },
        xLabels: ['X1', 'X2', 'X3', 'X4', 'X5'],
        yLabels: ['SYN'],
        cells: [-20, -10, 0, 10, 20].map((value, index) => ({ x: `X${index + 1}`, y: 'SYN', value })),
      },
    },
  },
  'scale-threshold': {
    label: '임계 스케일 (threshold)',
    expected: '승인된 임계 구간이 chart-status-good·warn·critical 불투명 채움과 3단계 임계 범례에 일치한다.',
    marks: ['heatmapGap', 'heatmapRadius'],
    tokens: ['chart-status-good', 'chart-status-warn', 'chart-status-critical'],
    sample: {
      title: '임계 스케일 히트맵',
      unit: 's',
      spec: {
        kind: 'heatmap',
        scale: { type: 'threshold', breaks: [10, 20], labels: ['양호', '주의', '경고'] },
        xLabels: ['X1', 'X2', 'X3'],
        yLabels: ['SYN'],
        cells: [
          { x: 'X1', y: 'SYN', value: 5 },
          { x: 'X2', y: 'SYN', value: 15 },
          { x: 'X3', y: 'SYN', value: 25 },
        ],
      },
    },
  },
  'scale-flat': {
    label: '단일 값 스케일 (min === max)',
    expected: '모든 값이 같으면 중간 색(chart-heat-seq-2)과 단일 스텝 범례 1개만 그린다.',
    marks: ['heatmapGap', 'heatmapRadius'],
    tokens: ['chart-heat-seq-2'],
    sample: {
      title: '단일 값 히트맵',
      unit: 's',
      spec: {
        kind: 'heatmap',
        xLabels: ['A', 'B'],
        yLabels: ['SYN'],
        cells: [
          { x: 'A', y: 'SYN', value: 7 },
          { x: 'B', y: 'SYN', value: 7 },
        ],
      },
    },
  },
  categorical: {
    label: '범주형 채움 (categories)',
    expected: '각 Tone의 채움·글자 색이 HEATMAP_CATEGORY_TOKENS와 일치하고 범례에 범주 목록을 표시한다.',
    marks: ['heatmapGap', 'heatmapRadius'],
    tokens: ALL_CATEGORY_TOKENS,
    sample: {
      title: '범주형 히트맵',
      unit: '건',
      spec: {
        kind: 'heatmap',
        categories: SAMPLE_CATEGORIES,
        xLabels: ['OK', 'WARN', 'CRIT', 'IDLE', 'INFO'],
        yLabels: ['SYN'],
        cells: [
          { x: 'OK', y: 'SYN', value: 1, category: 'ok' },
          { x: 'WARN', y: 'SYN', value: 2, category: 'warn' },
          { x: 'CRIT', y: 'SYN', value: 3, category: 'crit' },
          { x: 'IDLE', y: 'SYN', value: 4, category: 'idle' },
          { x: 'INFO', y: 'SYN', value: 5, category: 'info' },
        ],
      },
    },
  },
  'categorical-unknown': {
    label: '범주형 미지정 범주',
    expected: 'categories 목록에 없거나 비어 있는 category는 UNKNOWN_HEATMAP_CATEGORY_TOKENS의 결측 채움·기본 글자 토큰과 «미확인» 범주 라벨로 표시한다.',
    marks: ['heatmapGap', 'heatmapRadius'],
    tokens: [UNKNOWN_HEATMAP_CATEGORY_TOKENS.fill, UNKNOWN_HEATMAP_CATEGORY_TOKENS.text],
    sample: {
      title: '미지정 범주 히트맵',
      unit: '건',
      spec: {
        kind: 'heatmap',
        categories: SAMPLE_CATEGORIES.slice(0, 1),
        xLabels: ['A', 'B'],
        yLabels: ['SYN'],
        cells: [
          { x: 'A', y: 'SYN', value: 1, category: 'ok' },
          { x: 'B', y: 'SYN', value: 2, category: 'unmapped' },
        ],
      },
    },
  },
  'sparse-empty-coord': {
    label: '좌표 빈자리 (sparse)',
    expected: 'cells에 없는 좌표는 시리즈 점과 표 체크박스를 만들지 않고, 요약 문구에 빈 좌표 수를 기록한다.',
    marks: ['heatmapGap', 'heatmapRadius'],
    tokens: ['chart-heat-seq-0', 'chart-heat-seq-4'],
    sample: {
      title: '좌표 빈자리 히트맵',
      unit: 's',
      spec: {
        kind: 'heatmap',
        scale: { type: 'sequential', domain: SEQUENTIAL_DOMAIN },
        xLabels: ['A', 'B', 'C'],
        yLabels: ['R1', 'R2'],
        cells: [
          { x: 'A', y: 'R1', value: 0 },
          { x: 'C', y: 'R2', value: 100 },
        ],
      },
    },
  },
  'controlled-vs-local': {
    label: '제어 선택(selectedCell)과 표 선택 전환',
    expected: 'selectedCell이 주어지면 해당 칸에 선택선을 그리고 selectedCell: null이면 해제한다. cellActivation이 있을 때 표에서 값이 있는 1칸을 고르면 요약·실행 대상과 테두리가 그 칸으로 바뀐다.',
    interaction: 'selectedCell을 null로 바꾸거나 표에서 다른 셀 체크박스를 선택한다.',
    marks: ['selectionRingWidth', 'heatmapSelectionOffset'],
    tokens: ['chart-selection-outline'],
    sample: {
      title: '제어 vs 표 선택',
      unit: 's',
      activation: 'execute',
      steps: selectInTable([{ x: 'B', y: 'SYN' }], { closeTable: false }),
      spec: {
        kind: 'heatmap',
        scale: { type: 'sequential', domain: SEQUENTIAL_DOMAIN },
        xLabels: ['A', 'B'],
        yLabels: ['SYN'],
        cells: [
          { x: 'A', y: 'SYN', value: 20 },
          { x: 'B', y: 'SYN', value: 90 },
        ],
        selectedCell: { x: 'A', y: 'SYN' },
      },
    },
  },
  'non-actionable': {
    label: '실행 불가 셀 (actionable: false)',
    expected: 'actionable: false 셀도 선택 테두리와 요약에는 표시되지만 «선택 지점 실행»과 «상세» 버튼은 비활성으로 유지된다.',
    marks: ['selectionRingWidth', 'heatmapSelectionOffset'],
    tokens: ['chart-selection-outline'],
    sample: {
      title: '실행 불가 셀',
      unit: 's',
      activation: 'execute-and-details',
      spec: {
        kind: 'heatmap',
        scale: { type: 'sequential', domain: SEQUENTIAL_DOMAIN },
        xLabels: ['A', 'B'],
        yLabels: ['SYN'],
        cells: [
          { x: 'A', y: 'SYN', value: 40, actionable: false },
          { x: 'B', y: 'SYN', value: 80 },
        ],
        selectedCell: { x: 'A', y: 'SYN' },
      },
    },
  },
  unshareable: {
    label: '공유 불가 셀 (markSelectable: false)',
    expected: 'markSelection이 바인딩되면 markSelectable: false 셀은 markKeys에서 제외되어 표 체크박스가 비활성화되고 클릭으로 공유 선택에 추가되지 않는다.',
    interaction: '«표로 보기»에서 markSelectable: false 행의 체크박스를 확인한다.',
    marks: ['heatmapGap', 'heatmapRadius'],
    tokens: ['chart-heat-seq-0'],
    sample: {
      title: '공유 불가 셀',
      unit: 's',
      bindMarkSelection: true,
      steps: [{ kind: 'open-table' }],
      spec: {
        kind: 'heatmap',
        scale: { type: 'sequential', domain: SEQUENTIAL_DOMAIN },
        xLabels: ['A', 'B'],
        yLabels: ['SYN'],
        cells: [
          { x: 'A', y: 'SYN', value: 0, markSelectable: false },
          { x: 'B', y: 'SYN', value: 80 },
        ],
      },
    },
  },
  'scroll-viewport': {
    label: '세로 스크롤 뷰포트 (minRowHeight)',
    expected: 'heatmapMinCanvasHeight가 minRowHeight와 행 수로 캔버스 높이의 하한을 정한다. minRowHeight가 설정되면 플롯 컨테이너가 tabIndex={0}·overflow-y-auto가 되고, 캔버스 Shift+click의 mousedown에서 preventDefault()를 호출해 스크롤 영역으로 초점이 튀지 않는다.',
    interaction: '캔버스에서 Shift+click하거나 키보드 Tab으로 스크롤 영역에 진입한다.',
    marks: ['heatmapGap', 'heatmapRadius'],
    tokens: ['chart-heat-seq-0', 'chart-heat-seq-4'],
    sample: {
      title: '행 최소 높이 스크롤',
      unit: 's',
      height: 160,
      layout: 'scroll-box',
      spec: {
        kind: 'heatmap',
        scale: { type: 'sequential', domain: SEQUENTIAL_DOMAIN },
        minRowHeight: 36,
        xLabels: ['A', 'B'],
        yLabels: ['R1', 'R2', 'R3', 'R4', 'R5', 'R6'],
        cells: ['R1', 'R2', 'R3', 'R4', 'R5', 'R6'].flatMap((y, rowIndex) => [
          { x: 'A', y, value: rowIndex * 20 },
          { x: 'B', y, value: 100 - rowIndex * 20 },
        ]),
      },
    },
  },
  'table-view': {
    label: '표로 보기 동기화',
    expected: '«표로 보기» 토글 시 데이터 표가 열리고 체크박스 선택이 캔버스 선택선·선택 요약과 양방향 동기화된다.',
    interaction: '«표로 보기» 버튼을 눌러 표를 열고 첫 행 체크박스를 선택한다.',
    marks: ['selectionRingWidth', 'heatmapSelectionOffset'],
    tokens: ['surface-sunken', 'chart-selection-outline'],
    sample: {
      title: '표로 보기',
      unit: 's',
      steps: selectInTable([{ x: 'A', y: 'SYN' }], { closeTable: false }),
      spec: {
        kind: 'heatmap',
        scale: { type: 'sequential', domain: SEQUENTIAL_DOMAIN },
        xLabels: ['A', 'B'],
        yLabels: ['SYN'],
        cells: [
          { x: 'A', y: 'SYN', value: 30 },
          { x: 'B', y: 'SYN', value: 90 },
        ],
      },
    },
  },
  'table-view-initial-unknown': {
    label: '표에서 처음 결측 셀 고르기',
    expected: '처음부터 결측인 B의 체크박스를 선택하면 체크가 생긴다. 캔버스 선택선과 요약 및 실행 대상은 제어 셀 A에 남는다. B에 값이 뒤늦게 들어와도 같은 선택이 유지된다.',
    marks: ['selectionRingWidth', 'heatmapSelectionOffset', 'heatmapUnknownWidth'],
    tokens: ['chart-selection-outline', 'chart-no-data'],
    sample: {
      title: '표에서 처음 결측 셀 고르기',
      unit: 's',
      activation: 'execute',
      steps: [
        ...selectInTable([{ x: 'B', y: 'SYN' }], { closeTable: false }),
        { kind: 'update-value', x: 'B', y: 'SYN', value: 90 },
      ],
      spec: {
        kind: 'heatmap',
        xLabels: ['A', 'B'],
        yLabels: ['SYN'],
        cells: [{ x: 'A', y: 'SYN', value: 30 }, { x: 'B', y: 'SYN', value: null }],
        selectedCell: { x: 'A', y: 'SYN' },
      },
    },
  },
  'table-view-updated-unknown': {
    label: '표로 고른 값이 결측으로 바뀜',
    expected: '표에서 고른 값이 같은 좌표에서 결측으로 바뀌면 체크·선택선·요약·실행 대상을 B에 유지한다.',
    marks: ['selectionRingWidth', 'heatmapSelectionOffset', 'heatmapUnknownWidth'],
    tokens: ['chart-selection-outline', 'chart-no-data'],
    sample: {
      title: '표로 고른 값이 결측으로 바뀜',
      unit: 's',
      activation: 'execute',
      steps: [
        ...selectInTable([{ x: 'B', y: 'SYN' }], { closeTable: false }),
        { kind: 'update-value', x: 'B', y: 'SYN', value: null },
      ],
      spec: {
        kind: 'heatmap',
        xLabels: ['A', 'B'],
        yLabels: ['SYN'],
        cells: [{ x: 'A', y: 'SYN', value: 30 }, { x: 'B', y: 'SYN', value: 90 }],
        selectedCell: { x: 'A', y: 'SYN' },
      },
    },
  },
  'brush-mode': {
    label: '구간 선택 모드 (brushMode)',
    expected: '오늘 동작: «구간 선택» 버튼이 aria-pressed="true"가 되면 사각 끌기 커서가 켜지고 셀 클릭 실행(cellActivation)이 억제된다. 후속 결정: 계약 16-00 Brush 문구 정리는 별도 단계.',
    interaction: '«구간 선택» 버튼을 눌러 끌기 모드를 켠다.',
    marks: ['heatmapBrushWidth'],
    tokens: ['chart-selection-outline'],
    sample: {
      title: '구간 선택 모드',
      unit: 's',
      steps: [{ kind: 'enable-brush' }],
      activation: 'execute',
      spec: {
        kind: 'heatmap',
        scale: { type: 'sequential', domain: SEQUENTIAL_DOMAIN },
        xLabels: ['A', 'B'],
        yLabels: ['SYN'],
        cells: [
          { x: 'A', y: 'SYN', value: 20 },
          { x: 'B', y: 'SYN', value: 80 },
        ],
      },
    },
  },
  empty: {
    label: '빈 데이터 (empty)',
    expected: 'cells가 비어 있으면 캔버스(role="img")를 마운트하지 않고 보조 텍스트 색의 빈 상태 안내 문구를 보여준다.',
    marks: [],
    tokens: [textToken('text-text-secondary')],
    sample: {
      title: '빈 히트맵',
      unit: 's',
      spec: {
        kind: 'heatmap',
        scale: { type: 'sequential', domain: SEQUENTIAL_DOMAIN },
        xLabels: ['A', 'B'],
        yLabels: ['SYN'],
        cells: [],
      },
    },
  },
  error: {
    label: '오류 상태 (미표현)',
    expected: '히트맵 내부에서 직접 그리지 않는다.',
    reason: '조회 오류는 호출자가 소유한다. 공용 EChart 초기화 실패는 chartFailedStart.test.tsx에서 검증한다.',
    marks: [],
    tokens: [],
  },
};
