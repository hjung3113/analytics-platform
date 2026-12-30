import { act, cleanup, configure, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { startAppHost } from '@ap/app-host';
import { preloadWorkspaceEngines } from '@ap/components';
import type { PanelInstance, SavedViewContext, SavedViewStore } from '@ap/contracts';
import { I18nProvider, PlatformProvider } from '@ap/kernel';
import { createFakeSavedViewStore, memoryStorage, settleQueries, testAdapter, testSavedView } from '@ap/kernel/testing';
import { AppShell, GlobalContextBar, RouteOutlet } from '@ap/shell';
import { createAssembly, type Assembly } from '#platform-assembly';
import { EQUIPMENT_AXES } from '../../equipmentAxes';
import { registry } from '../../menus';

// The real shell, saved-view control and menu screens over the mock adapter (#4493). Everything is read from the screen or
// through the `SavedViewStore` port, so the store implementation behind the port can change without touching these tests.
// `settle` waits until every call is answered, so the mock's delay is only waiting. A test of a waiting state holds the reply itself.
vi.stubEnv('VITE_MOCK_LATENCY', '0');
await vi.hoisted(async () => (await import('@ap/components/testing/engines')).mockEchartsCanvas());
// `main` registers the panels one menu lends another; the host it would start is replaced by the mount below.
vi.mock('@ap/app-host', async original => {
  const appHost = await original<typeof import('@ap/app-host')>();
  return { ...appHost, startAppHost: async ({ declarations, onAssembly }: Parameters<typeof startAppHost>[0]) => {
    onAssembly?.({ adapter: testAdapter(), topBarTools: null }, appHost.buildRegistry(declarations));
  } };
});

// Whole screens with their reads: a few seconds each, longer on a busy runner.
vi.setConfig({ testTimeout: 30_000 });
// A wait ends as soon as its condition holds, so the higher limit costs a passing run nothing.
configure({ asyncUtilTimeout: 10_000 });

const slots = { contextBar: <GlobalContextBar /> };
const declared = (id: string): PanelInstance => ({ id, source: { kind: 'declared', panel: id }, inputs: [], outputs: [] });

type Content = { page: [string, string][]; panels: PanelInstance[] | null; period?: { from: string; to: string } };
type Menu = {
  address: string; view: { menuId: string; menuSchemaVersion: number; context: SavedViewContext };
  /** The dock ids these tests put on screen or store; the menu's default panels are left out of `shown` and `stored`. */
  tracked: readonly string[];
  /** By name; no name starts with another. */
  views: Record<string, Content>;
  /** Row 1: open `view` showing `shows`, then add `extra` with the address unchanged and revert. */
  revert: { view: string; shows: string[]; extra: string };
  /** Row 5: `edit` changes the opened view before the overwrite, `late` is added right after the click; `kept` are untracked panels the save must not lose. */
  overwrite: { view: string; edit: () => Promise<void>; saved: string[]; late: string; kept: string[] };
  add: (panel: string) => Promise<void>;
};

const HW_PICKER_NAMES: Record<string, string> = { pareto: '상한 초과 파레토', equipmentDays: '설비 × 날짜 히트맵' };
async function addHwTimePanel(panel: string) {
  press('패널 추가');
  const picker = await element('[role="dialog"] [role="listbox"]');
  const dialog = picker.closest<HTMLElement>('[role="dialog"]')!;
  // «추가하면 고정» also writes the address; an unpinned panel lives only in the panel state.
  const pin = reachable(dialog.querySelector<HTMLElement>('[role="checkbox"]'), 'pin');
  if (pin.getAttribute('aria-checked') === 'true') fireEvent.click(pin);
  fireEvent.click(reachable([...picker.querySelectorAll<HTMLElement>('[role="option"]')].find(option => option.textContent!.startsWith(HW_PICKER_NAMES[panel]!)), panel));
  await waitFor(() => expect(dockPanels()).toContain(panel));
  fireEvent.keyDown(dialog, { key: 'Escape' });
  await waitFor(() => expect(dialog.isConnected).toBe(false));
}
const hwPeriod = { from: '2026-09-19T09:00:00', to: '2026-09-26T09:00:00' };
const hwTime: Menu = {
  address: '/mars/hw-time?view=overview&v=1&scopeId=MEM&from=2026-09-19T09:00:00&to=2026-09-26T09:00:00&roomNames=PHOTO',
  view: { menuId: 'hw-time', menuSchemaVersion: 1, context: { ...hwPeriod, roomNames: ['PHOTO'] } },
  tracked: ['donut', 'pareto', 'equipmentDays'],
  views: {
    A: { page: [], panels: [declared('donut')] },
    B: { page: [], panels: [declared('pareto')] },
    C: { page: [['moduleType', 'PM']], panels: [declared('pareto')], period: { from: '2026-09-21T09:00:00', to: '2026-09-26T09:00:00' } },
  },
  revert: { view: 'A', shows: ['donut'], extra: 'equipmentDays' },
  overwrite: { view: 'A', edit: () => addHwTimePanel('pareto'), saved: ['donut', 'pareto'], late: 'equipmentDays', kept: [] },
  add: addHwTimePanel,
};

const COPY = 'hw-time-trend-comparison';
const cfPeriod = { from: '2026-11-16T00:00:00', to: '2026-11-18T00:00:00' };
async function addHeldCopy() {
  fireEvent.keyDown(await usable('새 패널'), { key: 'ArrowDown' });
  await usable('HW Time · 선택 유지');
  press('HW Time · 선택 유지');
  await waitFor(() => expect(dockPanels()).toContain(COPY));
}
const cfPage: [string, string][] = [['status', 'all'], ['trendItem', 'cfg-000000']];
const configuration: Menu = {
  address: '/mars/configuration?v=1&scopeId=MEM&from=2026-11-16T00:00:00&to=2026-11-18T00:00:00&status=all&selectedEquipmentIds=PHOTO0103&selectedEquipmentIds=PHOTO0108&trendItem=cfg-000000',
  view: { menuId: 'configuration', menuSchemaVersion: 2, context: { ...cfPeriod, selection: ['PHOTO0103', 'PHOTO0108'] } },
  tracked: [COPY],
  views: {
    'Without copy': { page: cfPage, panels: null },
    'With copy': { page: cfPage, panels: [
      { id: 'matrix', source: { kind: 'declared', panel: 'matrix' }, inputs: [], outputs: [{ key: 'time', dimension: 'wall-clock', shape: 'range' }] },
      { id: 'hw-time-trend', source: { kind: 'declared', panel: 'hw-time/trend' }, inputs: [], outputs: [] },
      { id: COPY, source: { kind: 'declared', panel: 'hw-time/trend' }, outputs: [],
        inputs: [{ key: 'time', from: 'matrix.time', mode: 'hold', value: { shape: 'range', ...cfPeriod } }] },
    ] },
  },
  revert: { view: 'Without copy', shows: [], extra: COPY },
  // One held copy at most, so the edit before the overwrite closes it and the late edit adds it again.
  overwrite: { view: 'With copy', edit: async () => { press('HW Time 비교 닫기'); await waitFor(() => expect(dockPanels()).not.toContain(COPY)); }, saved: [], late: COPY, kept: ['hw-time-trend'] },
  add: addHeldCopy,
};

let unanswered = 0;
/** Waits until the screen has gone three passes in a row without a read on its way: an answer often starts the next read. */
const settle = async () => {
  for (let quiet = 0; quiet < 3;) {
    await settleQueries();
    await act(async () => { await vi.dynamicImportSettled(); await new Promise(resolve => { setTimeout(resolve, 10); }); });
    quiet = unanswered ? 0 : quiet + 1;
  }
};
const labelled = (label: string) =>
  [...document.querySelectorAll<HTMLElement>('button, [role="menuitem"]')].find(node => (node.getAttribute('aria-label') ?? node.textContent) === label);
/** Fails for a control a user could not use now: disabled, or behind an open modal layer, which hides the rest of the page. */
function reachable(target: HTMLElement | null | undefined, name: string) {
  expect(target, name).toBeInstanceOf(HTMLElement);
  expect(target!.closest('[aria-hidden="true"], [inert]'), `${name}: behind a modal`).toBeNull();
  expect(target!.matches(':disabled, [aria-disabled="true"], [data-disabled]'), `${name}: disabled`).toBe(false);
  return target!;
}
const usable = (label: string) => waitFor(() => reachable(labelled(label), label));
const press = (label: string) => { fireEvent.click(reachable(labelled(label), label)); };
const element = (selector: string) => waitFor(() => {
  const found = document.querySelector<HTMLElement>(selector);
  expect(found, selector).not.toBeNull();
  return found!;
});
const dockPanels = () => [...document.querySelectorAll('[data-dock-panel]')].map(node => node.getAttribute('data-dock-panel')!);

type Hold = { arrived: Promise<void>; answer: () => Promise<void> };
async function mount(menu: Menu) {
  const store: SavedViewStore = createFakeSavedViewStore(Object.entries(menu.views).map(([name, { page, panels, period }]) => testSavedView({
    ...menu.view, id: name, name, kind: 'menu-view', savedScopeId: 'MEM', context: { ...menu.view.context, ...period },
    page, chartOptions: {}, layout: null, panels: panels && { version: 1, instances: panels },
  })));
  const { adapter: assembled } = await createAssembly({ registry }) as Assembly;
  unanswered = 0;
  const adapter = new Proxy(assembled, { get(target, key) {
    const port: unknown = Reflect.get(target, key);
    if (typeof port !== 'function') return port;
    return (...args: unknown[]) => {
      const answer: unknown = Reflect.apply(port, target, args);
      if (!(answer instanceof Promise)) return answer;
      unanswered++;
      return answer.finally(() => { unanswered--; });
    };
  } });
  window.history.replaceState(null, '', menu.address);
  render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter} equipmentAxes={EQUIPMENT_AXES} savedViews={store} slots={slots}>
    <AppShell><RouteOutlet /></AppShell>
  </PlatformProvider></I18nProvider>);
  await settle();

  const tracked = (ids: readonly string[]) => menu.tracked.filter(id => ids.includes(id));
  const shown = () => tracked(dockPanels());
  /** The query bar folds itself when the page is used, so every use of its controls opens it first, as a user does. */
  const viewButton = async () => {
    if (labelled('조회 조건 펼치기')) press('조회 조건 펼치기');
    return waitFor(() => {
      const button = [...document.querySelectorAll<HTMLElement>('button')].find(node => node.getAttribute('aria-label')?.startsWith('저장된 뷰: '));
      return reachable(button, 'view button');
    });
  };
  return {
    menu, shown,
    /** Picks a row of the view list. */
    async pick(name: string) {
      fireEvent.click(await viewButton());
      const row = await waitFor(() => {
        const found = [...document.querySelectorAll<HTMLElement>('[data-view-row]')].find(node => node.textContent!.startsWith(name));
        return reachable(found, name);
      });
      fireEvent.click(row);
      expect(labelled('버리고 이동')).toBeUndefined();
    },
    async status() {
      const button = await viewButton();
      return { selected: button.getAttribute('aria-label')!.replace('저장된 뷰: ', ''), modified: button.textContent!.includes('수정됨') };
    },
    async saveMenu(item: string) {
      await viewButton();
      fireEvent.keyDown(await usable('저장'), { key: 'ArrowDown' });
      await usable(item);
      press(item);
    },
    async submitNew(name: string) {
      const field = await element('[role="dialog"] form input:not([type="radio"]):not([type="checkbox"])');
      fireEvent.change(field, { target: { value: name } });
      fireEvent.click(await waitFor(() => reachable(field.closest('[role="dialog"]')!.querySelector<HTMLElement>('button[type="submit"]'), 'dialog save')));
    },
    /** What the store holds under a name, as another reader of the port would get it. */
    async stored(name: string) {
      const listed = await store.list({ userId: adapter.session().user.id, menuId: menu.view.menuId });
      const view = listed.flatMap(item => item.denied ? [] : [item.view]).find(candidate => candidate.name === name);
      return view?.kind === 'menu-view' ? tracked(view.panels?.instances.map(instance => instance.id) ?? []) : undefined;
    },
    /** Keeps the next write unanswered and unapplied. What it was sent is copied on arrival, as a request body is. */
    hold(method: 'save' | 'update'): Hold {
      const original = store[method].bind(store) as (...args: unknown[]) => Promise<unknown>;
      let arrive!: () => void, release!: () => void;
      const arrived = new Promise<void>(resolve => { arrive = resolve; });
      const released = new Promise<void>(resolve => { release = resolve; });
      let written: Promise<unknown> | undefined;
      vi.spyOn(store, method).mockImplementationOnce(((...args: unknown[]) => {
        const sent = structuredClone(args);
        written = released.then(() => original(...sent));
        arrive();
        return written;
      }) as never);
      return { arrived, answer: async () => {
        await arrived;
        await act(async () => { release(); await written; });
        await settle();
      } };
    },
    /** Every set of tracked panels the screen showed from now on. */
    watch() {
      const seen: string[][] = [shown()];
      const observer = new MutationObserver(() => {
        const now = shown();
        if (now.join() !== seen.at(-1)!.join()) seen.push(now);
      });
      observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-dock-panel'] });
      return seen;
    },
  };
}

