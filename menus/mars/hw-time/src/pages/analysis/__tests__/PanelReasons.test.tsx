// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { MenuQuery } from '@ap/contracts';
import { useRegisterContextEditorFocus } from '@ap/components';
import { I18nProvider, usePlatform } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import { DistributionPanel } from '../DistributionPanel';
import { fixtureHierarchy } from '../hierarchy.fixtures';
import { FilteredPanelNotice, FilterNoticeScope } from '../PanelNotice';
import type { FilterExclusion, HwTimeFilter } from '../../../shared/useHwTimeFilter';
import { answer, openPanelPicker, renderOverview } from '../test-support';
import { panelCatalog } from '../stepped';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

const emptyDistribution = { bins: [], total: 0, equipment: 0, bounds: { lower: null, upper: null } };
const respondWithDistribution = (query: MenuQuery) => query.endpoint === 'hwTime.distribution'
  ? { ...answer(query), data: emptyDistribution } : answer(query);
function EditorProbe({ open }: { open: () => void }) {
  useRegisterContextEditorFocus(open);
  return null;
}

const drilled = '&moduleType=PM&drillMotion=Chuck&drillModule=PM1';
const panel = (id: string) => within(screen.getByRole('region', { name: `panel ${id}` }));

it.each([
  [1, null, null, null, 'Module 타입 필요'],
  [2, 'PM', null, null, 'Module·Motion 필요'],
  [2, 'PM', null, 'PM1', 'Motion 필요'],
  [3, 'PM', 'Chuck', null, 'Module 필요'],
] as const)('shows the next selection on the distribution row at step %s (%s/%s/%s)', (step, typeId, motionId, moduleId, reason) => {
  const inputs = { step, typeId, motionId, moduleId, trend: null };
  expect(panelCatalog(inputs).find(item => item.id === 'distribution')?.shortDisabledReason?.ko).toBe(reason);
});

it('shows a full preview reason, transfers focus to the hierarchy, and keeps the already-shown row', async () => {
  await renderOverview('&pins=donut');
  const dialog = within(await openPanelPicker());
  expect(dialog.getByRole('option', { name: '판정 비율 도넛' }).textContent).toContain('이미 있음');
  const row = dialog.getByRole('option', { name: /히스토그램/ });
  expect(row.textContent).toContain('Module 타입 → Motion → Module 선택 시 표시');
  fireEvent.pointerOver(row);
  expect(dialog.getByRole('complementary').textContent).toContain('Module 타입 → Motion → Module 선택 시 표시');
  fireEvent.click(dialog.getByRole('button', { name: 'Module 타입 고르기' }));
  await waitFor(() => expect(screen.getByRole('tree').contains(document.activeElement)).toBe(true));
  expect(screen.queryByRole('dialog', { name: '패널 추가' })).toBeNull();
});

it.each(['trend', 'scatter', 'distribution'])('keeps a pinned %s visible without Module or Motion and offers hierarchy recovery', async id => {
  await renderOverview(`&moduleType=PM&pins=${id}`);
  const body = panel(id);
  expect(body.getByText('Motion이 필요합니다')).toBeTruthy();
  expect(body.getByText("막대의 'HTM 추세 열기'로도 열 수 있음")).toBeTruthy();
  fireEvent.click(body.getByRole('button', { name: 'Motion 고르기' }));
  await waitFor(() => expect(screen.getByRole('tree').contains(document.activeElement)).toBe(true));
});

