// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MenuView, PanelInstance } from '@ap/contracts';
import { usePlatform } from '@ap/kernel';
import { createFakeSavedViewStore, memoryStorage, testSavedView, useSavedViews, type SavedViews } from '@ap/kernel/testing';
import { answer, openPanelPicker, renderOverview, settle } from '../test-support';

/** «새 뷰로 저장» keeps the arrangement on screen and leaves the one of the view before it (#4680). */
const donut: PanelInstance = { id: 'donut', source: { kind: 'declared', panel: 'donut' }, inputs: [], outputs: [] };
const DONUT = '판정 비율 도넛';
const step3: MenuView['page'] = [['moduleType', 'PM'], ['drillMotion', 'Pump']];
const step4: MenuView['page'] = [...step3, ['drillModule', 'PM1']];
const saved = (id: string, page: MenuView['page'] = []) => testSavedView({
  id, name: id, kind: 'menu-view', menuId: 'hw-time', menuSchemaVersion: 1, savedScopeId: 'MEM',
  context: { roomNames: ['PHOTO'], from: '2026-09-19T09:00:00', to: '2026-09-26T09:00:00' }, page, chartOptions: {},
  layout: null, panels: { version: 1, instances: [donut] },
});
const INDEX = 'platform:workspace:preference:v2:["u1","hw-time","hw-time-v2"]:scopes';

let views: SavedViews;
let setPage: ReturnType<typeof usePlatform>['setPage'];
let setGlobal: ReturnType<typeof usePlatform>['setGlobal'];
let storage: Storage;
function Probe() { views = useSavedViews(); ({ setPage, setGlobal } = usePlatform()); return null; }

