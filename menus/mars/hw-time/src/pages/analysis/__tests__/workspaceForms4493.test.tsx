// @vitest-environment jsdom
// #4493 A2: where HW Time's panels sit, through its own controls. The values were recorded before the menu moved to `workspace()`,
// except where an added panel opens in the linked form: the distribution's group since the move, the breakdown's before it.
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MenuQuery, PanelInstance } from '@ap/contracts';
import { usePlatform } from '@ap/kernel';
import { createFakeSavedViewStore, memoryStorage, testSavedView, useSavedViews, type SavedViews } from '@ap/kernel/testing';
import type { HwTimeMotionDays } from '../../../endpoints';
import { answer, openPanelPicker, renderOverview, settle } from '../test-support';

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });
const beside = vi.hoisted(() => ({ another: false }));
vi.mock('@ap/kernel', async original => ({ ...await original<typeof import('@ap/kernel')>(), useSideBySide: () => beside.another }));

const step3 = '&moduleType=PM&drillMotion=Chuck';
const step4 = `${step3}&drillModule=PM1`;
const donut = '판정 비율 도넛';
const pareto = '상한 초과 파레토';
const linkedGroups = ['tree+previous', 'motion-breakdown+current', 'motion-distribution', 'motion-equipment', 'default-trend'];
/** Steps 2 and 3. */
const classic = { groups: ['tree', 'previous', 'current'], shares: ['column 42', 'column 34'] };
const linkedShares = ['row 60', 'column 44', 'column 53', 'column 42'];

