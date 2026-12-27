import { createHash } from 'node:crypto';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { groupId, spaceId, type JsonValue, type MenuView, type StoredColumnGroups } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, usePreferenceController, useSavedViewSupport, type PreferenceController } from '@ap/kernel';
import { useSavedViews, type SavedViews } from '@ap/kernel/host';
import { createFakeSavedViewStore, memoryStorage, noContext, testAdapter, testSavedView, testSpace } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '../../testing';
import { PlatformDataTable } from '../PlatformDataTable';
import { columnGroupBasis } from '../columnGroups';
import { useSavedTableState } from '../SavedTableState';
import { useColumnPreferences } from '../useColumnPreferences';
import userEvent from '@testing-library/user-event';

const columns = [{ id: 'a', header: 'A' }, { id: 'b', header: 'B' }];
const basis = columnGroupBasis(columns, undefined);
const groups: StoredColumnGroups = { basis, items: [{ id: 'u:known', label: 'Known', members: ['a', 'b'] }] };
const registry = createRegistry({ spaces: [testSpace()], groups: [{ id: groupId('g'), label: { ko: 'G', en: 'G' }, icon: House, space: spaceId('mars') }], menus: [{ id: 'home', group: groupId('g'), primary: true, path: '/', icon: House, label: { ko: 'H', en: 'H' }, description: { ko: '', en: '' }, permission: 'platform:view', requiresScope: false, context: { ...noContext, time: 'apply' }, savedViews: 'screen', query: { mode: 'apply' }, pageType: 'analysis', pageKeys: [], features: { export: false, savedView: true, annotate: false, compare: false } }] });
const key = 'platform:columns:v1:u1:raw';
const support = { menuId: 'home', menuSchemaVersion: 1, contextKeys: [], pageKeys: [] };
let views: SavedViews; let restore: () => void;
function Probe({ enabled }: { enabled: boolean }) {
  useSavedViewSupport(support);
  views = useSavedViews();
  return <PlatformDataTable editableColumnGroups={enabled} title="T" ariaLabel="raw" columns={columns} rows={[{ id: 'r' }]} getRowId={r => r.id} preferenceKey="raw" height={300} rowAction={() => <button>ready</button>} />;
}
async function mount(saved: StoredColumnGroups | undefined, enabled = true) {
  const row = testSavedView({ id: 'v', kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1, context: {}, page: [], chartOptions: {}, layout: null, panels: null, tables: { raw: saved ? { groups: saved } : {} } });
  const store = createFakeSavedViewStore([row]);
  render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter()} savedViews={store}><Probe enabled={enabled} /></PlatformProvider></I18nProvider>);
  await screen.findByRole('button', { name: 'ready' });
  await waitFor(() => expect(views.status).toBe('ready'));
  return store;
}
beforeEach(() => { window.history.replaceState(null, '', '/'); restore = stubCompactTableGeometry(1100); vi.stubGlobal('localStorage', memoryStorage()); window.sessionStorage.clear(); });
afterEach(() => { cleanup(); restore(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
it('registers an editable table, derives only known groups without writing personal preferences, and reset marks modified', async () => {
  const store = await mount({ ...groups, items: [...groups.items, { id: 'u:hidden', label: 'Secret', members: ['hidden'] }] });
  const write = vi.spyOn(localStorage, 'setItem');
  await act(async () => { await views.select('v'); });
  expect(write).not.toHaveBeenCalled();
  expect(localStorage.getItem(key)).toBeNull();
  expect(screen.getAllByRole('columnheader', { name: /Known/ }).length).toBeGreaterThan(0);
  expect(screen.queryByRole('columnheader', { name: /Secret/ })).toBeNull();
  expect(views.state.modified).toBe(false);
  await act(async () => { await views.select('v'); });
  expect(write).not.toHaveBeenCalled();
  expect(views.state.modified).toBe(false);
  await userEvent.click(screen.getByRole('button', { name: '컬럼' }));
  await userEvent.click(screen.getByRole('button', { name: '기본값으로' }));
  expect(views.state.modified).toBe(true);
  expect(await store.get('v')).toMatchObject({ view: { tables: { raw: { groups: { items: [...groups.items, { id: 'u:hidden', label: 'Secret', members: ['hidden'] }] } } } } });
});

it.each([{ delay: 'read', clear: false }, { delay: 'read', clear: true }, { delay: 'hash', clear: false }, { delay: 'hash', clear: true }])('shows view-local groups without patching server preferences across $delay hydration (clear=$clear)', async ({ delay, clear }) => {
  const digest = crypto.subtle.digest.bind(crypto.subtle);
  const tableKey = `columns:h1_${[...new Uint8Array(await digest('SHA-256', new TextEncoder().encode('raw')))].map(b => b.toString(16).padStart(2, '0')).join('')}`;
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const seed = { sizing: { a: 177 }, visibility: { b: false }, order: ['b', 'a'], pinning: { left: ['a'], right: [] }, ...(clear && { groups }) };
  let values = { [tableKey]: seed };
  const answer = () => ({ outcome: 'ok' as const, data: { values, importedAt: '2026-10-29T00:00:00Z' }, assessments: [], trust: null, correlationId: 'c' });
  const patch = vi.fn(async (input: { set?: object }) => { values = { ...values, ...input.set }; return answer(); });
  if (delay === 'hash') vi.spyOn(crypto.subtle, 'digest').mockImplementation(async (...args: Parameters<typeof digest>) => { await hold; return digest(...args); });
  const store = createFakeSavedViewStore([testSavedView({ id: 'v', kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1, context: {}, page: [], tables: { raw: clear ? {} : { groups } } })]);
  const adapter = testAdapter({ readPreferences: async () => { if (delay === 'read') await hold; return answer(); }, patchPreferences: patch });
  render(<I18nProvider><PlatformProvider serverPreferences registry={registry} adapter={adapter} savedViews={store}><Probe enabled /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { await views.select('v'); });
  expect(patch).not.toHaveBeenCalled();
  await act(async () => { release(); });
  await waitFor(() => {
    if (clear) expect(screen.queryByRole('columnheader', { name: 'Known' })).toBeNull();
    else expect(screen.getByRole('columnheader', { name: 'Known' })).toBeTruthy();
  });
  expect(patch).not.toHaveBeenCalled();
  expect(values[tableKey]).toEqual(seed);
  expect(views.state.modified).toBe(false);
});
it('explicit {} shows declared groups and leaves personal preferences untouched', async () => {
  const personal = { groups, sizing: { a: 123 }, order: ['b', 'a'], visibility: {}, pinning: { left: [], right: [] } };
  localStorage.setItem(key, JSON.stringify(personal));
  await mount(undefined);
  expect(screen.getByRole('columnheader', { name: 'Known' })).toBeTruthy();
  await act(async () => { await views.select('v'); });
  expect(screen.queryByRole('columnheader', { name: 'Known' })).toBeNull();
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual(personal);
});
it('ignores an incompatible basis for applying and modified comparison', async () => {
  await mount({ basis: 'old', items: groups.items });
  const write = vi.spyOn(localStorage, 'setItem');
  await act(async () => { await views.select('v'); });
  expect(write).not.toHaveBeenCalled(); expect(views.state.modified).toBe(false);
});
it('does not register when editableColumnGroups is off', async () => {
  await mount(groups, false);
  const write = vi.spyOn(localStorage, 'setItem');
  await act(async () => { await views.select('v'); });
  expect(write).not.toHaveBeenCalled(); expect(views.state.modified).toBe(false);
  await act(async () => {
    expect(await views.saveAs({ kind: 'menu-view', name: 'off' })).toMatchObject({ ok: true, value: { view: { tables: { raw: { groups } } } } });
  });
});

it('«기본값으로» in an open view resets width/order/visibility/pins while keeping personal groups', async () => {
  const personal = { groups, sizing: { a: 180 }, order: ['b', 'a'], visibility: { b: false }, pinning: { left: ['a'], right: [] } };
  localStorage.setItem(key, JSON.stringify(personal));
  await mount({ basis, items: [{ id: 'u:view', label: 'ViewGroup', members: ['a', 'b'] }] });
  await act(async () => { await views.select('v'); });
  expect(screen.getByRole('columnheader', { name: 'ViewGroup' })).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: '컬럼' }));
  await userEvent.click(screen.getByRole('button', { name: '기본값으로' }));
  expect(screen.queryByRole('columnheader', { name: 'ViewGroup' })).toBeNull();
  expect(views.state.modified).toBe(true);
  // Personal width, order, visibility and pins are reset, while personal groups are preserved.
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ sizing: {}, order: [], visibility: {}, pinning: { left: [], right: [] }, groups });
  // Closing the view shows personal groups again.
  act(() => { views.clearSelection(); });
  expect(screen.getByRole('columnheader', { name: 'Known' })).toBeTruthy();
});

