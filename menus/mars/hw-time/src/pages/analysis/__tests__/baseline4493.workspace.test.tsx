// @vitest-environment jsdom
// Baseline of `main` for #4493 rows T01, T04, T05, T08, T10, T21, T30, T39, T42 (T28 owner delta lives in hw-time-motion-range.spec.ts:793). Tests only.
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MenuQuery } from '@ap/contracts';
import type { MenuView, PanelInstance } from '@ap/contracts';
import { createFakeSavedViewStore, memoryStorage, testSavedView, useSavedViews, type SavedViews } from '@ap/kernel/testing';
import { usePlatform } from '@ap/kernel';
import type { HwTimeMotionDays, HwTimeRuns } from '../../../endpoints';
import { answer, renderOverview, requests, settle } from '../test-support';

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });

const step4 = '&moduleType=PM&drillMotion=Chuck&drillModule=PM1';
const step3 = '&moduleType=PM&drillMotion=Chuck';
const first = 'PHOTO0103';
const second = 'PHOTO0105';
const days: HwTimeMotionDays = {
  bounds: { lower: null, upper: null },
  bins: [{ start: 2, end: 3, count: 1 }, { start: 3, end: 4, count: 2 }],
  days: [
    { date: '2026-09-19', equipment: [{ equipmentId: first, count: 1, sumSeconds: 2 }, { equipmentId: second, count: 3, sumSeconds: 6 }], binCounts: [1, 0] },
    { date: '2026-09-20', equipment: [{ equipmentId: first, count: 2, sumSeconds: 6 }, { equipmentId: second, count: 3, sumSeconds: 18 }], binCounts: [0, 2] },
  ],
};
function respond(request: MenuQuery) {
  const response = answer(request);
  if (request.endpoint === 'hwTime.distribution') return { ...response, data: { bins: [], bounds: days.bounds, total: 0, equipment: 0 } };
  if (request.endpoint === 'hwTime.motionDays') return { ...answer({ ...request, endpoint: 'hwTime.runs' }), data: days };
  if (request.endpoint !== 'hwTime.runs') return response;
  const runs = response.data as HwTimeRuns;
  return { ...response, data: { ...runs, daily: [...runs.daily, ...runs.daily.map(row => ({ ...row, at: '2026-09-20T00:00:00' }))] } };
}
const panel = (id: string) => within(screen.getByRole('region', { name: `panel ${id}` }));
const trend = () => within(screen.getByTestId('hw-overview-trend'));
const summary = () => within(screen.getByRole('region', { name: '분석 선택 요약' }));
const tree = () => screen.getByRole('tree', { name: '계층' });
const config = () => JSON.parse(screen.getByTestId('workspace').getAttribute('data-config')!) as { ids: string[] };
const detachedButton = () => trend().getByRole('button', { name: '구간 분포 연결 해제됨' });
const linkedButton = () => trend().getByRole('button', { name: '구간 분포 연결됨' });
const stack = () => screen.getByRole('radio', { name: '겹쳐 보기' });
const search = () => new URLSearchParams(location.search);