let storage: Storage;
beforeEach(() => {
  HTMLElement.prototype.scrollIntoView ??= vi.fn();
  storage = memoryStorage();
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('sessionStorage', memoryStorage());
});
afterEach(() => {
  beside.another = false;
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

const dock = () => document.querySelector('[data-panel-workspace]')!;
const groups = () => [...dock().querySelectorAll('[role="tablist"]')]
  .map(list => [...list.querySelectorAll('[role="tab"]')].map(tab => tab.getAttribute('data-tab-panel-id')).join('+'));
const shares = () => [...dock().querySelectorAll('[role="separator"]')]
  .map(line => `${line.getAttribute('aria-orientation') === 'horizontal' ? 'row' : 'column'} ${line.getAttribute('aria-valuenow')}`);
const layout = () => ({ groups: groups(), shares: shares() });
const groupOf = (id: string) => groups().find(group => group.split('+').includes(id));
const compact = () => dock().hasAttribute('data-workspace-compact');
const days: HwTimeMotionDays = {
  bounds: { lower: null, upper: null }, bins: [{ start: 2, end: 3, count: 1 }],
  days: [{ date: '2026-09-19', equipment: [{ equipmentId: 'PHOTO0103', count: 1, sumSeconds: 2 }], binCounts: [1] }],
};
const respond = (request: MenuQuery) => request.endpoint === 'hwTime.motionDays' ? { ...answer({ ...request, endpoint: 'hwTime.runs' }), data: days } : answer(request);
const mount = (search: string, options: Parameters<typeof renderOverview>[2] = {}) => renderOverview(search, respond, { realWorkspace: true, ...options });
async function focusEquipment() {
  fireEvent.click(await screen.findByRole('button', { name: /PHOTO0103.*상세/ }));
  await settle();
  expect(compact()).toBe(true);
}
async function closeEquipment() {
  fireEvent.click(await screen.findByRole('button', { name: '상세 닫기' }));
  await settle();
  expect(compact()).toBe(false);
}
async function drill(name: string) {
  fireEvent.click(within(screen.getByRole('tree', { name: '계층' })).getAllByText(name, { exact: true })[0]!);
  await settle();
}
const page = () => new URLSearchParams(location.search);
async function back(arrived: () => boolean) {
  act(() => { window.history.back(); });
  await waitFor(() => { expect(arrived()).toBe(true); });
  await settle();
}
async function add(title: string, { pin = false } = {}) {
  const picker = within(await openPanelPicker());
  if (!pin) fireEvent.click(picker.getByRole('checkbox', { name: '추가하면 고정' }));
  fireEvent.click(picker.getByRole('option', { name: title }));
  await settle();
}
async function command(id: string, action: string) {
  fireEvent.keyDown(dock().querySelector(`[role="tab"][data-tab-panel-id="${id}"]`)!, { key: 'F10', shiftKey: true });
  fireEvent.click(await screen.findByRole('menuitem', { name: action }));
  await settle();
}
async function reload(search: string) {
  fireEvent(window, new Event('pagehide'));
  cleanup();
  await mount(search);
}
const stored = () => {
  fireEvent(window, new Event('pagehide'));
  return Object.fromEntries(Array.from({ length: storage.length }, (_, index) => storage.key(index)!)
    .filter(key => key.includes('hw-time-v2')).map(key => [key, storage.getItem(key)]));
};

it.each([
  ['from a clean start', '', [
    { groups: ['tree', 'current'], shares: ['column 20'] },
    classic, classic,
    { groups: linkedGroups, shares: linkedShares },
    classic, classic,
    { groups: ['tree', 'current'], shares: ['column 20'] },
  ]],
  ['from a start with a trend tab', '&trend=PM2/Pump', [
    { groups: ['tree', 'current+trend'], shares: ['column 20'] },
    classic, classic,
    { groups: linkedGroups, shares: linkedShares },
    classic, classic,
    { groups: ['tree', 'current+trend'], shares: ['column 20'] },
  ]],
])('drills 1→2→3→4 into the linked form and Back %s with the same groups and shares at each step', async (_, search, steps) => {
  await mount(search);
  const seen = [layout()];
  for (const name of ['PM', 'Chuck', 'PM1']) {
    await drill(name);
    seen.push(layout());
  }
  for (const key of ['drillModule', 'drillMotion', 'moduleType']) {
    await back(() => !page().has(key));
    seen.push(layout());
  }
  expect(seen).toEqual(steps);
});

it('keeps the groups and shares of the classic step 4 through a drill to step 3 and Back', async () => {
  await mount(`${step4}&trend=PM2/Pump`);
  await add(donut, { pin: true });
  const seen = [layout()];
  await drill('Chuck');
  seen.push(layout());
  await back(() => page().has('drillModule'));
  seen.push(layout());
  const step4Layout = { groups: ['tree', 'previous', 'current+donut', 'default-trend'], shares: ['row 60', 'column 42', 'column 34'] };
  expect(seen).toEqual([step4Layout, { groups: ['tree', 'previous', 'current+donut'], shares: ['column 42', 'column 34'] }, step4Layout]);
});

it('opens a panel added in the linked form beside the distribution, where «기본 배치» puts it', async () => {
  await mount(step4);
  await add(donut);
  const added = layout();
  expect(added.groups).toEqual(['tree+previous', 'motion-breakdown+current', 'motion-distribution+donut', 'motion-equipment', 'default-trend']);
  fireEvent.click(screen.getByRole('button', { name: '기본 배치' }));
  await settle();
  expect(layout()).toEqual(added);
});

it('opens the raw table of «새 패널» in its own row under the linked form', async () => {
  await mount(`${step4}&motionEquipment=PHOTO0105`, { realChart: 'hw-current', showSelectionChips: true });
  fireEvent.click(screen.getByRole('tab', { name: '현재 단계' }));
  fireEvent.keyDown(screen.getByRole('tab', { name: '현재 단계' }), { key: 'Enter' });
  fireEvent.click(within(await screen.findByRole('group', { name: '다음 분석' })).getByRole('button', { name: '새 패널' }));
  fireEvent.click(within(await screen.findByRole('dialog', { name: '새 패널' })).getByRole('option', { name: '원본 표' }));
  await settle();
  expect(groups()).toEqual([...linkedGroups, 'table']);
});

it('returns to the untouched form on each side of a linked drill', async () => {
  await mount(step4);
  await drill('Chuck');
  expect(layout()).toEqual(classic);
  await drill('PM1');
  expect(layout()).toEqual({ groups: linkedGroups, shares: linkedShares });
});

it('keeps a stored edit through linked → classic → linked, and after a reload', async () => {
  await mount(step4);
  await command('motion-equipment', '구간 분포 묶음으로 옮기기');
  const edited = {
    groups: ['tree+previous', 'motion-breakdown+current', 'motion-distribution+motion-equipment', 'default-trend'],
    shares: ['row 60', 'column 44', 'column 52'],
  };
  expect(layout()).toEqual(edited);
  await drill('Chuck');
  // The equipment table took its space from the distribution. Step 3 lacks both, so the two panels there share it and keep their ratio.
  expect(layout()).toEqual({ groups: ['tree+previous', 'current'], shares: ['column 44'] });
  await drill('PM1');
  expect(layout()).toEqual(edited);
  await reload(step4);
  expect(layout()).toEqual(edited);
});

it.each([
  ['the Module step', step4, linkedGroups, ['motion-breakdown+motion-distribution+tree', 'motion-equipment+previous+current', 'default-trend']],
  ['the Motion step', step3, classic.groups, ['tree', 'current+previous']],
  ['the Module step with a raw table', `${step4}&pins=table`, [...linkedGroups, 'table'],
    ['motion-breakdown+motion-distribution+tree+default-trend', 'motion-equipment+previous+current', 'table']],
])('shares two groups at %s beside another screen at any width, and stores nothing (#4747)', async (_, search, wide, narrow) => {
  const at = async (width: number, another: boolean) => {
    beside.another = another;
    vi.stubGlobal('ResizeObserver', class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(target: Element) { this.callback([{ target, contentRect: new DOMRect(0, 0, width, 700) } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver); }
      unobserve() {}
      disconnect() {}
    });
    await mount(search);
    const shown = { compact: compact(), groups: groups(), stored: stored() };
    cleanup();
    return shown;
  };
  // A docked drawer narrows a screen on its own as much, but the panel that opened it must stay in view.
  const alone = await at(648, false);
  expect(alone).toMatchObject({ compact: false, groups: wide });
  for (const width of [648, 1600]) expect(await at(width, true), `${width}px`).toEqual({ compact: true, groups: narrow, stored: alone.stored });
});

it('keeps the trend in a tab beside another screen while a raw table is open, whatever happens to the equipment detail (#4747)', async () => {
  beside.another = true;
  await mount(`${step4}&pins=table`, { showDetail: true });
  const arranged = ['motion-breakdown+motion-distribution+tree+default-trend', 'motion-equipment+previous+current', 'table'];
  expect(groups()).toEqual(arranged);
  await focusEquipment();
  expect(groups()).toEqual(arranged);
  fireEvent.click(await screen.findByRole('button', { name: '상세 닫기' }));
  await settle();
  expect(groups()).toEqual(arranged);
});
it('shows the compact layout while an equipment is focused, then the stored layout unchanged', async () => {
  await mount(step4, { showDetail: true });
  await command('motion-equipment', '구간 분포 묶음으로 옮기기');
  const wide = layout();
  const before = stored();
  expect(Object.keys(before)).not.toHaveLength(0);
  await focusEquipment();
  expect(groups()).toEqual(['motion-breakdown+motion-distribution+tree', 'motion-equipment+previous+current', 'default-trend']);
  await closeEquipment();
  expect(layout()).toEqual(wide);
  expect(stored()).toEqual(before);
});
it.each([
  ['a second trend', ['trend-2'],
    ['tree+previous', 'motion-breakdown+current', 'motion-distribution+saved-instance-trend-2', 'motion-equipment', 'default-trend']],
  ['three raw tables', ['table', 'table-2', 'table-3'],
    ['tree+previous', 'motion-breakdown+current', 'motion-distribution+saved-instance-table-3', 'motion-equipment', 'default-trend', 'table', 'saved-instance-table-2']],
])('opens a saved view with %s in the groups it has today', async (_, ids, expected) => {
  const instances = ids.map((id): PanelInstance => ({ id, source: { kind: 'declared', panel: id.replace(/-\d$/, '') }, inputs: [], outputs: [] }));
  const store = createFakeSavedViewStore([testSavedView({
    id: 'saved', kind: 'menu-view', menuId: 'hw-time', menuSchemaVersion: 1, savedScopeId: 'MEM',
    context: { roomNames: ['PHOTO'], from: '2026-09-19T09:00:00', to: '2026-09-26T09:00:00' },
    page: [...new URLSearchParams(step4.slice(1))], chartOptions: {}, layout: null, panels: { version: 1, instances },
  })]);
  let views!: SavedViews;
  function Probe() {
    views = useSavedViews();
    return null;
  }
  await mount('', { savedViews: store, children: <Probe /> });
  await waitFor(() => { expect(views.status).toBe('ready'); });
  await act(async () => { expect(await views.select('saved')).toMatchObject({ ok: true }); });
  await settle();
  expect(groups()).toEqual(expected);
});

it('keeps a panel the user moved where it is when another panel is added, and after a reload', async () => {
  await mount(step4);
  await add(donut, { pin: true });
  await command('donut', '설비 목록 묶음으로 옮기기');
  expect(groupOf('donut')).toBe('motion-equipment+donut');
  await add(pareto, { pin: true });
  expect(groups()).toContain('motion-equipment+donut');
  const kept = layout();
  await reload(`${step4}&pins=donut&pins=pareto`);
  expect(layout()).toEqual(kept);
});

it('opens a deleted panel again beside the distribution, wherever the user moved it', async () => {
  await mount(step4);
  await add(donut);
  await command('donut', '삭제');
  expect(groups()).toEqual(linkedGroups);
  await add(donut);
  expect.soft(groupOf('donut')).toBe('motion-distribution+donut');
  await command('donut', '삭제');
  await command('motion-distribution', '설비 목록 묶음으로 옮기기');
  await add(donut);
  expect(groupOf('donut')).toBe('motion-equipment+motion-distribution+donut');
});

it('deletes a trend only the address opened with its key, and Back brings both back', async () => {
  // The visible address leaves the trend out, so its page value is read from the platform.
  let trend: string | null = null;
  function Probe() { trend = usePlatform().pageParam('trend'); return null; }
  await mount('&trend=PM2/Pump', { children: <Probe /> });
  expect([groupOf('trend'), trend]).toEqual(['current+trend', 'PM2/Pump']);
  await command('trend', '삭제');
  expect([groupOf('trend'), trend]).toEqual([undefined, null]);
  await back(() => trend !== null);
  expect([groupOf('trend'), trend]).toEqual(['current+trend', 'PM2/Pump']);
});

it('offers no «삭제» on a panel only its pin opened, until the user keeps it by unpinning (D6)', async () => {
  await mount(`${step3}&pins=donut`);
  const commands = async () => {
    fireEvent.keyDown(dock().querySelector('[role="tab"][data-tab-panel-id="donut"]')!, { key: 'F10', shiftKey: true });
    const names = within(await screen.findByRole('menu')).getAllByRole('menuitem').map(item => item.textContent);
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull(); });
    return names;
  };
  const pinned = await commands();
  expect(pinned).toContain('숨기기');
  expect(pinned).not.toContain('삭제');
  fireEvent.click(screen.getByRole('button', { name: `${donut} 고정` }));
  await settle();
  expect(await commands()).toContain('삭제');
});

