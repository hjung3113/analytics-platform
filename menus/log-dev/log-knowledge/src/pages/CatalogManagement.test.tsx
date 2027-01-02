// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { act, cleanup, fireEvent, renderHook, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { I18nProvider, PlatformProvider } from '@ap/kernel';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { testAdapter, testSession } from '@ap/kernel/testing';
import { encodeFilterParams, shortId, type ActionResponse, type ApiResponse, type MenuAction, type MenuQuery } from '@ap/contracts';
import { CATALOG_MANAGE_PERMISSION, vendorsEndpoint } from '../endpoints';
import { chosenIds } from './catalogModel';
import { filterSpecsFor } from './CatalogTable';
import { useCatalogOptions, useOptionPicker } from './useCatalogOptions';
import CatalogManagement from './CatalogManagement';
import { knowledgeRegistry, mountWith } from './test-support';

const registry = knowledgeRegistry(['knowledge:catalog-manage'], { description: { ko: '목적', en: 'Purpose' }, homeMenuId: 'log-knowledge-catalog', permission: CATALOG_MANAGE_PERMISSION });
const session = testSession(['knowledge:catalog-manage', 'platform:view'], { user: { id: 'admin', name: 'admin', title: { ko: '관리자', en: 'Admin' } } });
const at = '2026-10-01T00:00:00.000Z';
const stamps = { version: '3', createdAt: at, updatedAt: at };
const vendorRow = { ...stamps, id: '00000001-0000-4000-8000-000000000001', code: 'ALPHA', name: 'Alpha Semicap', active: true, modelCount: 2 };
const modelRow = { ...stamps, id: '00000003-0000-4000-8000-000000000004', code: 'A-100', name: 'Alpha 100', active: true, vendorId: vendorRow.id, vendorName: 'Alpha Semicap', processes: [{ id: 'p1', name: 'Etch' }], softwareCount: 2, latestSoftwareLabel: 'v2.0' };
const retiredRow = { ...modelRow, id: '00000003-0000-4000-8000-000000000005', code: 'B-30', name: 'Beta 30', active: false, softwareCount: 0, latestSoftwareLabel: null };
const ok = (data: unknown): ApiResponse<never> => ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'fixture' }) as ApiResponse<never>;

let queries: MenuQuery[] = [];
let writes: MenuAction[] = [];
let answer: () => Partial<ActionResponse<unknown>> = () => ({ outcome: 'ok' });
/** What the server holds by id (tests change it to play a concurrent edit) and optional gates that hold a by-id answer back. */
const held = new Map<string, Record<string, unknown>>();
const gates = new Map<string, Promise<void>>();
const extraVendors = Array.from({ length: 120 }, (_, i) => ({ ...vendorRow, id: `00000009-0000-4000-8000-${String(i).padStart(12, '0')}`, code: `V${i}`, name: `Vendor ${i}`, modelCount: 0 }));
const zeta = { ...vendorRow, id: '0000000a-0000-4000-8000-000000000001', code: 'ZETA', name: 'Zeta Corp' };
type Params = { q?: string | null; page?: number; pageSize?: number; filters?: { id: string; op: string; value?: string[] }[] };
let overrideRead: ((req: MenuQuery) => ApiResponse<never> | undefined) | undefined;
const adapter = testAdapter({
  menuQuery: async (req: MenuQuery) => {
    queries.push(req);
    const override = overrideRead?.(req);
    if (override) return override;
    const p = req.params as Params;
    const byId = p.filters?.find(f => f.id === 'id');
    if (byId) {
      await gates.get(byId.value?.[0] ?? '');
      const rows = (byId.value ?? []).flatMap(id => (held.has(id) ? [held.get(id)!] : []));
      return ok({ rows, total: rows.length });
    }
    if (req.endpoint === 'logKnowledge.vendors') {
      const pool = p.q ? [zeta] : [vendorRow, ...extraVendors];
      const size = p.pageSize ?? 50;
      if (p.pageSize === 25) return ok({ rows: [vendorRow], total: 1 });
      return ok({ rows: pool.slice((p.page ?? 0) * size, ((p.page ?? 0) + 1) * size), total: pool.length });
    }
    if (req.endpoint === 'logKnowledge.models') return ok({ rows: [held.get(modelRow.id), retiredRow], total: 2 });
    return ok({ rows: [], total: 0 });
  },
  menuAction: async (req: MenuAction) => {
    writes.push(req);
    return { outcome: 'ok', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'fixture', ...answer() } as ActionResponse<never>;
  },
  session: () => session,
});

let restoreGeometry: () => void;
beforeEach(() => { queries = []; writes = []; held.clear(); gates.clear(); for (const r of [vendorRow, modelRow, retiredRow, zeta]) held.set(r.id, r); answer = () => ({ outcome: 'ok' }); restoreGeometry = stubCompactTableGeometry(); });
afterEach(() => { cleanup(); restoreGeometry(); vi.restoreAllMocks(); });

function mount(search: string) {
  window.history.replaceState(null, '', `/log/knowledge/catalog?v=1${search}`);
  mountWith({ registry, adapter, ui: <CatalogManagement />, slot: true, slotLabel: '상세 패널' });
}
const url = () => new URLSearchParams(window.location.search);
/** The table's last read of an endpoint (a 25-row page; the drawer's by-id lookups and the pickers read other sizes). */
const lastRead = (endpoint: string) => queries.filter(q => q.endpoint === endpoint && (q.params as { pageSize?: number }).pageSize === 25).at(-1)?.params as { filters?: unknown } | undefined;
const activeOnly = (...more: { id: string; op: 'in'; value: string[] }[]) => encodeFilterParams([{ id: 'active', op: 'in', value: ['true'] }, ...more]).map(f => `&filter=${encodeURIComponent(f)}`).join('');
const slow = { timeout: 8000 };
vi.setConfig({ testTimeout: 20000 });

