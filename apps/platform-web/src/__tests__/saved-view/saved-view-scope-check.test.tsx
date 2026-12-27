import { act, cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { preloadWorkspaceEngines } from '@ap/components';
import type { PlatformAdapter, TableViewState } from '@ap/contracts';
import { I18nProvider, PlatformProvider } from '@ap/kernel';
import { createFakeSavedViewStore, memoryStorage, testAdapter, testSavedView } from '@ap/kernel/testing';
import { AppShell, GlobalContextBar, RouteOutlet } from '@ap/shell';
import { createAssembly, type Assembly } from '#platform-assembly';
import { EQUIPMENT_AXES } from '../../equipmentAxes';
import { registry } from '../../menus';

// The real HW Time screen on which a view is opened before its Scope check has answered, with preferences that load later still (#4612).
await vi.hoisted(async () => (await import('@ap/components/testing/engines')).mockEchartsCanvas());
vi.setConfig({ testTimeout: 30_000 });
configure({ asyncUtilTimeout: 10_000 });

const LABEL = '저장된 묶음';
const TABLE = 'hw-time-table:columns:v1:L1';
const saved: Record<string, TableViewState> = { [TABLE]: { groups: { basis: '[[],[]]', items: [{ id: 'u:saved', label: LABEL, members: ['equipmentId', 'judgement'] }] } } };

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

const gate = () => {
  let open!: () => void;
  const opened = new Promise<void>(resolve => { open = resolve; });
  return { open, opened };
};

/** The query bar folds itself when the page is used, so its controls are opened first and used in the same step. */
const inBar = (name: string | RegExp, use?: (control: HTMLElement) => void) => waitFor(() => {
  const folded = screen.queryByRole('button', { name: '조회 조건 펼치기' });
  if (folded) fireEvent.click(folded);
  const control = screen.getByRole('button', { name });
  use?.(control);
});

it('HW Time: a view opened during the Scope check keeps its column groups through the check, the table load and a save', async () => {
  const store = createFakeSavedViewStore([testSavedView({
    id: 'A', name: 'A', kind: 'menu-view', menuId: 'hw-time', menuSchemaVersion: 1, savedScopeId: 'MEM',
    context: { from: '2026-09-25T09:00:00', to: '2026-09-26T09:00:00', roomNames: ['PHOTO'] }, page: [], chartOptions: {}, layout: null,
    panels: { version: 1, instances: [{ id: 'table', source: { kind: 'declared', panel: 'table' }, inputs: [], outputs: [] }] }, tables: saved,
  })]);
  const { adapter: assembled } = await createAssembly({ registry }) as Assembly;
  const preferences = testAdapter();
  // The user's own preference for this table, apart from the view: the total column is hidden. The server keeps it under the hash of the table's key.
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(TABLE)))].map(byte => byte.toString(16).padStart(2, '0')).join('');
  await preferences.patchPreferences({ set: { [`columns:h1_${hash}`]: { visibility: { total: false } } } });
  const check = gate();
  const load = gate();
  const ports: Partial<PlatformAdapter> = {
    validateScope: async (...args) => { await check.opened; return assembled.validateScope(...args); },
    readPreferences: async signal => { await load.opened; return preferences.readPreferences(signal); },
    patchPreferences: (patch, signal) => preferences.patchPreferences(patch, signal),
    importPreferences: (input, signal) => preferences.importPreferences(input, signal),
  };
  const adapter = new Proxy(assembled, { get: (target, key): unknown => Reflect.get(ports, key) ?? Reflect.get(target, key) });
  window.history.replaceState(null, '', '/mars/hw-time?view=overview&v=1&scopeId=MEM&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00&roomNames=PHOTO');
  render(<I18nProvider><PlatformProvider serverPreferences registry={registry} adapter={adapter} equipmentAxes={EQUIPMENT_AXES} savedViews={store} slots={{ contextBar: <GlobalContextBar /> }}>
    <AppShell><RouteOutlet /></AppShell>
  </PlatformProvider></I18nProvider>);

  await inBar(/^저장된 뷰:/, control => { fireEvent.click(control); });
  fireEvent.click(await waitFor(() => {
    const row = document.querySelector<HTMLElement>('[data-view-row]');
    expect(row).not.toBeNull();
    return row!;
  }));
  await inBar('저장된 뷰: A');
  expect(screen.queryByText(/서버 검증됨/)).toBeNull();

  await act(async () => { check.open(); });
  await screen.findByText(/서버 검증됨/);
  await waitFor(() => expect(screen.getAllByText(/^\d+건 · /)).toHaveLength(1));
  // Derived from the open view's source immediately, without waiting for personal preferences (#4826).
  expect(screen.getByRole('columnheader', { name: LABEL })).toBeTruthy();
  const total = () => screen.queryByRole('columnheader', { name: /^합계/ });
  expect(total()).not.toBeNull();
  await act(async () => { load.open(); });
  // The hidden column goes when the table has read its preferences, whether or not the groups arrived.
  await waitFor(() => expect(total()).toBeNull());

  // The user's own change, so that «현재 뷰에 저장» is offered whether or not the groups arrived.
  fireEvent.click(screen.getByRole('button', { name: '패널 추가' }));
  fireEvent.click(await screen.findByRole('option', { name: /^상한 초과 파레토/ }));
  await waitFor(() => expect(document.querySelector('[data-dock-panel="pareto"]')).not.toBeNull());
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await inBar('저장', control => { fireEvent.keyDown(control, { key: 'ArrowDown' }); });
  const entry = await screen.findByRole('menuitem', { name: '현재 뷰에 저장' });
  await waitFor(() => expect(entry.matches('[aria-disabled="true"], [data-disabled]')).toBe(false));
  fireEvent.click(entry);
  await waitFor(() => expect(store.rows.get('A')?.version).toBe(2));
  expect(store.rows.get('A')).toMatchObject({ tables: saved });
  expect(screen.getAllByRole('columnheader', { name: new RegExp(LABEL) })).not.toHaveLength(0);
});