it('old view without table entry seeds once from personal groups, stays unmodified until edited, and supports overwrite and revert', async () => {
  localStorage.setItem(key, JSON.stringify({ groups, sizing: {}, order: [], visibility: {}, pinning: { left: [], right: [] } }));
  const row = testSavedView({ id: 'old', kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1, context: {}, page: [], chartOptions: {}, layout: null, panels: null });
  const store = createFakeSavedViewStore([row]);
  render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter()} savedViews={store}><Probe enabled /></PlatformProvider></I18nProvider>);
  await screen.findByRole('button', { name: 'ready' });
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { await views.select('old'); });
  // Only opened: shows seeded personal groups and is not modified.
  expect(screen.getByRole('columnheader', { name: 'Known' })).toBeTruthy();
  expect(views.state.modified).toBe(false);
  // Editing groups (reset to declared) marks modified; revert restores seed and clears modified.
  await userEvent.click(screen.getByRole('button', { name: '컬럼' }));
  await userEvent.click(screen.getByRole('button', { name: '기본값으로' }));
  expect(screen.queryByRole('columnheader', { name: 'Known' })).toBeNull();
  expect(views.state.modified).toBe(true);
  await act(async () => { await views.revertToSaved(); });
  expect(screen.getByRole('columnheader', { name: 'Known' })).toBeTruthy();
  expect(views.state.modified).toBe(false);
  // Edit again and overwrite saves the edited state.
  await userEvent.click(screen.getByRole('button', { name: '기본값으로' }));
  expect(views.state.modified).toBe(true);
  await act(async () => { expect(await views.saveToSelected()).toMatchObject({ ok: true }); });
  expect(views.state.modified).toBe(false);
  expect(await store.get('old')).toMatchObject({ view: { tables: { raw: {} } } });
});

