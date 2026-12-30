import { act, cleanup, configure, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { startAppHost } from '@ap/app-host';
import { preloadWorkspaceEngines } from '@ap/components';
import { I18nProvider, PlatformProvider } from '@ap/kernel';
import { memoryStorage, settleQueries, testAdapter } from '@ap/kernel/testing';
import { AppShell, GlobalContextBar, RouteOutlet } from '@ap/shell';
import { createAssembly, type Assembly } from '#platform-assembly';
import { EQUIPMENT_AXES } from '../../equipmentAxes';
import { registry } from '../../menus';

// The real shell buttons and menu screens over the app's own mock store (#4493): the stored text is read back, not the request.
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
configure({ asyncUtilTimeout: 10_000 });

const NAME = 'Unreadable';
/** A graph of a later format: this build cannot read it. */
const STORED = { version: 2, instances: [{ id: 'later', source: { kind: 'declared', panel: 'later' } }] };
const QUESTION = '저장된 패널 구성을 읽을 수 없습니다';

type Menu = { id: string; address: string; view: Record<string, unknown>; notice: string; change: () => Promise<void>; replaced: string };
const hwPeriod = { from: '2026-09-19T09:00:00', to: '2026-09-26T09:00:00' };
const hwTime: Menu = {
  id: 'hw-time',
  address: '/mars/hw-time?view=overview&v=1&scopeId=MEM&from=2026-09-19T09:00:00&to=2026-09-26T09:00:00&roomNames=PHOTO',
  view: { menuSchemaVersion: 1, context: { ...hwPeriod, roomNames: ['PHOTO'] }, page: [] },
  notice: '저장된 패널 구성을 읽을 수 없어 기본 패널로 열었습니다.',
  async change() {
    press('패널 추가');
    const picker = await element('[role="dialog"] [role="listbox"]');
    const dialog = picker.closest<HTMLElement>('[role="dialog"]')!;
    // «추가하면 고정» also writes the address; an unpinned panel lives only in the panel state.
    const pin = dialog.querySelector<HTMLElement>('[role="checkbox"]')!;
    if (pin.getAttribute('aria-checked') === 'true') fireEvent.click(pin);
    fireEvent.click([...picker.querySelectorAll<HTMLElement>('[role="option"]')].find(option => option.textContent!.startsWith('상한 초과 파레토'))!);
    await waitFor(() => expect(document.querySelector('[data-dock-panel="pareto"]')).not.toBeNull());
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(dialog.isConnected).toBe(false));
  },
  replaced: 'pareto',
};
const COPY = 'hw-time-trend-comparison';
const configuration: Menu = {
  id: 'configuration',
  address: '/mars/configuration?v=1&scopeId=MEM&from=2026-11-16T00:00:00&to=2026-11-18T00:00:00&status=all&selectedEquipmentIds=PHOTO0103&selectedEquipmentIds=PHOTO0108&trendItem=cfg-000000',
  view: {
    menuSchemaVersion: 2, context: { from: '2026-11-16T00:00:00', to: '2026-11-18T00:00:00', selection: ['PHOTO0103', 'PHOTO0108'] },
    page: [['status', 'all'], ['trendItem', 'cfg-000000']],
  },
  notice: '유지하던 기간을 열 수 없습니다.',
  async change() { await usable('따라가기로 바꾸기'); press('따라가기로 바꾸기'); },
  replaced: COPY,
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
const question = () => [...document.querySelectorAll<HTMLElement>('[role="alertdialog"]')].find(node => node.textContent!.includes(QUESTION));

async function mount(menu: Menu) {
  const { adapter: assembled, savedViews: store } = await createAssembly({ registry }) as Assembly;
  if (!store) throw new Error('the assembly has no saved view store');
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
  const storage = window.localStorage;
  const made = await store.save({
    schemaVersion: 1, kind: 'menu-view', name: NAME, menuId: menu.id, savedScopeId: 'MEM', chartOptions: {}, layout: null, panels: null, ...menu.view,
  } as never);
  if (!made.ok) throw new Error(`${made.reason}: ${made.detail}`);
  const key = Array.from({ length: storage.length }, (_, index) => storage.key(index)!).find(name => storage.getItem(name)!.includes(NAME))!;
  type Bucket = { views: { name: string; version: number; panels: unknown }[] };
  const read = () => JSON.parse(storage.getItem(key)!) as Bucket;
  const row = (bucket: Bucket, name = NAME) => bucket.views.find(view => view.name === name)!;
  const bucket = read();
  row(bucket).panels = STORED;
  storage.setItem(key, JSON.stringify(bucket));

  window.history.replaceState(null, '', menu.address);
  render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter} equipmentAxes={EQUIPMENT_AXES} savedViews={store} slots={{ contextBar: <GlobalContextBar /> }}>
    <AppShell><RouteOutlet /></AppShell>
  </PlatformProvider></I18nProvider>);
  await settle();
  /** The query bar folds itself when the page is used, so every use of its controls opens it first, as a user does. */
  const viewButton = async () => {
    if (labelled('조회 조건 펼치기')) press('조회 조건 펼치기');
    return waitFor(() => reachable([...document.querySelectorAll<HTMLElement>('button')].find(node => node.getAttribute('aria-label')?.startsWith('저장된 뷰: ')), 'view button'));
  };
  const open = async (name = NAME) => {
    fireEvent.click(await viewButton());
    fireEvent.click(await waitFor(() => reachable([...document.querySelectorAll<HTMLElement>('[data-view-row]')].find(node => node.textContent!.startsWith(name)), name)));
    await settle();
    expect((await viewButton()).getAttribute('aria-label')).toBe(`저장된 뷰: ${name}`);
  };
  await open();
  return {
    open,
    selected: async () => (await viewButton()).getAttribute('aria-label'),
    modified: async () => (await viewButton()).textContent!.includes('수정됨'),
    stored: (name?: string) => row(read(), name),
    async saveAs(name: string) {
      await viewButton();
      fireEvent.keyDown(await usable('저장'), { key: 'ArrowDown' });
      await usable('새 뷰로 저장');
      press('새 뷰로 저장');
      const dialog = (await element('[role="dialog"] [role="radio"][value="update"]')).closest('[role="dialog"]')!;
      fireEvent.change(dialog.querySelector('input:not([type="radio"]):not([type="checkbox"])')!, { target: { value: name } });
      fireEvent.click(await waitFor(() => reachable(dialog.querySelector<HTMLElement>('button[type="submit"]'), 'dialog save')));
      await waitFor(() => expect(dialog.isConnected).toBe(false));
      await settle();
    },
    async save() {
      await viewButton();
      fireEvent.keyDown(await usable('저장'), { key: 'ArrowDown' });
      await usable('현재 뷰에 저장');
      press('현재 뷰에 저장');
      await settle();
    },
    /** The save dialog's update mode: the menu item above is off while the view is not modified. */
    async saveUnmodified() {
      await viewButton();
      fireEvent.keyDown(await usable('저장'), { key: 'ArrowDown' });
      await usable('새 뷰로 저장');
      press('새 뷰로 저장');
      const update = await element('[role="dialog"] [role="radio"][value="update"]');
      fireEvent.click(update);
      const dialog = update.closest('[role="dialog"]')!;
      fireEvent.click(await waitFor(() => reachable(dialog.querySelector<HTMLElement>('button[type="submit"]'), 'dialog save')));
      await waitFor(() => expect(dialog.isConnected).toBe(false));
      await settle();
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
  // jsdom has no Web Locks, and the app's store refuses a write without them.
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: async (_name: string, run: () => unknown) => run() } });
  HTMLElement.prototype.scrollIntoView ??= vi.fn();
  HTMLElement.prototype.scrollTo ??= vi.fn() as never;
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); Reflect.deleteProperty(navigator, 'locks'); window.history.replaceState(null, '', '/'); });

