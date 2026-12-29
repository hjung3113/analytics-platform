import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { preloadWorkspaceEngines } from '@ap/components';
import type { PlatformAdapter, PreferencesPatch, TableViewState } from '@ap/contracts';
import { I18nProvider, PlatformProvider } from '@ap/kernel';
import { createFakeSavedViewStore, memoryStorage, testAdapter, testSavedView } from '@ap/kernel/testing';
import { AppShell, GlobalContextBar, RouteOutlet } from '@ap/shell';
import { createAssembly, type Assembly } from '#platform-assembly';
import { EQUIPMENT_AXES } from '../../equipmentAxes';
import { registry } from '../../menus';

// The real HW Time raw table, shell and kernel with server preferences whose first read is still on its way (#4592).
await vi.hoisted(async () => (await import('@ap/components/testing/engines')).mockEchartsCanvas());
vi.setConfig({ testTimeout: 30_000 });
configure({ asyncUtilTimeout: 10_000 });

const KEY = 'hw-time-table:columns:v1:L1';
const LABEL = '저장된 묶음';
const saved: Record<string, TableViewState> = { [KEY]: { groups: { basis: '[[],[]]', items: [{ id: 'u:saved', label: LABEL, members: ['equipmentId', 'judgement'] }] } } };
// A period the mock answers: it refuses PHOTO from 2026-09-19 (`time_domain_unverified`), and a refused table loses its header.
const context = { from: '2026-09-25T09:00:00', to: '2026-09-26T09:00:00', roomNames: ['PHOTO'] };

beforeAll(async () => { await Promise.all(preloadWorkspaceEngines()); }, 30_000);
beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  HTMLElement.prototype.scrollIntoView ??= vi.fn();
  HTMLElement.prototype.scrollTo ??= vi.fn() as never;
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

async function openWhilePreferencesLoad(tableIds = ['table']) {
  const store = createFakeSavedViewStore([testSavedView({
    id: 'A', name: 'A', kind: 'menu-view', menuId: 'hw-time', menuSchemaVersion: 1, savedScopeId: 'MEM', context, page: [], chartOptions: {}, layout: null,
    panels: { version: 1, instances: tableIds.map(id => ({ id, source: { kind: 'declared', panel: 'table' }, inputs: [], outputs: [] })) }, tables: saved,
  })]);
  const { adapter: assembled } = await createAssembly({ registry }) as Assembly;
  const preferences = testAdapter();
  let answer!: () => void;
  const answered = new Promise<void>(resolve => { answer = resolve; });
  const patches: PreferencesPatch[] = [];
  const ports: Partial<PlatformAdapter> = {
    readPreferences: async signal => { await answered; return preferences.readPreferences(signal); },
    patchPreferences: (patch, signal) => { patches.push(patch); return preferences.patchPreferences(patch, signal); },
  };
  const adapter = new Proxy(assembled, { get: (target, key): unknown => Reflect.get(ports, key) ?? Reflect.get(target, key) });
  window.history.replaceState(null, '', '/mars/hw-time?view=overview&v=1&scopeId=MEM&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00&roomNames=PHOTO');
  render(<I18nProvider><PlatformProvider serverPreferences registry={registry} adapter={adapter} equipmentAxes={EQUIPMENT_AXES} savedViews={store} slots={{ contextBar: <GlobalContextBar /> }}>
    <AppShell><RouteOutlet /></AppShell>
  </PlatformProvider></I18nProvider>);
  // A finished Scope check starts a new generation of the screen, which drops what an earlier pick still holds for the table.
  await screen.findByText(/서버 검증됨/);
  /** The query bar folds itself when the page is used, so its controls are opened first, as a user does, and used in the same step. */
  const inBar = (name: string | RegExp, use?: (control: HTMLElement) => void) => waitFor(() => {
    const folded = screen.queryByRole('button', { name: '조회 조건 펼치기' });
    if (folded) fireEvent.click(folded);
    const control = screen.getByRole('button', { name });
    use?.(control);
  });
  await inBar(/^저장된 뷰:/, control => { fireEvent.click(control); });
  fireEvent.click(await waitFor(() => {
    const row = document.querySelector<HTMLElement>('[data-view-row]');
    expect(row).not.toBeNull();
    return row!;
  }));
  await inBar('저장된 뷰: A');
  // The row count: the table has its answer, so its header stays.
  await waitFor(() => expect(screen.getAllByText(/^\d+건 · /)).toHaveLength(tableIds.length));
  expect(screen.getAllByRole('columnheader', { name: /EquipmentID/ })).toHaveLength(tableIds.length);
  expect(screen.getAllByRole('columnheader', { name: LABEL })).toHaveLength(tableIds.length);
  const tables = () => { const view = store.rows.get('A'); return view?.kind === 'menu-view' ? { version: view.version, tables: view.tables } : undefined; };
  /** The read completes; the table keeps the opened view's groups without writing personal preferences. */
  const load = async () => {
    await act(async () => { answer(); });
    await waitFor(() => expect(screen.getAllByRole('columnheader', { name: LABEL, hidden: true })).toHaveLength(tableIds.length));
    expect(JSON.stringify(patches)).not.toContain(LABEL);
  };
  const saveMenu = async (item: string) => {
    await inBar('저장', control => { fireEvent.keyDown(control, { key: 'ArrowDown' }); });
    const entry = await screen.findByRole('menuitem', { name: item });
    // A click on a disabled item does nothing: «현재 뷰에 저장» is offered once the view reads «수정됨».
    await waitFor(() => expect(entry.matches('[aria-disabled="true"], [data-disabled]')).toBe(false));
    fireEvent.click(entry);
  };
  return { store, tables, load, saveMenu };
}