beforeAll(async () => {
  const root = document.createElement('div');
  root.id = 'root';
  document.body.append(root);
  try { await import('../../main'); } finally { root.remove(); }
  await Promise.all(preloadWorkspaceEngines());
}, 30_000);
beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  HTMLElement.prototype.scrollIntoView ??= vi.fn();
  HTMLElement.prototype.scrollTo ??= vi.fn() as never;
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

const REVERT = '저장본으로 되돌리기';
const BOTH = [['HW Time', hwTime], ['Configuration', configuration]] as const;

it.each(BOTH)('%s: reverting to the saved copy puts its stored panels back, and a panel added afterwards stays', async (_name, menu) => {
  const { view, shows, extra } = menu.revert;
  const page = await mount(menu);
  await page.pick(view);
  await settle();
  expect(page.shown()).toEqual(shows);
  const address = window.location.href;

  await menu.add(extra);
  await settle();
  expect(page.shown()).toEqual([...shows, extra]);
  expect(window.location.href).toBe(address);
  expect(await page.status()).toEqual({ selected: view, modified: true });

  await page.saveMenu(REVERT);
  await waitFor(() => expect(page.shown()).toEqual(shows));
  expect(await page.status()).toEqual({ selected: view, modified: false });
  // What the user adds after opening stays: a repeat that arrives later would take it away. An immediate repeat, before
  // this panel is added, changes nothing on screen and is not detected.
  await menu.add(extra);
  await settle();
  expect(page.shown()).toEqual([...shows, extra]);
  expect(window.location.href).toBe(address);
});