beforeEach(() => {
  requests.length = 0;
  HTMLElement.prototype.scrollIntoView ??= vi.fn();
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

it('T01 makes no read and shows no hierarchy or linked answers before a query is applied', async () => {
  await renderOverview('', respond, { applied: false, waitForData: false });
  await settle();
  expect(requests).toHaveLength(0);
  expect(screen.queryAllByRole('treeitem')).toHaveLength(0);
  expect(screen.queryByTestId('workspace')).toBeNull();
  expect(screen.queryByRole('region', { name: 'panel motion-distribution' })).toBeNull();
});

it('T01 keeps a clean root with the hierarchy and current chart only, and no linked answers', async () => {
  await renderOverview('', respond);
  expect(config().ids).toEqual(['tree', 'current']);
  expect((await within(tree()).findAllByRole('treeitem')).length).toBeGreaterThan(0);
  for (const id of ['motion-breakdown', 'motion-distribution', 'motion-equipment', 'previous', 'table', 'default-trend']) {
    expect(screen.queryByRole('region', { name: `panel ${id}` }), id).toBeNull();
  }
  expect(requests.some(request => request.endpoint === 'hwTime.motionDays')).toBe(false);
});

it('T01 leaves a drill the hierarchy does not know on the root layout with a warning and no linked answers', async () => {
  await renderOverview('&moduleType=PM&drillMotion=Chuck&drillModule=NOPE01', respond, { waitForData: false });
  await settle();
  expect(screen.queryByTestId('workspace')).toBeNull();
  expect(screen.queryByTestId('hw-current')).toBeNull();
  expect(screen.queryByRole('region', { name: 'panel motion-distribution' })).toBeNull();
  expect(requests.map(request => request.endpoint)).toEqual(['hwTime.hierarchy']);
  expect(screen.getByRole('alert').textContent).toBe('필터 값이 올바르지 않습니다Module 값 “NOPE01”: 이 화면에서 쓸 수 없는 값입니다. 조건을 초기화하세요.초기화');
  expect(within(screen.getByRole('alert')).getByRole('button', { name: '초기화' })).toBeTruthy();
});

it('T04 selecting a source bar keeps the full source population and offers comparison and trend from the bar', async () => {
  await renderOverview(step4, respond);
  await panel('motion-equipment').findByRole('table');
  const source = () => JSON.parse(screen.getByTestId('hw-current').textContent!) as {
    actions: string[];
    activeCategory?: string;
    series: { points: [string, number | null][] }[];
  };
  const means = () => JSON.parse(screen.getByTestId('hw-motion-breakdown').textContent!).series[0].points;
  const rows = () => panel('motion-equipment').getAllByRole('row').map(row => row.textContent);
  const fullSourcePoints = source().series[0]!.points;
  expect(fullSourcePoints.length).toBeGreaterThanOrEqual(2);
  expect(new Set(fullSourcePoints.map(([category]) => category)).size).toBe(fullSourcePoints.length);
  const fullMeans = means();
  const fullRows = rows();
  expect(source().actions).toEqual(['HTM 추세 열기', '다른 설비와 비교']);
  fireEvent.click(screen.getByRole('button', { name: `select hw-current ${first}` }));
  await settle();
  expect(source().actions).toEqual(['HTM 추세 열기', '다른 설비와 비교']);
  expect(source().series[0]!.points).toEqual(fullSourcePoints);
  expect(source().activeCategory).toBe(first);
  expect(means()).toEqual(fullMeans);
  expect(search().get('motionEquipment')).toBeNull();
  expect(rows()).toEqual(fullRows);
  const baseline = requests.length;
  fireEvent.click(screen.getAllByRole('button').find(button => /^point action hw-current .*equipment-comparison$/.test(button.textContent!))!);
  await settle();
  expect(source().series[0]!.points).toEqual(fullSourcePoints);
  expect(search().get('motionEquipment')).toBeNull();
  expect(search().getAll('compareSource')).toEqual([`${first}/PM/PM1/Chuck`]);
  expect(search().get('compareActive')).toBe(`${first}/PM/PM1/Chuck`);
  expect(rows()).toEqual(fullRows);
  expect(means()).toEqual(fullMeans);
  expect(requests.slice(baseline).map(request => request.endpoint)).toEqual(['hwTime.runs']);
  expect(screen.getByRole('tablist', { name: '다른 설비와 비교' })).toBeTruthy();
});

function ContextControls() {
  const { setPage } = usePlatform();
  return <>
    <button onClick={() => setPage({ verdict: 'over' })}>Set verdict</button>
    <button onClick={() => setPage({ verdict: null })}>Clear verdict</button>
  </>;
}

it('T10 keeps the distribution detached through an applied verdict change and keeps the Brush range', async () => {
  await renderOverview(step4 + '&trendRange=09-20/09-20&distributionLink=detached', respond, { children: <ContextControls /> });
  await panel('motion-equipment').findByRole('table');
  expect(detachedButton().getAttribute('aria-pressed')).toBe('false');
  const bins = () => JSON.parse(panel('motion-distribution').getByTestId('hw-motion-distribution').textContent!).bins.map((bin: { count: number }) => bin.count);
  expect(bins()).toEqual([1, 2]);

  const baseline = requests.length;
  fireEvent.click(screen.getByRole('button', { name: 'Set verdict' }));
  await waitFor(() => expect(search().get('verdict')).toBe('over'));
  expect(detachedButton().getAttribute('aria-pressed')).toBe('false');
  expect(search().get('distributionLink')).toBe('detached');
  expect(search().get('trendRange')).toBe('09-20/09-20');
  await settle();
  expect(bins()).toEqual([1, 2]);
  expect(requests.slice(baseline).map(request => request.endpoint)).toEqual(['hwTime.motionDays']);
  fireEvent.click(screen.getByRole('button', { name: 'Clear verdict' }));
  await waitFor(() => expect(search().has('verdict')).toBe(false));
  expect(detachedButton().getAttribute('aria-pressed')).toBe('false');
  expect(config().ids.filter(id => id.startsWith('motion-'))).toEqual(['motion-breakdown', 'motion-distribution', 'motion-equipment']);
});

it('T10 drops the detach flag when the drill target changes and keeps the valid linked layout', async () => {
  await renderOverview(step4 + '&trendRange=09-20/09-20&distributionLink=detached', respond);
  await panel('motion-equipment').findByRole('table');
  fireEvent.click(within(tree()).getAllByText('Chuck', { exact: true })[0]!);
  await settle();
  expect(search().has('drillModule')).toBe(false);
  expect(search().has('distributionLink')).toBe(false);
  expect(config().ids).toEqual(['tree', 'previous', 'current', 'trend']);
  expect(search().get('trendRange')).toBe('09-20/09-20');
});

it('T05 keeps an edited dock arrangement, active tabs, splitter and mounted answer content while the range changes and the equipment comparison opens and closes outside the dock', async () => {
  await renderOverview(step4 + '&trendRange=09-20/09-20', respond, { realWorkspace: true });
  const dock = () => document.querySelector('[data-panel-workspace]')!;
  const dockPane = (id: string) => document.querySelector(`[data-dock-panel="${id}"]`);
  const tabs = () => [...dock().querySelectorAll('[role="tab"]')].map(tab => tab.getAttribute('data-tab-panel-id'));
  const groupTabs = () => [...dock().querySelectorAll('[role="tablist"]')].map(group =>
    [...group.querySelectorAll('[role="tab"]')].map(tab => tab.getAttribute('data-tab-panel-id')));
  const activeTabs = () => [...dock().querySelectorAll('[role="tab"][aria-selected="true"]')].map(tab => tab.getAttribute('data-tab-panel-id'));
  const separators = () => [...dock().querySelectorAll('[role="separator"]')].map(sep => [sep.getAttribute('aria-label'), sep.getAttribute('aria-valuenow')]);
  const content = () => ({
    breakdown: dockPane('motion-breakdown')?.querySelector('[data-testid="hw-motion-breakdown"]') ?? null,
    distribution: dockPane('motion-distribution')?.querySelector('[data-testid="hw-motion-distribution"]') ?? null,
    equipment: dockPane('motion-equipment')?.querySelector('table') ?? null,
    tree: dockPane('tree')?.querySelector('[role="tree"]') ?? null,
    trendPane: dockPane('default-trend'),
    trend: dockPane('default-trend')?.querySelector('[data-testid="hw-overview-trend"]') ?? null,
  });
  await waitFor(() => {
    const nodes = content();
    expect(nodes.breakdown).not.toBeNull();
    expect(nodes.distribution).not.toBeNull();
    expect(nodes.equipment).not.toBeNull();
    expect(nodes.tree).not.toBeNull();
    expect(nodes.trendPane).not.toBeNull();
    expect(nodes.trend).not.toBeNull();
  });
  // Capture the mounted answer content BEFORE the first gesture.
  const mounted = content();
  // Edit the real dock arrangement: hide a non-answer panel and resize a surviving separator so any dock reset is caught.
  fireEvent.keyDown(dock().querySelector('[role="tab"][data-tab-panel-id="previous"]')!, { key: 'F10', shiftKey: true });
  fireEvent.click(await screen.findByRole('menuitem', { name: '숨기기' }));
  await waitFor(() => expect(dockPane('previous')).toBeNull());
  const treeSep = () => {
    const matches = [...dock().querySelectorAll<HTMLElement>('[role="separator"][aria-orientation="vertical"]')].filter(sep =>
      (sep.getAttribute('aria-controls') ?? '').split(/\s+/).some(id => id.endsWith('-panel-tree')));
    expect(matches).toHaveLength(1);
    return matches[0]!;
  };
  const sepBefore = treeSep().getAttribute('aria-valuenow');
  // ArrowLeft shrinks `tree` (minWidth 200) rather than `current` (already at minWidth 320 at 1280px).
  fireEvent.keyDown(treeSep(), { key: 'ArrowLeft' });
  await waitFor(() => expect(treeSep().getAttribute('aria-valuenow')).not.toBe(sepBefore));
  const editedTabs = tabs();
  const editedGroups = groupTabs();
  const editedSeparators = separators();
  expect(editedTabs).not.toContain('previous');
  const address = () => JSON.stringify([search().getAll('compareSource'), search().get('compareActive'), search().get('motionEquipment')]);
  const subject = JSON.stringify([[`${first}/PM/PM1/Chuck`], `${first}/PM/PM1/Chuck`, null]);

  // Activate the `current` tab via ArrowRight (DockLayout's keyboard tab navigation) so its point-action button is visible.
  const currentTab = dock().querySelector('[role="tab"][data-tab-panel-id="current"]')!;
  fireEvent.keyDown(dock().querySelector('[role="tab"][data-tab-panel-id="motion-breakdown"]')!, { key: 'ArrowRight' });
  await waitFor(() => expect(currentTab.getAttribute('aria-selected')).toBe('true'));
  const expectedActive = activeTabs();
  expect(expectedActive).toContain('current');
  // Hide, resize and tab switch keep every captured content node including `hw-overview-trend`.
  expect(content().trend).toBe(mounted.trend);
  const assertIntact = () => {
    expect(dockPane('previous')).toBeNull();
    expect(tabs()).toEqual(editedTabs);
    expect(groupTabs()).toEqual(editedGroups);
    expect(activeTabs()).toEqual(expectedActive);
    expect(separators()).toEqual(editedSeparators);
    const now = content();
    expect(now.breakdown).toBe(mounted.breakdown);
    expect(now.distribution).toBe(mounted.distribution);
    expect(now.equipment).toBe(mounted.equipment);
    expect(now.tree).toBe(mounted.tree);
    expect(now.trendPane).toBe(mounted.trendPane);
    // On `main`, RunPanel keys on `${target}/${query.completedAt}` so an `hwTime.runs` refetch remounts its section inside the retained pane.
    expect(now.trend).not.toBeNull();
  };
  await waitFor(() => expect(screen.getAllByRole('button').some(button => /^point action hw-current .*equipment-comparison$/.test(button.textContent!))).toBe(true));
  fireEvent.click(screen.getAllByRole('button').find(button => /^point action hw-current .*equipment-comparison$/.test(button.textContent!))!);
  await settle();
  expect(address()).toBe(subject);
  const comparison = screen.getByRole('tablist', { name: '다른 설비와 비교' });
  expect(dock().contains(comparison)).toBe(false);
  assertIntact();

  fireEvent.click(trend().getByRole('button', { name: '구간 지우기' }));
  await waitFor(() => expect(summary().getByText(/9회차/)).toBeTruthy());
  expect(screen.getByRole('tablist', { name: '다른 설비와 비교' })).toBe(comparison);
  expect(dock().contains(comparison)).toBe(false);
  expect(address()).toBe(subject);
  assertIntact();

  const close = document.querySelector('button[aria-label="설비 비교 닫기"]')!;
  expect(close).toBeTruthy();
  fireEvent.click(close);
  await settle();
  expect(screen.queryByRole('tablist', { name: '다른 설비와 비교' })).toBeNull();
  expect(address()).toBe(JSON.stringify([[], null, null]));
  assertIntact();
});

it('T08 preserves the trend-radio round trip and surviving dock edits across a live drill out of the linked step and back in', async () => {
  // T28 raw-membership mode expectation is recorded as an owner delta in apps/platform-e2e/tests/hw-time-motion-range.spec.ts:793.
  await renderOverview(step4, respond, { realWorkspace: true });
  const dock = () => document.querySelector('[data-panel-workspace]')!;
  const dockPane = (id: string) => document.querySelector(`[data-dock-panel="${id}"]`);
  const tabs = () => [...dock().querySelectorAll('[role="tab"]')].map(tab => tab.getAttribute('data-tab-panel-id'));
  const groupOf = (id: string) => {
    const tab = dock().querySelector(`[role="tab"][data-tab-panel-id="${id}"]`);
    expect(tab).not.toBeNull();
    const list = tab!.closest('[role="tablist"]');
    expect(list).not.toBeNull();
    return list!;
  };
  const groupTabs = (id: string) => [...groupOf(id).querySelectorAll('[role="tab"]')].map(tab => tab.getAttribute('data-tab-panel-id'));
  const treeSep = () => {
    const matches = [...dock().querySelectorAll<HTMLElement>('[role="separator"][aria-orientation="vertical"]')].filter(sep =>
      (sep.getAttribute('aria-controls') ?? '').split(/\s+/).some(id => id.endsWith('-panel-tree')));
    expect(matches).toHaveLength(1);
    return matches[0]!;
  };
  const linked = ['tree', 'previous', 'motion-breakdown', 'current', 'motion-distribution', 'motion-equipment', 'default-trend'];
  expect([dock().getAttribute('data-workspace-mode'), dock().hasAttribute('data-workspace-compact'), stack().getAttribute('aria-checked'), search().get('drillModule'), tabs()])
    .toEqual(['fit', false, 'true', 'PM1', linked]);
  // Edit surviving panels: hide `previous` (belongs to both step 4 and step 3) and resize the surviving `tree` split.
  fireEvent.keyDown(dock().querySelector('[role="tab"][data-tab-panel-id="previous"]')!, { key: 'F10', shiftKey: true });
  fireEvent.click(await screen.findByRole('menuitem', { name: '숨기기' }));
  await waitFor(() => expect(dockPane('previous')).toBeNull());
  const defaultTreeShare = treeSep().getAttribute('aria-valuenow');
  // ArrowLeft shrinks `tree` (minWidth 200) rather than `current` (already at minWidth 320 at 1280px).
  fireEvent.keyDown(treeSep(), { key: 'ArrowLeft' });
  await waitFor(() => expect(treeSep().getAttribute('aria-valuenow')).not.toBe(defaultTreeShare));
  const editedTreeShare = treeSep().getAttribute('aria-valuenow');
  const editedLinked = linked.filter(id => id !== 'previous');
  expect(groupTabs('tree')).toEqual(['tree']);

  fireEvent.click(screen.getByRole('radio', { name: '나눠 보기' }));
  await settle();
  expect([stack().getAttribute('aria-checked'), tabs()]).toEqual(['false', editedLinked]);
  expect(treeSep().getAttribute('aria-valuenow')).toBe(editedTreeShare);

  fireEvent.click(within(tree()).getAllByText('Chuck', { exact: true })[0]!);
  await settle();
  expect([dock().getAttribute('data-workspace-mode'), screen.queryByRole('radio', { name: '겹쳐 보기' }), search().has('drillModule'), tabs()])
    .toEqual(['fit', null, false, ['tree', 'current']]);
  expect(dockPane('previous')).toBeNull();
  expect(groupTabs('tree')).toEqual(['tree']);
  expect(treeSep().getAttribute('aria-valuenow')).toBe(editedTreeShare);

  fireEvent.click(within(tree()).getAllByText('PM1', { exact: true })[0]!);
  await screen.findByTestId('hw-motion-breakdown', {}, { timeout: 5000 });
  await settle();
  // Main today: the surviving hidden edit and `tree` split are preserved (`previous` stays hidden and `tree` stays alone),
  // while the split radio resets and `default-trend` precedes the re-added answer tabs.
  expect([dock().getAttribute('data-workspace-mode'), stack().getAttribute('aria-checked'), search().get('drillModule'), tabs()])
    .toEqual(['fit', 'true', 'PM1', ['tree', 'current', 'default-trend', 'motion-breakdown', 'motion-distribution', 'motion-equipment']]);
  expect(dockPane('previous')).toBeNull();
  expect(groupTabs('tree')).toEqual(['tree']);
  expect(treeSep().getAttribute('aria-valuenow')).toBe(editedTreeShare);
});

it('T30 «기본 배치» brings a hidden answer back in the current Stack layout', async () => {
  await renderOverview(step4, respond, { realWorkspace: true, realChart: 'hw-current' });
  await waitFor(() => expect(document.querySelector('[data-dock-panel="motion-equipment"]')).not.toBeNull());

  const shown = (id: string) => {
    const pane = document.querySelector(`[data-dock-panel="${id}"]`);
    return pane !== null && !pane.hasAttribute('inert') && !pane.closest('[inert],[hidden]');
  };
  await waitFor(() => expect(shown('motion-equipment')).toBe(true));
  fireEvent.keyDown(screen.getByRole('tab', { name: /설비 목록/ }), { key: 'F10', shiftKey: true });
  fireEvent.click(await screen.findByRole('menuitem', { name: '숨기기' }));
  await settle();
  expect(shown('motion-equipment')).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: '기본 배치' }));
  await settle();
  expect(shown('motion-equipment')).toBe(true);
  expect(document.querySelector('[data-panel-workspace]')?.getAttribute('data-workspace-mode')).toBe('fit');
});

