import type { Meta, StoryObj } from '@storybook/react-vite';
import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { AnalysisChart, EChart, PanelAddMenu, PanelWorkspace, useRestingValue, type PanelWorkspacePreset, type PanelWorkspaceProps } from '@ap/components';
import { Button } from '@ap/ui';
import { guidedPage } from '../guidance';
import { ADD_ITEMS } from './panels';
import { PANELS, PRESETS, workspacePage } from './workspace';

/** 밀집 분석 메뉴의 패널 작업 영역. 메뉴가 패널·프리셋·기본 패널을 선언하고 탭·끌기·나누기·최대화·숨긴 패널·기본 배치·로컬 선호는 플랫폼이 맡는다. */
const meta = {
  title: '페이지·작업 영역/PanelWorkspace',
  component: PanelWorkspace,
  args: { panels: PANELS(), presets: PRESETS, initialPreset: 'balanced', persistKey: 'storybook', label: { ko: '설비 분석', en: 'Equipment analysis' }, initialMode: 'fit' },
  argTypes: { panels: { control: false }, presets: { control: false }, toolbarActions: { control: false } },
  decorators: [Story => <div className="flex h-[520px] w-full flex-col"><Story /></div>, workspacePage],
  parameters: { docs: {
    subtitle: '@ap/components · packages/sdk/components/src/workspace/PanelWorkspace.tsx',
    page: guidedPage([['docs/contract/layout.md', '패널이 4개 이상인 밀집 분석 메뉴가 쓰는 선택 레이아웃이다'], ['docs/contract/layout.md', '그 밖의 메뉴는 `AnalysisLayout`(§12.6)을 그대로 쓴다']]),
  } },
} satisfies Meta<typeof PanelWorkspace>;
export default meta;
type Story = StoryObj<typeof meta>;

/** `balanced` 프리셋: 기본 패널(가동률) 옆에 알람·사이클타임 탭 묶음. */
export const Balanced: Story = {};
/** `focus` 프리셋: 세 패널이 한 탭 묶음. */
export const Focus: Story = { args: { initialPreset: 'focus', persistKey: 'storybook.focus' } };
/** `toolbarActions`: 메뉴의 작업 영역 동작(여기서는 `PanelAddMenu`)을 도구줄 끝에 둔다. */
export const WithAddMenu: Story = { args: { persistKey: 'storybook.add', toolbarActions: <PanelAddMenu items={ADD_ITEMS} shown={['alarms']} onAdd={() => undefined} /> } };
/** `panelAddDrag`: «패널 추가» 목록 줄을 작업 영역으로 끌면 놓을 자리를 미리 보이고, 놓으면 누를 때와 같은 `onAdd`로 더한 뒤 그 자리로 옮긴다. */
const trendCategory = { id: 'trend', title: { ko: '추세', en: 'Trends' } };
const breakdownCategory = { id: 'breakdown', title: { ko: '분해', en: 'Breakdowns' } };
/** The same items in the categorized picker (#2744), so the capture shows the faded preview pane while dragging. */
const DRAG_ITEMS = ADD_ITEMS.map(item => ({ ...item, ...(item.id === 'trend' || item.id === 'downtime'
  ? { category: trendCategory, kind: 'line' as const } : { category: breakdownCategory, kind: 'bar' as const }) }));
function AddDragWorkspace(args: PanelWorkspaceProps) {
  const [panels, setPanels] = useState(() => PANELS().filter(panel => panel.id !== 'cycle'));
  const add = (id: string) => { const item = DRAG_ITEMS.find(entry => entry.id === id); if (item) setPanels(list => [...list, { id, title: item.title, render: () => <p className="p-3 text-sm">{item.title.ko}</p> }]); };
  return <PanelWorkspace {...args} panels={panels} panelAddDrag toolbarActions={<PanelAddMenu items={DRAG_ITEMS} shown={panels.map(panel => panel.id)} onAdd={add} />} />;
}
export const WithAddDrag: Story = { args: { persistKey: 'storybook.add-drag' }, render: args => <AddDragWorkspace {...args} /> };
const one = (id: string) => ({ type: 'group' as const, panels: [id] });
/** The first row holds two panels, so a collapse from it frees width and one from the second row frees height. */
const EDGE_ROWS: PanelWorkspacePreset[] = [{ id: 'balanced', label: { ko: '균형', en: 'Balanced' }, layout: { type: 'branch', dir: 'column', sizes: [50, 50],
  children: [{ type: 'branch', dir: 'row', sizes: [60, 40], children: [one('util'), one('alarms')] }, one('cycle')] } }];