it('uses the small page action with a leading plus for model registration', async () => {
  mount('');
  const action = await screen.findByRole('button', { name: /^모델 (추가|등록)$/ }, slow);
  expect.soft(action.classList.contains('h-8')).toBe(true);
  expect.soft(action.firstElementChild?.matches('svg.lucide-plus.size-3\\.5[aria-hidden="true"]')).toBe(true);
});

describe('catalog management URL state', () => {
  it('connects each catalog tab to a panel and places the table in the active one', async () => {
    mount(`&tab=model${activeOnly()}`);
    await screen.findByText('A-100', {}, slow);
    for (const tab of screen.getAllByRole('tab')) {
      const panel = document.getElementById(tab.getAttribute('aria-controls') ?? '');
      expect(panel?.getAttribute('role')).toBe('tabpanel');
      expect(panel?.getAttribute('aria-labelledby')).toBe(tab.id);
    }
    expect(Boolean(await within(screen.getByRole('tabpanel', { name: /모델/ })).findByText('A-100', {}, slow))).toBe(true);
  });
  it('a bare address opens 모델 with 상태 활성, and the filter goes to the server', async () => {
    mount('');
    await screen.findByText('A-100', {}, slow);
    expect(screen.getByRole('tab', { name: /모델/ }).getAttribute('aria-selected')).toBe('true');
    await waitFor(() => expect(lastRead('logKnowledge.models')?.filters).toEqual([{ id: 'active', op: 'in', value: ['true'] }]));
  });

  it('round-trips tab, filter and the open row from the address', async () => {
    mount(`&tab=vendor${activeOnly()}&focus=${vendorRow.id}`);
    expect((await screen.findByRole('tab', { name: /설비사/ }, slow)).getAttribute('aria-selected')).toBe('true');
    expect(await screen.findByRole('heading', { name: 'Alpha Semicap' }, slow)).toBeTruthy();
    expect((screen.getByLabelText(/^코드/) as HTMLInputElement).value).toBe('ALPHA');
    expect(lastRead('logKnowledge.vendors')?.filters).toEqual([{ id: 'active', op: 'in', value: ['true'] }]);
  });

  it('switching tabs keeps no search, sort, page or open row of the old tab, and a count opens the child tab filtered', async () => {
    mount(`&tab=vendor${activeOnly()}&q=al&focus=${vendorRow.id}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Alpha Semicap 모델 보기' }, slow));
    await waitFor(() => expect(url().get('tab')).toBe('model'));
    expect(url().get('focus')).toBeNull();
    expect(url().get('q')).toBeNull();
    await waitFor(() => expect(lastRead('logKnowledge.models')?.filters).toEqual([{ id: 'active', op: 'in', value: ['true'] }, { id: 'vendorId', op: 'in', value: [vendorRow.id] }]));
  });

  it('a tab seen before comes back at once from the screen cache, without a second read (#2380)', async () => {
    mount(activeOnly());
    await screen.findByText('A-100', {}, slow);
    const tableReads = (endpoint: string) => queries.filter(q => q.endpoint === endpoint && (q.params as { pageSize?: number }).pageSize === 25).length;
    const pick = async (name: RegExp) => { const tab = screen.getByRole('tab', { name }); fireEvent.mouseDown(tab, { button: 0 }); await waitFor(() => expect(tab.getAttribute('aria-selected')).toBe('true')); };
    await pick(/설비사/);
    await screen.findByText('ALPHA', {}, slow);
    expect(tableReads('logKnowledge.models')).toBe(1);
    await pick(/모델/);
    expect(screen.getByText('A-100')).toBeTruthy();
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
    expect(tableReads('logKnowledge.models')).toBe(1);
  });

  it('keeps the table search slot for the search field alone; 가져오기 sits outside it (#3764)', async () => {
    mount(activeOnly());
    await screen.findByText('A-100', {}, slow);
    const slot = document.querySelector<HTMLElement>('[data-table-search]');
    expect(slot).not.toBeNull();
    // The slot is sized for one field: a button sharing it cut the placeholder to «모델 코드·이름 검».
    expect(within(slot!).getByRole('searchbox', { name: '모델 코드·이름 검색' })).toBeTruthy();
    expect(within(slot!).queryByRole('button', { name: '가져오기' })).toBeNull();
    expect(screen.getByRole('button', { name: '가져오기' })).toBeTruthy();
  });

  it('reads the list again after leaving 가져오기, even without an import (#2380)', async () => {
    mount(activeOnly());
    await screen.findByText('A-100', {}, slow);
    const tableReads = () => queries.filter(q => q.endpoint === 'logKnowledge.models' && (q.params as { pageSize?: number }).pageSize === 25).length;
    expect(tableReads()).toBe(1);
    fireEvent.click(screen.getByRole('button', { name: '가져오기' }));
    await screen.findByRole('list', { name: '가져오기 단계' }, slow);
    fireEvent.click(screen.getByRole('button', { name: '목록으로' }));
    await screen.findByText('A-100', {}, slow);
    await waitFor(() => expect(tableReads()).toBe(2));
  });

  it('a reopened catalog reads again, never the pages an earlier mount kept before its write (#2380)', async () => {
    // Kept pages outlive the screen; its write counter restarts at 0, so the key must also name the mount.
    const control: { show: (v: boolean) => void } = { show: () => {} };
    function Reopen() { const [show, setShow] = useState(true); control.show = setShow; return show ? <CatalogManagement /> : null; }
    window.history.replaceState(null, '', `/log/knowledge/catalog?v=1${activeOnly()}`);
    mountWith({ registry, adapter, ui: <Reopen />, slot: true, slotLabel: '상세 패널' });
    await screen.findByText('A-100', {}, slow);
    const tableReads = () => queries.filter(q => q.endpoint === 'logKnowledge.models' && (q.params as { pageSize?: number }).pageSize === 25).length;
    fireEvent.click(screen.getByRole('button', { name: '가져오기' }));
    await screen.findByRole('list', { name: '가져오기 단계' }, slow);
    fireEvent.click(screen.getByRole('button', { name: '목록으로' }));
    await waitFor(() => expect(tableReads()).toBe(2));
    act(() => { control.show(false); });
    act(() => { control.show(true); });
    await waitFor(() => expect(tableReads()).toBe(3));
  });

  it('refuses an unknown tab instead of showing another one', async () => {
    mount('&tab=nope');
    expect((await screen.findByRole('alert', {}, slow)).textContent).toContain('nope');
  });
});

describe('catalog table rows', () => {
  // #2587: «수정일» is the date of a server instant in the viewer's zone, not its UTC date — 16:30Z is already the next day in Seoul.
  it('shows 수정일 as the viewer-zone date of the update instant', async () => {
    const zone = process.env.TZ, updatedAt = retiredRow.updatedAt;
    process.env.TZ = 'Asia/Seoul';
    retiredRow.updatedAt = '2026-11-27T16:30:00.000Z';
    onTestFinished(() => { process.env.TZ = zone; retiredRow.updatedAt = updatedAt; });
    mount('');
    const row = await screen.findByRole('row', { name: /B-30/ }, slow);
    expect(row.textContent).toContain('2026-11-28');
    expect(row.textContent).not.toContain('2026-11-27');
  });
  it('mutes inactive rows and keeps their 상태 badge', async () => {
    mount('');
    const retired = await screen.findByRole('row', { name: /B-30/ }, slow);
    expect(retired.getAttribute('data-muted')).toBe('true');
    expect(retired.textContent).toContain('비활성');
    expect((await screen.findByRole('row', { name: /A-100/ })).getAttribute('data-muted')).toBeNull();
    expect(screen.getByText('v2.0')).toBeTruthy();
  });
});

describe('catalog drawer writes', () => {
  it('shows a conflict banner that reloads the row, and keeps the form on other failures', async () => {
    mount(`&tab=model${activeOnly()}&focus=${modelRow.id}`);
    const name = await screen.findByLabelText(/^이름/, {}, slow);
    fireEvent.change(name, { target: { value: 'Alpha 100 v2' } });
    answer = () => ({ outcome: 'conflict', version: '4' });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    expect(await screen.findByText('다른 사람이 먼저 고쳤습니다')).toBeTruthy();
    // The conflict announces like the other failures (#2574).
    expect(screen.getByRole('alert').textContent).toBe('저장하지 않은 입력은 새로 불러오면 사라집니다.');
    expect(writes.at(-1)?.action).toBe('logKnowledge.modelUpdate');
    expect(writes.at(-1)?.expectedVersion).toBe('3');
    answer = () => ({ outcome: 'error', message: 'boom' });
    fireEvent.click(screen.getByRole('button', { name: '새로 불러오기' }));
    await waitFor(() => expect(screen.queryByText('다른 사람이 먼저 고쳤습니다')).toBeNull());
    fireEvent.change(await screen.findByLabelText(/^이름/), { target: { value: 'Alpha 100 v3' } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    expect(await screen.findByText('저장하지 못했습니다', { selector: '*' })).toBeTruthy();
    // A failure that is not about a field is announced by the banner line.
    expect(screen.getByRole('alert').textContent).toBe('저장하지 못했습니다. 잠시 뒤 다시 시도해 주세요.');
    expect((screen.getByLabelText(/^이름/) as HTMLInputElement).value).toBe('Alpha 100 v3');
  });

  it('announces a second identical rejection again with a new alert', async () => {
    mount(`&tab=vendor${activeOnly()}&focus=new`);
    fireEvent.change(await screen.findByLabelText(/^코드/, {}, slow), { target: { value: 'alpha' } });
    fireEvent.change(screen.getByLabelText(/^이름/), { target: { value: 'Again' } });
    answer = () => ({ outcome: 'invalid', fieldErrors: [{ path: ['code'], code: 'duplicate' }] });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    const first = await screen.findByRole('alert', {}, slow);
    expect(first.textContent).toBe('표시된 칸을 확인해 주세요.');
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(writes.filter(w => w.action === 'logKnowledge.vendorCreate')).toHaveLength(2));
    await waitFor(() => {
      const alerts = screen.getAllByRole('alert');
      expect(alerts).toHaveLength(1);
      expect(alerts[0]).not.toBe(first);
      expect(alerts[0]?.textContent).toBe('표시된 칸을 확인해 주세요.');
    });
  });

  it('puts a field error under its field and keeps what was typed', async () => {
    mount(`&tab=vendor${activeOnly()}&focus=new`);
    const code = await screen.findByLabelText(/^코드/, {}, slow);
    fireEvent.change(code, { target: { value: 'alpha' } });
    fireEvent.change(screen.getByLabelText(/^이름/), { target: { value: 'Again' } });
    answer = () => ({ outcome: 'invalid', fieldErrors: [{ path: ['code'], code: 'duplicate' }] });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    const message = await screen.findByText('같은 코드가 이미 있습니다');
    expect(code.getAttribute('aria-describedby')?.split(' ')).toContain(message.getAttribute('id'));
    expect(code.getAttribute('aria-invalid')).toBe('true');
    // The field error is the input's description, not a live alert; the form announces the rejection once.
    expect(message.getAttribute('role')).toBeNull();
    const alerts = screen.getAllByRole('alert');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.textContent).toBe('표시된 칸을 확인해 주세요.');
    expect((code as HTMLInputElement).value).toBe('alpha');
    expect(writes.at(-1)?.action).toBe('logKnowledge.vendorCreate');
  });

  // #2574 variant a+d: required inputs used to go to the server blank, and a rejected field never took focus.
  it('checks required inputs on submit, focuses the first empty one and sends nothing', async () => {
    mount(`&tab=vendor${activeOnly()}&focus=${vendorRow.id}`);
    const code = await screen.findByLabelText(/^코드/, {}, slow);
    const name = screen.getByLabelText(/^이름/);
    fireEvent.change(code, { target: { value: '' } });
    fireEvent.change(name, { target: { value: '  ' } });
    const before = writes.length;
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(code.getAttribute('aria-invalid')).toBe('true'));
    expect(name.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(code.getAttribute('aria-describedby') ?? '')?.textContent).toBe('필수 항목입니다');
    await waitFor(() => expect(document.activeElement).toBe(code));
    expect(writes).toHaveLength(before);
    fireEvent.change(code, { target: { value: 'ZETA' } });
    expect(code.getAttribute('aria-invalid')).not.toBe('true');
  });

  it('lets a new vendor leave 코드 blank (the server derives it) but not 이름', async () => {
    mount(`&tab=vendor${activeOnly()}&focus=new`);
    const code = await screen.findByLabelText(/^코드/, {}, slow);
    // Optional on a new row, and said so (#2574): no required mark, the hint is its description.
    expect(screen.getByText('코드 (선택)')).toBeTruthy();
    expect(code.getAttribute('aria-required')).toBeNull();
    expect(document.getElementById(code.getAttribute('aria-describedby') ?? '')?.textContent).toBe('비우면 이름으로 정해집니다');
    const name = screen.getByLabelText(/^이름/);
    const before = writes.length;
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(document.activeElement).toBe(name));
    expect(code.getAttribute('aria-invalid')).not.toBe('true');
    expect(writes).toHaveLength(before);
    fireEvent.change(name, { target: { value: 'Zeta Corp' } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(writes.at(-1)?.action).toBe('logKnowledge.vendorCreate'));
  });

  // A Korean name's composing Enter must not save the row (useImeEnterGuard on the form).
  it('does not submit on the Enter that ends an IME composition', async () => {
    mount(`&tab=vendor${activeOnly()}&focus=new`);
    const name = await screen.findByLabelText(/^이름/, {}, slow);
    expect(fireEvent.keyDown(name, { key: 'Enter', keyCode: 229 })).toBe(false);
  });

  it('moves focus to the field the server rejected', async () => {
    mount(`&tab=vendor${activeOnly()}&focus=new`);
    const code = await screen.findByLabelText(/^코드/, {}, slow);
    fireEvent.change(code, { target: { value: 'alpha' } });
    fireEvent.change(screen.getByLabelText(/^이름/), { target: { value: 'Again' } });
    answer = () => ({ outcome: 'invalid', fieldErrors: [{ path: ['code'], code: 'duplicate' }] });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await screen.findByText('같은 코드가 이미 있습니다');
    await waitFor(() => expect(document.activeElement).toBe(code));
  });

  it('asks before deactivating, naming the active children it leaves unchanged', async () => {
    mount(`&tab=model${activeOnly()}&focus=${modelRow.id}`);
    fireEvent.click(await screen.findByRole('button', { name: '비활성화' }, slow));
    const impact = await screen.findByText(/활성 SW 버전 2개/, {}, slow);
    expect(impact.textContent).toContain('바뀌지 않');
    expect(writes).toHaveLength(0);
    fireEvent.click(screen.getAllByRole('button', { name: '비활성화' }).at(-1)!);
    await waitFor(() => expect(writes.at(-1)).toMatchObject({ action: 'logKnowledge.modelSetActive', input: { id: modelRow.id, active: false }, expectedVersion: '3' }));
  });

  it('shows the model\'s fixed 설비사 with its hint on an existing model', async () => {
    mount(`&tab=model${activeOnly()}&focus=${modelRow.id}`);
    expect(await screen.findByText('등록 후에는 설비사를 바꿀 수 없습니다', {}, slow)).toBeTruthy();
  });
});

const hiddenFilters = () => ((window.history.state as { apHidden?: { pairs: [string, string][] } } | null)?.apHidden?.pairs ?? []).filter(([k]) => k === 'filter').map(([, v]) => v);
function remount() {
  cleanup();
  mountWith({ registry, adapter, ui: <CatalogManagement />, slot: true, slotLabel: '상세 패널' });
}

describe('the default filter and the shared state (F1, U3)', () => {
  it('a bare address writes the tab with the default filter, so clearing the filter survives a refresh', async () => {
    mount('');
    await screen.findByText('A-100', {}, slow);
    await waitFor(() => expect(url().get('tab')).toBe('model'));
    expect(hiddenFilters()).toEqual(['active:in:true']);
    fireEvent.click(await screen.findByRole('button', { name: /모두 지우기/ }, slow));
    await waitFor(() => expect(hiddenFilters()).toEqual([]));
    remount();
    await screen.findByText('B-30', {}, slow);
    expect(url().get('tab')).toBe('model');
    expect(hiddenFilters()).toEqual([]);
    expect(lastRead('logKnowledge.models')?.filters ?? []).toEqual([]);
  });

  it('keeps a count link\'s filters in the entry state: a refresh reproduces the list, the address bar stays clean', async () => {
    mount(`&tab=vendor${activeOnly()}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Alpha Semicap 모델 보기' }, slow));
    await waitFor(() => expect(url().get('tab')).toBe('model'));
    expect(url().getAll('filter')).toEqual([]);
    expect(hiddenFilters()).toEqual(['active:in:true', `vendorId:in:${vendorRow.id}`]);
    remount();
    await waitFor(() => expect(lastRead('logKnowledge.models')?.filters).toEqual([{ id: 'active', op: 'in', value: ['true'] }, { id: 'vendorId', op: 'in', value: [vendorRow.id] }]));
  });

  it('shows an exact catalog filter ID when its name is missing', () => {
    const filters = filterSpecsFor('model', { vendors: [], processes: [], models: [] }, { vendorId: [vendorRow.id] });
    expect(filters.vendorId).toMatchObject({ options: [{ value: vendorRow.id, label: vendorRow.id }] });
  });
  it('keeps the values the address chose in the filter row\'s options when the bounded list lacks them', () => {
    const options = { vendors: [{ value: vendorRow.id, label: 'Alpha Semicap', disabled: false }], processes: [], models: [] };
    const chosen = chosenIds([`vendorId:in:${vendorRow.id}~${zeta.id}`, 'active:in:true']);
    const spec = filterSpecsFor('model', options, chosen, new Map([[zeta.id, 'Zeta Corp']])).vendorId;
    expect(spec && 'options' in spec ? spec.options : null).toEqual([{ value: vendorRow.id, label: 'Alpha Semicap' }, { value: zeta.id, label: 'Zeta Corp' }]);
    expect(filterSpecsFor('model', options, chosen).vendorId).toMatchObject({ options: [expect.anything(), { value: zeta.id, label: zeta.id }] });
  });
});

describe('the open row is looked up by id, scoped to its kind and focus (F2, F4)', () => {
  it('reads one row with `id in [focus]` instead of scanning pages', async () => {
    mount(`&tab=vendor${activeOnly()}&focus=${zeta.id}`);
    expect(await screen.findByRole('heading', { name: 'Zeta Corp' }, slow)).toBeTruthy();
    const lookups = queries.filter(q => (q.params as Params).filters?.some(f => f.id === 'id'));
    expect(lookups).toHaveLength(1);
    expect(lookups[0]!.params).toMatchObject({ page: 0, pageSize: 1, filters: [{ id: 'id', op: 'in', value: [zeta.id] }] });
  });

  it('says the row is missing only when the server answers no row for that id', async () => {
    mount(`&tab=vendor${activeOnly()}&focus=00000009-0000-4000-8000-00000000dead`);
    expect((await screen.findByText(/항목을 찾을 수 없습니다/, {}, slow))).toBeTruthy();
  });

  it('never shows or enables the form of the previous row while the next row is still loading', async () => {
    mount(`&tab=vendor${activeOnly()}&focus=${vendorRow.id}`);
    fireEvent.change(await screen.findByLabelText(/^이름/, {}, slow), { target: { value: 'Alpha edited' } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(writes).toHaveLength(1));
    await waitFor(() => expect(queries.filter(q => (q.params as Params).filters?.some(f => f.id === 'id')).length).toBeGreaterThan(1));
    let release!: () => void;
    gates.set(zeta.id, new Promise<void>(resolve => { release = resolve; }));
    const before = writes.length;
    act(() => { window.history.pushState(null, '', `/log/knowledge/catalog?v=1&tab=vendor&focus=${zeta.id}`); window.dispatchEvent(new PopStateEvent('popstate')); });
    await screen.findByText('불러오는 중…', {}, slow);
    expect(screen.queryByLabelText(/^이름/)).toBeNull();
    expect(screen.queryByRole('button', { name: '저장' })).toBeNull();
    release();
    expect(((await screen.findByLabelText(/^이름/, {}, slow)) as HTMLInputElement).value).toBe('Zeta Corp');
    expect(writes).toHaveLength(before);
  });
});

describe('conflict reload (F5)', () => {
  it('resets the draft to the server\'s changed row and the next save sends its version', async () => {
    mount(`&tab=model${activeOnly()}&focus=${modelRow.id}`);
    fireEvent.change(await screen.findByLabelText(/^이름/, {}, slow), { target: { value: 'My draft' } });
    answer = () => ({ outcome: 'conflict', version: '4' });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await screen.findByText('다른 사람이 먼저 고쳤습니다');
    held.set(modelRow.id, { ...modelRow, version: '4', name: 'Changed by someone' });
    fireEvent.click(screen.getByRole('button', { name: '새로 불러오기' }));
    await waitFor(() => expect((screen.getByLabelText(/^이름/) as HTMLInputElement).value).toBe('Changed by someone'));
    answer = () => ({ outcome: 'ok' });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(writes.at(-1)?.expectedVersion).toBe('4'));
  });
});

describe('a save refreshes the counts, not the tabs (#3764)', () => {
  it('keeps keyboard focus on a catalog tab while a save answers', async () => {
    mount(`&tab=model${activeOnly()}&focus=${modelRow.id}`);
    fireEvent.change(await screen.findByLabelText(/^이름/, {}, slow), { target: { value: 'Renamed' } });
    answer = () => ({ outcome: 'ok' });
    const tab = within(screen.getByRole('tablist', { name: '카탈로그 종류' })).getByRole('tab', { name: /^모델/ });
    const before = writes.length;
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    act(() => tab.focus());
    await waitFor(() => expect(writes.length).toBeGreaterThan(before), slow);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    expect(tab.isConnected).toBe(true);
    expect(document.activeElement).toBe(tab);
  });
});

describe('option pickers search the server (F3)', () => {
  it('finds a 설비사 beyond the first page by typing, the text going to the read as q', async () => {
    mount(`&tab=model${activeOnly()}&focus=new`);
    fireEvent.click(await screen.findByRole('combobox', { name: /설비사/ }, slow));
    fireEvent.change(await screen.findByPlaceholderText('설비사 검색'), { target: { value: 'zeta' } });
    expect(await screen.findByRole('option', { name: 'Zeta Corp' }, slow)).toBeTruthy();
    const read = queries.find(q => q.endpoint === 'logKnowledge.vendors' && (q.params as Params).q === 'zeta')!.params as Params;
    expect(read.filters).toEqual([{ id: 'active', op: 'in', value: ['true'] }]);
  });

  it('pages the read on load-more and drops a stale page when the text changed', async () => {
    window.history.replaceState(null, '', '/log/knowledge/catalog?v=1&tab=model');
    const wrapper = ({ children }: { children: React.ReactNode }) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>{children}</PlatformProvider></I18nProvider>;
    const { result } = renderHook(() => useOptionPicker(vendorsEndpoint), { wrapper });
    await waitFor(() => expect(result.current.options).toHaveLength(50));
    expect(result.current.hasMore).toBe(true);
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.options).toHaveLength(100));
    expect(queries.some(q => (q.params as Params).page === 1 && (q.params as Params).pageSize === 50)).toBe(true);
    act(() => result.current.setSearch('zeta'));
    await waitFor(() => expect(result.current.options.map(o => o.label)).toEqual(['Zeta Corp']));
    expect(result.current.hasMore).toBe(false);
  });
});

