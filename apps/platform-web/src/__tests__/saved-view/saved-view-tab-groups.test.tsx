import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { startAppHost } from '@ap/app-host';
import { preloadWorkspaceEngines } from '@ap/components';
import type { PlatformAdapter, PreferencesPatch, TableViewState } from '@ap/contracts';
import { I18nProvider, PlatformProvider } from '@ap/kernel';
import { useHostPlatform, useSavedViews } from '@ap/kernel/host';
import { createFakeSavedViewStore, memoryStorage, settleQueries, testAdapter, testSavedView } from '@ap/kernel/testing';
import { AppShell, GlobalContextBar, RouteOutlet } from '@ap/shell';
import { createAssembly, type Assembly } from '#platform-assembly';
import { EQUIPMENT_AXES } from '../../equipmentAxes';
import { registry } from '../../menus';

// Real HW Time raw table across two live tabs (#4826).
// `settle` waits until every call is answered, so the mock's delay is only waiting. A test of a waiting state holds the reply itself.
vi.stubEnv('VITE_MOCK_LATENCY', '0');
await vi.hoisted(async () => (await import('@ap/components/testing/engines')).mockEchartsCanvas());
vi.mock('@ap/app-host', async original => {
  const appHost = await original<typeof import('@ap/app-host')>();
  return {
    ...appHost,
    startAppHost: async ({ declarations, onAssembly }: Parameters<typeof startAppHost>[0]) => {
      onAssembly?.({ adapter: testAdapter(), topBarTools: null }, appHost.buildRegistry(declarations));
    },
  };
});
vi.setConfig({ testTimeout: 60_000 });
configure({ asyncUtilTimeout: 10_000 });

const HW_URL = '/mars/hw-time?view=overview&v=1&scopeId=MEM&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00&roomNames=PHOTO';
const KEY = 'hw-time-table:columns:v1:L1';
const CONTEXT = { from: '2026-09-25T09:00:00', to: '2026-09-26T09:00:00', roomNames: ['PHOTO'] };
const TABLE_PANELS = {
  version: 1 as const,
  instances: [{ id: 'table', source: { kind: 'declared' as const, panel: 'table' }, inputs: [], outputs: [] }],
};
const groupEntry = (id: string, label: string): TableViewState => ({
  groups: { basis: '[[],[]]', items: [{ id, label, members: ['equipmentId', 'judgement'] }] },
});
const tableView = (id: string, tables?: Record<string, TableViewState>) => testSavedView<'menu-view'>({
  id, name: id, kind: 'menu-view', menuId: 'hw-time', menuSchemaVersion: 1, savedScopeId: 'MEM',
  context: CONTEXT, page: [], chartOptions: {}, layout: null, panels: TABLE_PANELS,
  ...(tables !== undefined && { tables }),
});

let unanswered = 0;
const settle = async () => {
  for (let quiet = 0; quiet < 3;) {
    await settleQueries();
    await act(async () => { await vi.dynamicImportSettled(); await new Promise(resolve => { setTimeout(resolve, 10); }); });
    quiet = unanswered ? 0 : quiet + 1;
  }
};

let store: ReturnType<typeof createFakeSavedViewStore>;
let host: ReturnType<typeof useHostPlatform>;
let views: ReturnType<typeof useSavedViews>;
let patches: PreferencesPatch[] = [];
let person = 0;
function Host() { host = useHostPlatform(); views = useSavedViews(); return null; }

async function mountApp(initialViews: ReturnType<typeof tableView>[] = []) {
  store = createFakeSavedViewStore(initialViews);
  patches = [];
  const { adapter: assembled } = await createAssembly({ registry }) as Assembly;
  const prefs = testAdapter();
  unanswered = 0;
  const session = assembled.session();
  const mine = { ...session, user: { ...session.user, id: `${session.user.id}-g${person}` } };
  const ports: Partial<PlatformAdapter> = {
    readPreferences: signal => prefs.readPreferences(signal),
    patchPreferences: (patch, signal) => { patches.push(patch); return prefs.patchPreferences(patch, signal); },
  };
  const adapter = new Proxy(assembled, {
    get(target, key) {
      if (key === 'session') return () => mine;
      const custom: unknown = Reflect.get(ports, key);
      const port: unknown = custom ?? Reflect.get(target, key);
      if (typeof port !== 'function') return port;
      return (...args: unknown[]) => {
        const answer: unknown = Reflect.apply(port, custom ? ports : target, args);
        if (!(answer instanceof Promise)) return answer;
        unanswered++;
        return answer.finally(() => { unanswered--; });
      };
    },
  });
  window.history.replaceState(null, '', HW_URL);
  render(
    <I18nProvider>
      <PlatformProvider serverPreferences registry={registry} adapter={adapter} equipmentAxes={EQUIPMENT_AXES} savedViews={store} mainTabs slots={{ contextBar: <GlobalContextBar /> }}>
        <AppShell><RouteOutlet /><Host /></AppShell>
      </PlatformProvider>
    </I18nProvider>,
  );
  await settle();
}