/** `edges`: 네 가장자리를 모두 켜면 패널 메뉴에서 왼쪽·위·오른쪽·아래로 접는다. 아래 칩 줄은 줄을 스크롤하는 동안에도 보이는 영역 아래에 붙어 있다. */
export const FourEdges: Story = {
  args: { presets: EDGE_ROWS, edges: ['left', 'top', 'right', 'bottom'], persistKey: 'storybook.edges', initialMode: 'stack' },
  render: args => <div data-edges-port className="flex min-h-0 flex-1 flex-col overflow-y-auto"><PanelWorkspace {...args} /></div>,
};
const STRIP_ROWS: PanelWorkspacePreset[] = [{ id: 'balanced', label: { ko: '균형', en: 'Balanced' }, layout: { type: 'branch', dir: 'column', sizes: [25, 25, 25, 25],
  children: [one('util'), one('alarms'), one('cycle'), one('output')] } }];
/** The block after the workspace lets it scroll off the top. */
function StripWorkspace({ stripHeight = 40, ...args }: PanelWorkspaceProps & { stripHeight?: number }) {
  const [resets, setResets] = useState(0);
  return <>
    <PanelWorkspace {...args} primaryStrip={{ label: { ko: '조회 구간', en: 'Query range' }, height: stripHeight, render: () => <div className="flex h-full items-center gap-3 px-3 text-sm">
      <span className="tabular">08:00~20:00</span>
      <Button size="sm" variant="ghost" onClick={() => { setResets(count => count + 1); }}>전체 구간</Button>
      <span className="tabular">되돌림 {resets}회</span>
    </div> }} />
    <p className="h-[640px] shrink-0 p-3 text-sm">작업 영역 다음 내용</p>
  </>;
}
const STRIP_ARGS = { presets: STRIP_ROWS, initialMode: 'stack',
  panels: [...PANELS(), { id: 'output', title: { ko: '시간대별 산출', en: 'Output by hour' }, render: () => <p className="p-3 text-sm">시간대별 산출</p> }] } satisfies Partial<PanelWorkspaceProps>;