describe('screen details (U2, U4, U5)', () => {
  it('writes the other versions as 외 n next to the latest label', async () => {
    mount('');
    expect(await screen.findByRole('button', { name: /SW 버전 2개 보기/ }, slow)).toBeTruthy();
    expect((await screen.findByRole('button', { name: /SW 버전 2개 보기/ })).textContent).toBe('외 1');
  });

  it('puts 코드 and 이름 side by side and the actions in a pinned footer', async () => {
    mount(`&tab=model${activeOnly()}&focus=${modelRow.id}`);
    const code = await screen.findByLabelText(/^코드/, {}, slow), name = screen.getByLabelText(/^이름/);
    expect(code.closest('div.grid-cols-2')).toBe(name.closest('div.grid-cols-2'));
    expect(code.closest('div.grid-cols-2')).not.toBeNull();
    const save = screen.getByRole('button', { name: '저장' });
    expect(save.closest('div.sticky')?.className).toContain('bottom-0');
  });

  it('shows the inactive notice with 다시 활성화 and the new-link note', async () => {
    held.set(vendorRow.id, { ...vendorRow, active: false });
    mount(`&tab=vendor&focus=${vendorRow.id}`);
    const notice = (await screen.findByText(/새 연결을 만들 수 없습니다/, {}, slow)).closest('[role="status"]') as HTMLElement;
    fireEvent.click(within(notice).getByRole('button', { name: '다시 활성화' }));
    await waitFor(() => expect(writes.at(-1)).toMatchObject({ action: 'logKnowledge.vendorSetActive', input: { active: true } }));
  });
});

