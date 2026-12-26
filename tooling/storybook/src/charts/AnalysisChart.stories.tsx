import type { Meta, StoryObj } from '@storybook/react-vite';
import { AnalysisChart } from '@ap/components';
import { ALARM_CODES, CYCLE_STATS, CYCLE_VALUES, DAYS, DOWNTIME, EQUIPMENT, HEAT_CELLS, PROCESSES, SCATTER } from '../equipment';
import { guidedPage } from '../guidance';
import { platformDecorator } from '../platform';

/** 종류별 차트(`spec.kind`): 히트맵·도넛·산점도·상자 그림·파레토·순위 막대·히스토그램·생키. 선택은 차트 안 상태이고 표로 보기가 같은 데이터를 보인다(ADR-0058). */
const meta = {
  title: '데이터 시각화/AnalysisChart',
  component: AnalysisChart,
  decorators: [platformDecorator({ features: { export: true } })],
  parameters: { docs: { page: guidedPage(
    [['docs/adr/0058-analysis-chart-spec-union.md', '히트맵은 두 범주축의 셀'], ['rule', 'chart-missing-value']],
    [['docs/adr/0058-analysis-chart-spec-union.md', 'threshold는 실제 승인된 판정에만 쓰고']],
  ) } },
  argTypes: { spec: { control: false } },
} satisfies Meta<typeof AnalysisChart>;
export default meta;
type Story = StoryObj<typeof meta>;

/** 설비 × 일 가동률 히트맵. EQ0207의 11-04는 미측정(null) 칸이고, EQ0604의 11-03 칸을 고른 상태다. */
export const Heatmap: Story = { args: { chartId: 'sb-heat', title: '설비별 일 가동률', unit: '%', spec: {
  kind: 'heatmap', xLabels: DAYS.slice(0, 7).map(d => d.slice(5, 10)), yLabels: EQUIPMENT.map(e => e.id), cells: HEAT_CELLS, selectedCell: { x: '11-03', y: 'EQ0604' }, scale: { type: 'sequential' },
} } };
/** 비가동 사유 구성비. 알려진 분모가 합보다 커 «미분류»가 따로 보이고, 자재 대기를 고른 상태다. */
export const Donut: Story = { args: { chartId: 'sb-donut', title: '비가동 사유', unit: '시간', spec: { kind: 'donut', slices: DOWNTIME, total: 112, selectedId: 'wait' } } };
/** 사이클타임 × 가동률 산점도. EQ0711은 사이클타임 미측정이라 표에만 남는다. */
export const Scatter: Story = { args: { chartId: 'sb-scatter', title: '사이클타임과 가동률', unit: '%', spec: {
  kind: 'scatter', points: SCATTER, xUnit: '초', xLabel: '사이클타임', yLabel: '가동률', groups: PROCESSES.map(p => ({ id: p, label: p })), referenceLines: [{ axis: 'y', value: 85, label: '목표 85%' }],
} } };
/** 공정별 사이클타임 분포(호출자 계산 통계). 세정은 통계가 없어 «미측정»이다. */
export const BoxPlot: Story = { args: { chartId: 'sb-box', title: '공정별 사이클타임', unit: '초', spec: { kind: 'boxPlot', groups: CYCLE_STATS, whisker: 'minMax' } } };
/** 알람 코드 파레토: 값 내림차순 막대와 누적 % 선, 표시 한도 밖은 «기타». */
export const Pareto: Story = { args: { chartId: 'sb-pareto', title: '알람 코드 파레토', unit: '건', spec: { kind: 'pareto', items: ALARM_CODES, maxItems: 5 } } };
/** 설비 알람 순위(상위 5). EQ0207을 고른 상태다. */
export const TopNBar: Story = { args: { chartId: 'sb-topn', title: '설비 알람 순위', unit: '건', spec: {
  kind: 'topNBar', topN: 5, defaultExpanded: true, selectedId: 'EQ0207', items: EQUIPMENT.map(e => ({ id: e.id, label: e.id, value: e.alarms, colorToken: 'chart-series-1' as const })),
} } };
/** 설비 사이클타임 분포(값에서 구간 계산). */
export const Histogram: Story = { args: { chartId: 'sb-hist', title: '사이클타임 분포', unit: '대', spec: { kind: 'histogram', values: CYCLE_VALUES, xUnit: '초', xLabel: '사이클타임', binning: { width: 10 } } } };
const STATIONS = [{ id: 'hub', label: '허브' }, { id: 'a', label: '가람' }, { id: 'b', label: '나리' }, { id: 'c', label: '다온' }];
/** 순서를 아는 경로. 2단계 가람이 처음부터 Slot별로 나뉘어 있고, 항목을 누르면 그곳을 지난 양만 강조된다. */
export const Sankey: Story = { args: { chartId: 'sb-sankey', title: '방문 경로', unit: '매', spec: {
  kind: 'sankey', items: STATIONS, parts: { label: 'Slot', split: [{ item: 'a', step: 2 }] }, paths: [
    { steps: ['hub', { item: 'a', part: '1' }, 'hub', 'c'], value: 120 }, { steps: ['hub', { item: 'a', part: '2' }, 'hub', 'c'], value: 80 },
    { steps: ['hub', 'a', 'hub', 'b'], value: 15 }, { steps: ['hub', 'b', 'hub', 'c'], value: 95 }, { steps: ['hub', 'b'], value: 20 },
  ],
} } };
/** 순서를 잃은 합계. 되돌아오는 이동이 있어 출발·도착 두 열로 그리고 그 사실을 알린다. */
export const SankeyTotals: Story = { args: { chartId: 'sb-sankey-totals', title: '항목 사이 이동', unit: '건', spec: {
  kind: 'sankey', ribbonColor: 'source', items: STATIONS, totals: [
    { from: 'hub', to: 'a', value: 120 }, { from: 'a', to: 'hub', value: 110 }, { from: 'hub', to: 'b', value: 90 }, { from: 'b', to: 'b', value: 25 }, { from: 'b', to: 'c', value: 60 },
  ],
} } };