it('shows the selection notice without an alternate-path line when just Motion is missing', () => {
  const filter = { types: fixtureHierarchy, moduleType: fixtureHierarchy[0], selectionFor: () => ({ modules: [], motions: [], motionsByModule: new Map() }) };
  render(<I18nProvider><DistributionPanel input={{ drillModule: 'PM1' }} filter={filter} choose={vi.fn()} /></I18nProvider>);
  expect(screen.getByText('Motion이 필요합니다')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Motion 고르기' })).toBeTruthy();
  expect(screen.queryByText(/HTM 추세 열기/)).toBeNull();
});

it('offers conditions for the short daily trend', async () => {
  const open = vi.fn();
  await renderOverview('&moduleType=PM&trend=PM1%2FChuck', answer, { slots: { contextBar: <EditorProbe open={open} /> } });
  expect(panel('trend').getByText('일 평균 추세는 2일 이상 기간에서 보임')).toBeTruthy();
  fireEvent.click(panel('trend').getByRole('button', { name: '조건 열기' }));
  expect(open).toHaveBeenCalledOnce();
});

const hidden = '&module=PM2';
it('shows a local recovery card for one hidden panel', async () => {
  await renderOverview(`&moduleType=PM&trend=PM1%2FChuck${hidden}`);
  const body = panel('trend');
  expect(body.getByText('계층에서 체크 해제함: PM1')).toBeTruthy();
  fireEvent.click(body.getByRole('button', { name: '다시 표시' }));
  await waitFor(() => expect(body.queryByText('계층에서 체크 해제함: PM1')).toBeNull());
});

it('shares one recovery band between panels hidden by the same value', async () => {
  await renderOverview(`&moduleType=PM&trend=PM1%2FChuck${hidden}&pins=scatter&pins=distribution`, respondWithDistribution);
  const band = within(screen.getByRole('group', { name: '체크 해제로 가려진 결과' }));
  expect(band.getByRole('button', { name: '다시 표시' })).toBeTruthy();
  for (const id of ['trend', 'scatter', 'distribution']) {
    expect(panel(id).getByText('계층에서 체크 해제함: PM1')).toBeTruthy();
    expect(panel(id).queryByRole('button', { name: '다시 표시' })).toBeNull();
  }
});

it('uses inline reasons and scoped actions when hidden panels have different exclusions', async () => {
  await renderOverview(`${drilled}&trend=PM2%2FPump&motion=PM/Dechuck&pins=scatter`, answer, { waitForData: false });
  const allBands = () => screen.getAllByRole('group', { name: '체크 해제로 가려진 결과' });
  // The trend's, and the drilled Motion's (both bars and the scatter).
  await waitFor(() => expect(allBands()).toHaveLength(2));
  const bands = allBands();
  const trend = panel('default-trend');
  const scatter = panel('scatter');
  expect(trend.getByText('계층에서 체크 해제함: Pump')).toBeTruthy();
  expect(scatter.getByText('계층에서 체크 해제함: Chuck')).toBeTruthy();
  expect(trend.queryByRole('button', { name: '다시 표시' })).toBeNull();
  expect(scatter.queryByRole('button', { name: '다시 표시' })).toBeNull();
  const band = bands.find(node => within(node).queryByText('계층에서 체크 해제함: Pump'))!;
  fireEvent.click(within(band).getByRole('button', { name: '다시 표시' }));
  await waitFor(() => expect(trend.queryByText('계층에서 체크 해제함: Pump')).toBeNull());
  // The scatter still shares its action with the bars.
  expect(scatter.getByText('계층에서 체크 해제함: Chuck')).toBeTruthy();
  expect(allBands()).toHaveLength(1);
});

const shown = async (id: string) => within(await screen.findByRole('region', { name: `panel ${id}` }));
const HIDDEN = '체크 해제로 가려진 결과';
/** The checks in force. They stay out of the visible address. */
let checks: () => string[][];
function ChecksProbe() {
  const { pageParams } = usePlatform();
  checks = () => [pageParams('module'), pageParams('motion')].map(values => [...values]);
  return null;
}
const probed = { children: <ChecksProbe />, waitForData: false };

it('names a Module type with nothing left checked, and the missing Modules and Motions of the others, in hierarchy order', async () => {
  await renderOverview('&pins=equipmentDays&module=PM1&module=TR2&module=TR1&motion=PM/Vent&motion=PM/Chuck&motion=TR/Pick&motion=TR/Place&motion=TR/Rotate&motion=TR/Extend&module=LK1&module=LK2', answer, probed);
  const body = await shown('equipmentDays');
  const text = '계층에서 체크 해제함: PM2 · Dechuck · Pump · Transfer · LK';
  expect(body.getByText(text)).toBeTruthy();
  fireEvent.click(body.getByRole('button', { name: '다시 표시' }));
  await waitFor(() => expect(body.queryByText(text)).toBeNull());
  expect(checks()).toEqual([[], []]);
});

it('brings back only what its line names', async () => {
  await renderOverview(`${drilled}&module=PM2&motion=PM/Chuck&pins=scatter`, answer, probed);
  const text = '계층에서 체크 해제함: PM1';
  expect(await (await shown('scatter')).findByText(text)).toBeTruthy();
  fireEvent.click(within(screen.getByRole('group', { name: HIDDEN })).getByRole('button', { name: '다시 표시' }));
  await waitFor(() => expect(panel('scatter').queryByText(text)).toBeNull());
  expect(checks()).toEqual([['PM1', 'PM2'], ['PM/Chuck']]);
});

it('gives panels that miss different things of one unchecked type a single line that brings all of them back', async () => {
  await renderOverview(`${drilled}&trend=PM2%2FPump&motion=TR/Pick&pins=scatter`, answer, probed);
  const text = '계층에서 체크 해제함: PM';
  for (const id of ['default-trend', 'scatter', 'current']) expect(await (await shown(id)).findByText(text)).toBeTruthy();
  fireEvent.click(within(screen.getByRole('group', { name: HIDDEN })).getByRole('button', { name: '다시 표시' }));
  await waitFor(() => expect(screen.queryByText(text)).toBeNull());
  expect(checks()).toEqual([[], ['PM/Chuck', 'PM/Dechuck', 'PM/Pump', 'PM/Vent', 'PM/Transfer', 'TR/Pick']]);
});

it('says once that everything is unchecked, whatever each panel needs, and shows all in one replaced entry', async () => {
  // The bars, the previous bars, the scatter and the day heatmap each miss other checks.
  await renderOverview(`${drilled}&module=~none&motion=~none&pins=scatter&pins=equipmentDays`, answer, probed);
  const text = '계층에서 모두 체크 해제함';
  for (const id of ['previous', 'current', 'scatter', 'equipmentDays']) expect(await (await shown(id)).findByText(text)).toBeTruthy();
  const bar = screen.getByRole('group', { name: HIDDEN });
  expect(within(bar).getByText(HIDDEN)).toBeTruthy();
  expect(within(bar).getByText(text)).toBeTruthy();
  // The live region speaks the same sentence, once.
  const spoken = [...document.querySelectorAll('[aria-live="polite"]')].filter(node => node.textContent?.includes(text));
  expect(spoken.map(node => node.textContent)).toEqual([text]);
  expect(screen.queryByText(/체크 해제함: |필터로|필터에서/)).toBeNull();
  const push = vi.spyOn(history, 'pushState');
  const replace = vi.spyOn(history, 'replaceState');
  fireEvent.click(within(bar).getByRole('button', { name: '모두 보이기' }));
  await waitFor(() => expect(screen.queryByText(text)).toBeNull());
  expect(checks()).toEqual([[], []]);
  expect([push.mock.calls.length, replace.mock.calls.length]).toEqual([0, 1]);
  vi.restoreAllMocks();
});

it('sends the person to the hierarchy when a check hides the runs of the step', async () => {
  await renderOverview('&moduleType=PM&drillMotion=Pump&drillModule=PM1&motion=~none', answer, { waitForData: false });
  expect(await screen.findByText('회차를 보려면 계층에서 해당 Module과 Motion을 체크하세요.')).toBeTruthy();
});

it('says everything is unchecked on the only hidden panel too', async () => {
  await renderOverview('&motion=~none', answer, { waitForData: false });
  const body = await shown('current');
  expect(await body.findByText('계층에서 모두 체크 해제함')).toBeTruthy();
  expect(screen.queryByRole('group', { name: HIDDEN })).toBeNull();
  fireEvent.click(body.getByRole('button', { name: '모두 보이기' }));
  expect(await body.findByTestId('hw-current')).toBeTruthy();
});

/** A checkbox of the hierarchy: `PM`, `PM/Pump` or `PM/Pump/PM1`. */
const box = (id: string) => within(document.querySelector<HTMLElement>(`[role="treeitem"][data-id="${id}"]`)!).getAllByRole('checkbox')[0]!;
const states = (...ids: string[]) => ids.map(id => box(id).getAttribute('aria-checked') ?? String((box(id) as HTMLInputElement).checked));
const allOf = (type: string, motions: string) => motions.split(' ').map(motion => `${type}/${motion}`);
const pmMotions = allOf('PM', 'Chuck Dechuck Pump Vent Transfer');
const again = () => screen.getByRole('button', { name: '다시 표시' });
const NOTICE = /계층에서 (모두 )?체크 해제함/;

it('brings back every Motion of a type unchecked by its own checkbox, and no other type', async () => {
  await renderOverview('&moduleType=PM&drillMotion=Pump&drillModule=PM1', answer, { children: <ChecksProbe /> });
  fireEvent.click(box('PM'));
  const text = '계층에서 체크 해제함: PM';
  for (const id of ['previous', 'current']) expect(await (await shown(id)).findByText(text)).toBeTruthy();
  expect(states('PM', 'TR', 'LK')).toEqual(['false', 'true', 'true']);
  fireEvent.click(again());
  await waitFor(() => expect(screen.queryByText(NOTICE)).toBeNull());
  expect(states('PM', ...pmMotions, 'TR', 'LK')).toEqual(Array(8).fill('true'));
  expect(checks()).toEqual([[], []]);
});

it('names the Modules turned off by hand in every type, whose own checkboxes are still on', async () => {
  await renderOverview('&module=~none', answer, probed);
  const body = await shown('current');
  const text = '계층에서 체크 해제함: PM1 · PM2 · TR1 · TR2 · LK1 · LK2';
  expect(await body.findByText(text)).toBeTruthy();
  expect(states('PM', 'TR', 'LK')).toEqual(['true', 'true', 'true']);
  fireEvent.click(again());
  await waitFor(() => expect(screen.queryByText(NOTICE)).toBeNull());
  expect(checks()).toEqual([[], []]);
});

it('names the Modules of one type turned off by hand and leaves the other checks', async () => {
  await renderOverview('&moduleType=PM&drillMotion=Pump&module=TR1', answer, probed);
  const text = '계층에서 체크 해제함: PM1 · PM2';
  expect(await (await shown('current')).findByText(text)).toBeTruthy();
  expect(states('PM', 'PM/Pump', 'PM/Pump/PM1', 'PM/Pump/PM2')).toEqual(['true', 'true', 'false', 'false']);
  fireEvent.click(again());
  await waitFor(() => expect(screen.queryByText(NOTICE)).toBeNull());
  expect(states('PM/Pump/PM1', 'PM/Pump/PM2')).toEqual(['true', 'true']);
  expect(checks()).toEqual([['PM1', 'PM2', 'TR1'], []]);
});

it('names an unchecked type and the Module the panel misses with it', async () => {
  const others = [...allOf('TR', 'Pick Place Rotate Extend'), ...allOf('LK', 'Pump Vent DoorOpen DoorClose')];
  await renderOverview(`&moduleType=PM&drillMotion=Pump&drillModule=PM1&module=PM2&${others.map(id => `motion=${id}`).join('&')}`, answer, probed);
  const text = '계층에서 체크 해제함: PM · PM1';
  const body = await shown('current');
  expect(await body.findByText(text)).toBeTruthy();
  const line = screen.getAllByRole('group', { name: HIDDEN }).find(node => within(node).queryByText(text))!;
  fireEvent.click(within(line).getByRole('button', { name: '다시 표시' }));
  await waitFor(() => expect(body.queryByText(NOTICE)).toBeNull());
  expect(states('PM', ...pmMotions, 'PM/Pump/PM1')).toEqual(Array(7).fill('true'));
  expect(checks()).toEqual([['PM1', 'PM2'], []]);
});

it.each([
  ['Module', '&module=TR1', 'PM1', ['true', 'false'], [['PM1', 'TR1'], []]],
  ['Motion', '&motion=PM/Chuck', 'Pump', ['true', 'true'], [[], ['PM/Chuck', 'PM/Pump']]],
] as const)('restores one %s without its siblings', async (_axis, off, name, modules, left) => {
  await renderOverview(`&moduleType=PM&trend=PM1/Pump${off}`, answer, probed);
  const trend = await shown('trend');
  expect(await trend.findByText(`계층에서 체크 해제함: ${name}`)).toBeTruthy();
  const own = trend.queryByRole('button', { name: '다시 표시' });
  const line = screen.queryAllByRole('group', { name: HIDDEN }).find(node => within(node).queryByText(`계층에서 체크 해제함: ${name}`));
  fireEvent.click(own ?? within(line!).getByRole('button', { name: '다시 표시' }));
  await waitFor(() => expect(trend.queryByText(NOTICE)).toBeNull());
  expect(checks()).toEqual(left);
  fireEvent.keyDown(document.querySelector('[role="treeitem"][data-id="PM"]')!, { key: 'ArrowRight' });
  await waitFor(() => expect(document.querySelector('[data-id="PM/Pump"]')).toBeTruthy());
  fireEvent.keyDown(document.querySelector('[role="treeitem"][data-id="PM/Pump"]')!, { key: 'ArrowRight' });
  await waitFor(() => expect(document.querySelector('[data-id="PM/Pump/PM1"]')).toBeTruthy());
  expect(states('PM/Pump/PM1', 'PM/Pump/PM2')).toEqual(modules);
});

it('keeps a line per plan when two panels say the same words about other types', () => {
  const filter = (restoreExcluded: (exclusions: readonly FilterExclusion[]) => void) => ({ types: fixtureHierarchy, restoreExcluded,
    selectionFor: (id: string) => { const type = fixtureHierarchy.find(item => item.id === id)!; return { modules: type.modules, motions: type.motions.filter(motion => motion !== 'Pump'), motionsByModule: new Map() }; } }) as unknown as HwTimeFilter;
  const restore = vi.fn();
  const pump = (typeId: string) => [{ typeId, modules: [], motions: ['Pump'] }];
  render(<I18nProvider><FilterNoticeScope filter={filter(restore)}>
    <FilteredPanelNotice exclusions={pump('PM')} /><FilteredPanelNotice exclusions={pump('LK')} /><FilteredPanelNotice exclusions={pump('LK')} />
  </FilterNoticeScope></I18nProvider>);
  const lines = screen.getAllByRole('group', { name: HIDDEN });
  expect(lines.map(line => within(line).getByText(/체크 해제함: /).textContent)).toEqual(Array(2).fill('계층에서 체크 해제함: Pump'));
  for (const line of lines) fireEvent.click(within(line).getByRole('button', { name: '다시 표시' }));
  expect(restore.mock.calls).toEqual([[pump('PM')], [pump('LK')]]);
});

it.each(['empty', 'ok'] as const)('renders the SDK empty state for a histogram response of %s', async outcome => {
  const respond = (query: MenuQuery) => query.endpoint !== 'hwTime.distribution' ? answer(query) : {
    ...answer(query), outcome, data: outcome === 'ok' ? emptyDistribution : null,
  };
  const open = vi.fn();
  await renderOverview(`${drilled}&trend=PM2/Chuck&pins=distribution`, respond, {
    realChart: 'hw-overview-distribution', slots: { contextBar: <EditorProbe open={open} /> },
  });
  const body = panel('distribution');
  expect(body.getByText('조건에 맞는 결과가 없습니다')).toBeTruthy();
  expect(body.getByText(/조회는 성공했고 결과가 0건입니다/)).toBeTruthy();
  fireEvent.click(body.getByRole('button', { name: '조건 열기' }));
  expect(open).toHaveBeenCalledOnce();
});

it('shows the confirmed lack of selectable Motion in the row and body without a recovery button', async () => {
  const respond = (query: MenuQuery) => query.endpoint !== 'hwTime.hierarchy' ? answer(query) : {
    ...answer(query), data: [{ id: 'PM', modules: ['PM1'], motions: [], modulesByMotion: {} }],
  };
  await renderOverview('&moduleType=PM&pins=distribution', respond);
  expect(panel('distribution').getByText('선택할 Motion 없음')).toBeTruthy();
  expect(panel('distribution').queryByRole('button', { name: 'Motion 고르기' })).toBeNull();
  const dialog = within(await openPanelPicker());
  expect(dialog.getByRole('option', { name: '분포' }).textContent).toContain('선택할 Motion 없음');
});

it.each(['body', 'preview'])('exits maximize and focuses the hierarchy from the %s action', async entry => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  await renderOverview('&moduleType=PM&pins=distribution', answer, { realWorkspace: true });
  if (entry === 'body') {
    const tab = await screen.findByRole('tab', { name: /분포/ });
    fireEvent.keyDown(tab, { key: 'F10', shiftKey: true });
    fireEvent.click(await screen.findByRole('menuitem', { name: /최대화/ }));
  } else {
    fireEvent.click(await screen.findByRole('button', { name: 'PM · 설비–Module별 Motion 최대화' }));
  }
  const dockTree = document.querySelector('[data-dock-panel="tree"]')!;
  expect(dockTree.hasAttribute('inert')).toBe(true);

  let actions = within(document.querySelector('[data-dock-panel="distribution"]') as HTMLElement);
  if (entry === 'preview') {
    actions = within(await openPanelPicker(screen.getByText('패널 추가').closest('button')!));
    fireEvent.pointerOver(actions.getByRole('option', { name: '분포' }));
  }
  fireEvent.click(actions.getByRole('button', { name: 'Motion 고르기' }));
  await waitFor(() => {
    expect(dockTree.hasAttribute('inert')).toBe(false);
    expect(dockTree.contains(document.activeElement)).toBe(true);
  });
});