beforeEach(() => {
  storage = memoryStorage();
  vi.stubGlobal('localStorage', storage); vi.stubGlobal('sessionStorage', memoryStorage());
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

async function mount(...stored: ReturnType<typeof saved>[]) {
  const store = createFakeSavedViewStore(stored);
  await renderOverview('', answer, { savedViews: store, children: <Probe />, realWorkspace: true });
  await waitFor(() => expect(views.status).toBe('ready'));
  return store;
}
const open = async (id: string) => { await act(async () => { expect(await views.select(id)).toMatchObject({ ok: true }); }); await settle(); };
async function command(title: string, action: string) {
  fireEvent.keyDown(await screen.findByRole('tab', { name: title }), { key: 'F10', shiftKey: true });
  fireEvent.click(await screen.findByRole('menuitem', { name: action }));
  await settle();
}
async function saveNew(name: string) {
  const result = await act(() => views.saveAs({ name, kind: 'menu-view' }));
  if (!result.ok) throw new Error('Failed to save view');
  await settle();
  return result.value.view.id;
}
/** What the workspace draws: the tab groups in order with the front tab, the sizes between them, the collapsed edges and the hidden count. */
const arrangement = () => {
  const workspace = document.querySelector('[data-panel-workspace]')!;
  return {
    groups: [...workspace.querySelectorAll('[role=tablist]')].map(list => [...list.querySelectorAll<HTMLElement>('[data-tab-panel-id]')]
      .map(tab => `${tab.dataset.tabPanelId}${tab.getAttribute('aria-selected') === 'true' ? '*' : ''}`)),
    sizes: [...workspace.querySelectorAll('[data-dock-separator]')].map(sash => sash.getAttribute('aria-valuenow')),
    edges: [...workspace.querySelectorAll<HTMLElement>('[data-workspace-edge-panel]')].map(edge => edge.dataset.workspaceEdgePanel),
    hidden: screen.queryByRole('button', { name: /숨긴 패널/ })?.textContent ?? null,
  };
};
const record = (viewId: string | null) => {
  fireEvent(window, new Event('pagehide'));
  const entries: [string, string][] = JSON.parse(storage.getItem(INDEX) ?? '[]');
  return entries.find(([scope]) => scope === JSON.stringify(['MEM', viewId]))?.[1];
};
/** Changes a width and hides a panel. */
async function rearrange() {
  const before = arrangement();
  fireEvent.keyDown(document.querySelector('[data-panel-workspace] [data-dock-separator][aria-orientation="vertical"]')!, { key: 'ArrowRight' });
  await settle();
  expect(arrangement().sizes).not.toEqual(before.sizes);
  await command(DONUT, '숨기기');
}

it('keeps a changed width and a hidden panel on a new save, and again after another view was open', async () => {
  await mount(saved('A'), saved('B'));
  await open('A');
  await rearrange();
  const mine = arrangement();
  const before = record('A');
  const id = await saveNew('mine');
  expect(views.selected?.view.id).toBe(id);
  expect(arrangement()).toEqual(mine);

  await open('B');
  expect(arrangement()).not.toEqual(mine);
  await open(id);
  expect(arrangement()).toEqual(mine);
  expect(record('A')).toBe(before);
});

it('leaves the view before the save as it was: later edits belong to the new view', async () => {
  await mount(saved('A'));
  await open('A');
  await command(DONUT, '오른쪽으로 나누기');
  const mine = arrangement();
  const before = record('A');
  const id = await saveNew('mine');
  await command(DONUT, '숨기기');
  const later = arrangement();
  expect(record('A')).toBe(before);
  await open('A');
  expect(arrangement()).toEqual(mine);
  await open(id);
  expect(arrangement()).toEqual(later);
});

it('takes along what was arranged at an earlier step (one record serves every step)', async () => {
  await mount(saved('A', step3));
  await open('A');
  await command('계층', '왼쪽으로 접기');
  const at3 = arrangement();
  await act(async () => setPage(Object.fromEntries(step4)));
  await screen.findByRole('tab', { name: /HTM 추세/ });
  await settle();
  const at4 = arrangement();
  expect(at4).not.toEqual(at3);
  const id = await saveNew('deep');
  expect(arrangement()).toEqual(at4);
  // Back keeps the selected view, so the earlier step shows under the new view.
  await act(async () => { window.history.back(); });
  await settle();
  await waitFor(() => expect(new URLSearchParams(window.location.search).get('drillModule')).toBeNull());
  await settle();
  expect(record(id)).toBeDefined();
  expect(JSON.parse(record(id)!).panels.tree).toEqual(JSON.parse(record('A')!).panels.tree);
  // The drill to step 4 closed the donut before the save, as it does without one.
  expect(arrangement()).toEqual({ ...at3, groups: [['previous*'], ['current*']] });
});

it('changes nothing when the save fails', async () => {
  const store = await mount(saved('A'));
  await open('A');
  await command(DONUT, '숨기기');
  const mine = arrangement();
  vi.spyOn(store, 'save').mockResolvedValue({ ok: false, reason: 'unavailable' });
  await act(async () => { expect(await views.saveAs({ name: 'mine', kind: 'menu-view' })).toMatchObject({ ok: false }); });
  await settle();
  expect(arrangement()).toEqual(mine);
  record('A');
  expect(JSON.parse(storage.getItem(INDEX)!)).toHaveLength(1);
});

describe('while the save is on its way', () => {
  async function pendingSave(store: Awaited<ReturnType<typeof mount>>, meanwhile: () => Promise<unknown>) {
    let answer!: () => void;
    store.saveHold = new Promise<void>(resolve => { answer = resolve; });
    let pending!: ReturnType<SavedViews['saveAs']>;
    await act(async () => { pending = views.saveAs({ name: 'mine', kind: 'menu-view' }); });
    await meanwhile();
    const result = await act(async () => { answer(); return pending; });
    if (!result.ok) throw new Error('Failed to save view');
    await settle();
    return result.value.view.id;
  }

  it('an edit belongs to the new view too: it is on screen when the save is confirmed', async () => {
    const store = await mount(saved('A'));
    await open('A');
    const id = await pendingSave(store, () => command(DONUT, '숨기기'));
    const mine = arrangement();
    expect([views.selected?.view.id, mine.hidden]).toEqual([id, '숨긴 패널 1']);
    expect(record(id)).toBe(record('A'));
    await open('A');
    await open(id);
    expect(arrangement()).toEqual(mine);
  });

  it('another view opened meanwhile stays open and keeps its own arrangement', async () => {
    const store = await mount(saved('A'), saved('B'));
    await open('B');
    await command('계층', '왼쪽으로 접기');
    const theirs = arrangement();
    const before = record('B');
    await open('A');
    await command(DONUT, '숨기기');
    const id = await pendingSave(store, () => open('B'));
    expect(views.selected?.view.id).toBe('B');
    expect(arrangement()).toEqual(theirs);
    expect([record('B'), record(id)]).toEqual([before, undefined]);
  });
});

it('saving over the open view and clearing the selection carry nothing', async () => {
  await mount(saved('A'));
  const plain = arrangement();
  await open('A');
  await command(DONUT, '숨기기');
  const mine = arrangement();
  await act(async () => { expect(await views.saveToSelected()).toMatchObject({ ok: true }); });
  await settle();
  expect(arrangement()).toEqual(mine);
  await act(async () => views.clearSelection());
  await settle();
  expect(arrangement().hidden).toBe(plain.hidden);
  expect(record(null)).toBeUndefined();
});

describe('the arrangement is handed over once, when the new view first opens', () => {
  const BASE = INDEX.replace(/:scopes$/, '');
  const DONUT_ID = 'donut';
  const index = (): [string, string][] => JSON.parse(storage.getItem(INDEX) ?? '[]');
  const write = (entries: readonly [string, string][]) => { act(() => { storage.setItem(INDEX, JSON.stringify(entries)); }); };
  const drawn = () => arrangement().groups.flat().some(tab => tab.replace('*', '') === DONUT_ID);
  /** The record of a view whose donut is hidden, as HW Time writes it. */
  async function hiddenRecord() {
    await mount(saved('A'));
    await open('A');
    await command(DONUT, '숨기기');
    const value = record('A')!;
    cleanup();
    storage.clear();
    window.history.replaceState(null, '', '/');
    return value;
  }
  /** A row the address cannot name takes the workspace away; the page and the selected view stay. */
  async function unmountWorkspace() {
    await act(async () => setPage({ row: '///' }));
    await settle();
    expect(document.querySelector('[data-panel-workspace]')).toBeNull();
  }
  async function mountWorkspace() {
    await act(async () => setPage({ row: null }));
    await settle();
    await waitFor(() => expect(document.querySelector('[data-panel-workspace]')).not.toBeNull());
  }

  it('a workspace that comes back takes nothing another tab did to the source since', async () => {
    const hidden = await hiddenRecord();
    await mount(saved('A'));
    await open('A');
    const id = await saveNew('mine');
    const mine = arrangement();
    write([[JSON.stringify(['MEM', 'A']), hidden]]);
    await unmountWorkspace();
    await mountWorkspace();
    expect(views.selected?.view.id).toBe(id);
    expect(arrangement()).toEqual(mine);
    expect(record(id)).toBeUndefined();
  });

  it('an untouched layout from the unscoped preference gives the new view no record', async () => {
    const hidden = await hiddenRecord();
    storage.setItem(BASE, hidden);
    const others = JSON.stringify([['["MEM","other"]', hidden]]);
    storage.setItem(INDEX, others);
    await mount(saved('A'));
    await open('A');
    const mine = arrangement();
    expect(drawn()).toBe(false);
    await saveNew('mine');
    expect(arrangement()).toEqual(mine);
    fireEvent(window, new Event('pagehide'));
    expect(storage.getItem(INDEX)).toBe(others);
  });

  it('an unreadable record of the new view shows the declared layout and stays as it is', async () => {
    await mount(saved('A'));
    await open('A');
    const declared = arrangement();
    await command(DONUT, '숨기기');
    record('A');
    // The fixture store counts on from its one seeded view.
    write([[JSON.stringify(['MEM', 'v2']), '{'], ...index()]);
    expect(await saveNew('mine')).toBe('v2');
    expect(arrangement()).toEqual(declared);
    expect(record('v2')).toBe('{');
  });

  it('a workspace that is away while the save is confirmed still opens the new view with the arrangement', async () => {
    await mount(saved('A'));
    await open('A');
    await command(DONUT, '숨기기');
    const mine = arrangement();
    await unmountWorkspace();
    const id = await saveNew('mine');
    expect(record(id)).toBeUndefined();
    await mountWorkspace();
    expect(arrangement()).toEqual(mine);
    expect(record(id)).toBe(record('A'));
  });

  it('another period drops an arrangement that still waits, also when an edited connection keeps the panels', async () => {
    await renderOverview('', answer, { savedViews: createFakeSavedViewStore([saved('A', [['moduleType', 'PM']])]), children: <Probe />, realWorkspace: true, showDetail: true });
    await waitFor(() => expect(views.status).toBe('ready'));
    await open('A');
    fireEvent.click(within(await openPanelPicker()).getByRole('option', { name: '원본 표' }));
    await settle();
    await command('원본 표', '패널 설정');
    fireEvent.click(within(await screen.findByRole('dialog', { name: '원본 표' })).getByRole('radio', { name: '무시' }));
    await command('원본 표', '숨기기');
    await unmountWorkspace();
    const id = await saveNew('mine');
    expect(record(id)).toBeUndefined();
    await act(async () => setGlobal({ from: '2026-09-20T09:00:00', to: '2026-09-27T09:00:00' }));
    await settle();
    await mountWorkspace();
    expect(new URLSearchParams(window.location.search).get('from')).toContain('2026-09-20');
    expect(await screen.findByRole('tab', { name: '원본 표' })).toBeTruthy();
    expect(record(id)).toBeUndefined();
  });
});
