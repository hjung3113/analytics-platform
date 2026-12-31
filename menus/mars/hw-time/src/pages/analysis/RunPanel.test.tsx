// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { PanelWorkspace, preloadWorkspaceEngines, tabs, workspace, type AnalysisChartFrameProps } from '@ap/components';
import type { HtmJudgement, HwTimeRuns } from '../../endpoints';
import { RunPanel } from './RunPanel';

const frames = vi.hoisted(() => vi.fn());
vi.mock('@ap/components', async importOriginal => ({
  ...await importOriginal<typeof import('@ap/components')>(),
  AnalysisChartFrame: (props: AnalysisChartFrameProps) => { frames(props); return <div data-testid={props.chartId}>{props.toolbarStart}</div>; },
}));
afterEach(() => { cleanup(); frames.mockClear(); vi.unstubAllGlobals(); });
const row = (equipmentId: string, at: string, status: HtmJudgement['status']) => {
  const judgement: HtmJudgement = { value: 3, lower: 2, upper: 4, status };
  return { id: `${equipmentId}/${at}`, equipmentId, at, moduleId: 'LK1', motion: 'Pump', seconds: 3,
    judgement, motions: { Pump: judgement }, module: judgement };
};
const data: HwTimeRuns = { points: [], daily: [row('PHOTO0103', '2026-09-19T00:00:00', 'over'), row('PHOTO0105', '2026-09-20T00:00:00', 'under')], bounds: [], shown: 0, total: 0 };
function mount(runs = data) { render(<I18nProvider><RunPanel kind="trend" data={runs} moduleId="LK1" motionId="Pump" motions={['Pump']} /></I18nProvider>); }
it('opts the daily trend into quiet selection summaries', () => {
  mount();
  for (const id of ['hw-overview-runs-trend', 'hw-overview-runs-trend-verdicts']) {
    expect(frames.mock.calls.find(([p]) => p.chartId === id)![0]).toMatchObject({ summary: 'quiet' });
  }
});
it('passes daily categories and stacked verdict bars, and omits empty bounds for multiple equipment', () => {
  mount();
  const line = frames.mock.calls.find(([p]) => p.chartId === 'hw-overview-runs-trend')![0] as AnalysisChartFrameProps;
  expect(line.vertical?.bounds).toBeUndefined();
  expect(line.xType).toBe('category');
  expect(line.series[0]!.points).toEqual([['09-19', 3], ['09-20', null]]);
  const bars = frames.mock.calls.find(([p]) => p.chartId === 'hw-overview-runs-trend-verdicts')?.[0] as AnalysisChartFrameProps;
  expect(bars).toMatchObject({ xType: 'category', stacked: true });
  expect(bars.series.map(s => [s.id, s.kind, s.points])).toEqual([
    ['over', 'bar', [['09-19', 1], ['09-20', 0]]], ['under', 'bar', [['09-19', 0], ['09-20', 1]]],
  ]);
});
it.each([
  { daily: [], title: '조건에 맞는 결과가 없습니다' },
  { daily: data.daily.slice(0, 1), title: '일 평균 추세는 2일 이상 기간에서 보임' },
])('shows a state notice for fewer than two dates ($title)', ({ daily, title }) => {
  mount({ ...data, daily });
  expect(screen.getByText(title)).toBeTruthy();
  expect(screen.getByRole('button', { name: '조건 열기' })).toBeTruthy();
  expect(frames).not.toHaveBeenCalled();
});

it('recounts the same daily domain after the panel equipment filter', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  mount({ ...data, daily: [
    row('PHOTO0103', '2026-09-19T00:00:00', 'over'), row('PHOTO0105', '2026-09-19T00:00:00', 'over'),
    row('PHOTO0103', '2026-09-20T00:00:00', 'under'), row('PHOTO0105', '2026-09-20T00:00:00', 'normal'),
  ] });
  const bars = () => frames.mock.calls.filter(([p]) => p.chartId === 'hw-overview-runs-trend-verdicts').at(-1)![0] as AnalysisChartFrameProps;
  expect(bars().series[0]!.points).toEqual([['09-19', 2], ['09-20', 0]]);
  const chart = screen.getByTestId('hw-overview-runs-trend');
  expect(within(chart).getByRole('heading', { name: /LK1 · Pump/ })).toBeTruthy();
  fireEvent.click(within(chart).getByRole('button', { name: '패널 표시 설정' }));
  const settings = screen.getByRole('dialog', { name: '패널 표시 설정' });
  expect(chart.contains(settings)).toBe(false);
  fireEvent.click(within(within(settings).getByRole('group', { name: '이 패널만' })).getByRole('button', { name: '필터 추가' }));
  fireEvent.click(await screen.findByRole('button', { name: '설비' }));
  const dialog = await screen.findByRole('dialog', { name: '설비' });
  fireEvent.click(within(dialog).getByRole('checkbox', { name: 'PHOTO0103' }));
  fireEvent.click(within(dialog).getByRole('button', { name: '적용' }));
  expect(bars().series[0]!.points).toEqual([['09-19', 1], ['09-20', 0]]);
  expect(bars().series[1]!.points).toEqual([['09-19', 0], ['09-20', 1]]);
});

it('keeps the HW Time Run scatter description in the docked panel head', async () => {
  await preloadWorkspaceEngines();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const runs: HwTimeRuns = {
    points: [row('PHOTO0103', '2026-09-19T00:00:00', 'over'), row('PHOTO0105', '2026-09-20T00:00:00', 'normal')],
    daily: data.daily,
    bounds: [],
    shown: 2,
    total: 2,
  };
  const spec = workspace({
    key: 'hw-run-scatter-head',
    label: { ko: '실행', en: 'Runs' },
    primary: 'runs',
    mode: 'fit',
    roles: {
      runs: {
        title: { ko: '실행 산점도', en: 'Run scatter' },
        render: () => <RunPanel kind="scatter" data={runs} moduleId="LK1" motionId="Pump" motions={['Pump']} />,
      },
    },
    layout: tabs('runs'),
  });
  const { container } = render(<I18nProvider><PanelWorkspace {...spec} /></I18nProvider>);
  await screen.findByRole('tab', { name: '실행 산점도' });
  const head = container.querySelector('.dv-tabs-and-actions-container');
  expect(head).not.toBeNull();
  const descButton = within(head as HTMLElement).getByRole('button', { name: '차트 설명' });
  expect(descButton).toBeTruthy();
  expect(head!.querySelector('[data-dock-chart-head] [role="toolbar"]')).not.toBeNull();
});