it.each([['a different address', 'C'], ['the same address', 'B']])('HW Time: opening another view at %s shows only its panels, and a panel added afterwards stays', async (where, next) => {
  const page = await mount(hwTime);
  await page.pick('A');
  await settle();
  expect(page.shown()).toEqual(['donut']);
  const address = window.location.href;

  const seen = page.watch();
  await page.pick(next);
  await waitFor(() => expect(page.shown()).toEqual(['pareto']));
  // As above: only a repeat after this panel is added is detected.
  await hwTime.add('equipmentDays');
  await settle();
  expect(page.shown()).toEqual(['pareto', 'equipmentDays']);
  expect(window.location.href === address).toBe(where === 'the same address');
  // Once A's panel has gone it never comes back, and it never shares the screen with B's.
  const left = seen.findIndex(ids => !ids.includes('donut'));
  expect(seen.slice(left).flat()).not.toContain('donut');
  expect(seen.slice(0, left)).toEqual([['donut']]);
  expect(await page.status()).toEqual({ selected: next, modified: true });
});

it.each(BOTH)('%s: an overwrite holds the panels of the click; a panel added right after it stays as an unsaved change', async (_name, menu) => {
  const { view, edit, saved, late, kept } = menu.overwrite;
  const page = await mount(menu);
  await page.pick(view);
  await settle();
  await edit();
  expect(page.shown()).toEqual(saved);

  const save = page.hold('update');
  await page.saveMenu('현재 뷰에 저장');
  // Before the store call is waited for: panels read after this edit would include this one.
  await menu.add(late);
  await act(() => save.arrived);
  await save.answer();

  expect(await page.stored(view)).toEqual(saved);
  expect(page.shown()).toEqual([...saved, late]);
  expect(await page.status()).toEqual({ selected: view, modified: true });

  // The stored copy brings back the tracked panels of the click and, on Configuration, the original HW Time trend.
  await page.saveMenu(REVERT);
  await waitFor(() => expect(page.shown()).toEqual(saved));
  await settle();
  expect(page.shown()).toEqual(saved);
  expect(dockPanels()).toEqual(expect.arrayContaining(kept));
  expect(await page.status()).toEqual({ selected: view, modified: false });
});