const MADE = '만든 묶음';
async function makeGroup() {
  fireEvent.click(screen.getAllByRole('button', { name: '컬럼' })[0]!);
  fireEvent.click(await screen.findByRole('button', { name: '묶음 만들기' }));
  fireEvent.change(await screen.findByRole('textbox', { name: '묶음 이름' }), { target: { value: MADE } });
  for (const name of [/^EquipmentID.* 선택$/, /^판정.* 선택$/]) fireEvent.click(screen.getByRole('checkbox', { name }));
  fireEvent.submit(screen.getByRole('textbox', { name: '묶음 이름' }));
  await screen.findAllByRole('columnheader', { name: new RegExp(MADE) });
}
async function closeColumns() {
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('button', { name: '기본값으로' })).toBeNull());
}

it('HW Time: a dialog update started while the table preferences load keeps the stored column groups', async () => {
  const { tables, load, saveMenu } = await openWhilePreferencesLoad();
  await saveMenu('새 뷰로 저장');
  const dialog = await screen.findByRole('dialog');
  fireEvent.click(within(dialog).getByRole('radio', { name: /현재 뷰 갱신/ }));
  await load();
  fireEvent.click(dialog.querySelector<HTMLElement>('button[type="submit"]')!);
  await waitFor(() => expect(tables()?.version).toBe(2));
  expect(tables()?.tables).toEqual(saved);
});

it('HW Time: a direct save while the table preferences load keeps the stored column groups', async () => {
  const { tables, load, saveMenu } = await openWhilePreferencesLoad();
  // A clean view offers no overwrite, so the user adds a panel first. The table stays on screen.
  fireEvent.click(screen.getByRole('button', { name: '패널 추가' }));
  fireEvent.click(await screen.findByRole('option', { name: /^상한 초과 파레토/ }));
  await waitFor(() => expect(document.querySelector('[data-dock-panel="pareto"]')).not.toBeNull());
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await saveMenu('현재 뷰에 저장');
  await waitFor(() => expect(tables()?.version).toBe(2));
  expect(tables()?.tables).toEqual(saved);
  // The table was there all along: it takes the groups once its preferences arrive.
  await load();
});

const made = { [KEY]: { groups: { basis: '[[],[]]', items: [expect.objectContaining({ label: MADE, members: ['equipmentId', 'judgement'] })] } } };

it.each([['the only table', ['table']], ['the first of two raw tables', ['table', 'table-2']]])('HW Time: a group made in %s while the table preferences load is stored over the view', async (_, tableIds) => {
  const { tables, saveMenu } = await openWhilePreferencesLoad(tableIds);
  await makeGroup();
  await closeColumns();
  await saveMenu('새 뷰로 저장');
  const dialog = await screen.findByRole('dialog');
  fireEvent.click(within(dialog).getByRole('radio', { name: /현재 뷰 갱신/ }));
  fireEvent.click(dialog.querySelector<HTMLElement>('button[type="submit"]')!);
  await waitFor(() => expect(tables()?.version).toBe(2));
  expect(tables()?.tables).toEqual(made);
});

it('HW Time: a group made while the table preferences load is stored in a new view', async () => {
  const { store, tables, saveMenu } = await openWhilePreferencesLoad();
  await makeGroup();
  await closeColumns();
  await saveMenu('새 뷰로 저장');
  const dialog = await screen.findByRole('dialog');
  fireEvent.change(within(dialog).getByRole('textbox', { name: /이름/ }), { target: { value: 'Copy' } });
  fireEvent.click(dialog.querySelector<HTMLElement>('button[type="submit"]')!);
  const copy = () => [...store.rows.values()].find(view => view.name === 'Copy');
  await waitFor(() => expect(copy()).toBeDefined());
  expect(copy()).toMatchObject({ tables: made });
  expect(tables()).toEqual({ version: 1, tables: saved });
});

it('HW Time: groups reset while the table preferences load are stored as none', async () => {
  const { tables, saveMenu } = await openWhilePreferencesLoad();
  await makeGroup();
  fireEvent.click(await screen.findByRole('button', { name: '기본값으로' }));
  await waitFor(() => expect(screen.queryAllByRole('columnheader', { name: new RegExp(MADE) })).toEqual([]));
  await closeColumns();
  await saveMenu('새 뷰로 저장');
  const dialog = await screen.findByRole('dialog');
  fireEvent.click(within(dialog).getByRole('radio', { name: /현재 뷰 갱신/ }));
  fireEvent.click(dialog.querySelector<HTMLElement>('button[type="submit"]')!);
  await waitFor(() => expect(tables()?.version).toBe(2));
  expect(tables()?.tables).toEqual({ [KEY]: {} });
});