describe('unsaved drawer input (#1519, ADR-0115)', () => {
  const asked = () => screen.findByText('작성 중인 내용이 사라집니다. 닫을까요?');
  const keepWriting = async () => {
    fireEvent.click(screen.getByRole('button', { name: '계속 작성' }));
    await waitFor(() => expect(screen.queryByText('작성 중인 내용이 사라집니다. 닫을까요?')).toBeNull());
  };
  it('asks before Esc, the close button or 취소 drops typed input; 계속 작성 keeps it and 닫기 closes', async () => {
    mount(`&tab=vendor${activeOnly()}&focus=new`);
    const code = await screen.findByLabelText(/^코드/, {}, slow);
    fireEvent.change(code, { target: { value: 'NEWCO' } });
    fireEvent.change(screen.getByLabelText(/^이름/), { target: { value: 'New Co' } });

    fireEvent.keyDown(code, { key: 'Escape' });
    await asked();
    await keepWriting();
    fireEvent.click(screen.getByRole('button', { name: '상세 닫기' }));
    await asked();
    await keepWriting();
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    await asked();
    await keepWriting();
    expect(url().get('focus')).toBe('new');
    expect((screen.getByLabelText(/^코드/) as HTMLInputElement).value).toBe('NEWCO');
    expect((screen.getByLabelText(/^이름/) as HTMLInputElement).value).toBe('New Co');

    fireEvent.keyDown(screen.getByLabelText(/^코드/), { key: 'Escape' });
    await asked();
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '닫기' }));
    await waitFor(() => expect(url().get('focus')).toBeNull(), slow);
    expect(writes).toHaveLength(0);
  });

  it('opens the created row without asking (the guard is off before the focus write)', async () => {
    mount(`&tab=vendor${activeOnly()}&focus=new`);
    fireEvent.change(await screen.findByLabelText(/^코드/, {}, slow), { target: { value: 'ZETA' } });
    fireEvent.change(screen.getByLabelText(/^이름/), { target: { value: 'Zeta Corp' } });
    answer = () => ({ outcome: 'ok', data: { id: zeta.id, version: '1' } });
    held.set(zeta.id, zeta);
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(url().get('focus')).toBe(zeta.id), slow);
    expect(screen.queryByText('작성 중인 내용이 사라집니다. 닫을까요?')).toBeNull();
  });

  // #1542: the 정보 → SW 버전 tab unmounts the form, and 가져오기 replaces the list area with the drawer; both used to drop input silently.
  const lost = /^작성 중인 내용이 사라집니다/;
  const drawerTab = (name: string) => within(screen.getByRole('tablist', { name: '상세 탭' })).getByRole('tab', { name });
  const confirmIn = (name: string) => fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name }));
  it('asks before the SW 버전 tab drops typed input; 계속 작성 keeps it and 바꾸기 switches', async () => {
    mount(`&tab=model${activeOnly()}&focus=${modelRow.id}`);
    const name = await screen.findByLabelText(/^이름/, {}, slow);
    fireEvent.change(name, { target: { value: 'Alpha 100 renamed' } });
    const swTab = drawerTab('SW 버전');
    fireEvent.mouseDown(swTab);
    fireEvent.click(swTab);
    await screen.findByText(lost);
    fireEvent.click(screen.getByRole('button', { name: '계속 작성' }));
    await waitFor(() => expect(screen.queryByText(lost)).toBeNull());
    expect(drawerTab('정보').getAttribute('aria-selected')).toBe('true');
    expect((screen.getByLabelText(/^이름/) as HTMLInputElement).value).toBe('Alpha 100 renamed');

    fireEvent.mouseDown(swTab);
    fireEvent.click(swTab);
    await screen.findByText(lost);
    confirmIn('바꾸기');
    await waitFor(() => expect(drawerTab('SW 버전').getAttribute('aria-selected')).toBe('true'));
    expect(writes).toHaveLength(0);
  });

  it('a keyboard move onto SW 버전 asks once; 계속 작성 returns focus to 정보 without asking again', async () => {
    mount(`&tab=model${activeOnly()}&focus=${modelRow.id}`);
    fireEvent.change(await screen.findByLabelText(/^이름/, {}, slow), { target: { value: 'Alpha 100 renamed' } });
    act(() => drawerTab('정보').focus());
    fireEvent.keyDown(drawerTab('정보'), { key: 'ArrowRight' });
    await screen.findByText(lost);
    fireEvent.click(screen.getByRole('button', { name: '계속 작성' }));
    await waitFor(() => expect(document.activeElement).toBe(drawerTab('정보')));
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(screen.queryByText(lost)).toBeNull();
    expect(drawerTab('정보').getAttribute('aria-selected')).toBe('true');
    expect((screen.getByLabelText(/^이름/) as HTMLInputElement).value).toBe('Alpha 100 renamed');
  });

  it('asks before 가져오기 drops typed input; 계속 작성 keeps the drawer and 가져오기로 이동 opens the wizard', async () => {
    mount(`&tab=vendor${activeOnly()}&focus=new`);
    fireEvent.change(await screen.findByLabelText(/^코드/, {}, slow), { target: { value: 'NEWCO' } });
    fireEvent.click(screen.getByRole('button', { name: '가져오기' }));
    await screen.findByText(lost);
    fireEvent.click(screen.getByRole('button', { name: '계속 작성' }));
    await waitFor(() => expect(screen.queryByText(lost)).toBeNull());
    expect(screen.queryByRole('list', { name: '가져오기 단계' })).toBeNull();
    expect((screen.getByLabelText(/^코드/) as HTMLInputElement).value).toBe('NEWCO');

    fireEvent.click(screen.getByRole('button', { name: '가져오기' }));
    await screen.findByText(lost);
    confirmIn('가져오기로 이동');
    await screen.findByRole('list', { name: '가져오기 단계' }, slow);
    expect(writes).toHaveLength(0);
  });

  it('switches the tab and opens 가져오기 at once when nothing was typed', async () => {
    mount(`&tab=model${activeOnly()}&focus=${modelRow.id}`);
    await screen.findByLabelText(/^이름/, {}, slow);
    const swTab = drawerTab('SW 버전');
    fireEvent.mouseDown(swTab);
    fireEvent.click(swTab);
    await waitFor(() => expect(swTab.getAttribute('aria-selected')).toBe('true'));
    fireEvent.click(screen.getByRole('button', { name: '가져오기' }));
    await screen.findByRole('list', { name: '가져오기 단계' }, slow);
    expect(screen.queryByText(lost)).toBeNull();
  });

  it('closes an untouched drawer at once', async () => {
    mount(`&tab=vendor${activeOnly()}&focus=${vendorRow.id}`);
    const code = await screen.findByLabelText(/^코드/, {}, slow);
    fireEvent.keyDown(code, { key: 'Escape' });
    await waitFor(() => expect(url().get('focus')).toBeNull());
    expect(screen.queryByText('작성 중인 내용이 사라집니다. 닫을까요?')).toBeNull();
  });
});