const labelled = (selector: string, name: string | RegExp) => [...document.querySelectorAll<HTMLElement>(selector)].find(node => {
  const label = node.getAttribute('aria-label') ?? node.textContent!;
  return (typeof name === 'string' ? label === name : name.test(label)) && !node.closest('[aria-hidden="true"], [inert]');
});
const control = (selector: string, name: string | RegExp) => {
  const found = labelled(selector, name);
  expect(found, String(name)).toBeDefined();
  return found!;
};
const inBar = (name: string | RegExp, use?: (btn: HTMLElement) => void) => waitFor(() => {
  const folded = labelled('button', '조회 조건 펼치기');
  if (folded) fireEvent.click(folded);
  const btn = control('button', name);
  use?.(btn);
});
const click = async (node: HTMLElement) => { fireEvent.click(node); await settle(); };
const cards = () => within(screen.getByRole('tablist', { name: '열린 탭' })).getAllByRole('tab');

async function openView(name: string) {
  await inBar(/^저장된 뷰:/, btn => { fireEvent.click(btn); });
  const row = await waitFor(() => {
    const found = [...document.querySelectorAll<HTMLElement>('[data-view-row]')].find(el => el.textContent?.includes(name));
    expect(found, `view row ${name}`).toBeDefined();
    return found!;
  });
  await click(row);
  await inBar(new RegExp(`^저장된 뷰: ${name}`));
}

async function newTab() {
  const before = screen.queryByRole('tablist', { name: '열린 탭' }) ? cards().length : 1;
  fireEvent.keyDown(control('button', 'HW Time 메뉴 동작'), { key: 'Enter' });
  await click(await waitFor(() => control('[role=menuitem]', '새 탭으로 열기')));
  await waitFor(() => { expect(cards()).toHaveLength(before + 1); });
  await settle();
}

async function makeGroup(label: string) {
  fireEvent.click(screen.getAllByRole('button', { name: '컬럼' })[0]!);
  fireEvent.click(await screen.findByRole('button', { name: '묶음 만들기' }));
  fireEvent.change(await screen.findByRole('textbox', { name: '묶음 이름' }), { target: { value: label } });
  for (const name of [/^EquipmentID.* 선택$/, /^판정.* 선택$/]) fireEvent.click(screen.getByRole('checkbox', { name }));
  fireEvent.submit(screen.getByRole('textbox', { name: '묶음 이름' }));
  await screen.findAllByRole('columnheader', { name: new RegExp(label) });
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('button', { name: '기본값으로' })).toBeNull());
  await settle();
}

beforeAll(async () => {
  const root = document.createElement('div');
  root.id = 'root';
  document.body.append(root);
  try { await import('../../main'); } finally { root.remove(); }
  await Promise.all(preloadWorkspaceEngines());
}, 30_000);

