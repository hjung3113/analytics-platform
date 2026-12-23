import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { userEvent, within } from 'storybook/test';
import { AnalysisChart, AnalysisChartFrame, type AnalysisChartFrameProps } from '@ap/components';
import { ALARM_SERIES, HEAT_CELLS, UTIL_PREVIOUS, UTIL_SERIES } from '../equipment';
import { guidedPage } from '../guidance';
import { platformDecorator } from '../platform';

// Compare, Annotate and Export follow the menu's features (chart.md §16), so this page's menu turns them on, with a Scope and a period.
const NOTE = { id: 'n1', chartId: 'sb-annotate', scopeId: 'fab1', from: '2026-11-06T00:00:00', to: '2026-11-08T00:00:00', text: '증착 계측 서버 점검(미측정)', at: '2026-11-08T09:00:00', mine: true };
// Each state story is shown already in its state: `play` presses the tools on the docs page too (`docs.story.autoplay`).
// The plays of one docs page run together, so a click must not wait for another story's open Select to release the page.
const user = userEvent.setup({ pointerEventsCheck: 0 });
const press = (name: string) => async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  await user.click(await within(canvasElement).findByRole('button', { name }));
};
const choose = async (canvasElement: HTMLElement, select: string, option: string) => {
  await user.click(await within(canvasElement).findByRole('combobox', { name: select }));
  await user.click(await within(document.body).findByRole('option', { name: option }));
};
/** Brush on, then 11-04 – 11-09 through the start/end pickers (the keyboard path of the same range). */
const brush = async (ctx: { canvasElement: HTMLElement }) => {
  await press('구간 선택')(ctx);
  await choose(ctx.canvasElement, '구간 시작', '2026-11-04 00:00');
  await choose(ctx.canvasElement, '구간 끝', '2026-11-09 00:00');
  await press('선택')(ctx);
};

/** 선·막대 차트와 공통 상호작용(확대·구간 선택·초기화·비교·주석·표로 보기)을 가진 분석 차트 틀(chart.md §16). 시간은 시간대 없는 설비 wall-clock이고 null은 0이 아닌 미측정이다. */
const meta = {
  title: '데이터 시각화/Chart Frame',
  component: AnalysisChartFrame,
  decorators: [platformDecorator({ features: { compare: true, annotate: true, export: true }, address: '/?scopeId=fab1&from=2026-11-01T00:00:00&to=2026-11-15T00:00:00', annotations: [NOTE] })],
  parameters: { docs: { page: guidedPage(
    [['docs/contract/chart.md', 'Compare·Annotate·Export는 현재 메뉴 manifest의 `features`(§5)를 따른다'], ['rule', 'chart-text-alternative']],
    [['rule', 'chart-context-change'], ['rule', 'chart-status-verdict']],
  ), story: { autoplay: true } } },
  args: { chartId: 'sb-util', title: '공정별 일 가동률', unit: '%', series: UTIL_SERIES, xType: 'time' },
  argTypes: { series: { control: false }, compareSeries: { control: false } },
} satisfies Meta<typeof AnalysisChartFrame>;
export default meta;
type Story = StoryObj<typeof meta>;
type HorizontalStory = StoryObj<Partial<Extract<AnalysisChartFrameProps, { orientation: 'horizontal' }>>>;
const alarmBars = { title: '설비별 알람', unit: '건', xType: 'category', series: ALARM_SERIES } as const;

/** 시간축 선 차트. 증착은 11-06·11-07이 미측정이라 선이 끊긴다. */
export const Line: Story = {};
/** 확대를 한 번 누른 상태. 축소·좌우 이동이 생긴다. */
export const Zoomed: Story = { args: { chartId: 'sb-zoom' }, play: press('확대') };
/** 구간 선택을 켜고 11-04 – 11-09를 고른 상태. 선택 요약에 시리즈별 n·평균·최대가 나온다. */
// Its own iframe: on the shared docs page the other stories' plays raced the range pickers and the narrowed end did not stick.
export const Brushed: Story = { args: { chartId: 'sb-brush' }, play: brush, parameters: { docs: { story: { inline: false, height: '600px' } } } };
/** 비교를 켠 상태. 전 기간 시리즈가 점선으로 겹친다. */
export const Compared: Story = { args: { chartId: 'sb-compare', compareSeries: UTIL_PREVIOUS }, play: press('비교') };
/** 저장된 주석이 그려지고, 전체 구간을 고른 뒤 새 주석을 쓰는 편집기가 열린 상태. */
export const Annotated: Story = { args: { chartId: 'sb-annotate' }, play: async ctx => { for (const name of ['구간 선택', '선택', '주석']) await press(name)(ctx); } };
/** 표로 보기를 켠 상태. 차트와 같은 데이터를 표로 읽는다(미측정 칸 포함). */
export const AsTable: Story = { args: { chartId: 'sb-table' }, play: press('표로 보기') };
/** 범주축 세로 막대: 설비별 알람 종류. */
export const Bars: Story = { args: { ...alarmBars, chartId: 'sb-bars' } };
/** 가로 범주 막대에서 EQ0207 행을 고른 상태(`horizontal.activeCategory`). EQ0315의 이송은 기록이 없다. */
export const HorizontalSelected = {
  args: { ...alarmBars, chartId: 'sb-horizontal', orientation: 'horizontal', horizontal: { activeCategory: 'EQ0207', rowPitch: 28 } },
} satisfies HorizontalStory;
/** 누적 막대(`stackMode="stack"`, 더할 수 있는 측정). */
export const Stacked: HorizontalStory = {
  args: {
    ...HorizontalSelected.args, chartId: 'sb-stack', stackMode: 'stack', reaggregation: 'sum',
    horizontal: { ...HorizontalSelected.args.horizontal, valueLabels: 'total' },
  },
};
/** 100% 누적 막대(`stackMode="percent"`): 행마다 보이는 값의 합이 분모다. */
export const Percent: Story = { args: { ...alarmBars, chartId: 'sb-percent', stackMode: 'percent', reaggregation: 'sum' } };