/** `primaryStrip`: 페이지 머리 아래로 기본 패널의 묶음이 띠 높이만큼만 남으면 메뉴가 그리는 띠가 페이지 머리 바로 아래에 붙는다. 띠는 줄 높이와 스크롤 위치를 바꾸지 않고 작업 영역과 함께 사라진다. */
export const PrimaryStrip: Story = {
  args: { ...STRIP_ARGS, persistKey: 'storybook.strip' },
  // The page hooks give the strip a sticky head to sit under.
  render: args => <div data-strip-port className="flex min-h-0 flex-1 flex-col overflow-y-auto">
    <div data-platform-page className="flex flex-col">
      <div data-page-sticky-header className="sticky top-0 z-20 flex h-12 shrink-0 items-center border-b border-border-chrome bg-surface-band px-3 text-sm">설비 분석</div>
      <StripWorkspace {...args} />
    </div>
  </div>,
};
/** 보드 칸 안의 `primaryStrip`: 칸 머리는 스크롤 영역 밖에 있어 띠가 칸 본문 맨 위에 붙는다. 바깥 상자는 자르기만 하고 안쪽 본문이 스크롤한다. */
export const PrimaryStripInPane: Story = {
  args: { ...STRIP_ARGS, persistKey: 'storybook.strip-pane' },
  // The two boxes and their classes are those of the shell's BoardPane, which Storybook cannot mount.
  render: args => <div data-strip-pane className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface-card">
    <div data-pane-body data-strip-port className="min-h-0 flex-1 overflow-auto">
      <div data-platform-page className="flex flex-col"><StripWorkspace {...args} /></div>
    </div>
  </div>,
};
/** 낮은 보드 칸의 `primaryStrip`과 네 가장자리: 320px 스크롤 영역에 60px 띠가 붙어도 아래 칩의 펼쳐 보기는 띠 아래로 들어간다. 칸이 더 낮아 펼쳐 볼 자리가 남지 않으면 띠가 나오지 않는다. */
export const PrimaryStripShortPane: Story = {
  args: { ...STRIP_ARGS, edges: ['left', 'top', 'right', 'bottom'], persistKey: 'storybook.strip-short-pane' },
  render: args => <div data-strip-pane className="relative flex h-(--pane-height,320px) min-w-0 shrink-0 flex-col overflow-hidden bg-surface-card">
    <div data-pane-body data-strip-port className="min-h-0 flex-1 overflow-auto">
      <div data-platform-page className="flex flex-col"><StripWorkspace {...args} stripHeight={60} /></div>
    </div>
  </div>,
};
const RESTING_IDS = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8'];
const RestingInput = createContext(0);
/** Everything here comes from the one held value, so the parts agree while the panel rests. */
function RestingPanel({ id }: { id: string }) {
  const input = useRestingValue(useContext(RestingInput));
  const rows = useMemo(() => Array.from({ length: 40 }, (_, index) => (index + 1) * (input + 1)), [input]);
  const [computed, setComputed] = useState(0);
  // `rows` changes identity once per computation.
  useEffect(() => { setComputed(count => count + 1); }, [rows]);
  return <div data-resting-panel={id} data-input={input} data-computed={computed} className="grid gap-2 p-3 text-sm">
    <p className="tabular">입력 {input} · 계산 {computed}회</p>
    <input aria-label={`메모 ${id}`} className="h-8 rounded-md border border-border-strong bg-surface-card px-2" />
    <ul className="grid gap-1">{rows.map((value, index) => <li key={index} className="flex justify-between"><span>항목 {index + 1}</span><span className="tabular">{value}</span></li>)}</ul>
  </div>;
}
function RestingWorkspace(args: PanelWorkspaceProps) {
  const [input, setInput] = useState(0);
  return <RestingInput.Provider value={input}>
    <div className="flex h-12 shrink-0 items-center gap-3 px-3 text-sm"><Button size="sm" onClick={() => { setInput(value => value + 1); }}>입력 바꾸기</Button><span className="tabular">지금 입력 {input}</span></div>
    <div data-resting-port className="flex min-h-0 flex-1 flex-col overflow-y-auto"><PanelWorkspace {...args} /></div>
  </RestingInput.Provider>;
}
/** `useRestingValue`: 화면에서 멀리 벗어난 패널은 마지막 입력을 쥐고 쉬고, 돌아오면 최신 입력으로 한 번 계산한다. 스크롤과 입력한 글자는 그대로 남는다. */
export const RestingPanels: Story = {
  args: { persistKey: 'storybook.resting', initialMode: 'stack',
    panels: RESTING_IDS.map((id, index) => ({ id, title: { ko: `패널 ${index + 1}`, en: `Panel ${index + 1}` }, primary: index === 0, render: () => <RestingPanel id={id} /> })),
    presets: [{ id: 'balanced', label: { ko: '균형', en: 'Balanced' }, layout: { type: 'branch', dir: 'column', sizes: RESTING_IDS.map(() => 12.5), children: RESTING_IDS.map(one) } }] },
  render: args => <RestingWorkspace {...args} />,
};
/** The bars are full from the first change on, so a pixel above the first one tells an old drawing from a newer one. */
function RestingChart({ id }: { id: string }) {
  const input = useRestingValue(useContext(RestingInput));
  const option = useMemo(() => ({
    grid: { left: 40, right: 12, top: 12, bottom: 28 },
    xAxis: { type: 'category', data: ['가', '나', '다', '라'] },
    yAxis: { type: 'value', min: 0, max: 10, splitLine: { show: false } },
    series: [{ id: 'values', name: `입력 ${input}`, type: 'bar', data: input === 0 ? [1, 1, 1, 1] : [10, 8, 9, 7] }],
  }), [input]);
  return <div data-resting-chart={id} className="p-3">
    {/* The browser spec asks the engine itself what it shows. */}
    <EChart option={option} height={240} ariaLabel={`차트 ${id}, 입력 ${input}`} onReady={chart => { const host = chart.getDom().closest('[data-resting-chart]'); if (host) Object.assign(host, { chart }); }} />
  </div>;
}
/** Bars that move from one value to the next: an update the engine otherwise holds for a frame and then animates. */
function RestingHistogram({ id }: { id: string }) {
  const input = useRestingValue(useContext(RestingInput));
  const values = useMemo(() => [5, 95, ...Array.from({ length: 30 }, (_, index) => (input === 0 ? 15 : 55) + (index % 3) * 10)], [input]);
  return <div data-resting-chart={id} className="p-3">
    <AnalysisChart chartId={`resting-${id}`} title={`분포 ${id}`} unit="건" spec={{ kind: 'histogram', values, xUnit: '초', xLabel: '사이클타임', binning: { width: 10 }, markContinuity: true }} />
  </div>;
}
/** 차트의 입력을 `useRestingValue`에 통과시킨 패널. 화면에서 멀리 벗어난 차트는 다시 그리지 않다가, 스크롤이 한 번에 뛰어도 보이는 첫 프레임에 최신 그림이다. */
export const RestingCharts: Story = {
  args: { ...RestingPanels.args, persistKey: 'storybook.resting-charts',
    panels: RESTING_IDS.map((id, index) => ({ id, title: { ko: `차트 ${index + 1}`, en: `Chart ${index + 1}` }, primary: index === 0, render: () => (id === 'r7' ? <RestingHistogram id={id} /> : <RestingChart id={id} />) })) },
  render: args => <RestingWorkspace {...args} />,
};