beforeEach(() => {
  person += 1;
  vi.stubGlobal('innerWidth', 1440);
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  HTMLElement.prototype.scrollIntoView ??= vi.fn();
  HTMLElement.prototype.scrollTo ??= vi.fn() as never;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

const groupHeader = (label: string) => screen.queryByRole('columnheader', { name: label });

it('R1: column groups of an open view belong to that tab and do not leak across tabs or overwrite personal preferences', async () => {
  await mountApp([
    tableView('ViewY', { [KEY]: groupEntry('u:y', '그룹Y') }),
    tableView('ViewX', { [KEY]: groupEntry('u:x', '그룹X') }),
  ]);

  // Tab 1 opens ViewY: shows 그룹Y without writing personal preferences.
  await openView('ViewY');
  await waitFor(() => expect(groupHeader('그룹Y')).toBeTruthy());
  expect(JSON.stringify(patches)).not.toContain('그룹Y');

  // Tab 2 opens ViewX: shows 그룹X without writing personal preferences.
  await newTab();
  await openView('ViewX');
  await waitFor(() => expect(groupHeader('그룹X')).toBeTruthy());
  expect(JSON.stringify(patches)).not.toContain('그룹X');

  // Return to Tab 1: ViewY still shows 그룹Y (not 그룹X) and is not modified.
  await click(cards()[0]!);
  await waitFor(() => expect(groupHeader('그룹Y')).toBeTruthy());
  expect(groupHeader('그룹X')).toBeNull();
  expect(labelled('button', /^저장된 뷰: /)!.textContent).not.toContain('수정됨');

  // Personal group in Tab 2 after closing ViewX stays personal and does not overwrite Tab 1's ViewY.
  await click(cards()[1]!);
  await act(async () => { views.clearSelection(); });
  await settle();
  await makeGroup('개인묶음');
  await waitFor(() => expect(JSON.stringify(patches)).toContain('개인묶음'));

  await click(cards()[0]!);
  await waitFor(() => expect(groupHeader('그룹Y')).toBeTruthy());
  expect(groupHeader('개인묶음')).toBeNull();

  // Closing ViewY in Tab 1 shows personal group again.
  await act(async () => { views.clearSelection(); });
  await settle();
  await waitFor(() => expect(groupHeader('개인묶음')).toBeTruthy());
  expect(host.route?.menu.id).toBe('hw-time');
});

it('O3: tab switch and back preserves an unsaved group edit and keeps «수정됨»', async () => {
  await mountApp([tableView('ViewA', { [KEY]: groupEntry('u:a', '원본묶음') })]);
  await openView('ViewA');
  await waitFor(() => expect(groupHeader('원본묶음')).toBeTruthy());

  // Make an unsaved group edit in Tab 1.
  await makeGroup('임시편집');
  await waitFor(() => expect(groupHeader('임시편집')).toBeTruthy());
  await inBar(/^저장된 뷰: /, btn => { expect(btn.textContent).toContain('수정됨'); });

  // Switch to Tab 2 and back to Tab 1.
  await newTab();
  await click(cards()[0]!);
  await waitFor(() => expect(groupHeader('임시편집')).toBeTruthy());
  await inBar(/^저장된 뷰: /, btn => { expect(btn.textContent).toContain('수정됨'); });
});

it('O9: delete with another tab hidden, then undo, after the deleting tab saved a group rename shows the new name on return', async () => {
  await mountApp([tableView('ViewA', { [KEY]: groupEntry('u:x', '그룹X') })]);

  // Tab 1 opens ViewA (shows 그룹X).
  await openView('ViewA');
  await waitFor(() => expect(groupHeader('그룹X')).toBeTruthy());

  // Tab 2 opens ViewA (shows 그룹X).
  await newTab();
  await openView('ViewA');
  await waitFor(() => expect(groupHeader('그룹X')).toBeTruthy());

  // Return to Tab 1, rename 그룹X -> 그룹Y and save («현재 뷰에 저장»).
  await click(cards()[0]!);
  await waitFor(() => expect(groupHeader('그룹X')).toBeTruthy());
  await makeGroup('그룹Y');
  await waitFor(() => expect(groupHeader('그룹Y')).toBeTruthy());
  await act(async () => { expect(await views.saveToSelected()).toMatchObject({ ok: true }); });
  await settle();

  // Delete ViewA and Undo while Tab 2 stays hidden.
  const latest = store.rows.get('ViewA')!;
  let version = latest.version;
  const origRemove = store.remove.bind(store);
  store.remove = async (...args) => {
    await origRemove(...args);
    return { ok: true, value: { id: 'ViewA', version: ++version } };
  };
  store.restore = async () => {
    const restored = { ...latest, version: ++version };
    store.rows.set('ViewA', restored);
    return { ok: true, value: { id: 'ViewA', version, notRestored: 0 } };
  };

  await act(async () => { expect(await views.remove('ViewA')).toMatchObject({ ok: true }); });
  await settle();
  await act(async () => { expect(await views.restore('ViewA', { expectedVersion: version, idempotencyKey: 'undo-o9' })).toMatchObject({ ok: true }); });
  await settle();

  // Return to Tab 2: selection survives and group header says 그룹Y (not stale 그룹X).
  await click(cards()[1]!);
  await inBar('저장된 뷰: ViewA');
  await waitFor(() => expect(groupHeader('그룹Y')).toBeTruthy());
  expect(groupHeader('그룹X')).toBeNull();
});