it('column popover uses the shown view groups rather than personal groups', async () => {
  localStorage.setItem(key, JSON.stringify({ groups, sizing: {}, order: [], visibility: {}, pinning: { left: [], right: [] } }));
  await mount({ basis, items: [{ id: 'u:view', label: 'ViewOnly', members: ['a', 'b'] }] });
  await act(async () => { await views.select('v'); });
  await userEvent.click(screen.getByRole('button', { name: '컬럼' }));
  expect(screen.getAllByText('ViewOnly').length).toBeGreaterThan(0);
  expect(screen.queryByText('Known')).toBeNull();
});

it('SavedViewPreview shows proposal groups in a read-only opening without touching personal preferences', async () => {
  const { SavedViewPreview } = await import('@ap/kernel/host');
  localStorage.setItem(key, JSON.stringify({ groups, sizing: {}, order: [], visibility: {}, pinning: { left: [], right: [] } }));
  const proposal = testSavedView<'menu-view'>({
    id: 'prop', kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1, context: {}, page: [], chartOptions: {}, layout: null, panels: null,
    tables: { raw: { groups: { basis, items: [{ id: 'u:prop', label: 'ProposalGroup', members: ['a', 'b'] }] } } },
  }) as MenuView;
  function PreviewBody() {
    useSavedViewSupport(support);
    return <PlatformDataTable editableColumnGroups title="T" ariaLabel="raw" columns={columns} rows={[{ id: 'r' }]} getRowId={r => r.id} preferenceKey="raw" height={300} rowAction={() => <button>ready</button>} />;
  }
  const write = vi.spyOn(localStorage, 'setItem');
  render(
    <I18nProvider>
      <PlatformProvider registry={registry} adapter={testAdapter()}>
        <SavedViewPreview view={proposal} href="/" readOnly><PreviewBody /></SavedViewPreview>
      </PlatformProvider>
    </I18nProvider>,
  );
  await screen.findByRole('button', { name: 'ready' });
  expect(screen.getByRole('columnheader', { name: 'ProposalGroup' })).toBeTruthy();
  expect(screen.queryByRole('columnheader', { name: 'Known' })).toBeNull();
  expect(write).not.toHaveBeenCalled();
});