it('MEN-49 returns failed option reads separately from empty choices', async () => {
  const a = testAdapter({ session: () => session, menuQuery: async () => ({ ...ok(null), outcome: 'error' }) });
  const { result } = renderHook(() => useCatalogOptions({ vendors: true, processes: false, models: false }), {
    wrapper: ({ children }) => <I18nProvider><PlatformProvider registry={registry} adapter={a}>{children}</PlatformProvider></I18nProvider>,
  });
  await waitFor(() => expect(result.current.failed).toEqual(['설비사']));
  expect(result.current.loading).toBe(false);
});
it('MEN-49 tab counts use unfiltered totals rather than the last filtered page', async () => {
  mount('&tab=vendor&q=al');
  await screen.findByText('ALPHA', {}, slow);
  expect(await screen.findByRole('tab', { name: /설비사\s*121/ }, slow)).toBeTruthy();
  expect(queries.some(q => q.endpoint === 'logKnowledge.vendors' && (q.params as Params).pageSize === 1 && (q.params as Params).q === null && !(q.params as Params).filters?.length)).toBe(true);
});

describe('catalog sibling outcomes', () => {
  it.each([['forbidden', '이 Scope에 접근 권한이 없습니다'], ['too_large', '조회 범위가 너무 큽니다'], ['empty', '항목을 찾을 수 없습니다. 삭제되었거나 주소가 틀렸습니다.']] as const)('shows the edit lookup %s and keeps the drawer closable', async (outcome, title) => {
    overrideRead = req => (req.params as Params).pageSize === 1 ? { ...ok(null), outcome } : undefined;
    onTestFinished(() => { overrideRead = undefined; });
    mount(`&tab=vendor&focus=${zeta.id}`);
    const panel = within(await screen.findByRole('complementary', { name: '상세 패널' }, slow));
    expect((await panel.findByText(title)).closest('[role=status]')).toBeTruthy();
    expect(panel.queryByRole('button', { name: '다시 시도' })).toBeNull();
    fireEvent.click(panel.getByRole('button', { name: '상세 닫기' }));
    await waitFor(() => expect(url().get('focus')).toBeNull());
  });

  describe.each(['vendors', 'processes', 'models'] as const)('%s picker', endpoint => {
    it.each([['forbidden', '이 Scope에 접근 권한이 없습니다'], ['too_large', '조회 범위가 너무 큽니다'], ['empty', '결과가 없습니다']] as const)('shows %s while the code field remains editable', async (outcome, title) => {
      overrideRead = req => req.endpoint === `logKnowledge.${endpoint}` && (req.params as Params).pageSize === 50 ? { ...ok(null), outcome } : undefined;
      onTestFinished(() => { overrideRead = undefined; });
      mount(`&tab=${endpoint === 'models' ? 'software' : 'model'}&focus=new`);
      const panel = within(await screen.findByRole('complementary', { name: '상세 패널' }, slow));
      expect(await panel.findByText(title)).toBeTruthy();
      expect(panel.queryByRole('button', { name: '다시 시도' })).toBeNull();
      const code = panel.getByRole('textbox', { name: endpoint === 'models' ? /버전/ : /코드/ });
      fireEvent.change(code, { target: { value: 'test' } });
      expect((code as HTMLInputElement).value).toBe('test');
    });
  });
});