it('HW Time: a view opened while a new one is being stored stays open, and the new one is listed', async () => {
  const page = await mount(hwTime);
  await page.pick('A');
  await settle();

  const save = page.hold('save');
  await page.saveMenu('새 뷰로 저장');
  await page.submitNew('Copy');
  await act(() => save.arrived);
  // The save dialog is modal: leaving it is the way back to the view list while the store has not answered.
  fireEvent.keyDown(await element('[role="dialog"] form'), { key: 'Escape' });
  await usable('버리기');
  press('버리기');
  await page.pick('B');
  await waitFor(() => expect(page.shown()).toEqual(['pareto']));
  await save.answer();

  expect(page.shown()).toEqual(['pareto']);
  expect(await page.status()).toEqual({ selected: 'B', modified: false });
  expect(await page.stored('Copy')).toEqual(['donut']);
  // Listed on this screen too: its row can be picked.
  await page.pick('Copy');
  await waitFor(() => expect(page.shown()).toEqual(['donut']));
});

it('HW Time: a view reverted while its overwrite is being stored shows what was read, marked against what was stored', async () => {
  const page = await mount(hwTime);
  await page.pick('A');
  await settle();
  await hwTime.add('equipmentDays');

  const save = page.hold('update');
  await page.saveMenu('현재 뷰에 저장');
  await act(() => save.arrived);
  await page.saveMenu(REVERT);
  await waitFor(() => expect(page.shown()).toEqual(['donut']));
  await save.answer();

  // The revert was the later choice, so the panels it read stay; the overwrite was also asked for, so it is stored.
  // The two now differ, and the mark says so. Reverting once more brings the stored copy.
  expect(page.shown()).toEqual(['donut']);
  expect(await page.stored('A')).toEqual(['donut', 'equipmentDays']);
  expect(await page.status()).toEqual({ selected: 'A', modified: true });
  await page.saveMenu(REVERT);
  await waitFor(() => expect(page.shown()).toEqual(['donut', 'equipmentDays']));
  expect(await page.status()).toEqual({ selected: 'A', modified: false });
});