const BOTH = [['HW Time', hwTime], ['Configuration', configuration]] as const;

it.each(BOTH)('%s: an untouched view with unreadable panels is not modified, and saving over it keeps the stored graph', async (_name, menu) => {
  const page = await mount(menu);
  expect(await page.modified()).toBe(false);
  expect(document.body.textContent).toContain(menu.notice);
  const { version } = page.stored();

  await page.saveUnmodified();
  expect(question()).toBeUndefined();
  await waitFor(() => expect(page.stored().version).toBe(version + 1));
  expect(JSON.stringify(page.stored().panels)).toBe(JSON.stringify(STORED));
  expect(await page.modified()).toBe(false);
  expect(document.body.textContent).toContain(menu.notice);
});

it.each(BOTH)('%s: changed panels replace the unreadable graph only after the question is confirmed', async (_name, menu) => {
  const page = await mount(menu);
  const before = page.stored();
  await menu.change();
  await settle();
  expect(await page.modified()).toBe(true);

  await page.save();
  await waitFor(() => expect(question()).toBeDefined());
  press('취소');
  await settle();
  expect(page.stored()).toEqual(before);
  expect(await page.modified()).toBe(true);

  await page.save();
  await waitFor(() => expect(question()).toBeDefined());
  press('패널 바꿔 저장');
  await waitFor(() => expect(page.stored().version).toBe(before.version + 1));
  await settle();
  expect(page.stored().panels).toMatchObject({ version: 1 });
  expect(JSON.stringify(page.stored().panels)).toContain(menu.replaced);
  expect(await page.modified()).toBe(false);
  expect(document.body.textContent).not.toContain(menu.notice);
});

it.each(BOTH)('%s: a new view saved from an unreadable one does not take over its notice', async (_name, menu) => {
  const page = await mount(menu);
  expect(document.body.textContent).toContain(menu.notice);
  const before = page.stored();

  await page.saveAs('Second');
  expect(await page.selected()).toBe('저장된 뷰: Second');
  expect(page.stored('Second').panels).toBeNull();
  expect(page.stored()).toEqual(before);
  expect(document.body.textContent).not.toContain(menu.notice);
  expect(await page.modified()).toBe(false);

  await page.open();
  expect(document.body.textContent).toContain(menu.notice);
});