const deadEnd = { id: 'PM', modules: ['PM1'], motions: ['Pump'], modulesByMotion: { Pump: [] } };
const deadEndFact = '선택할 Module·Motion 조합 없음';

it('shows the dead-end pair fact in the pinned panel and focused unplaced preview', async () => {
  await renderOverview('&moduleType=PM&pins=distribution', query => query.endpoint === 'hwTime.hierarchy'
    ? { ...answer(query), data: [deadEnd] } : answer(query));
  const dialog = within(await openPanelPicker());
  const row = dialog.getByRole('option', { name: '분포' });
  fireEvent.pointerOver(row);
  expect.soft(panel('distribution').queryByText(deadEndFact)).toBeTruthy();
  expect.soft(row.textContent).toContain(deadEndFact);
  expect.soft(within(dialog.getByRole('complementary')).queryByText(deadEndFact)).toBeTruthy();
  expect(dialog.queryByRole('button', { name: 'Motion 고르기' })).toBeNull();
});

it('shows a fact on a direct histogram when registered Motions have no applicable pair', () => {
  const filter = { types: [deadEnd], moduleType: deadEnd, selectionFor: () => ({ modules: [], motions: [], motionsByModule: new Map() }) };
  render(<I18nProvider><DistributionPanel input={{ moduleType: 'PM' }} filter={filter} choose={vi.fn()} /></I18nProvider>);
  expect(screen.getByText(deadEndFact)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Motion 고르기' })).toBeNull();
});

it('focuses a Motion that can complete the pair when the first branch has no Module', async () => {
  await renderOverview('&moduleType=PM&pins=distribution', query => query.endpoint === 'hwTime.hierarchy'
    ? { ...answer(query), data: [{ ...deadEnd, motions: ['Pump', 'Vent'], modulesByMotion: { Pump: [], Vent: ['PM1'] } }] }
    : answer(query));
  fireEvent.click(panel('distribution').getByRole('button', { name: 'Motion 고르기' }));
  await waitFor(() => expect((document.activeElement as HTMLElement)?.dataset.id).toBe('PM/Vent'));
});