it('brings a hidden panel back with «다시 보기» to the group it was hidden from', async () => {
  await mount(step4);
  await add(donut);
  await command('donut', '설비 목록 묶음으로 옮기기');
  await command('donut', '숨기기');
  expect(groupOf('donut')).toBeUndefined();
  fireEvent.keyDown(screen.getByRole('button', { name: '숨긴 패널 1' }), { key: 'Enter' });
  fireEvent.click(await screen.findByRole('menuitem', { name: new RegExp(donut) }));
  await settle();
  expect(groupOf('donut')).toBe('motion-equipment+donut');
});

it('opens a panel added in the compact form in the equipment group, where the compact layout holds the added panels', async () => {
  await mount(step4, { showDetail: true });
  await focusEquipment();
  await add(donut);
  expect.soft(groups()).toEqual(['motion-breakdown+motion-distribution+tree', 'motion-equipment+previous+current+donut', 'default-trend']);
  await closeEquipment();
  expect(groups()).toEqual(['tree+previous', 'motion-breakdown+current', 'motion-distribution+donut', 'motion-equipment', 'default-trend']);
});

it('keeps a panel moved in the compact form when another is added, and leaves the wide layout alone', async () => {
  const withoutDonut = () => groups().map(group => group.split('+').filter(id => id !== 'donut').join('+'));
  await mount(step4, { showDetail: true });
  await command('motion-equipment', '구간 분포 묶음으로 옮기기');
  const wide = layout();
  await focusEquipment();
  await command('tree', '설비 목록 묶음으로 옮기기');
  const moved = ['motion-breakdown+motion-distribution', 'motion-equipment+previous+current+tree', 'default-trend'];
  expect(groups()).toEqual(moved);
  await add(donut);
  expect.soft(groupOf('donut')).toBe('motion-equipment+previous+current+tree+donut');
  expect(withoutDonut()).toEqual(moved);
  await closeEquipment();
  expect.soft(groupOf('donut')).toBe('motion-distribution+motion-equipment+donut');
  expect({ groups: withoutDonut(), shares: shares() }).toEqual(wide);
});

it('arranges the same groups and shares whether the panel is added before or after the equipment detail opens', async () => {
  const run = async (steps: (() => Promise<void>)[]) => {
    await mount(step4, { showDetail: true });
    for (const step of steps) await step();
    const focused = layout();
    await closeEquipment();
    return { focused, closed: layout() };
  };
  const addDonut = () => add(donut);
  const addedFirst = await run([addDonut, focusEquipment]);
  cleanup();
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  window.history.replaceState(null, '', '/');
  const openedFirst = await run([focusEquipment, addDonut]);
  expect.soft(openedFirst.focused).toEqual(addedFirst.focused);
  expect.soft(openedFirst.closed).toEqual(addedFirst.closed);
  // Equal arrangements alone would also pass with the panel in a wrong place, or missing, in both orders.
  expect.soft(addedFirst.focused.groups).toEqual(['motion-breakdown+motion-distribution+tree', 'motion-equipment+previous+current+donut', 'default-trend']);
  expect(addedFirst.closed.groups).toEqual(['tree+previous', 'motion-breakdown+current', 'motion-distribution+donut', 'motion-equipment', 'default-trend']);
});