it('row 18: resizing in an open view keeps its groups on screen and the other window’s groups in personal storage', async () => {
  const hash = `columns:h1_${createHash('sha256').update('raw').digest('hex')}`;
  vi.spyOn(crypto.subtle, 'digest').mockImplementation(async (_name, data) =>
    new Uint8Array(createHash('sha256').update(data as Uint8Array).digest()).buffer);
  const viewGroups = { basis, items: [{ id: 'u:view', label: 'View Only', members: ['a', 'b'] }] };
  let values: Record<string, JsonValue> = {};
  const answer = () => ({ outcome: 'ok' as const, data: { values, importedAt: '2026-10-29T00:00:00Z' }, assessments: [], trust: null, correlationId: 'c' });
  const adapter = () => testAdapter({
    readPreferences: async () => answer(),
    patchPreferences: async patch => { values = { ...values, ...patch.set }; return answer(); },
  });
  const store = createFakeSavedViewStore([testSavedView({ id: 'v', kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1, context: {}, page: [], chartOptions: {}, layout: null, panels: null, tables: { raw: { groups: viewGroups } } })]);
  let a!: ReturnType<typeof useColumnPreferences>;
  let b!: ReturnType<typeof useColumnPreferences>;
  let controller!: PreferenceController & { refresh(): void };
  const viewColumns = [...columns, { id: 'c', header: 'C' }];
  function A() {
    a = useColumnPreferences('raw');
    controller = usePreferenceController() as typeof controller;
    useSavedViewSupport(support);
    views = useSavedViews();
    const view = useSavedTableState({ preferenceKey: 'raw', columns: viewColumns, declared: undefined, groups: a.preferences.groups, ready: a.groupsReady, edit: a.groupsEdit, active: true });
    return <output>{view.shown.groups?.items[0]?.label}</output>;
  }
  function B() { b = useColumnPreferences('raw'); return null; }
  render(<I18nProvider><PlatformProvider serverPreferences registry={registry} adapter={adapter()} savedViews={store}><A /></PlatformProvider></I18nProvider>);
  render(<I18nProvider><PlatformProvider serverPreferences registry={registry} adapter={adapter()}><B /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(a.groupsReady && b.groupsReady && views.status === 'ready').toBe(true));
  await act(async () => { await views.select('v'); });
  expect(screen.getByText('View Only')).toBeTruthy();
  act(() => a.onColumnSizingChange({ c: 140 }));
  await waitFor(() => expect(values[hash]).toMatchObject({ sizing: { c: 140 } }));
  await act(async () => { b.onColumnGroupsChange(() => ({ groups }), 'now'); });
  await waitFor(() => expect(values[hash]).toMatchObject({ groups }));
  await act(async () => { controller.refresh(); });
  act(() => a.onColumnSizingChange({ c: 170 }));
  await waitFor(() => expect(values[hash]).toMatchObject({ sizing: { c: 170 } }));
  expect(a.preferences.sizing).toEqual({ c: 170 });
  expect(screen.getByText('View Only')).toBeTruthy();
  expect(values[hash]).toMatchObject({ groups });
});