const LONG_SITES = ['증착 공정 1라인 야간 점검 대상 설비 묶음', '식각 공정 2라인 주간 점검 대상 설비 묶음', '세정 공정 3라인 야간 점검 대상 설비 묶음', '노광 공정 4라인 주간 점검 대상 설비 묶음'];
/** 낮고 좁은 칸에서 이름이 긴 구간과 시리즈 12개를 고르는 상태. 글자는 요약 안에서 줄을 바꾸고, 통계만 스크롤하며, 끌어 고르면 조작 줄이 보이는 만큼 칸이 한 번 스크롤한다. */
export const NarrowPane: Story = {
  args: {
    chartId: 'sb-narrow-pane', title: '설비 묶음별 알람', unit: '건', xType: 'category', size: 'fill', chrome: 'standard',
    series: Array.from({ length: 12 }, (_, n) => ({
      id: `s${n}`, name: `알람 종류 ${n + 1} 야간 점검에서 다시 확인한 이송 지연 건수`, color: 'chart-blue' as const, kind: 'bar' as const,
      points: LONG_SITES.map((x, i) => [x, 3 + ((n + i) % 5)] as [string, number]),
    })),
  },
  decorators: [Story => <div data-pane className="h-96 w-72 overflow-auto"><Story /></div>],
};

const SHORT_UNIT = 'wafers per hour';
const LONG_UNIT = 'wafers per hour of a chamber that finished its nightly check in the third week it'; // 80 letters and more
const [UNIT_SERIES, OTHER_SERIES] = [{ ...ALARM_SERIES[0]!, unit: undefined }, { ...ALARM_SERIES[1]!, unit: undefined }];
const UNIT_LAYOUTS = {
  standard: { chrome: 'standard' }, full: { chrome: 'full' }, side: { chrome: 'standard', legendPlacement: 'side' }, bottom: { chrome: 'standard', legendPlacement: 'bottom' }, row: { chrome: 'full', legend: false },
} as const;
const unitPane = (layout: string, state: string, chart: React.ReactNode) => <div key={`${layout} ${state}`} data-unit-layout={layout} data-unit-state={state} className="h-80 w-96">{chart}</div>;
type UnitFrameProps = Pick<AnalysisChartFrameProps, 'chrome' | 'legend' | 'legendPlacement' | 'unit' | 'series'>;
/** Starts with the series its state shows, and the legend changes them from there. */
function UnitFrame({ layout, state, more }: { layout: string; state: string; more: UnitFrameProps }) {
  const [visible, setVisible] = useState(() => (state === 'hidden' ? [UNIT_SERIES] : [UNIT_SERIES, OTHER_SERIES]).map(({ id }) => id));
  return <AnalysisChartFrame chartId={`sb-unit-${layout}-${state}`} title="설비별 처리량" xType="category" size="fill" visibleSeriesIds={visible} onVisibleSeriesChange={setVisible} {...more} />;
}
const unitFrame = (layout: string, state: string, more: UnitFrameProps) => unitPane(layout, state, <UnitFrame layout={layout} state={state} more={more} />);
/** 축에 자리가 없는 단위를 범례 앞 한 줄에 적은 상태. 단위가 길거나 시리즈를 숨겨도 같은 크기의 칸에서 그림의 높이가 같다. */
export const UnitLine: Story = {
  render: () => <div className="flex flex-wrap gap-4">
    {Object.entries(UNIT_LAYOUTS).flatMap(([layout, more]) => ['short', 'long', 'hidden'].map(state => unitFrame(layout, state, { ...more, unit: state === 'long' ? LONG_UNIT : SHORT_UNIT, series: [UNIT_SERIES, OTHER_SERIES] })))}
    {['short', 'long', 'hidden'].map(state => unitFrame('own', state, { ...UNIT_LAYOUTS.row, unit: '건', series: [UNIT_SERIES, { ...OTHER_SERIES, unit: state === 'long' ? LONG_UNIT : SHORT_UNIT }] }))}
    {['short', 'long'].map(state => unitPane('heatmap', state, <AnalysisChart chartId={`sb-unit-heat-${state}`} title="설비별 처리량" unit={state === 'long' ? LONG_UNIT : SHORT_UNIT} size="fill" chrome="standard" spec={{ kind: 'heatmap', xLabels: [...new Set(HEAT_CELLS.map(({ x }) => x))], yLabels: [...new Set(HEAT_CELLS.map(({ y }) => y))], cells: HEAT_CELLS }} />))}
  </div>,
};