describe.each([
  { endpoint: 'vendors', kind: 'model', picker: /설비사/, search: '설비사 검색', name: vendorRow.name, id: vendorRow.id },
  { endpoint: 'models', kind: 'software', picker: /모델/, search: '모델 검색', name: modelRow.name, id: modelRow.id },
  { endpoint: 'processes', kind: 'model', picker: /공정/, search: '공정 검색', name: 'Etch', id: 'p1' },
])('$endpoint chosen name', ({ endpoint, kind, picker, search, name, id }) => {
  it.each([['forbidden', '이 Scope에 접근 권한이 없습니다'], ['too_large', '조회 범위가 너무 큽니다']] as const)('drops the old name and option on %s without clearing the form', async (outcome, title) => {
    overrideRead = req => {
      const params = req.params as Params;
      if (req.endpoint !== `logKnowledge.${endpoint}` || params.pageSize !== 50) return undefined;
      return params.q ? { ...ok(null), outcome } : ok({ rows: [{ id, name, code: id, active: true }], total: 1 });
    };
    onTestFinished(() => { overrideRead = undefined; });
    mount(`&tab=${kind}&focus=new`);
    const panel = within(await screen.findByRole('complementary', { name: '상세 패널' }, slow));
    const nameField = panel.getByRole('textbox', { name: /이름/ });
    fireEvent.change(nameField, { target: { value: '입력 유지' } });
    fireEvent.click(panel.getByRole(endpoint === 'processes' ? 'button' : 'combobox', { name: picker }));
    fireEvent.click(await screen.findByRole('option', { name }, slow));
    await waitFor(() => expect(panel.getByText(name)).toBeTruthy(), slow);
    if (!screen.queryByPlaceholderText(search)) fireEvent.click(panel.getByRole(endpoint === 'processes' ? 'button' : 'combobox', { name: picker }));
    fireEvent.change(await screen.findByPlaceholderText(search), { target: { value: 'refused' } });
    await panel.findByText(title, {}, slow);
    expect(panel.queryByText(name)).toBeNull();
    expect(screen.queryByRole('option', { name })).toBeNull();
    expect(panel.getByText(shortId(id))).toBeTruthy();
    expect((nameField as HTMLInputElement).value).toBe('입력 유지');
    expect(panel.queryByRole('button', { name: '다시 시도' })).toBeNull();
  }, 30_000);
});

it('shows the SW tab read outcome at the SW list', async () => {
  overrideRead = req => req.endpoint === 'logKnowledge.softwareVersions' && (req.params as Params).pageSize === 20
    ? { ...ok(null), outcome: 'too_large' } : undefined;
  onTestFinished(() => { overrideRead = undefined; });
  mount(`&tab=model${activeOnly()}&focus=${modelRow.id}`);
  const tabs = within(await screen.findByRole('tablist', { name: '상세 탭' }, slow));
  const tab = tabs.getByRole('tab', { name: 'SW 버전' });
  fireEvent.mouseDown(tab);
  fireEvent.click(tab);
  await waitFor(() => expect(tab.getAttribute('aria-selected')).toBe('true'), slow);
  expect(await screen.findByText('조회 범위가 너무 큽니다', {}, slow)).toBeTruthy();
  expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
}, 30_000);