const makeDonut = (index: number): PanelInstance => ({ id: `donut-${index}`, source: { kind: 'declared', panel: 'donut' }, inputs: [], outputs: [] });
it('T21 and T39 relink a detached distribution with 24 saved instances without adding an instance or another slot', async () => {
  const instances = Array.from({ length: 24 }, (_, index) => makeDonut(index));
  const store = createFakeSavedViewStore([testSavedView({
    id: 'full', kind: 'menu-view', menuId: 'hw-time', menuSchemaVersion: 1, savedScopeId: 'MEM',
    context: { roomNames: ['PHOTO'], from: '2026-09-19T09:00:00', to: '2026-09-26T09:00:00' },
    page: [...new URLSearchParams(step4.slice(1) + '&distributionLink=detached&trendRange=09-20/09-20')],
    chartOptions: {}, layout: null, panels: { version: 1, instances },
  })]);
  let views!: SavedViews;
  function Probe() {
    views = useSavedViews();
    const { setPage } = usePlatform();
    return <button onClick={() => setPage({ trendRange: '09-20/09-20' })}>Apply live range</button>;
  }
  await renderOverview(step4, respond, { realWorkspace: true, savedViews: store, children: <Probe /> });
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { expect(await views.select('full')).toMatchObject({ ok: true }); });
  // `trendRange` is excluded from SAVED_VIEW_SUPPORT.pageKeys, so apply the live range after selecting the saved view.
  fireEvent.click(screen.getByRole('button', { name: 'Apply live range' }));
  await waitFor(() => expect(search().get('trendRange')).toBe('09-20/09-20'));
  const dock = () => document.querySelector('[data-panel-workspace]')!;
  const distTab = () => dock().querySelector('[role="tab"][data-tab-panel-id="motion-distribution"]')!;
  const distGroupTabs = () => [...distTab().closest('[role="tablist"]')!.querySelectorAll('[role="tab"]')].map(tab => tab.getAttribute('data-tab-panel-id'));
  const bins = () => JSON.parse(screen.getByTestId('hw-motion-distribution').textContent!).bins.map((bin: { count: number }) => bin.count);
  await waitFor(() => expect(document.querySelector('[data-dock-panel="motion-equipment"] table')).not.toBeNull(), { timeout: 5000 });
  expect(search().get('trendRange')).toBe('09-20/09-20');
  expect(detachedButton().getAttribute('aria-pressed')).toBe('false');
  expect(dock().querySelectorAll('[role="tab"][data-tab-panel-id="motion-distribution"]')).toHaveLength(1);
  expect(bins()).toEqual([1, 2]);
  const tabBefore = distTab();
  const groupBefore = distGroupTabs();
  const beforeSaved = await act(() => views.saveAs({ name: 'Detached', kind: 'menu-view' }));
  expect(beforeSaved.ok).toBe(true);
  const beforeGraph = beforeSaved.ok && beforeSaved.value.view.kind === 'menu-view' ? beforeSaved.value.view.panels : undefined;
  expect(beforeGraph).toEqual({ version: 1, instances });
  expect(search().get('trendRange')).toBe('09-20/09-20');

  fireEvent.click(detachedButton());
  await waitFor(() => expect(linkedButton().getAttribute('aria-pressed')).toBe('true'));
  expect(search().has('distributionLink')).toBe(false);
  expect(search().get('trendRange')).toBe('09-20/09-20');
  expect(distTab()).toBe(tabBefore);
  expect(distGroupTabs()).toEqual(groupBefore);
  await waitFor(() => expect(bins()).toEqual([0, 2]));
  const afterSaved = await act(() => views.saveAs({ name: 'Relinked', kind: 'menu-view' }));
  expect(afterSaved.ok).toBe(true);
  const afterGraph = afterSaved.ok && afterSaved.value.view.kind === 'menu-view' ? afterSaved.value.view.panels : undefined;
  expect(afterGraph).toEqual(beforeGraph);
});

it('T42 orders the Runs table columns as main does today (legacy baseline)', async () => {
  await renderOverview(step4, respond);
  await summary().findByText(/9회차/);
  fireEvent.click(screen.getByRole('button', { name: '회차 원본 보기' }));
  const table = within(await screen.findByRole('region', { name: '회차 원본' }));
  await table.findAllByRole('columnheader');
  // Main today: Module and Motion lead; duration and judgement follow the timestamp (#4493 T42).
  expect(table.getAllByRole('columnheader').map(header => header.textContent)).toEqual(['설비', 'Module', 'Motion', '회차 시각', '소요 시간 (초)', 'HTM 판정']);
});