it.each(['menu', 'other control', 'rename editor', 'member editor'] as const)('V5: a group removed by another window preserves focus ownership on the %s', async focused => {
  const hash = `columns:h1_${createHash('sha256').update('raw').digest('hex')}`;
  vi.spyOn(crypto.subtle, 'digest').mockImplementation(async (_name, data) =>
    new Uint8Array(createHash('sha256').update(data as Uint8Array).digest()).buffer);
  let values: Record<string, JsonValue> = { [hash]: { groups } };
  const answer = () => ({ outcome: 'ok' as const, data: { values, importedAt: '2026-10-29T00:00:00Z' }, assessments: [], trust: null, correlationId: 'c' });
  const adapter = () => testAdapter({
    readPreferences: async () => answer(),
    patchPreferences: async patch => { values = { ...values, ...patch.set }; return answer(); },
  });
  let controller!: PreferenceController & { refresh(): void };
  let b!: ReturnType<typeof useColumnPreferences>;
  function A() {
    controller = usePreferenceController() as typeof controller;
    return <Probe enabled />;
  }
  function B() { b = useColumnPreferences('raw'); return null; }
  render(<I18nProvider><PlatformProvider serverPreferences registry={registry} adapter={adapter()}><A /></PlatformProvider></I18nProvider>);
  render(<I18nProvider><PlatformProvider serverPreferences registry={registry} adapter={adapter()}><B /></PlatformProvider></I18nProvider>);
  await screen.findByRole('columnheader', { name: 'Known' });
  await waitFor(() => expect(b.groupsReady).toBe(true));
  await userEvent.click(screen.getByRole('button', { name: '컬럼' }));
  const menu = screen.getByRole('button', { name: 'Known 메뉴' });
  const other = screen.getByRole('button', { name: '기본값으로' });
  let initial = focused === 'menu' ? menu : other;
  if (focused === 'rename editor' || focused === 'member editor') {
    await userEvent.click(menu);
    await userEvent.click(screen.getByRole('menuitem', { name: focused === 'rename editor' ? '이름 바꾸기' : '열 넣고 빼기' }));
    initial = screen.getByRole('textbox', { name: '묶음 이름' });
  }
  act(() => initial.focus());
  expect(document.activeElement).toBe(initial);
  await act(async () => b.onColumnGroupsChange(() => ({ groups: { basis, items: [] } }), 'now'));
  expect(values[hash]).toMatchObject({ groups: { basis, items: [] } });
  await act(async () => controller.refresh());
  expect(screen.queryByRole('button', { name: 'Known 메뉴' })).toBeNull();
  expect(screen.queryByRole('textbox', { name: '묶음 이름' })).toBeNull();
  expect(document.activeElement).toBe(focused === 'other control' ? other : screen.getByRole('button', { name: '묶음 만들기' }));
});

it.each(['menu item', 'live control'] as const)('C5: a keyboard-open group menu preserves focus ownership on a %s', async focused => {
  const hash = `columns:h1_${createHash('sha256').update('raw').digest('hex')}`;
  vi.spyOn(crypto.subtle, 'digest').mockImplementation(async (_name, data) =>
    new Uint8Array(createHash('sha256').update(data as Uint8Array).digest()).buffer);
  let values: Record<string, JsonValue> = { [hash]: { groups } };
  const adapter = testAdapter({
    readPreferences: async () => ({ outcome: 'ok', data: { values, importedAt: '2026-10-29T00:00:00Z' }, assessments: [], trust: null, correlationId: 'c' }),
  });
  let controller!: PreferenceController & { refresh(): void };
  function A() {
    controller = usePreferenceController() as typeof controller;
    return <Probe enabled />;
  }
  render(<I18nProvider><PlatformProvider serverPreferences registry={registry} adapter={adapter}><A /></PlatformProvider></I18nProvider>);
  await screen.findByRole('columnheader', { name: 'Known' });
  await userEvent.click(screen.getByRole('button', { name: '컬럼' }));
  act(() => screen.getByRole('button', { name: 'Known 메뉴' }).focus());
  await userEvent.keyboard('{Enter}');
  const item = screen.getByRole('menuitem', { name: '이름 바꾸기' });
  expect(document.activeElement).toBe(item);
  const other = screen.getByRole('button', { name: '기본값으로' });
  if (focused === 'live control') {
    await userEvent.keyboard('{Escape}');
    act(() => other.focus());
    expect(document.activeElement).toBe(other);
  }

  values = { [hash]: { groups: { basis, items: [] } } };
  await act(async () => controller.refresh());
  expect(screen.queryByRole('menuitem', { name: '이름 바꾸기' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Known 메뉴' })).toBeNull();
  expect(document.activeElement).toBe(focused === 'menu item' ? screen.getByRole('button', { name: '묶음 만들기' }) : other);
});
