// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useI18n, type Lang } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import { answer, renderOverview, requests, settle } from './test-support';

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });

beforeEach(() => {
  requests.length = 0;
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

it('shows complete totals in the PHOTO overview when all equipment have PM, TR and LK', async () => {
  await renderOverview('&roomNames=PHOTO', answer, { realChart: 'hw-current' });
  const panel = within(screen.getByRole('region', { name: 'panel current' }));
  fireEvent.click(panel.getByRole('button', { name: '표로 보기' }));
  const table = await panel.findByRole('table');
  expect(within(table).getByRole('columnheader', { name: '합계 (초)' })).toBeTruthy();
  expect(within(table).queryByText(/≥|미측정/)).toBeNull();
  expect(panel.queryByText(/미측정 계열이 있는 행의 합계/)).toBeNull();
});

it('opts all Bars into quiet summaries and moves scale captions into their descriptions', async () => {
  const components = await import('@ap/components');
  const frames = vi.spyOn(components, 'AnalysisChartFrame');
  await renderOverview('&moduleType=PM&drillMotion=Pump&drillModule=PM2&pins=moduleMotions&trend=PM1/Pump');
  for (const [id, panelId] of [['hw-current', 'current'], ['hw-previous', 'previous'], ['hw-module-motions', 'moduleMotions']]) {
    const props = frames.mock.calls.filter(([p]) => p.chartId === id).at(-1)![0];
    expect(props).toMatchObject({ summary: 'quiet' });
    const { renderToStaticMarkup } = await import('react-dom/server');
    const description = renderToStaticMarkup(<>{props.description}</>);
    expect(description).toMatch(/합성 데이터/);
    expect(description).toMatch(/2개 설비/);
    expect(screen.getByRole('region', { name: `panel ${panelId}` }).querySelector('p.t-caption')).toBeNull();
  }
});

it('declares an icon for every non-primary workspace panel (#2435)', async () => {
  const components = await import('@ap/components');
  const workspaces = vi.spyOn(components, 'PanelWorkspace');
  await renderOverview('&moduleType=PM&drillModule=PM1&drillMotion=Chuck&pins=scatter&pins=heatmap&pins=distribution&pins=donut&pins=pareto&pins=equipmentDays&pins=boundHistory&pins=motionTable&pins=moduleMotions&pins=table', request => {
    if (['hwTime.hierarchy', 'hwTime.matrix', 'hwTime.runs', 'hwTime.motionStats'].includes(request.endpoint)) return answer(request);
    return { outcome: 'empty', data: null, assessments: [], trust: null, correlationId: 'icons-fixture' };
  });
  const panels = workspaces.mock.calls.at(-1)![0].panels;
  for (const panel of panels.filter(panel => !panel.primary)) expect(panel.icon, panel.id).toBeDefined();
});

it('declares the owner-picked chart chrome per panel with captions only on the bottom legends', async () => {
  const components = await import('@ap/components');
  const kinds = vi.spyOn(components, 'AnalysisChart');
  const frames = vi.spyOn(components, 'AnalysisChartFrame');
  await renderOverview('&moduleType=PM&drillModule=PM1&drillMotion=Chuck&pins=scatter&pins=heatmap');
  const kind = (id: string) => kinds.mock.calls.find(([props]) => props.chartId === id)![0];
  const frame = (id: string) => frames.mock.calls.find(([props]) => props.chartId === id)![0];
  expect(kind('hw-overview-matrix')).toMatchObject({ legendPlacement: 'top', toolsReveal: 'always' });
  expect(kind('hw-overview-matrix').legendCaption).toBeUndefined();
  expect(frame('hw-current')).toMatchObject({ legend: false, legendPlacement: 'bottom', toolsReveal: 'always' });
  expect(frame('hw-previous')).toMatchObject({ legend: false, toolsReveal: 'always' });
  // #2416: the narrow previous-step panel sizes its row-name gutter to the names instead of the fixed 140 px.
  expect(frame('hw-previous').horizontal?.rowLabelWidth).toBe('auto');
  expect(frame('hw-current').horizontal?.rowLabelWidth).toBe('auto');
  expect(kind('hw-overview-runs-scatter')).toMatchObject({ legendPlacement: 'bottom', toolsReveal: 'always' });
  expect(kind('hw-overview-runs-scatter').legendCaption).toMatch(/합성 데이터/);
  // The existing fixture has one date: #2426 intentionally replaces this chart with one empty-state line.
  expect(frames.mock.calls.some(([props]) => props.chartId === 'hw-overview-runs-trend')).toBe(false);
});

it.each([
  ['', { ko: '설비별 Module 타입 평균', en: 'Mean Module type time by equipment' }, null],
  ['&moduleType=PM', { ko: 'PM · 설비–Module별 Motion', en: 'PM · Motions by equipment–Module' },
    { ko: '설비별 Module 타입 평균 · 앞 단계', en: 'Mean Module type time by equipment · Previous step' }],
  ['&moduleType=PM&drillMotion=Pump', { ko: 'PM · Pump · 설비–Module별', en: 'PM · Pump · Equipment–Module' },
    { ko: 'PM · 설비–Module별 Motion · 앞 단계', en: 'PM · Motions by equipment–Module · Previous step' }],
  ['&moduleType=PM&drillMotion=Pump&drillModule=PM2', { ko: 'PM2 · Pump · 설비별', en: 'PM2 · Pump · By equipment' },
    { ko: 'PM · Pump · 설비–Module별 · 앞 단계', en: 'PM · Pump · Equipment–Module · Previous step' }],
] as const)('names the workspace panels after their chart at %s in both languages', async (search, current, previous) => {
  const components = await import('@ap/components');
  const workspaces = vi.spyOn(components, 'PanelWorkspace');
  const frames = vi.spyOn(components, 'AnalysisChartFrame');
  await renderOverview(search + (search.includes('drillModule') ? '&trend=PM1/Pump' : ''));
  const panels = workspaces.mock.calls.at(-1)![0].panels;
  expect(panels.find(panel => panel.id === 'current')?.title).toEqual(current);
  expect(panels.find(panel => panel.id === 'previous')?.title ?? null).toEqual(previous);
  expect(frames.mock.calls.filter(([props]) => props.chartId === 'hw-current').at(-1)![0].title).toBe(current.ko);
  if (previous) expect(frames.mock.calls.filter(([props]) => props.chartId === 'hw-previous').at(-1)![0].title).toBe(previous.ko);
});

it.each([
  '', '&moduleType=PM', '&moduleType=PM&drillMotion=Pump', '&moduleType=PM&drillMotion=Pump&drillModule=PM2',
])('draws the options folded in the workspace actions row before «패널 추가», in no panel head, at %s (#3999, owner decision 2A)', async search => {
  const components = await import('@ap/components');
  const frames = vi.spyOn(components, 'AnalysisChartFrame');
  await renderOverview(search);
  const actions = screen.getByTestId('workspace-actions');
  const view = within(actions).getByRole('button', { name: '보기' });
  const add = within(actions).getByRole('button', { name: '패널 추가' });
  // The row reads 연결 패널 ▾ · 보기 ▾ · + 패널 추가 · ⋯: «보기» comes right before «패널 추가».
  expect(actions.contains(view) && actions.contains(add)).toBe(true);
  expect(view.compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  for (const name of ['current', 'previous']) {
    const region = screen.queryByRole('region', { name: `panel ${name}` });
    if (!region) continue;
    expect(within(region).queryByRole('button', { name: '보기' })).toBeNull();
    expect(within(region).queryByRole('button', { name: /^정렬: / })).toBeNull();
    expect(within(region).queryByRole('button', { name: /^시작 맞춤: / })).toBeNull();
    expect(region.querySelector('[data-chart-toolbar-start], [data-panel-option-chips], [data-panel-options]')).toBeNull();
  }
  const current = frames.mock.calls.filter(([props]) => props.chartId === 'hw-current').at(-1)![0];
  expect(current.toolbarStart).toBeUndefined();
  expect(current.extraActions).toBeUndefined();
  expect(typeof current.title).toBe('string');
});

it('the workspace «보기» holds the options both bar panels read (#3999, owner decision 2A)', async () => {
  await renderOverview('&moduleType=PM');
  const chartOf = (id: string) => JSON.parse(screen.getByTestId(id).textContent!);
  expect(chartOf('hw-current').startAlign).toBe(false);
  expect(chartOf('hw-previous').startAlign).toBe(false);
  const view = () => within(screen.getByTestId('workspace-actions')).getByRole('button', { name: '보기' });
  const choose = async (role: 'menuitemradio' | 'menuitemcheckbox', name: string) => {
    view().focus();
    fireEvent.keyDown(view(), { key: 'Enter' });
    fireEvent.click(await screen.findByRole(role, { name }));
    await settle();
  };
  await choose('menuitemradio', '합 큰 순');
  expect(new URLSearchParams(window.history.state?.apHidden?.pairs).get('barsSort')).toBe('total-desc');
  // The one option state serves both panels: «시작 맞춤» set from the same menu reaches the current and the previous chart.
  await choose('menuitemcheckbox', '시작 맞춤: 끔');
  expect(chartOf('hw-current').startAlign).toBe(true);
  expect(chartOf('hw-previous').startAlign).toBe(true);
  view().focus();
  fireEvent.keyDown(view(), { key: 'Enter' });
  expect((await screen.findByRole('menuitemradio', { name: '합 큰 순' })).getAttribute('aria-checked')).toBe('true');
  expect(screen.getByRole('menuitemcheckbox', { name: '시작 맞춤: 켬' }).getAttribute('aria-checked')).toBe('true');
});

function TestLanguage({ lang }: { lang: Lang }) {
  const { setLang } = useI18n();
  return <button onClick={() => setLang(lang)}>Set test language</button>;
}

it.each([
  ['ko', ['현재 단계', '앞 단계'], 'PM1 · Pump · 설비별', 'PM · Pump · 설비–Module별 · 앞 단계', /합성 데이터/, /2개 설비/],
  ['en', ['Current step', 'Previous step'], 'PM1 · Pump · By equipment', 'PM · Pump · Equipment–Module · Previous step', /synthetic data/i, /2 equipment/],
] as const)('keeps quiet Bars captions and names in the A step tabs in %s', async (lang, tabs, current, previous, synthetic, scale) => {
  const components = await import('@ap/components');
  const workspaces = vi.spyOn(components, 'PanelWorkspace');
  const frames = vi.spyOn(components, 'AnalysisChartFrame');
  const { renderToStaticMarkup } = await import('react-dom/server');
  await renderOverview('&moduleType=PM&drillMotion=Pump&drillModule=PM1', answer, { children: <TestLanguage lang={lang} /> });
  fireEvent.click(screen.getByRole('button', { name: 'Set test language' }));
  const panels = workspaces.mock.calls.at(-1)![0].panels;
  expect(panels.map(panel => panel.id)).toContain('motion-breakdown');
  for (const [id, title, tab] of [['previous', previous, tabs[1]], ['current', current, tabs[0]]] as const) {
    fireEvent.click(within(screen.getByRole('tablist', { name: 'workspace test tabs' })).getByRole('tab', { name: id }));
    expect(panels.find(panel => panel.id === id)?.title[lang]).toBe(tab);
    const props = frames.mock.calls.filter(([p]) => p.chartId === `hw-${id}`).at(-1)![0];
    expect(props).toMatchObject({ summary: 'quiet', title });
    const description = renderToStaticMarkup(<>{props.description}</>);
    expect(description).toMatch(synthetic);
    expect(description).toMatch(scale);
    const body = screen.getByRole('region', { name: `panel ${id}` });
    expect(body.textContent).not.toMatch(synthetic);
  }
});