const ORIGINAL = 'hw-time-trend';
const CLOSE_ORIGINAL = 'HW Time 추세 닫기';
const CLOSE_COPY = 'HW Time 비교 닫기';
it.each([
  ['the original open', [CLOSE_COPY], true],
  ['the original closed before it', [CLOSE_ORIGINAL, CLOSE_COPY], false],
  ['the original closed after it', [CLOSE_COPY, CLOSE_ORIGINAL], false],
] as const)('Configuration: closing the unreadable comparison with %s is a change that a confirmed save keeps', async (_name, closes, originalOpen) => {
  const page = await mount(configuration);
  const panel = (id: string) => document.querySelector(`[data-dock-panel="${id}"]`);
  // The picker ignores the row already selected, so the reopen at the end comes from this view.
  await page.saveAs('Other');
  await page.open();
  const before = page.stored();
  await usable(CLOSE_ORIGINAL);
  for (const label of closes) {
    await usable(label);
    press(label);
    await settle();
  }
  const expectScreen = async () => {
    expect(panel(COPY)).toBeNull();
    expect(panel(ORIGINAL) !== null).toBe(originalOpen);
    expect(document.body.textContent).not.toContain(configuration.notice);
  };
  await expectScreen();
  expect(await page.modified()).toBe(true);

  await page.save();
  await waitFor(() => expect(question()).toBeDefined());
  press('취소');
  await settle();
  expect(page.stored()).toEqual(before);
  expect(await page.modified()).toBe(true);

  await page.save();
  await waitFor(() => expect(question()).toBeDefined());
  press('패널 바꿔 저장');
  await waitFor(() => expect(page.stored().version).toBe(before.version + 1));
  await settle();
  expect((page.stored().panels as { instances: { id: string }[] }).instances.map(({ id }) => id)).toEqual(originalOpen ? ['matrix', ORIGINAL] : ['matrix']);
  expect(await page.modified()).toBe(false);

  await page.open('Other');
  await page.open();
  await expectScreen();
  expect(await page.modified()).toBe(false);
});

it.each([
  ['as a new view', 'Second'],
  ['over the unreadable one', NAME],
] as const)('Configuration: after the followed comparison is saved %s, closing it stores what a freshly opened view would', async (_name, saved) => {
  const page = await mount(configuration);
  const closeAndSave = async (name: string) => {
    await usable(CLOSE_COPY);
    press(CLOSE_COPY);
    await settle();
    const { version } = page.stored(name);
    await page.save();
    await waitFor(() => expect(page.stored(name).version).toBe(version + 1));
    expect(question()).toBeUndefined();
    expect(await page.modified()).toBe(false);
    return page.stored(name).panels;
  };
  const follow = async () => { await configuration.change(); await settle(); };

  await follow();
  await page.saveAs('Control');
  await page.open();
  await page.open('Control');
  const fresh = await closeAndSave('Control');
  expect(fresh).toBeNull();

  await page.open();
  await follow();
  if (saved === NAME) {
    await page.save();
    await waitFor(() => expect(question()).toBeDefined());
    press('패널 바꿔 저장');
    await settle();
  } else await page.saveAs(saved);
  expect(JSON.stringify(page.stored(saved).panels)).toContain(COPY);
  expect(await page.modified()).toBe(false);
  expect(await closeAndSave(saved)).toEqual(fresh);
});

const FOLLOW = '따라가기로 바꾸기';
it.each([
  ['closing the trend', [CLOSE_ORIGINAL], null],
  ['following', [FOLLOW], [ORIGINAL, COPY]],
  ['closing the trend, then following', [CLOSE_ORIGINAL, FOLLOW], [COPY]],
  ['following, then closing the trend', [FOLLOW, CLOSE_ORIGINAL], [COPY]],
] as const)('Configuration: after %s, saving over the view keeps the unreadable graph until the question is confirmed', async (_name, gestures, confirmed) => {
  const page = await mount(configuration);
  const before = page.stored();
  for (const label of gestures) {
    await usable(label);
    press(label);
    await settle();
  }
  expect(await page.modified()).toBe(true);
  expect(page.stored()).toEqual(before);

  await page.save();
  if (confirmed === null) {
    // Only the address changed: it is saved without a question, and the graph stays as stored.
    expect(question()).toBeUndefined();
    await waitFor(() => expect(page.stored().version).toBe(before.version + 1));
    expect(JSON.stringify(page.stored().panels)).toBe(JSON.stringify(STORED));
    expect(document.body.textContent).toContain(configuration.notice);
    return;
  }
  await waitFor(() => expect(question()).toBeDefined());
  expect(JSON.stringify(page.stored().panels)).toBe(JSON.stringify(STORED));
  press('취소');
  await settle();
  expect(page.stored()).toEqual(before);
  expect(await page.modified()).toBe(true);

  await page.save();
  await waitFor(() => expect(question()).toBeDefined());
  press('패널 바꿔 저장');
  await waitFor(() => expect(page.stored().version).toBe(before.version + 1));
  expect((page.stored().panels as { instances: { id: string }[] }).instances.map(({ id }) => id)).toEqual(['matrix', ...confirmed]);
});
