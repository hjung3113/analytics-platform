import type { ReactNode } from 'react';
import { useLayoutEffect, useRef, useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry, usePlatform } from '@ap/kernel';
// eslint-disable-next-line no-restricted-imports -- the test stands in for the shell, which asks before a move that loses a draft
import { useLeaveRequest } from '@ap/kernel/host';
import { memoryStorage, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { groupId, type ApiResponse, type PlatformAdapter } from '@ap/contracts';
import * as components from '@ap/components';
import { manifests } from '../index';
import { MANAGE_PERMISSION, type ItemRow, type Quest, type QuestSearchPage, type QuestSearchParams } from '../endpoints';
import ImprovementItems from './ImprovementItems';
import ImprovementDetail from './ImprovementDetail';
import { QuestPicker, QuestReference } from './QuestReference';
import { CreateDrawer } from './CreateDrawer';
const row: ItemRow = { id: '13280000-0000-4000-8000-000000000001', itemNo: 1, problem: 'test problem', action: null, actionDate: null, status: 'open', assignee: null, quest: { id: 'Q1', titleSnapshot: 'saved Quest title' }, origin: { menuId: 'improvement-items', context: { from: '2026-11-01T00:00', to: '2026-11-05T00:00' } }, targets: [], effectResult: null, effectNote: null, effectCompareLink: null, dropReason: null, version: '1', createdAt: '2026-11-05T00:00:00Z', updatedAt: '2026-11-05T00:00:00Z', createdBy: 'admin', updatedBy: 'admin' };
const registry = createRegistry({ spaces: [testSpace({ homeMenuId: 'test-home' })], menus: [...manifests, { ...manifests[0]!, id: 'drill-source', path: '/drill-source', primary: false, pageKeys: ['drillEquipment'], contextResetKeys: [], hiddenPageKeys: [], repeatedPageKeys: [], subjectPageKeys: { equipment: 'drillEquipment' } }, { ...manifests[0]!, id: 'test-home', path: '/test-home', group: groupId('test'), primary: true }, { ...manifests[0]!, id: 'cycle-time', path: '/cycle-time', primary: false, label: { ko: '사이클타임 상세', en: 'Cycle time detail' } }], groups: [{ id: groupId('test'), label: { ko: '테스트', en: 'Test' }, icon: manifests[0]!.icon, space: testSpace().id }, { id: groupId('improvementItems'), label: { ko: '개선 아이템', en: 'Improvement items' }, icon: manifests[0]!.icon, space: null }], permissions: [MANAGE_PERMISSION] });
function response<T>(data: T | null, outcome: ApiResponse<T>['outcome'] = 'ok'): ApiResponse<T> { return { outcome, data, assessments: [], trust: null, correlationId: 'fixture' }; }
type QuestAnswer = (params: { id: string }) => Promise<ApiResponse<Quest | null>>;
type SearchAnswer = (params: QuestSearchParams) => Promise<ApiResponse<QuestSearchPage>>;
function mount({ detail = false, outcome = 'ok', loading = false, allowed = true, overrides = {}, quest, search, children, url }: { quest?: QuestAnswer; search?: SearchAnswer; children?: ReactNode; url?: string; detail?: boolean; outcome?: ApiResponse<unknown>['outcome']; loading?: boolean; allowed?: boolean; overrides?: Partial<PlatformAdapter> } = {}) {
  window.history.replaceState(null, '', url ?? (detail ? '/improvement-items/13280000-0000-4000-8000-000000000001?v=1&scopeId=MEM' : '/improvement-items?v=1&scopeId=MEM&view=all&q=retained'));
  const session = testSession(allowed ? ['platform:view', MANAGE_PERMISSION] : ['platform:view']);
  const api = testAdapter({ session: () => session,
    menuQuery: vi.fn(async r => r.endpoint === 'improvement.quest' ? (quest ? quest(r.params as { id: string }) : response(null)) : r.endpoint === 'improvement.questSearch' ? (search ? search(r.params as QuestSearchParams) : response({ supported: false, items: [], page: (r.params as QuestSearchParams).page, hasMore: false })) : loading ? new Promise<ApiResponse<unknown>>(() => {}) : response(outcome !== 'ok' ? null : r.endpoint === 'improvement.itemDetail' ? row : { rows: r.endpoint === 'improvement.items' ? [row] : [], total: r.endpoint === 'improvement.items' ? 1 : 0 }, outcome)),
    ...overrides,
  });
  render(<I18nProvider><PlatformProvider adapter={api} registry={registry}>{children ?? (detail ? <ImprovementDetail /> : <ImprovementItems />)}</PlatformProvider></I18nProvider>);
  return api;
}
/** The list at its own address only, as the router draws it: a saved item moves to its detail. */
function ListRoute() { return usePlatform().pathname === '/improvement-items' ? <ImprovementItems /> : null; }
/** What a screen reader reads after the name of an input. */
const describedText = (input: HTMLElement) => (input.getAttribute('aria-describedby') ?? '').split(' ').map(id => document.getElementById(id)?.textContent ?? '').join(' ');
beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
describe('improvement screens', () => {
  it('uses the small page action with a leading plus to leave an improvement item', () => {
    mount();
    const action = screen.getByRole('button', { name: '개선 아이템 남기기' });
    expect.soft(action.classList.contains('h-8')).toBe(true);
    expect.soft(action.firstElementChild?.matches('svg.lucide-plus.size-3\\.5[aria-hidden="true"]')).toBe(true);
  });

  it('retains search, filters and enabled create on an empty list', async () => {
    mount({ outcome: 'empty' });
    await screen.findByText('조건에 맞는 결과가 없습니다');
    expect((screen.getByPlaceholderText('문제·조치 검색') as HTMLInputElement).value).toBe('retained');
    expect(screen.getByRole('button', { name: '조건 지우기' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: '내 담당' })).toBeTruthy();
    expect((screen.getByRole('button', { name: '개선 아이템 남기기' }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: '조건 지우기' }));
    await waitFor(() => expect((screen.getByPlaceholderText('문제·조치 검색') as HTMLInputElement).value).toBe(''));
    expect(window.location.search).toContain('view=all');
  });
  it.each(['loading', 'error', 'forbidden', 'empty'] as const)('renders list %s without losing its search', async state => {
    mount({ loading: state === 'loading', outcome: state === 'loading' ? 'ok' : state });
    await waitFor(() => expect(screen.getByPlaceholderText('문제·조치 검색')).toBeTruthy());
    if (state === 'loading') expect(screen.getAllByRole('status').length).toBeGreaterThan(0);
    else await waitFor(() => expect(document.body.textContent).toContain(state === 'error' ? '데이터를 불러오지 못했습니다' : state === 'forbidden' ? '권한' : '조건에 맞는 결과가 없습니다'));
  });
  it.each(['loading', 'error', 'forbidden', 'empty'] as const)('renders detail %s with a way back', async state => {
    mount({ detail: true, loading: state === 'loading', outcome: state === 'loading' ? 'ok' : state });
    expect(screen.getByRole('link', { name: '목록' })).toBeTruthy();
    await waitFor(() => expect(document.body.textContent).toContain(state === 'loading' ? '불러오는 중' : state === 'error' ? '데이터를 불러오지 못했습니다' : state === 'forbidden' ? '권한' : '조건에 맞는 결과가 없습니다'));
  });
  it('shows both KST analysis endpoints, the Quest snapshot on failure, and the missing action date reason', async () => {
    mount({ detail: true, quest: async () => response<Quest | null>(null, 'error') });
    await screen.findByText('test problem');
    await screen.findByText('지금 확인할 수 없음');
    expect(screen.getByText('saved Quest title')).toBeTruthy();
    expect(screen.getByText('2026-11-01 00:00 – 2026-11-05 00:00 KST')).toBeTruthy();
    expect(screen.getByText('조치일을 기록하면 전후 비교를 열 수 있습니다.')).toBeTruthy();
  });
  it('requires confirmation, retains draft on conflict, and never retries with an unseen version', async () => {
    const action = vi.fn(async () => ({ outcome: 'conflict' as const, data: null, version: '2', fieldErrors: [], replayed: false, correlationId: 'c' }));
    mount({ detail: true, overrides: { menuAction: action } });
    fireEvent.click(await screen.findByRole('button', { name: '조치 중' }));
    expect(action).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('조치 · 필수'), { target: { value: 'repair' } });
    fireEvent.click(screen.getByRole('button', { name: '상태 변경 확인' }));
    await screen.findByText('다른 사람이 먼저 고쳤습니다. 입력을 보관했습니다. 최신 내용을 확인한 뒤 다시 시도하세요.');
    expect(action).toHaveBeenCalledTimes(1);
    expect((screen.getByLabelText('조치 · 필수') as HTMLTextAreaElement).value).toBe('repair');
  });
  it('keeps denied creation separate from no-match and refuses blank problem before sending', async () => {
    const action = vi.fn();
    mount({ overrides: { menuAction: action } });
    fireEvent.click(screen.getByRole('button', { name: '개선 아이템 남기기' }));
    await screen.findByRole('dialog');
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    expect(action).not.toHaveBeenCalled();
    // The fix round adds field-level alerts next to the umbrella one, so assert across all of them.
    expect(screen.getAllByRole('alert').some(a => a.textContent!.includes('문제'))).toBe(true);
  });
  it('creates with the source menu and Context in separate fields', async () => {
    const action = vi.fn(async () => ({ outcome: 'ok' as const, data: { itemId: row.id, itemNo: 1, version: '1' }, version: null, fieldErrors: [], replayed: false, correlationId: 'c' }));
    mount({ url: '/improvement-items?v=1&scopeId=MEM&view=all&focus=new&origin=improvement-items&from=2026-11-01T00:00:00&to=2026-11-05T00:00:00', overrides: { menuAction: action }, children: <ListRoute /> });
    await screen.findByRole('dialog');
    expect(screen.getByText('분석에서 가져온 Context')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('문제 · 필수'), { target: { value: 'recorded problem' } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(action).toHaveBeenCalledWith(expect.objectContaining({ action: 'improvement.itemCreate', input: expect.objectContaining({ problem: 'recorded problem', origin: expect.objectContaining({ menuId: 'improvement-items', context: expect.objectContaining({ scopeId: 'MEM' }) }) }) })));
  });
  it('does not offer creation without improvement.manage', async () => {
    mount({ allowed: false });
    await screen.findByText('개선 아이템을 만들거나 상태를 바꾸려면 개선 아이템 관리 권한이 필요합니다.');
    expect(screen.queryByRole('button', { name: '개선 아이템 남기기' })).toBeNull();
  });
});

describe('saved views and Quest adapter outcomes', () => {
  it('sends restored arbitrary Quest and source filters through the table model', async () => {
    const api = mount({ url: '/improvement-items?v=1&scopeId=MEM&view=all&filter=questId:in:Q-123&filter=origin:in:cycle-time' });
    await waitFor(() => expect(api.menuQuery).toHaveBeenCalledWith(expect.objectContaining({ params: expect.objectContaining({ filters: [{ id: 'questId', op: 'in', value: ['Q-123'] }, { id: 'origin', op: 'in', value: ['cycle-time'] }] }) }), expect.anything()));
  });
  it('switches saved views using the same table filter wire model', async () => {
    const api = mount();
    await screen.findByRole('tab', { name: '내 담당' });
    fireEvent.mouseDown(screen.getByRole('tab', { name: '내 담당' }), { button: 0, ctrlKey: false });
    await waitFor(() => expect(api.menuQuery).toHaveBeenCalledWith(expect.objectContaining({ params: expect.objectContaining({ filters: [{ id: 'assignee', op: 'in', value: ['me'] }, { id: 'status', op: 'notIn', value: ['verified', 'dropped'] }] }) }), expect.anything()));
    fireEvent.mouseDown(screen.getByRole('tab', { name: '과제(Quest) 미연결' }), { button: 0, ctrlKey: false });
    await waitFor(() => expect(api.menuQuery).toHaveBeenCalledWith(expect.objectContaining({ params: expect.objectContaining({ filters: [{ id: 'questLinked', op: 'in', value: ['false'] }] }) }), expect.anything()));
  });
  it.each(['ok', 'empty', 'error', 'forbidden'] as const)('renders actual Quest %s with no invented link', async outcome => {
    mount({ quest: async () => response<Quest | null>(outcome === 'ok' ? { id: 'Q1', title: 'current title', status: 'Active' } : null, outcome), children: <QuestReference id="Q1" snapshot="stored title" /> });
    await screen.findByText(outcome === 'ok' ? 'current title' : outcome === 'empty' ? 'BRAVO에서 확인되지 않음' : outcome === 'forbidden' ? '과제(Quest)를 볼 권한이 없습니다.' : '지금 확인할 수 없음');
    expect(screen.getByText(outcome === 'ok' ? 'current title' : 'stored title')).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
  });
  it('falls back to direct ID when search is unsupported and selects a verified Quest', async () => {
    const select = vi.fn();
    mount({ search: async () => response({ supported: false, items: [], page: 0, hasMore: false }), quest: async ({ id }) => response<Quest | null>({ id, title: 'picked title', status: 'Active' }), children: <QuestPicker selected={null} onSelect={select} /> });
    fireEvent.change(await screen.findByLabelText('과제(Quest) ID 직접 입력'), { target: { value: 'Q1' } });
    fireEvent.click(screen.getByRole('button', { name: '과제(Quest) 확인' }));
    await waitFor(() => expect(select).toHaveBeenCalledWith({ id: 'Q1', title: 'picked title' }));
  });
  it('can return to search after the unsupported-search fallback', async () => {
    mount({ search: async input => response({ supported: input.query !== 'Q-NOSEARCH', items: [], page: 0, hasMore: false }), children: <QuestPicker selected={null} onSelect={() => {}} /> });
    const search = await screen.findByRole('searchbox', { name: '과제(Quest) 제목 또는 ID 검색' });
    fireEvent.change(search, { target: { value: 'Q-NOSEARCH' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    await screen.findByLabelText('과제(Quest) ID 직접 입력');
    fireEvent.click(screen.getByRole('button', { name: '과제(Quest) 제목 또는 ID 검색' }));
    await screen.findByRole('searchbox', { name: '과제(Quest) 제목 또는 ID 검색' });
  });
  it('refuses a stale Quest lookup after the ID changes', async () => {
    let complete!: (r: ApiResponse<Quest | null>) => void;
    const select = vi.fn();
    mount({ search: async () => response({ supported: false, items: [], page: 0, hasMore: false }), quest: () => new Promise(resolve => { complete = resolve; }), children: <QuestPicker selected={null} onSelect={select} /> });
    const input = await screen.findByLabelText('과제(Quest) ID 직접 입력');
    fireEvent.change(input, { target: { value: 'Q1' } });
    fireEvent.click(screen.getByRole('button', { name: '과제(Quest) 확인' }));
    fireEvent.change(input, { target: { value: 'Q2' } });
    complete(response({ id: 'Q1', title: 'stale', status: 'Active' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '과제(Quest) 확인' })).toBeTruthy());
    expect(select).not.toHaveBeenCalled();
  });
  it('refuses a Quest lookup that lands after the session revision changed', async () => {
    let complete!: (r: ApiResponse<Quest | null>) => void;
    const listeners = new Set<() => void>();
    const select = vi.fn();
    mount({ overrides: { subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; } }, search: async () => response({ supported: false, items: [], page: 0, hasMore: false }), quest: () => new Promise(resolve => { complete = resolve; }), children: <QuestPicker selected={null} onSelect={select} /> });
    fireEvent.change(await screen.findByLabelText('과제(Quest) ID 직접 입력'), { target: { value: 'Q1' } });
    fireEvent.click(screen.getByRole('button', { name: '과제(Quest) 확인' }));
    act(() => { listeners.forEach(l => l()); });
    complete(response({ id: 'Q1', title: 'stale', status: 'Active' }));
    await waitFor(() => expect((screen.getByRole('button', { name: '과제(Quest) 확인' }) as HTMLButtonElement).disabled).toBe(false));
    expect(select).not.toHaveBeenCalled();
  });
  it('shows a Quest BRAVO does not have (ok with null) as not found, next to the stored title', async () => {
    mount({ quest: async () => response<Quest | null>(null), children: <QuestReference id="Q404" snapshot="stored title" /> });
    await screen.findByText('BRAVO에서 확인되지 않음');
    expect(screen.getByText('stored title')).toBeTruthy();
  });
  it('keeps the result of a Quest row when a second row of the same id mounts and reads again', async () => {
    let calls = 0;
    const quest: QuestAnswer = async ({ id }) => ++calls === 1 ? response<Quest | null>({ id, title: 'current title', status: 'Active' }) : new Promise(() => {});
    function Twice() {
      const [second, setSecond] = useState(false);
      return <><div data-testid="first"><QuestReference id="Q1" snapshot="stored title" /></div><button type="button" onClick={() => setSecond(true)}>more</button>{second && <div data-testid="second"><QuestReference id="Q1" snapshot="stored title" /></div>}</>;
    }
    mount({ quest, children: <Twice /> });
    const first = screen.getByTestId('first');
    await within(first).findByText('Active');
    fireEvent.click(screen.getByRole('button', { name: 'more' }));
    await screen.findByTestId('second');
    expect(within(first).queryByText('불러오는 중')).toBeNull();
    expect(within(first).getByText('current title')).toBeTruthy();
  });
  it('reads again on a repeat press of the same ID after an unavailable answer, and selects the Quest', async () => {
    let calls = 0;
    const quest = vi.fn<QuestAnswer>(async ({ id }) => ++calls === 1 ? response<Quest | null>(null, 'error') : response<Quest | null>({ id, title: 'picked title', status: 'Active' }));
    const select = vi.fn();
    mount({ quest, children: <QuestPicker selected={null} onSelect={select} /> });
    fireEvent.change(await screen.findByLabelText('과제(Quest) ID 직접 입력'), { target: { value: 'Q1' } });
    fireEvent.click(screen.getByRole('button', { name: '과제(Quest) 확인' }));
    await screen.findByText('지금 확인할 수 없음');
    expect(select).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '과제(Quest) 확인' }));
    await waitFor(() => expect(select).toHaveBeenCalledWith({ id: 'Q1', title: 'picked title' }));
    expect(quest).toHaveBeenCalledTimes(2);
  });
  it('selects the Quest of an edited ID after a first lookup selected another', async () => {
    const select = vi.fn();
    mount({ quest: async ({ id }) => response<Quest | null>({ id, title: `title ${id}`, status: 'Active' }), children: <QuestPicker selected={null} onSelect={select} /> });
    const input = await screen.findByLabelText('과제(Quest) ID 직접 입력');
    fireEvent.change(input, { target: { value: 'Q1' } });
    fireEvent.click(screen.getByRole('button', { name: '과제(Quest) 확인' }));
    await waitFor(() => expect(select).toHaveBeenCalledWith({ id: 'Q1', title: 'title Q1' }));
    fireEvent.change(input, { target: { value: 'Q2' } });
    fireEvent.click(screen.getByRole('button', { name: '과제(Quest) 확인' }));
    await waitFor(() => expect(select).toHaveBeenLastCalledWith({ id: 'Q2', title: 'title Q2' }));
  });
});

describe('fix round (1328 d)', () => {
  /** The vi.fn `menuQuery` the mount helper passes through `overrides`, shaped for call inspection. */
  type MenuQueryCalls = Array<[{ endpoint: string; params: { filters?: unknown[] } }]>;
  const createButton = () => screen.getByRole('button', { name: '개선 아이템 남기기' }) as HTMLButtonElement;
  const lastItemsParams = (api: { menuQuery: unknown }) => {
    const calls = (api.menuQuery as { mock: { calls: MenuQueryCalls } }).mock.calls;
    return calls.filter(([r]) => r.endpoint === 'improvement.items').at(-1)![0].params;
  };
  /** The `defaultPrevented` state after React's root handlers ran (a document bubble listener reads it last). */
  const enterDefaultPrevented = (box: HTMLElement) => {
    let prevented = false;
    const watcher = (event: KeyboardEvent) => { prevented = event.defaultPrevented; };
    document.addEventListener('keydown', watcher);
    fireEvent.keyDown(box, { key: 'Enter' });
    document.removeEventListener('keydown', watcher);
    return prevented;
  };
  const drawerUrl = '/improvement-items?v=1&scopeId=MEM&view=all&focus=new&origin=improvement-items&from=2026-11-01T00:00:00&to=2026-11-05T00:00:00';

  it('applies the analysis source filter from selectable values and offers no Quest ID editor (C1)', async () => {
    const api = mount({ url: '/improvement-items?v=1&scopeId=MEM&view=all' });
    await screen.findByRole('table', { name: '개선 아이템' });
    fireEvent.click(document.querySelector('[data-filter-add]')!);
    const add = await screen.findByRole('dialog', { name: '필터 추가' });
    expect(within(add).queryByRole('button', { name: '과제(Quest) ID' })).toBeNull();
    fireEvent.click(within(add).getByRole('button', { name: '분석 출처' }));
    const editor = await screen.findByRole('dialog', { name: '분석 출처' });
    fireEvent.click(within(editor).getByRole('checkbox', { name: '사이클타임 상세' }));
    fireEvent.click(within(editor).getByRole('button', { name: '적용' }));
    await waitFor(() => expect(lastItemsParams(api).filters).toEqual(expect.arrayContaining([{ id: 'origin', op: 'in', value: ['cycle-time'] }])));
  });
  it('applies and clears a Quest ID filter through its own entry (C1)', async () => {
    const api = mount({ url: '/improvement-items?v=1&scopeId=MEM&view=all' });
    const input = await screen.findByLabelText('과제(Quest) ID로 찾기');
    fireEvent.change(input, { target: { value: 'Q-123, Q-9' } });
    fireEvent.click(screen.getByRole('button', { name: '적용' }));
    await waitFor(() => expect(lastItemsParams(api).filters).toEqual(expect.arrayContaining([{ id: 'questId', op: 'in', value: ['Q-123', 'Q-9'] }])));
    fireEvent.change(screen.getByLabelText('과제(Quest) ID로 찾기'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: '적용' }));
    await waitFor(() => expect(lastItemsParams(api).filters).toBeUndefined());
  });
  it('puts the Quest ID entry in the table toolbar and applies it on Enter, ignoring an IME-composing Enter (#2306)', async () => {
    const api = mount({ url: '/improvement-items?v=1&scopeId=MEM&view=all' });
    const input = await screen.findByRole('textbox', { name: '과제(Quest) ID로 찾기' });
    expect(input.closest('[data-table-page-controls]')).not.toBeNull();
    expect(within(input.closest('[data-table-page-controls]') as HTMLElement).getByText('Quest ID')).toBeTruthy();
    fireEvent.change(input, { target: { value: 'Q-7' } });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
    await act(async () => { await Promise.resolve(); });
    expect(lastItemsParams(api).filters).toBeUndefined();
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(lastItemsParams(api).filters).toEqual(expect.arrayContaining([{ id: 'questId', op: 'in', value: ['Q-7'] }])));
  });
  it('keeps the no-permission note visible and moves only the static mine-view explanation behind ⓘ (#2306)', async () => {
    mount({ allowed: false, url: '/improvement-items?v=1&scopeId=MEM&view=mine' });
    expect((await screen.findByRole('note')).textContent).toBe('개선 아이템을 만들거나 상태를 바꾸려면 개선 아이템 관리 권한이 필요합니다.');
    const tip = await screen.findByRole('button', { name: '내 담당 설명' });
    expect(document.getElementById(tip.getAttribute('aria-describedby')!)!.textContent).toBe('담당: 나 · 효과 확인됨·취소 제외 · 조치 완료는 효과 확인까지 유지');
  });
  it('re-applies a restored Quest exclusion keeping its operator and IDs (C1)', async () => {
    const api = mount({ url: '/improvement-items?v=1&scopeId=MEM&view=all&filter=questId:notIn:Q-1' });
    const input = await screen.findByLabelText('과제(Quest) ID로 찾기') as HTMLInputElement;
    await waitFor(() => expect(lastItemsParams(api).filters).toEqual(expect.arrayContaining([{ id: 'questId', op: 'notIn', value: ['Q-1'] }])));
    expect(input.value).toBe('Q-1');
    fireEvent.change(input, { target: { value: 'Q-1, Q-2' } });
    fireEvent.click(screen.getByRole('button', { name: '적용' }));
    await waitFor(() => expect(lastItemsParams(api).filters).toEqual(expect.arrayContaining([{ id: 'questId', op: 'notIn', value: ['Q-1', 'Q-2'] }])));
  });
  it('keeps a cleared preset cleared across a refresh (C4)', async () => {
    const api = mount({ url: '/improvement-items?v=1&scopeId=MEM' });
    await waitFor(() => expect(lastItemsParams(api).filters).toEqual([{ id: 'assignee', op: 'in', value: ['me'] }, { id: 'status', op: 'notIn', value: ['verified', 'dropped'] }]));
    fireEvent.click(screen.getByRole('button', { name: '모두 지우기' }));
    await waitFor(() => expect(window.location.search).toContain('view=all'));
    expect(window.location.search).not.toContain('filter=');
    const again = mount({ url: `/improvement-items${window.location.search}` });
    await waitFor(() => expect((again.menuQuery as unknown as { mock: { calls: unknown[] } }).mock.calls.length).toBeGreaterThan(0));
    expect(lastItemsParams(again).filters).toBeUndefined();
  });
  it('does not submit creation on Enter in the Quest search and still commits the search (A2)', async () => {
    const search = vi.fn(async () => response({ supported: true, items: [], page: 0, hasMore: false }));
    const action = vi.fn(async () => ({ outcome: 'ok' as const, data: { itemId: row.id, itemNo: 1, version: '1' }, version: null, fieldErrors: [], replayed: false, correlationId: 'c' }));
    mount({ url: drawerUrl, overrides: { menuAction: action }, search });
    const box = await screen.findByRole('searchbox', { name: '과제(Quest) 제목 또는 ID 검색' });
    fireEvent.change(box, { target: { value: 'Q' } });
    expect(enterDefaultPrevented(box)).toBe(true);
    await waitFor(() => expect(search).toHaveBeenCalledWith(expect.objectContaining({ query: 'Q' })));
    expect(action).not.toHaveBeenCalled();
  });
  it('does not submit creation on Enter in the direct Quest ID entry and runs the lookup (A2)', async () => {
    const getQuest = vi.fn(async (_params: { id: string }) => response<Quest | null>({ id: 'Q1', title: 'picked', status: 'Active' }));
    const action = vi.fn();
    mount({ url: drawerUrl, overrides: { menuAction: action }, search: async () => response({ supported: false, items: [], page: 0, hasMore: false }), quest: getQuest });
    const input = await screen.findByLabelText('과제(Quest) ID 직접 입력');
    fireEvent.change(input, { target: { value: 'Q1' } });
    expect(enterDefaultPrevented(input)).toBe(true);
    await waitFor(() => expect(getQuest).toHaveBeenCalledWith({ id: 'Q1' }));
    expect(action).not.toHaveBeenCalled();
  });
  it('shows the problem guidance next to the field and focuses it on a failed save (A3)', async () => {
    const action = vi.fn();
    mount({ overrides: { menuAction: action } });
    fireEvent.click(await screen.findByRole('button', { name: '개선 아이템 남기기' }));
    await screen.findByRole('dialog');
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await screen.findByRole('alert');
    expect(describedText(screen.getByLabelText('문제 · 필수'))).toContain('문제를 입력하세요');
    expect((screen.getByLabelText('문제 · 필수') as HTMLTextAreaElement).getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(screen.getByLabelText('문제 · 필수'));
    expect(action).not.toHaveBeenCalled();
  });
  it('explains an unadded target draft and focuses the target key on a failed save (A3)', async () => {
    const action = vi.fn();
    // The no-source flow: without analysis Context the entered target must be added before saving.
    mount({ url: '/improvement-items?v=1&scopeId=MEM&view=all&focus=new', overrides: { menuAction: action } });
    await screen.findByRole('dialog');
    fireEvent.change(screen.getByLabelText('문제 · 필수'), { target: { value: 'recorded problem' } });
    fireEvent.change(screen.getByLabelText('외부 키'), { target: { value: 'EQ99' } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await screen.findByRole('alert');
    expect(describedText(screen.getByLabelText('외부 키'))).toContain('입력한 대상을 추가하세요');
    expect(document.activeElement).toBe(screen.getByLabelText('외부 키'));
    expect(action).not.toHaveBeenCalled();
  });
  it('returns focus to the create button on a clean close (UX1)', async () => {
    mount({ url: '/improvement-items?v=1&scopeId=MEM&view=all' });
    fireEvent.click(await screen.findByRole('button', { name: '개선 아이템 남기기' }));
    await screen.findByRole('dialog');
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(createButton()));
  });
  it('returns focus to the create button after the dirty-discard path (UX1)', async () => {
    mount({ url: '/improvement-items?v=1&scopeId=MEM&view=all' });
    fireEvent.click(await screen.findByRole('button', { name: '개선 아이템 남기기' }));
    await screen.findByRole('dialog');
    fireEvent.change(screen.getByLabelText('문제 · 필수'), { target: { value: 'draft' } });
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    fireEvent.click(await screen.findByRole('button', { name: '버리고 닫기' }));
    await waitFor(() => expect(document.activeElement).toBe(createButton()));
  });
  it('announces the drawer and discard close controls in English (UX3)', async () => {
    // The kernel owns web storage; the language preference goes through a storage instance like other screens' tests.
    const storage = memoryStorage();
    storage.setItem('platform:lang', 'en');
    vi.stubGlobal('localStorage', storage);
    mount({ url: drawerUrl });
    await screen.findByRole('dialog');
    expect(screen.getAllByRole('button', { name: 'Close' }).length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByRole('button', { name: '닫기' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Problem · Required'), { target: { value: 'draft' } });
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    const dialogs = await screen.findAllByRole('dialog');
    const discard = dialogs[dialogs.length - 1]!;
    expect(within(discard).getAllByRole('button', { name: 'Close' }).length).toBeGreaterThanOrEqual(1);
    fireEvent.click(within(discard).getByRole('button', { name: 'Discard and close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
  it('announces the status dialog close control in English (UX3)', async () => {
    const storage = memoryStorage();
    storage.setItem('platform:lang', 'en');
    vi.stubGlobal('localStorage', storage);
    mount({ detail: true });
    fireEvent.click(await screen.findByRole('button', { name: 'In progress' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getAllByRole('button', { name: 'Close' }).length).toBeGreaterThanOrEqual(1);
  });
});

describe('unsaved-edit guard (#1388)', () => {
  function Probe({ result }: { result: { leave: () => boolean } }) {
    const { navigate, linkTo } = usePlatform();
    result.leave = () => navigate(linkTo('test-home'));
    return null;
  }
  it('holds a leave while the create drawer has typed input and releases it once the input is cleared', async () => {
    const result = {} as { leave: () => boolean };
    mount({ outcome: 'empty', children: <><ImprovementItems /><Probe result={result} /></> });
    fireEvent.click(await screen.findByRole('button', { name: '개선 아이템 남기기' }));
    const problem = await screen.findByRole('textbox', { name: /문제/ });
    fireEvent.change(problem, { target: { value: 'typed problem' } });
    await waitFor(() => expect(result.leave()).toBe(false));
    fireEvent.change(problem, { target: { value: '' } });
    await waitFor(() => expect(result.leave()).toBe(true));
  });
  it('asks before Esc or Cancel drops typed status-move input (UX-4)', async () => {
    mount({ detail: true });
    fireEvent.click(await screen.findByRole('button', { name: '조치 중' }));
    fireEvent.change(screen.getByLabelText('조치 · 필수'), { target: { value: 'repair' } });
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    fireEvent.click(await screen.findByRole('button', { name: '계속 작성' }));
    expect((screen.getByLabelText('조치 · 필수') as HTMLTextAreaElement).value).toBe('repair');
    fireEvent.click(screen.getAllByRole('button', { name: '닫기' })[0]!);
    fireEvent.click(await screen.findByRole('button', { name: '버리고 닫기' }));
    await waitFor(() => expect(screen.queryByLabelText('조치 · 필수')).toBeNull());
  });
  it('holds a same-menu Back that only drops focus=new while the draft is typed (UX-1)', async () => {
    mount({ outcome: 'empty' });
    fireEvent.click(await screen.findByRole('button', { name: '개선 아이템 남기기' }));
    fireEvent.change(await screen.findByRole('textbox', { name: /문제/ }), { target: { value: 'back test' } });
    expect(new URLSearchParams(window.location.search).get('focus')).toBe('new');
    const popped = new Promise<void>(resolve => window.addEventListener('popstate', () => resolve(), { once: true }));
    window.history.back();
    await popped;
    // Let the guard's compensation run; without it the drawer would close and the draft vanish.
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(new URLSearchParams(window.location.search).get('focus')).toBe('new');
    expect((screen.getByRole('textbox', { name: /문제/ }) as HTMLTextAreaElement).value).toBe('back test');
  });
});


describe('preset view on re-entry (#2012)', () => {
  type MenuQueryCalls = Array<[{ endpoint: string; params: { filters?: unknown[] } }]>;
  const itemsCalls = (api: { menuQuery: unknown }) => (api.menuQuery as { mock: { calls: MenuQueryCalls } }).mock.calls.filter(([r]) => r.endpoint === 'improvement.items');
  const mine = [{ id: 'assignee', op: 'in', value: ['me'] }, { id: 'status', op: 'notIn', value: ['verified', 'dropped'] }];
  function Probe({ result }: { result: { enter: () => boolean } }) {
    const { navigate, linkTo } = usePlatform();
    result.enter = () => navigate(linkTo('improvement-items'));
    return null;
  }
  it('puts the «내 담당» preset back when the same menu is entered again without a remount', async () => {
    const result = {} as { enter: () => boolean };
    const api = mount({ url: '/improvement-items?v=1&scopeId=MEM&view=mine&filter=status:in:open', children: <><ImprovementItems /><Probe result={result} /></> });
    await waitFor(() => expect(itemsCalls(api).at(-1)?.[0].params.filters).toEqual([{ id: 'status', op: 'in', value: ['open'] }]));
    const before = itemsCalls(api).length;
    act(() => { expect(result.enter()).toBe(true); });
    // `filter` is a hidden page key (history state), so the request carries the proof, not the visible address.
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('view')).toBe('mine'));
    await waitFor(() => expect(itemsCalls(api).length).toBeGreaterThan(before));
    await waitFor(() => expect(itemsCalls(api).at(-1)?.[0].params.filters).toEqual(mine));
    // No request ever went out without the preset after the re-entry (no full-list flash).
    expect(itemsCalls(api).some(([r]) => r.params.filters === undefined)).toBe(false);
  }, 30_000);
  it('keeps an explicit view=all deep link unfiltered', async () => {
    const api = mount({ url: '/improvement-items?v=1&scopeId=MEM&view=all' });
    await waitFor(() => expect(itemsCalls(api).length).toBeGreaterThan(0));
    expect(itemsCalls(api).at(-1)![0].params.filters).toBeUndefined();
    expect(new URLSearchParams(window.location.search).get('view')).toBe('all');
  }, 30_000);
});

describe('owner-decided create drawer (#1408)', () => {
  const source = { menuId: 'improvement-items', context: { selection: ['EQ1'], roomNames: ['PHOTO'], metricId: 'catalog-id', metricVersion: '3', page: { q: 'source problem' } } };
  it('labels Selection and process separately and uses catalog and Registry names', async () => {
    const query = vi.fn(async (r: { endpoint: string }) => response(r.endpoint === 'improvement.questSearch' ? { supported: false, items: [], page: 0, hasMore: false } : { metric: { name: { ko: '실제 카탈로그 지표', en: 'Catalog metric' } } }));
    mount({ overrides: { menuQuery: query }, children: <CreateDrawer origin={source} onClose={() => {}} /> });
    const context = await screen.findByRole('region', { name: '분석에서 가져온 Context' });
    await within(context).findByText('실제 카탈로그 지표 · v3');
    expect(within(context).getByText('개선 아이템')).toBeTruthy();
    expect(within(context).getByText('설비 선택')).toBeTruthy();
    expect(within(context).getByText('공정')).toBeTruthy();
    expect(within(context).getByText('PHOTO')).toBeTruthy();
    expect(within(context).queryByText('대상')).toBeNull();
    expect(within(context).queryByText('catalog-id')).toBeNull();
    expect(query).toHaveBeenCalledWith({ endpoint: 'metrics.definition', context: {}, params: { metricId: 'catalog-id', version: '3' } }, expect.anything());
  });
  it('keeps problem, action, unified targets and Quest in order (UX-6)', async () => {
    mount({ children: <CreateDrawer origin={source} onClose={() => {}} /> });
    const problem = await screen.findByLabelText('문제 · 필수');
    const action = screen.getByLabelText('조치');
    const quest = screen.getByRole('region', { name: '과제(Quest)' });
    const targets = screen.getByRole('region', { name: '저장할 대상' });
    expect(problem.compareDocumentPosition(action) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(action.compareDocumentPosition(targets) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(targets.compareDocumentPosition(quest) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const toggle = within(targets).getByRole('button', { name: /대상 ·/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(within(targets).getByRole('textbox', { name: '외부 키' })).toBeTruthy();
    fireEvent.click(toggle);
    expect(screen.queryByRole('textbox', { name: '외부 키' })).toBeNull();
  });
  it('prefills removable target suggestions and saves their removal without changing Selection', async () => {
    const action = vi.fn(async () => ({ outcome: 'error' as const, data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'c' }));
    mount({ overrides: { menuAction: action }, children: <CreateDrawer origin={source} onClose={() => {}} /> });
    fireEvent.click(await screen.findByRole('button', { name: '설비 · EQ1 제거' }));
    expect(screen.queryByRole('button', { name: '설비 · EQ1 제거' })).toBeNull();
    fireEvent.change(screen.getByLabelText('문제 · 필수'), { target: { value: 'problem' } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(action).toHaveBeenCalledWith(expect.objectContaining({ input: expect.objectContaining({ targets: [], origin: expect.objectContaining({ context: expect.objectContaining({ selection: ['EQ1'] }) }) }) })));
  });
  it('shows per-kind help below an empty key field without placeholder examples', async () => {
    mount({ children: <CreateDrawer origin={null} onClose={() => {}} /> });
    const key = await screen.findByLabelText('외부 키');
    expect(key.getAttribute('placeholder')).toBeNull();
    expect(screen.getByText('EquipmentID를 그대로 입력')).toBeTruthy();
    fireEvent.click(screen.getByRole('combobox'));
    fireEvent.click(await screen.findByRole('option', { name: '공정' }));
    expect(screen.getByText('공정 이름, 예: PHOTO')).toBeTruthy();
    expect(screen.queryByText('EquipmentID를 그대로 입력')).toBeNull();
  });
  it('stores no source page keys when originPage is absent', async () => {
    const action = vi.fn(async () => ({ outcome: 'error' as const, data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'c' }));
    mount({ url: '/improvement-items?v=1&scopeId=MEM&view=all&q=source&focus=new&origin=improvement-items', overrides: { menuAction: action } });
    fireEvent.change(await screen.findByLabelText('문제 · 필수'), { target: { value: 'problem' } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(action).toHaveBeenCalledWith(expect.objectContaining({ input: expect.objectContaining({ origin: expect.objectContaining({ context: expect.objectContaining({ page: {} }) }) }) })));
  });
  it('shows readable detail fallbacks and restores the saved page keys', async () => {
    const saved = { ...row, origin: { ...source, context: { ...source.context, metricId: 'unknown-id' } } };
    mount({ detail: true, overrides: { menuQuery: async r => response(r.endpoint === 'improvement.itemDetail' ? saved : r.endpoint === 'metrics.definition' ? { metric: null } : { rows: [], total: 0 }) } });
    await screen.findByText('test problem');
    expect(screen.getByText('알 수 없는 지표 · v3')).toBeTruthy();
    expect(screen.queryByText('unknown-id')).toBeNull();
    const href = screen.getByRole('link', { name: '분석 화면 열기' }).getAttribute('href')!;
    expect(new URL(href, window.location.origin).searchParams.get('q')).toBe('source problem');
  });
  it('retains a draft on Escape and lets the user resume editing', async () => {
    const close = vi.fn();
    mount({ children: <CreateDrawer origin={source} onClose={close} /> });
    fireEvent.change(await screen.findByLabelText('문제 · 필수'), { target: { value: 'draft' } });
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    fireEvent.click(await screen.findByRole('button', { name: '계속 작성' }));
    expect(close).not.toHaveBeenCalled();
    expect((screen.getByLabelText('문제 · 필수') as HTMLTextAreaElement).value).toBe('draft');
  });
});


it('opens a collapsed required target editor before focusing its invalid key (#1408)', async () => {
  mount({ children: <CreateDrawer origin={null} onClose={() => {}} /> });
  fireEvent.change(await screen.findByLabelText('문제 · 필수'), { target: { value: 'problem' } });
  fireEvent.click(screen.getByRole('button', { name: /대상 ·/ }));
  fireEvent.click(screen.getByRole('button', { name: '저장' }));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: '외부 키' })));
});


it('saves a declared-subject suggestion while retaining the original Selection (#1408, #1430)', async () => {
  const action = vi.fn(async () => ({ outcome: 'error' as const, data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'c' }));
  const origin = { menuId: 'drill-source', context: { selection: ['EQ1'], page: { drillEquipment: 'EQ2' } } };
  mount({ overrides: { menuAction: action }, children: <CreateDrawer origin={origin} onClose={() => {}} /> });
  expect(await screen.findByRole('button', { name: '설비 · EQ2 제거' })).toBeTruthy();
  expect(within(screen.getByRole('region', { name: '분석에서 가져온 Context' })).getByText('EQ1')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('문제 · 필수'), { target: { value: 'problem' } });
  fireEvent.click(screen.getByRole('button', { name: '저장' }));
  await waitFor(() => expect(action).toHaveBeenCalledWith(expect.objectContaining({ input: expect.objectContaining({ targets: [{ kind: 'equipment', externalKey: 'EQ2', displayName: 'EQ2' }], origin }) })));
});

it('uses neutral names when the menu is retired and the metric catalog fails (#1408)', async () => {
  mount({ overrides: { menuQuery: async () => response(null, 'error') }, children: <CreateDrawer origin={{ menuId: 'retired-menu-id', context: { metricId: 'retired-metric-id' } }} onClose={() => {}} /> });
  const context = await screen.findByRole('region', { name: '분석에서 가져온 Context' });
  expect(within(context).getByText('알 수 없는 분석 메뉴')).toBeTruthy();
  expect(within(context).getByText('알 수 없는 지표')).toBeTruthy();
  expect(within(context).queryByText('retired-menu-id')).toBeNull();
  expect(within(context).queryByText('retired-metric-id')).toBeNull();
  expect(within(context).queryByRole('link')).toBeNull();
});


  it('keeps automatic target suggestions within the existing 50-target input limit (#1408)', async () => {
    const selection = Array.from({ length: 51 }, (_, i) => `EQ${i + 1}`);
    mount({ children: <CreateDrawer origin={{ menuId: 'improvement-items', context: { selection } }} onClose={() => {}} /> });
    const targets = await screen.findByRole('region', { name: '저장할 대상' });
    expect(within(targets).getAllByRole('button', { name: /EQ[0-9]+ 제거/ })).toHaveLength(50);
    expect(within(targets).getByText('설비 선택 중 처음 50개를 대상으로 제안했습니다. 필요 없는 대상은 제거하세요.')).toBeTruthy();
  });

  it('moves target removal focus to next, previous without expanding, then expands and focuses key on the only target (#5063)', async () => {
    mount({ children: <CreateDrawer origin={{ menuId: 'improvement-items', context: { selection: ['EQ1', 'EQ2', 'EQ3'] } }} onClose={() => {}} /> });
    const targets = await screen.findByRole('region', { name: '저장할 대상' });
    const toggle = within(targets).getByRole('button', { name: /대상 ·/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');

    const eq2 = within(targets).getByRole('button', { name: '설비 · EQ2 제거' });
    eq2.focus();
    fireEvent.click(eq2);
    expect(document.activeElement).toBe(within(targets).getByRole('button', { name: '설비 · EQ3 제거' }));
    expect(toggle.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(document.activeElement as HTMLElement);
    expect(document.activeElement).toBe(within(targets).getByRole('button', { name: '설비 · EQ1 제거' }));
    expect(toggle.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(document.activeElement as HTMLElement);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(within(targets).getByRole('textbox', { name: '외부 키' }));
  });


describe('review fixes (#1408 round 2)', () => {
  it('separates the source focus/tab from the create focus between different menus', async () => {
    const source = { ...manifests[0]!, id: 'equipment-master', path: '/equipment-master', label: { ko: '설비 마스터', en: 'Equipment master' }, pageKeys: ['focus', 'tab'], contextResetKeys: [], primary: false, hiddenPageKeys: [], repeatedPageKeys: [] };
    const localRegistry = createRegistry({ spaces: registry.spaces, menus: [...registry.menus, source], groups: registry.groups, permissions: [MANAGE_PERMISSION] });
    const sourcePage = JSON.stringify({ focus: 'EQ1', tab: 'validity' });
    window.history.replaceState(null, '', `/improvement-items?v=1&view=all&focus=new&origin=equipment-master&originPage=${encodeURIComponent(sourcePage)}`);
    const action = vi.fn(async () => ({ outcome: 'error' as const, data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'c' }));
    const session = testSession(['platform:view', MANAGE_PERMISSION]);
    const api = testAdapter({ session: () => session, menuAction: action });
    render(<I18nProvider><PlatformProvider adapter={api} registry={localRegistry}><ImprovementItems /></PlatformProvider></I18nProvider>);
    const drawer = await screen.findByRole('dialog');
    const href = within(drawer).getByRole('link', { name: '분석 화면 열기' }).getAttribute('href')!;
    expect(new URL(href, window.location.origin).searchParams.get('focus')).toBe('EQ1');
    expect(new URL(href, window.location.origin).searchParams.get('tab')).toBe('validity');
    fireEvent.change(within(drawer).getByLabelText('문제 · 필수'), { target: { value: 'problem' } });
    fireEvent.click(within(drawer).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(action).toHaveBeenCalledWith(expect.objectContaining({ input: expect.objectContaining({ origin: expect.objectContaining({ menuId: 'equipment-master', context: expect.objectContaining({ page: { focus: 'EQ1', tab: 'validity' } }) }) }) })));
    expect(new URLSearchParams(window.location.search).get('focus')).toBe('new');
  });
  it('blocks an oversized origin and preserves problem, action, Quest and targets after removing it', async () => {
    const action = vi.fn(async () => ({ outcome: 'error' as const, data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'c' }));
    const origin = { menuId: 'improvement-items', context: { selection: ['EQ1'], page: { q: '한'.repeat(3000) } } };
    mount({ overrides: { menuAction: action }, search: async () => response({ supported: true, items: [{ id: 'Q-1', title: 'Chosen Quest', status: 'Open' }], page: 0, hasMore: false }), children: <CreateDrawer origin={origin} onClose={() => {}} /> });
    fireEvent.change(await screen.findByLabelText('문제 · 필수'), { target: { value: 'draft problem' } });
    fireEvent.change(screen.getByLabelText('조치'), { target: { value: 'draft action' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Q-1 · Chosen Quest · Open' }));
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    expect(action).not.toHaveBeenCalled();
    expect(screen.getByText('분석 출처가 8KiB를 초과했습니다. 출처를 제외하고 저장할 수 있습니다. 입력한 내용은 유지됩니다.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '분석 출처 제외' }));
    expect((screen.getByLabelText('문제 · 필수') as HTMLTextAreaElement).value).toBe('draft problem');
    expect((screen.getByLabelText('조치') as HTMLTextAreaElement).value).toBe('draft action');
    expect(screen.getByRole('button', { name: '설비 · EQ1 제거' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(action).toHaveBeenCalledWith(expect.objectContaining({ input: expect.objectContaining({ problem: 'draft problem', action: 'draft action', questId: 'Q-1', targets: [{ kind: 'equipment', externalKey: 'EQ1', displayName: 'EQ1' }], origin: null }) })));
  });
  it('displays server origin.context:too_long and offers recovery while retaining the draft', async () => {
    const action = vi.fn(async () => ({ outcome: 'invalid' as const, data: null, version: null, fieldErrors: [{ path: ['origin', 'context'], code: 'too_long' }], replayed: false, correlationId: 'c' }));
    mount({ overrides: { menuAction: action }, children: <CreateDrawer origin={{ menuId: 'improvement-items', context: {} }} onClose={() => {}} /> });
    fireEvent.change(await screen.findByLabelText('문제 · 필수'), { target: { value: 'draft' } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await screen.findByText('분석 출처가 8KiB를 초과했습니다. 출처를 제외하고 저장할 수 있습니다. 입력한 내용은 유지됩니다.');
    fireEvent.click(screen.getByRole('button', { name: '분석 출처 제외' }));
    expect((screen.getByLabelText('문제 · 필수') as HTMLTextAreaElement).value).toBe('draft');
    expect(screen.getByRole('textbox', { name: '외부 키' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    expect(describedText(screen.getByLabelText('외부 키'))).toContain('입력한 대상을 추가하세요');
  });
  it('keeps target removal before the result list when Quest has many long titles', async () => {
    mount({ search: async () => response({ supported: true, items: Array.from({ length: 10 }, (_, i) => ({ id: `Q-${i}`, title: '긴 과제 제목 '.repeat(50), status: 'Open' })), page: 0, hasMore: false }), children: <CreateDrawer origin={{ menuId: 'improvement-items', context: { selection: ['EQ1'] } }} onClose={() => {}} /> });
    const result = await screen.findByRole('button', { name: /^Q-0 ·/ });
    const remove = screen.getByRole('button', { name: '설비 · EQ1 제거' });
    expect(remove.compareDocumentPosition(result) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(remove);
    expect(screen.queryByRole('button', { name: '설비 · EQ1 제거' })).toBeNull();
  });
});

it('rejects a malformed separate source page and recovers by explicitly clearing the source', async () => {
  mount({ url: '/improvement-items?v=1&view=all&focus=new&origin=improvement-items&originPage=%7B' });
  await screen.findByText('분석 출처를 확인할 수 없습니다. 출처를 지우고 대상을 입력하세요.');
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '초기화' }));
  await screen.findByRole('dialog');
  expect(new URLSearchParams(window.location.search).has('originPage')).toBe(false);
  expect(new URLSearchParams(window.location.search).has('origin')).toBe(false);
  expect(screen.getByRole('textbox', { name: '외부 키' })).toBeTruthy();
});


describe('target presentation and unified editor (#1430)', () => {
  it.each(['ko', 'en'] as const)('shows a suggested equipment key once with its %s kind and removal label (UX-5)', async lang => {
    const storage = memoryStorage();
    storage.setItem('platform:lang', lang);
    vi.stubGlobal('localStorage', storage);
    mount({ children: <CreateDrawer origin={{ menuId: 'improvement-items', context: { selection: ['PHOTO0103'] } }} onClose={() => {}} /> });
    const targets = await screen.findByRole('region', { name: lang === 'ko' ? '저장할 대상' : 'Targets to save' });
    const label = `${lang === 'ko' ? '설비' : 'Equipment'} · PHOTO0103`;
    expect(within(targets).getByText(label)).toBeTruthy();
    expect(within(targets).queryByText(/PHOTO0103 · PHOTO0103/)).toBeNull();
    fireEvent.click(within(targets).getByRole('button', { name: `${label} ${lang === 'ko' ? '제거' : 'Remove'}` }));
    expect(within(targets).queryByText(label)).toBeNull();
  });
  it('opens the no-origin target controls inside the saved-target section before Quest (UX-6)', async () => {
    mount({ children: <CreateDrawer origin={null} onClose={() => {}} /> });
    const targets = await screen.findByRole('region', { name: '저장할 대상' });
    expect(screen.getAllByRole('region', { name: '저장할 대상' })).toHaveLength(1);
    expect(within(targets).getByRole('button', { name: /대상 ·/ }).getAttribute('aria-expanded')).toBe('true');
    expect(within(targets).getByLabelText('대상 종류')).toBeTruthy();
    expect(within(targets).getByLabelText('외부 키')).toBeTruthy();
    expect(within(targets).getByLabelText('표시 이름')).toBeTruthy();
    expect(within(targets).getByRole('button', { name: '대상 추가' })).toBeTruthy();
    expect(screen.getByLabelText('조치').compareDocumentPosition(targets) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(targets.compareDocumentPosition(screen.getByRole('region', { name: '과제(Quest)' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
  it('formats an added process with a distinct display name and key in the same section (UX-5/6)', async () => {
    mount({ children: <CreateDrawer origin={null} onClose={() => {}} /> });
    const targets = await screen.findByRole('region', { name: '저장할 대상' });
    fireEvent.click(within(targets).getByRole('combobox'));
    fireEvent.click(await screen.findByRole('option', { name: '공정' }));
    fireEvent.change(within(targets).getByLabelText('외부 키'), { target: { value: 'PHOTO' } });
    fireEvent.change(within(targets).getByLabelText('표시 이름'), { target: { value: 'Photo process' } });
    fireEvent.click(within(targets).getByRole('button', { name: '대상 추가' }));
    expect(within(targets).getByText('공정 · Photo process · PHOTO')).toBeTruthy();
    expect(within(targets).getByRole('button', { name: '공정 · Photo process · PHOTO 제거' })).toBeTruthy();
  });
  it.each(['ko', 'en'] as const)('uses %s kinds and deduplicated keys in detail selection and history (UX-5)', async lang => {
    const storage = memoryStorage();
    storage.setItem('platform:lang', lang);
    vi.stubGlobal('localStorage', storage);
    const saved: ItemRow = { ...row, targets: [{ kind: 'equipment', externalKey: 'EQ01', displayName: 'EQ01' }, { kind: 'process', externalKey: 'PHOTO', displayName: 'Photo process' }] };
    mount({ detail: true, overrides: { menuQuery: async r => response(r.endpoint === 'improvement.itemDetail' ? saved : { rows: [], total: 0 }) } });
    const equipment = `${lang === 'ko' ? '설비' : 'Equipment'} · EQ01`;
    const process = `${lang === 'ko' ? '공정' : 'Process'} · Photo process · PHOTO`;
    await screen.findByRole('button', { name: equipment });
    expect(screen.getByText(equipment, { selector: 'p' })).toBeTruthy();
    expect(screen.queryByText('EQ01 · EQ01')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: process }));
    expect(screen.getByText(process, { selector: 'p' })).toBeTruthy();
    expect(screen.getByRole('button', { name: process }).getAttribute('aria-pressed')).toBe('true');
  });
  it('shows the shared target format in the list column (UX-5)', async () => {
    // JSDOM has no layout; give the real table virtualizer a viewport in this test only.
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.getAttribute('role') === 'row' ? 32 : 420; });
    const saved: ItemRow = { ...row, targets: [{ kind: 'equipment', externalKey: 'EQ01', displayName: 'EQ01' }, { kind: 'process', externalKey: 'PHOTO', displayName: 'Photo process' }] };
    try {
      mount({ overrides: { menuQuery: async () => response({ rows: [saved], total: 1 }) } });
      expect(await screen.findByRole('cell', { name: '설비 · EQ01 · 공정 · Photo process · PHOTO' })).toBeTruthy();
    } finally { height.mockRestore(); }
  });
});

it('renders the Scope restriction in list and detail without target history or analysis links (#2076)', async () => {
  const saved = { ...row, restricted: true, origin: { menuId: 'improvement-items', context: {}, restricted: true }, targets: [{ kind: 'equipment' as const, externalKey: '', displayName: '' }] };
  mount({ detail: true, overrides: { menuQuery: async r => response(r.endpoint === 'improvement.itemDetail' ? saved : { rows: [], total: 0 }) } });
  await screen.findByText('test problem');
  expect(screen.getAllByText('출처 Site를 확인할 수 없거나 출처의 Site 또는 공정이 접근 범위 밖이라 대상과 분석 정보를 표시할 수 없습니다.')).toHaveLength(3);
  expect(screen.queryByRole('link', { name: '분석 화면 열기' })).toBeNull();
  expect(screen.queryByRole('button', { name: /^설비 ·/ })).toBeNull();
});

it('renders the restriction label in the list target cell (#2076)', async () => {
  const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.getAttribute('role') === 'row' ? 32 : 420; });
  try {
    mount({ overrides: { menuQuery: async () => response({ rows: [{ ...row, restricted: true, targets: [{ kind: 'process', externalKey: '', displayName: '' }] }], total: 1 }) } });
    expect(await screen.findByRole('cell', { name: '권한 밖' })).toBeTruthy();
  } finally { height.mockRestore(); }
});

it('explains unknown or inaccessible source Sites in English in all three detail sections (#2076 FIX2)', async () => {
  const storage = memoryStorage(); storage.setItem('platform:lang', 'en'); vi.stubGlobal('localStorage', storage);
  const saved = { ...row, restricted: true, origin: null, targets: [{ kind: 'equipment' as const, externalKey: '', displayName: '' }] };
  mount({ detail: true, overrides: { menuQuery: async r => response(r.endpoint === 'improvement.itemDetail' ? saved : { rows: [], total: 0 }) } });
  await screen.findByText('test problem');
  expect(screen.getAllByText('The source Site cannot be confirmed, or the source Site or process is outside your access scope, so targets and analysis information cannot be displayed.')).toHaveLength(3);
  expect(screen.queryByRole('link', { name: 'Open analysis' })).toBeNull();
});

it('explains a restricted saved comparison without claiming the targets are hidden (#2076 UX2)', async () => {
  const saved = { ...row, effectCompareRestricted: true, targets: [{ kind: 'equipment' as const, externalKey: 'EQ01', displayName: 'EQ01' }] };
  mount({ detail: true, overrides: { menuQuery: async r => response(r.endpoint === 'improvement.itemDetail' ? saved : { rows: [], total: 0 }) } });
  await screen.findByText('test problem');
  expect(screen.getByText('저장된 비교의 분석 조건이 접근 범위 밖이라 열 수 없습니다.')).toBeTruthy();
  expect(screen.queryByText(/대상과 분석 정보를 표시할 수 없습니다/)).toBeNull();
});

it.each([false, true])('normalizes an assigned person in the improvement screen (detail=%s)', async detail => {
  const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.getAttribute('role') === 'row' ? 32 : 420; });
  const assigned = { ...row, assignee: { id: 'synthetic-actor', displayName: 'synthetic-actor' } };
  mount({ detail, overrides: { menuQuery: async request => {
    if (request.endpoint === 'improvement.itemDetail') return response(assigned);
    if (request.endpoint === 'improvement.items') return response({ rows: [assigned], total: 1 });
    return response(null);
  } } });
  try {
    expect(await screen.findByText('이름 확인 불가')).toBeTruthy();
  } finally {
    height.mockRestore();
  }
});

it('normalizes an unusable improvement history actor snapshot', async () => {
  const actor = { id: 'synthetic-actor', displayName: 'synthetic-actor' };
  mount({ detail: true, overrides: { menuQuery: async request => {
    if (request.endpoint === 'improvement.itemDetail') return response(row);
    if (request.endpoint === 'improvement.itemEvents') return response({ rows: [{
      id: 'synthetic-event', eventType: 'assigned', actor, changes: {}, occurredAt: row.updatedAt,
    }], total: 1 });
    return response(null);
  } } });
  expect(await screen.findByText(/이름 확인 불가/)).toBeTruthy();
  expect(screen.queryByText(/synthetic-actor/)).toBeNull();
});

it('passes normalized assignee export values to the Improvement Items table without configuring a download', async () => {
  const table = vi.spyOn(components, 'PlatformDataTable');
  mount();
  try {
    await screen.findByRole('table', { name: '개선 아이템' });
    const props = table.mock.calls.at(-1)?.[0];
    expect(props?.export).toBeUndefined();
    const exportValue = props?.columns.find(column => column.id === 'assignee')?.exportValue;
    const id = '13280000-0000-4000-8000-000000000051';
    expect(exportValue?.({ ...row, assignee: { id, displayName: '  합성 담당자  ' } })).toBe('합성 담당자');
    expect(exportValue?.({ ...row, assignee: { id, displayName: '' } })).toBe('이름 확인 불가');
    expect(exportValue?.({ ...row, assignee: { id, displayName: id } })).toBe('이름 확인 불가');
  } finally {
    table.mockRestore();
  }
});

describe('stale menu declarations (#4459)', () => {
  const STALE = `declarations_stale: web sha256:${'a'.repeat(64)}, server sha256:${'b'.repeat(64)}`;
  const GUIDE = '화면과 서버의 버전이 다릅니다. 새로고침하세요. 문제가 계속되면 관리자에게 추적 번호를 전달하세요. 추적 번호: srv-9';
  const TITLE = '저장하지 못했습니다', RETRY = '다시 시도';
  const FAILED = '입력을 확인하거나 잠시 뒤 다시 시도하세요.';
  const refusal = (message?: string) => vi.fn(async (_request: { idempotencyKey: string }) => ({ outcome: 'error' as const, data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'srv-9', ...(message === undefined ? {} : { message }) }));
  const save = async (menuAction: ReturnType<typeof refusal>, screenName: 'create' | 'move') => {
    if (screenName === 'create') {
      mount({ overrides: { menuAction }, children: <CreateDrawer origin={{ menuId: 'improvement-items', context: { selection: ['EQ1'] } }} onClose={() => {}} /> });
      fireEvent.change(await screen.findByLabelText('문제 · 필수'), { target: { value: 'problem' } });
      fireEvent.click(screen.getByRole('button', { name: '저장' }));
    } else {
      mount({ detail: true, overrides: { menuAction } });
      fireEvent.click(await screen.findByRole('button', { name: '조치 중' }));
      fireEvent.change(screen.getByLabelText('조치 · 필수'), { target: { value: 'repair' } });
      fireEvent.click(screen.getByRole('button', { name: '상태 변경 확인' }));
    }
    return screen.findByRole('alert');
  };

  it.each(['create', 'move'] as const)('%s: a refused save names the version difference, the next step and the trace number, and keeps its retry', async screenName => {
    const menuAction = refusal(STALE);
    expect((await save(menuAction, screenName)).textContent).toBe(TITLE + GUIDE + RETRY);
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(menuAction).toHaveBeenCalledTimes(2));
    expect(menuAction.mock.calls[1]![0].idempotencyKey).toBe(menuAction.mock.calls[0]![0].idempotencyKey);
    expect((await screen.findByRole('alert')).textContent).toBe(TITLE + GUIDE + RETRY);
  });

  it.each(['create', 'move'] as const)('%s: the trace number has its own line at the size of the cause, inside the alert', async screenName => {
    const alert = await save(refusal(STALE), screenName);
    const trace = within(alert).getByText('추적 번호: srv-9');
    expect(trace.tagName).toBe('SPAN'); // phrasing content: the text of the alert is a <p>
    expect([...trace.classList]).toEqual(expect.arrayContaining(['block', 'text-xs']));
  });

  it.each([['create', undefined], ['create', 'handler_failed'], ['move', undefined], ['move', 'handler_failed']] as const)('%s: an error without a known cause (%s) keeps its text', async (screenName, message) => {
    expect((await save(refusal(message), screenName)).textContent).toBe(TITLE + FAILED + RETRY);
  });

  it('reports a stale answer to the metric name of an analysis source, whose label stays neutral', async () => {
    const reportClientError = vi.fn(async () => ({ accepted: true }));
    mount({
      overrides: { reportClientError, menuQuery: async request => request.endpoint === 'metrics.definition' ? { ...response(null, 'error'), message: STALE } : response({ supported: false, items: [], page: 0, hasMore: false }) },
      children: <CreateDrawer origin={{ menuId: 'improvement-items', context: { metricId: 'cycle' } }} onClose={() => {}} />,
    });
    await waitFor(() => expect(reportClientError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: 'declarations_stale', menuId: 'improvement-items' })));
    expect(screen.getByText('알 수 없는 지표')).toBeTruthy();
  });
});

describe('a failed save stays in view (#4784)', () => {
  const failed = () => vi.fn(async (_request: { idempotencyKey: string; input: unknown }) => ({ outcome: 'error' as const, data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'c' }));
  /** jsdom has no layout, so the structure is asserted: outside the area that scrolls the fields, directly above the buttons. */
  const expectAboveButtons = (alert: HTMLElement, recovery: string) => {
    const form = alert.closest('form')!;
    const fieldArea = [...form.children].find(part => part.contains(screen.getByLabelText('문제 · 필수')))!;
    const notice = [...form.children].find(part => part.contains(alert))!;
    const buttons = screen.getByRole('button', { name: '저장' }).parentElement!;
    expect(fieldArea.classList.contains('overflow-y-auto')).toBe(true);
    expect(fieldArea.contains(alert)).toBe(false);
    expect(notice.contains(screen.getByRole('button', { name: recovery }))).toBe(true);
    expect(notice.nextElementSibling === buttons).toBe(true);
    expect(buttons.classList.contains('shrink-0')).toBe(true);
  };

  it('shows the failure and its retry above the buttons, and the retry sends the unchanged draft', async () => {
    const menuAction = failed();
    mount({ overrides: { menuAction }, children: <CreateDrawer origin={{ menuId: 'improvement-items', context: { selection: ['EQ1'] } }} onClose={() => {}} /> });
    fireEvent.change(await screen.findByLabelText('문제 · 필수'), { target: { value: 'kept problem' } });
    fireEvent.change(screen.getByLabelText('조치'), { target: { value: 'kept action' } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    expectAboveButtons(await screen.findByRole('alert'), '다시 시도');
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(menuAction).toHaveBeenCalledTimes(2));
    expect(menuAction.mock.calls[1]![0].input).toEqual(menuAction.mock.calls[0]![0].input);
    expect((screen.getByLabelText('문제 · 필수') as HTMLTextAreaElement).value).toBe('kept problem');
    expect((screen.getByLabelText('조치') as HTMLTextAreaElement).value).toBe('kept action');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });

  it('shows an oversized analysis source and its way forward above the buttons', async () => {
    mount({ children: <CreateDrawer origin={{ menuId: 'improvement-items', context: { page: { q: '한'.repeat(3000) } } }} onClose={() => {}} /> });
    expectAboveButtons(await screen.findByRole('alert'), '분석 출처 제외');
  });
});

describe('zero rows name their reason (#4784)', () => {
  const NONE = '아직 남긴 개선 아이템이 없습니다';
  const NO_MATCH = '조건에 맞는 결과가 없습니다';
  const base = '/improvement-items?v=1&scopeId=MEM';
  /** The platform API answers zero rows with `ok`, not `empty`. */
  const zero = (extra: Partial<ApiResponse<unknown>> = {}) => ({ menuQuery: vi.fn(async () => ({ ...response({ rows: [], total: 0 }), ...extra })) }) as Partial<PlatformAdapter>;
  const createButtons = () => screen.queryAllByRole('button', { name: '개선 아이템 남기기' });

  it.each([
    ['the «내 담당» preset', '&view=mine'],
    ['a column filter', '&view=all&filter=status:in:open'],
    ['a search word', '&view=all&q=word'],
    ['a Quest ID', '&view=all&filter=questId:in:Q-1'],
  ])('with %s it says nothing matches and offers to clear the conditions', async (_name, query) => {
    mount({ url: base + query, overrides: zero() });
    await screen.findByText(NO_MATCH);
    expect(screen.queryByText(NONE)).toBeNull();
    expect(createButtons()).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '조건 지우기' }));
    await screen.findByText(NONE);
    expect(new URLSearchParams(window.location.search).get('view')).toBe('all');
    expect(new URLSearchParams(window.location.search).has('filter')).toBe(false);
    expect(new URLSearchParams(window.location.search).has('q')).toBe(false);
  });

  it('with no condition it says there is none yet and opens the create drawer', async () => {
    mount({ url: `${base}&view=all`, overrides: zero() });
    const title = await screen.findByText(NONE);
    expect(screen.getByText('분석에서 찾은 문제를 개선 아이템으로 남기세요.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '조건 지우기' })).toBeNull();
    expect(createButtons()).toHaveLength(2);
    fireEvent.click(createButtons().find(button => title.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING)!);
    await screen.findByRole('dialog', { name: '개선 아이템 남기기' });
  });

  it('without the permission it says there is none yet and neither offers nor suggests creating', async () => {
    mount({ url: `${base}&view=all`, allowed: false, overrides: zero() });
    await screen.findByText(NONE);
    expect(screen.queryByText('분석에서 찾은 문제를 개선 아이템으로 남기세요.')).toBeNull();
    expect(createButtons()).toHaveLength(0);
    expect(screen.queryByRole('button', { name: '조건 지우기' })).toBeNull();
  });

  it.each([
    ['failed', { outcome: 'error', data: null }, '데이터를 불러오지 못했습니다'],
    ['refused', { outcome: 'forbidden', data: null }, '권한'],
    ['partial', { assessments: [{ kind: 'coverage', state: 'confirmed', statusSource: 'upstream-routing', observedAt: '2026-12-01T00:00:00Z' }] }, '데이터를 불러오지 못했습니다'],
    ['unchecked', { assessments: [{ kind: 'coverage', state: 'unknown', reason: 'check_failed' }] }, '데이터를 불러오지 못했습니다'],
  ] as const)('a %s read never reads as none yet', async (_name, extra, text) => {
    mount({ url: `${base}&view=all`, overrides: zero(extra as unknown as Partial<ApiResponse<unknown>>) });
    await waitFor(() => expect(document.querySelector('.improvement-items-table')!.textContent).toContain(text));
    expect(screen.queryByText(NONE)).toBeNull();
    expect(createButtons()).toHaveLength(1);
  });

  it('says both states in English', async () => {
    const storage = memoryStorage();
    storage.setItem('platform:lang', 'en');
    vi.stubGlobal('localStorage', storage);
    mount({ url: `${base}&view=all&q=word`, overrides: zero() });
    await screen.findByText('No matching result');
    fireEvent.click(screen.getByRole('button', { name: 'Clear conditions' }));
    await screen.findByText('No improvement items yet');
    expect(screen.getByText('Record a problem you found in analysis as an improvement item.')).toBeTruthy();
  });
});

describe('the failure notice of a save (#4784)', () => {
  type Answer = Awaited<ReturnType<PlatformAdapter['menuAction']>>;
  const answer = (extra: Partial<Answer> = {}): Answer => ({ outcome: 'error', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'c', ...extra });
  const tooLarge = answer({ outcome: 'invalid', fieldErrors: [{ path: ['origin', 'context'], code: 'too_long' }] });
  const inLanguage = (lang: string) => { const storage = memoryStorage(); storage.setItem('platform:lang', lang); vi.stubGlobal('localStorage', storage); };
  const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
  const openCreate = async (menuAction: PlatformAdapter['menuAction'], context: Record<string, unknown> = { selection: ['EQ1'] }) => {
    mount({ overrides: { menuAction }, children: <CreateDrawer origin={{ menuId: 'improvement-items', context }} onClose={() => {}} /> });
    fireEvent.change(await screen.findByLabelText('문제 · 필수'), { target: { value: 'problem' } });
  };
  const press = (name: string) => { button(name).focus(); fireEvent.click(button(name)); };
  /** Answers each save by hand, so a test sees the time between the press and the answer. */
  const held = () => {
    const answers: Array<(value: Answer) => void> = [];
    return { menuAction: vi.fn(() => new Promise<Answer>(resolve => { answers.push(resolve); })), settle: (value: Answer) => act(async () => { answers.shift()!(value); }) };
  };

  it.each([
    ['ko', 'create', '저장 여부를 확인하지 못했습니다', '다시 시도하면 같은 요청을 보내 저장 여부를 확인합니다. 이미 저장됐어도 하나만 남습니다. 확인될 때까지 입력은 고칠 수 없습니다.'],
    ['en', 'create', 'Save outcome is unknown', 'Try again resends the same request to confirm it. Only one item is kept even if it was already saved. The input stays locked until then.'],
    ['ko', 'move', '저장 여부를 확인하지 못했습니다', '다시 시도하면 같은 요청을 보내 저장 여부를 확인합니다. 확인될 때까지 입력은 고칠 수 없습니다.'],
    ['en', 'move', 'Save outcome is unknown', 'Try again resends the same request to confirm it. The input stays locked until then.'],
  ])('%s %s: an unknown outcome never says the save failed', async (lang, screenName, title, body) => {
    inLanguage(lang);
    const en = lang === 'en', menuAction = async () => answer({ outcome: 'unknown' });
    if (screenName === 'create') {
      mount({ overrides: { menuAction }, children: <CreateDrawer origin={{ menuId: 'improvement-items', context: { selection: ['EQ1'] } }} onClose={() => {}} /> });
      fireEvent.change(await screen.findByLabelText(en ? 'Problem · Required' : '문제 · 필수'), { target: { value: 'problem' } });
      fireEvent.click(button(en ? 'Save' : '저장'));
    } else {
      mount({ detail: true, overrides: { menuAction } });
      fireEvent.click(await screen.findByRole('button', { name: en ? 'In progress' : '조치 중' }));
      fireEvent.change(screen.getByLabelText(en ? 'Action · Required' : '조치 · 필수'), { target: { value: 'repair' } });
      fireEvent.click(button(en ? 'Confirm status change' : '상태 변경 확인'));
    }
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText(title)).toBeTruthy();
    expect(within(alert).getByText(body)).toBeTruthy();
    expect(alert.textContent).not.toMatch(/저장하지 못했습니다|Could not save/);
  });

  it('says a general failure once in English', async () => {
    inLanguage('en');
    mount({ overrides: { menuAction: async () => answer() }, children: <CreateDrawer origin={{ menuId: 'improvement-items', context: { selection: ['EQ1'] } }} onClose={() => {}} /> });
    fireEvent.change(await screen.findByLabelText('Problem · Required'), { target: { value: 'problem' } });
    fireEvent.click(button('Save'));
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('Could not save')).toBeTruthy();
    expect(within(alert).getByText('Check the input or try again later.')).toBeTruthy();
  });

  it('says the latest item could not be loaded when the reread after a conflict fails', async () => {
    // The page reads the item, and again after the conflict; the third read is the one the dialog asks for.
    const answers = [response(row), response(row)];
    mount({ detail: true, overrides: {
      menuAction: async () => answer({ outcome: 'conflict', version: '2' }),
      menuQuery: async request => request.endpoint === 'improvement.itemDetail' ? answers.shift() ?? response(null, 'error') : response({ rows: [], total: 0 }),
    } });
    fireEvent.click(await screen.findByRole('button', { name: '조치 중' }));
    fireEvent.change(screen.getByLabelText('조치 · 필수'), { target: { value: 'repair' } });
    fireEvent.click(button('상태 변경 확인'));
    fireEvent.click(await screen.findByRole('button', { name: '최신 내용 확인' }));
    expect(await within(screen.getByRole('dialog')).findByText('다른 사람이 먼저 고쳤지만 최신 내용을 불러오지 못했습니다. 입력을 보관했습니다. 잠시 뒤 «최신 내용 확인»을 다시 누르세요.')).toBeTruthy();
  });

  it('moves focus from «분석 출처 제외» to the target key it opens, or to save when a target is there', async () => {
    const oversized = { page: { q: '한'.repeat(3000) } };
    await openCreate(vi.fn(), oversized);
    press('분석 출처 제외');
    expect(document.activeElement === screen.getByLabelText('외부 키')).toBe(true);
    cleanup();
    await openCreate(vi.fn(), { ...oversized, selection: ['EQ1'] });
    press('분석 출처 제외');
    expect(document.activeElement === button('저장')).toBe(true);
  });

  it.each([['the same failure', answer()], ['a refusal', answer({ outcome: 'forbidden' })], ['an oversized source', tooLarge]])('«다시 시도» hands focus to save, which keeps it through %s and sends nothing twice', async (_name, second) => {
    const { menuAction, settle } = held();
    await openCreate(menuAction);
    press('저장');
    await settle(answer());
    press('다시 시도');
    await waitFor(() => expect(menuAction).toHaveBeenCalledTimes(2));
    const save = button('저장 중…');
    expect(document.activeElement === save).toBe(true);
    // A natively disabled button drops the focus it holds, so the pending one is only marked.
    expect(save.disabled).toBe(false);
    expect(save.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(save);
    await settle(second);
    expect(document.activeElement === button('저장')).toBe(true);
    expect(menuAction).toHaveBeenCalledTimes(2);
  });

  it('leaves the focus a person moved while the retry was on its way', async () => {
    const { menuAction, settle } = held();
    await openCreate(menuAction);
    press('저장');
    await settle(answer());
    press('다시 시도');
    screen.getByLabelText('조치').focus();
    await settle(answer());
    expect(document.activeElement === screen.getByLabelText('조치')).toBe(true);
  });

  it.each(['create', 'move'])('%s: the same failure again is a new alert', async screenName => {
    const menuAction = vi.fn(async () => answer());
    if (screenName === 'create') { await openCreate(menuAction); fireEvent.click(button('저장')); } else {
      mount({ detail: true, overrides: { menuAction } });
      fireEvent.click(await screen.findByRole('button', { name: '조치 중' }));
      fireEvent.change(screen.getByLabelText('조치 · 필수'), { target: { value: 'repair' } });
      fireEvent.click(button('상태 변경 확인'));
    }
    const first = await screen.findByRole('alert');
    fireEvent.click(button('다시 시도'));
    await waitFor(() => expect(first.isConnected).toBe(false));
    expect((await screen.findByRole('alert')).textContent).toBe(first.textContent);
  });

  it('a save the oversized source still blocks is a new alert', async () => {
    await openCreate(vi.fn(), { page: { q: '한'.repeat(3000) } });
    const first = screen.getByRole('alert');
    fireEvent.click(button('저장'));
    expect(first.isConnected).toBe(false);
    expect(screen.getByRole('alert').textContent).toBe(first.textContent);
  });

  it('announces missing fields once per save and keeps each text linked to its input', async () => {
    mount({ children: <CreateDrawer origin={null} onClose={() => {}} /> });
    fireEvent.click(await screen.findByRole('button', { name: '저장' }));
    const first = await screen.findByRole('alert');
    expect(first.textContent).toBe('저장하지 못했습니다문제와 분석 출처 또는 대상을 확인하세요.');
    expect(describedText(screen.getByLabelText('문제 · 필수'))).toContain('문제를 입력하세요.');
    expect(describedText(screen.getByLabelText('외부 키'))).toContain('입력한 대상을 추가하세요.');
    fireEvent.click(button('저장'));
    expect(first.isConnected).toBe(false);
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });
});

describe('the zero-row list follows its writes and keeps the focus (#4784)', () => {
  const NONE = '아직 남긴 개선 아이템이 없습니다';
  const base = '/improvement-items?v=1&scopeId=MEM';

  it.each(['&view=mine', '&view=all&q=word'])('«조건 지우기» hands focus to the search box (%s)', async query => {
    mount({ url: base + query, overrides: { menuQuery: async () => response({ rows: [], total: 0 }) } });
    const clear = await screen.findByRole('button', { name: '조건 지우기' });
    clear.focus();
    fireEvent.click(clear);
    await screen.findByText(NONE);
    expect(document.activeElement === screen.getByPlaceholderText('문제·조치 검색')).toBe(true);
  });

  const LEFT = '남기던 개선 아이템이 저장됐는지 확인하지 못했습니다';
  const lookUnderAll = () => fireEvent.click(screen.getByRole('button', { name: '«전체»에서 확인' }));
  const back = async (steps = 1) => {
    await act(async () => { window.history.go(-steps); await new Promise(resolve => { window.addEventListener('popstate', resolve, { once: true }); }); });
    fireEvent.click(await screen.findByRole('button', { name: 'leave' }));
  };
  /** Stands in for the shell's question before a move that loses the draft. */
  function Leave() { const request = useLeaveRequest(); return request && <button type="button" onClick={request.confirm}>leave</button>; }
  /** Zero rows, then a create whose answer is lost and a drawer that is left. `commit` is the moment the server stores the item: the list answers `after` from then on. */
  const loseTheAnswer = async (after: ApiResponse<unknown> | ((page: number, read: number) => ApiResponse<unknown> | Promise<ApiResponse<unknown>>), { query = '&view=all', commit = 'sent', leave = 'close', menuAction, beforeOpen, readsBefore = 1 }: { query?: string; commit?: 'sent' | 'later'; leave?: 'close' | 'back' | 'two back'; menuAction?: PlatformAdapter['menuAction']; beforeOpen?: () => unknown; /** List reads made by the time the drawer opens. */ readsBefore?: number } = {}) => {
    let stored = false, session = testSession(['platform:view', MANAGE_PERMISSION]);
    const reads = vi.fn(), listeners = new Set<() => void>();
    mount({ url: base + query, children: <main tabIndex={-1}><ImprovementItems /><Leave /></main>, overrides: {
      session: () => session,
      subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
      menuQuery: async request => {
        if (request.endpoint !== 'improvement.items') return response({ supported: false, items: [], page: 0, hasMore: false });
        const page = (request.params as { page: number }).page;
        reads(page);
        if (!stored) return response({ rows: [], total: 0 });
        return typeof after === 'function' ? after(page, reads.mock.calls.length) : after;
      },
      menuAction: menuAction ?? (async () => { stored = commit === 'sent'; throw new Error('connection lost'); }),
    } });
    await screen.findByText(query.includes('q=') ? '조건에 맞는 결과가 없습니다' : NONE);
    await beforeOpen?.();
    expect(reads).toHaveBeenCalledTimes(readsBefore);
    fireEvent.click(screen.getAllByRole('button', { name: '개선 아이템 남기기' })[0]!);
    fireEvent.change(await screen.findByLabelText('문제 · 필수'), { target: { value: 'test problem' } });
    fireEvent.change(screen.getByLabelText('외부 키'), { target: { value: 'EQ1' } });
    fireEvent.change(screen.getByLabelText('표시 이름'), { target: { value: 'EQ1' } });
    fireEvent.click(screen.getByRole('button', { name: '대상 추가' }));
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    if (menuAction) await screen.findByRole('button', { name: '저장 중…' });
    else {
      await screen.findByText('저장 여부를 확인하지 못했습니다');
      await waitFor(() => expect(reads).toHaveBeenCalledTimes(readsBefore + 1));
    }
    expect(screen.queryByText(LEFT)).toBeNull();
    if (leave !== 'close') await back(leave === 'back' ? 1 : 2);
    else {
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
      fireEvent.click(await screen.findByRole('button', { name: '버리고 닫기' }));
    }
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    /** Takes the create button away, as a folded header does too. */
    const revoke = () => act(() => { session = testSession(['platform:view']); listeners.forEach(listener => listener()); });
    return { reads, store: () => { stored = true; }, revoke };
  };
  const drawRows = () => vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.getAttribute('role') === 'row' ? 32 : 420; });

  it.each([['the close button', 'close'], ['the browser Back', 'back']] as const)('after %s the list keeps saying the save is not confirmed, and «전체»에서 확인 finds an item stored after both reads', async (_name, leave) => {
    const height = drawRows();
    try {
      const { reads, store } = await loseTheAnswer(response({ rows: [row], total: 1 }), { commit: 'later', leave });
      expect(await screen.findByText(LEFT)).toBeTruthy();
      await waitFor(() => expect(document.activeElement?.textContent).toBe('개선 아이템 남기기'));
      await waitFor(() => expect(reads).toHaveBeenCalledTimes(3));
      expect(await screen.findByText(NONE)).toBeTruthy();
      store();
      lookUnderAll();
      expect(await screen.findByText('test problem')).toBeTruthy();
      expect(screen.queryByText(NONE)).toBeNull();
      expect(screen.getByText(LEFT)).toBeTruthy();
    } finally { height.mockRestore(); }
  });

  it('«전체»에서 확인 leaves the conditions that could hide the item', async () => {
    await loseTheAnswer(response({ rows: [row], total: 1 }), { query: '&view=all&q=word' });
    lookUnderAll();
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('q')).toBeNull());
    expect(new URLSearchParams(window.location.search).get('view')).toBe('all');
  });

  it('a save still on its way when the drawer is left is not confirmed either', async () => {
    await loseTheAnswer(response({ rows: [], total: 0 }), { leave: 'back', menuAction: () => new Promise(() => {}) });
    expect(await screen.findByText(LEFT)).toBeTruthy();
  });

  it('while the notice shows, going back to a page asks the server again, every check is a new read, and each answer is drawn', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000), height = drawRows();
    try {
      const { reads } = await loseTheAnswer((page, read) => response({ rows: Array.from({ length: page ? 5 : 25 }, (_, i) => ({ ...row, id: `13280000-0000-4000-8000-000000000${page}${String(i).padStart(2, '0')}`, itemNo: 100 + i, problem: `page ${page} read ${read} row ${i}` })), total: 30 }));
      await screen.findByText(LEFT);
      await screen.findByText('page 0 read 3 row 0');
      const step = async (press: () => void, page: number) => {
        const read = reads.mock.calls.length + 1;
        press();
        await screen.findByText(`page ${page} read ${read} row 0`);
        expect(screen.queryByText(new RegExp(`read ${read - 1} `))).toBeNull();
        expect(reads).toHaveBeenCalledTimes(read);
        expect(reads).toHaveBeenLastCalledWith(page);
      };
      await step(() => fireEvent.click(screen.getByRole('button', { name: '다음' })), 1);
      await step(() => fireEvent.click(screen.getByRole('button', { name: '이전' })), 0);
      await step(lookUnderAll, 0);
      await step(lookUnderAll, 0);
    } finally { height.mockRestore(); now.mockRestore(); }
  });

  const closeNotice = () => {
    const close = within(screen.getByText(LEFT).closest<HTMLElement>('[role="alert"]')!).getByRole('button', { name: '닫기' });
    close.focus();
    fireEvent.click(close);
    expect(screen.queryByText(LEFT)).toBeNull();
  };

  it('closing the notice reads nothing, and a check on its way still lands', async () => {
    const height = drawRows();
    try {
      let finish!: (value: ApiResponse<unknown>) => void;
      const { reads } = await loseTheAnswer((_page, read) => read < 4 ? response({ rows: [], total: 0 }) : new Promise(resolve => { finish = resolve; }));
      await screen.findByText(LEFT);
      await waitFor(() => expect(reads).toHaveBeenCalledTimes(3));
      lookUnderAll();
      await waitFor(() => expect(reads).toHaveBeenCalledTimes(4));
      closeNotice();
      await act(async () => { finish(response({ rows: [row], total: 1 })); });
      expect(await screen.findByText('test problem')).toBeTruthy();
      expect(reads).toHaveBeenCalledTimes(4);
    } finally { height.mockRestore(); }
  });

  it('a Back that leaves the drawer and the search together reads the list it lands on once', async () => {
    const { reads } = await loseTheAnswer(response({ rows: [], total: 0 }), { leave: 'two back', readsBefore: 2, beforeOpen: async () => {
      const box = screen.getByPlaceholderText('문제·조치 검색');
      fireEvent.change(box, { target: { value: 'word' } });
      fireEvent.keyDown(box, { key: 'Enter' });
      await screen.findByText('조건에 맞는 결과가 없습니다');
    } });
    await screen.findByText(LEFT);
    expect(new URLSearchParams(window.location.search).get('q')).toBeNull();
    await screen.findByText(NONE);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    // the first list, the search, the reread after the lost answer, and the list landed on
    expect(reads).toHaveBeenCalledTimes(4);
  });

  it('a drawer that goes away leaves the focus where something else took it', async () => {
    /** Stands in for a side screen the same Back brings again: it takes the focus as it mounts. */
    function Beside() {
      const ref = useRef<HTMLButtonElement>(null), open = usePlatform().pageParam('focus') === 'new';
      useLayoutEffect(() => { if (!open) ref.current?.focus(); }, [open]);
      return <button ref={ref}>beside</button>;
    }
    mount({ url: `${base}&view=all`, children: <><ImprovementItems /><Beside /></> });
    fireEvent.click(await screen.findByRole('button', { name: '개선 아이템 남기기' }));
    (await screen.findByLabelText('문제 · 필수')).focus();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement?.textContent).toBe('beside');
  });

  it('without a create button to go to, closing the notice keeps the focus on the screen', async () => {
    const { revoke } = await loseTheAnswer(response({ rows: [], total: 0 }));
    await screen.findByText(LEFT);
    revoke();
    expect(screen.queryByRole('button', { name: '개선 아이템 남기기' })).toBeNull();
    closeNotice();
    expect(document.activeElement === screen.getByRole('main')).toBe(true);
  });

  it('a drawer that goes away together with the create button leaves the focus on the screen', async () => {
    const { revoke } = await loseTheAnswer(response({ rows: [], total: 0 }));
    fireEvent.click(screen.getAllByRole('button', { name: '개선 아이템 남기기' })[0]!);
    (await screen.findByLabelText('문제 · 필수')).focus();
    revoke();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement === screen.getByRole('main')).toBe(true));
  });

  it('leaving the drawer keeps a Quest ID typed but not applied', async () => {
    await loseTheAnswer(response({ rows: [], total: 0 }), { beforeOpen: () => fireEvent.change(screen.getByLabelText('과제(Quest) ID로 찾기'), { target: { value: 'Q-7' } }) });
    await screen.findByText(LEFT);
    expect((screen.getByLabelText('과제(Quest) ID로 찾기') as HTMLInputElement).value).toBe('Q-7');
  });

  it('the notice stays through every check and ends when the person closes it, which hands its focus to the create button', async () => {
    await loseTheAnswer(response({ rows: [row], total: 1 }));
    await screen.findByText(LEFT);
    lookUnderAll();
    lookUnderAll();
    closeNotice();
    expect(document.activeElement?.textContent).toBe('개선 아이템 남기기');
  });

  it('opening the drawer again ends the notice', async () => {
    await loseTheAnswer(response({ rows: [], total: 0 }));
    await screen.findByText(LEFT);
    fireEvent.click(screen.getAllByRole('button', { name: '개선 아이템 남기기' })[0]!);
    fireEvent.keyDown(await screen.findByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByText(LEFT)).toBeNull();
  });

  it('shows the row a create with a lost answer left behind', async () => {
    const height = drawRows();
    try {
      await loseTheAnswer(response({ rows: [row], total: 1 }));
      expect(await screen.findByText('test problem')).toBeTruthy();
      expect(screen.queryByText(NONE)).toBeNull();
    } finally { height.mockRestore(); }
  });

  it('does not keep saying there is none when the read after a lost answer fails', async () => {
    await loseTheAnswer(response(null, 'error'));
    await waitFor(() => expect(document.querySelector('.improvement-items-table')!.textContent).toContain('데이터를 불러오지 못했습니다'));
    expect(screen.queryByText(NONE)).toBeNull();
  });
});

describe('what a retry in the create drawer sends (#4784)', () => {
  type Answer = Awaited<ReturnType<PlatformAdapter['menuAction']>>;
  type Sent = { idempotencyKey: string; input: { problem: string; action: string | null; targets: unknown[]; origin: unknown; questId?: string } };
  const answer = (outcome: Answer['outcome'], extra: Partial<Answer> = {}): Answer => ({ outcome, data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'c', ...extra });
  const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
  const field = (name: string) => screen.getByLabelText(name) as HTMLInputElement;
  const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
  const press = (name: string) => { button(name).focus(); fireEvent.click(button(name)); };
  const quests = async () => response<QuestSearchPage>({ supported: true, items: [{ id: 'Q7', title: 'synthetic quest', status: 'Active' }], page: 0, hasMore: false });
  /** Opens the drawer, saves «problem» and answers each send in turn; the last answer repeats. */
  const saveWith = async (...answers: Array<Answer | Promise<Answer>>) => {
    const menuAction = vi.fn(async (_request: Sent) => answers.length > 1 ? answers.shift()! : answers[0]!);
    const onClose = vi.fn();
    mount({ search: quests, overrides: { menuAction: menuAction as unknown as PlatformAdapter['menuAction'] }, children: <CreateDrawer origin={{ menuId: 'improvement-items', context: { selection: ['EQ1', 'EQ2'] } }} onClose={onClose} /> });
    await screen.findByRole('button', { name: /Q7/ });
    fireEvent.click(screen.getByRole('button', { name: /대상 ·/ }));
    type('문제 · 필수', 'problem');
    press('저장');
    return { onClose, menuAction, sent: (n: number) => menuAction.mock.calls[n]![0] };
  };
  const retryAgain = async (menuAction: ReturnType<typeof vi.fn>, times: number) => {
    press('다시 시도');
    await waitFor(() => expect(menuAction).toHaveBeenCalledTimes(times));
    await waitFor(() => expect(button('저장').getAttribute('aria-busy')).toBeNull());
  };
  const expectLocked = (menuAction: ReturnType<typeof vi.fn>) => {
    const calls = menuAction.mock.calls.length;
    for (const name of ['문제 · 필수', '조치', '외부 키', '표시 이름']) expect(field(name).readOnly, name).toBe(true);
    for (const name of ['저장', '대상 추가', '설비 · EQ1 제거', 'Q7 · synthetic quest · Active']) expect(button(name).getAttribute('aria-disabled'), name).toBe('true');
    expect(field('대상 종류').getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(button('설비 · EQ1 제거'));
    expect(button('설비 · EQ1 제거')).toBeTruthy();
    fireEvent.click(button('Q7 · synthetic quest · Active'));
    expect(within(screen.getByRole('region', { name: '과제(Quest)' })).queryByRole('button', { name: '제거' })).toBeNull();
    fireEvent.click(button('저장'));
    fireEvent.submit(button('저장').closest('form')!); // Enter in a field
    expect(menuAction).toHaveBeenCalledTimes(calls);
  };
  const expectUnlocked = () => {
    expect(field('문제 · 필수').readOnly).toBe(false);
    expect(button('저장').getAttribute('aria-disabled')).toBeNull();
  };

  it.each<[string, () => void, (input: Sent['input']) => unknown, unknown]>([
    ['problem', () => type('문제 · 필수', 'edited'), input => input.problem, 'edited'],
    ['action', () => type('조치', 'edited'), input => input.action, 'edited'],
    ['targets', () => fireEvent.click(button('설비 · EQ1 제거')), input => input.targets.length, 1],
    ['quest', () => fireEvent.click(button('Q7 · synthetic quest · Active')), input => input.questId, 'Q7'],
  ])('after a failure, editing the %s ends the old retry and «저장» sends the draft as a new request', async (_name, edit, read, value) => {
    const { menuAction, sent } = await saveWith(answer('error'));
    await screen.findByRole('button', { name: '다시 시도' });
    edit();
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('저장하지 못했습니다');
    press('저장');
    await waitFor(() => expect(menuAction).toHaveBeenCalledTimes(2));
    expect(read(sent(1).input)).toBe(value);
    expect(sent(1).idempotencyKey).not.toBe(sent(0).idempotencyKey);
  });

  it('after a failure, text that is not sent keeps the retry and its key; editing back does not bring an ended one back', async () => {
    const { menuAction, sent } = await saveWith(answer('error'));
    await screen.findByRole('button', { name: '다시 시도' });
    type('외부 키', 'EQ9');
    await retryAgain(menuAction, 2);
    expect(sent(1)).toEqual(sent(0));
    type('문제 · 필수', 'edited');
    type('문제 · 필수', 'problem');
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
  });

  it('locks the draft while a save is on its way, so a failure never offers to resend an older one', async () => {
    let settle!: (value: Answer) => void;
    const { menuAction } = await saveWith(new Promise<Answer>(resolve => { settle = resolve; }));
    await screen.findByRole('button', { name: '저장 중…' });
    expect(field('문제 · 필수').readOnly).toBe(true);
    await act(async () => { settle(answer('error')); });
    expectUnlocked();
    expect(menuAction).toHaveBeenCalledTimes(1);
  });

  it('with an unknown outcome only «다시 시도» sends, with the same key, until the item is confirmed', async () => {
    const { menuAction, sent } = await saveWith(answer('unknown'), answer('unknown'), answer('ok', { data: { itemId: row.id, itemNo: 1, version: '1' }, replayed: true }));
    await screen.findByText('저장 여부를 확인하지 못했습니다');
    expectLocked(menuAction);
    await retryAgain(menuAction, 2);
    expectLocked(menuAction);
    press('다시 시도');
    await waitFor(() => expect(window.location.pathname).toContain(row.id));
    expect(menuAction).toHaveBeenCalledTimes(3);
    expect(sent(1)).toEqual(sent(0));
    expect(sent(2)).toEqual(sent(0));
  });

  it.each([['an error', answer('error'), ''], ['a refusal, which the server gives before it looks for the first request', answer('forbidden'), '개선 아이템 관리 권한이 필요합니다.']])('after an unknown outcome %s says nothing about the first request: the lock and the key stay', async (_name, second, text) => {
    const { menuAction, sent } = await saveWith(answer('unknown'), second);
    await screen.findByText('저장 여부를 확인하지 못했습니다');
    await retryAgain(menuAction, 2);
    expect(screen.getByRole('alert').textContent).toContain('저장 여부를 확인하지 못했습니다');
    expect(screen.getByRole('alert').textContent).toContain(text);
    expectLocked(menuAction);
    await retryAgain(menuAction, 3);
    expect(sent(2)).toEqual(sent(0));
  });

  it('after an unknown outcome an answer that proves nothing was stored unlocks the draft, and «저장» is a new request', async () => {
    const { menuAction, sent } = await saveWith(answer('unknown'), answer('invalid', { fieldErrors: [{ path: ['problem'], code: 'invalid' }] }));
    await screen.findByText('저장 여부를 확인하지 못했습니다');
    await retryAgain(menuAction, 2);
    expect(screen.getByRole('alert').textContent).toContain('저장하지 못했습니다');
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
    expectUnlocked();
    type('문제 · 필수', 'edited');
    press('저장');
    await waitFor(() => expect(menuAction).toHaveBeenCalledTimes(3));
    expect(sent(2).input.problem).toBe('edited');
    expect(sent(2).idempotencyKey).not.toBe(sent(0).idempotencyKey);
  });

  it('when the session changed, the first request can no longer be resent: the draft stays locked and the text sends the person to the list', async () => {
    const listeners = new Set<() => void>();
    const menuAction = vi.fn(async () => answer('unknown'));
    mount({ overrides: { menuAction, subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; } }, children: <CreateDrawer origin={{ menuId: 'improvement-items', context: { selection: ['EQ1'] } }} onClose={() => {}} /> });
    type('문제 · 필수', 'problem');
    press('저장');
    await screen.findByText('저장 여부를 확인하지 못했습니다');
    act(() => { listeners.forEach(l => l()); });
    press('다시 시도');
    expect(await screen.findByText('접속 정보가 바뀌어 같은 요청을 다시 보낼 수 없습니다. 창을 닫고 «전체» 목록에서 저장됐는지 확인하세요.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
    expect(field('문제 · 필수').readOnly).toBe(true);
    fireEvent.click(button('저장'));
    expect(menuAction).toHaveBeenCalledTimes(1);
  });

  it('a Quest lookup still on its way when the save is sent never changes the locked draft', async () => {
    let complete!: (r: ApiResponse<Quest | null>) => void;
    const menuAction = vi.fn(async (_request: Sent) => answer('unknown'));
    mount({ search: async () => response({ supported: false, items: [], page: 0, hasMore: false }), quest: () => new Promise(resolve => { complete = resolve; }), overrides: { menuAction: menuAction as unknown as PlatformAdapter['menuAction'] }, children: <CreateDrawer origin={{ menuId: 'improvement-items', context: { selection: ['EQ1'] } }} onClose={() => {}} /> });
    fireEvent.change(await screen.findByLabelText('과제(Quest) ID 직접 입력'), { target: { value: 'Q7' } });
    fireEvent.click(button('과제(Quest) 확인'));
    type('문제 · 필수', 'problem');
    press('저장');
    await screen.findByText('저장 여부를 확인하지 못했습니다');
    await act(async () => { complete(response({ id: 'Q7', title: 'late quest', status: 'Active' })); });
    expect(within(screen.getByRole('region', { name: '과제(Quest)' })).queryByRole('button', { name: '제거' })).toBeNull();
    await retryAgain(menuAction, 2);
    expect(menuAction.mock.calls[1]![0]).toEqual(menuAction.mock.calls[0]![0]);
  });

  it('when the session changes while the first save is on its way, the save is not called failed and no second item can be sent', async () => {
    const listeners = new Set<() => void>();
    let finish!: (value: ReturnType<typeof answer>) => void;
    const menuAction = vi.fn(() => new Promise<ReturnType<typeof answer>>(resolve => { finish = resolve; }));
    mount({ overrides: { menuAction, subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; } }, children: <CreateDrawer origin={{ menuId: 'improvement-items', context: { selection: ['EQ1'] } }} onClose={() => {}} /> });
    type('문제 · 필수', 'problem');
    press('저장');
    await waitFor(() => expect(menuAction).toHaveBeenCalledTimes(1));
    act(() => { listeners.forEach(l => l()); });
    await act(async () => { finish(answer('error')); });
    expect((await screen.findByRole('alert')).textContent).toContain('저장 여부를 확인하지 못했습니다');
    expect(field('문제 · 필수').readOnly).toBe(true);
    fireEvent.click(button('저장'));
    expect(menuAction).toHaveBeenCalledTimes(1);
  });

  it.each([['ko', '문제 · 필수', '저장', '저장됐는지 확인하지 못했습니다. 다시 남기기 전에 «전체» 목록에서 확인하세요.', '버리고 닫기'], ['en', 'Problem · Required', 'Save', 'We could not confirm the save. Look under All before recording it again.', 'Discard and close']])('%s: closing with an unknown outcome stays possible and says the save is not confirmed', async (lang, problem, save, text, confirm) => {
    const storage = memoryStorage(); storage.setItem('platform:lang', lang); vi.stubGlobal('localStorage', storage);
    const onClose = vi.fn();
    mount({ overrides: { menuAction: async () => answer('unknown') }, children: <CreateDrawer origin={{ menuId: 'improvement-items', context: { selection: ['EQ1'] } }} onClose={onClose} /> });
    fireEvent.change(await screen.findByLabelText(problem), { target: { value: 'problem' } });
    fireEvent.click(button(save));
    await screen.findByRole('alert');
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(await screen.findByText(text)).toBeTruthy();
    fireEvent.click(button(confirm));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('a field keeps its focus through the lock and the unlock', async () => {
    const settles: Array<(value: Answer) => void> = [];
    const next = () => new Promise<Answer>(resolve => { settles.push(resolve); });
    const { menuAction } = await saveWith(next(), next());
    await screen.findByRole('button', { name: '저장 중…' });
    const problem = field('문제 · 필수');
    problem.focus();
    await act(async () => { settles[0]!(answer('unknown')); });
    expect(problem.readOnly).toBe(true);
    expect(problem.disabled).toBe(false);
    expect(document.activeElement === problem).toBe(true);
    fireEvent.click(button('다시 시도'));
    await waitFor(() => expect(menuAction).toHaveBeenCalledTimes(2));
    await act(async () => { settles[1]!(answer('invalid')); });
    expectUnlocked();
    expect(document.activeElement === problem).toBe(true);
  });

  it('«다시 시도» hands its focus to save, which keeps it while the outcome stays unknown', async () => {
    const { menuAction } = await saveWith(answer('unknown'));
    await screen.findByText('저장 여부를 확인하지 못했습니다');
    await retryAgain(menuAction, 2);
    expect(document.activeElement === button('저장')).toBe(true);
    expect(button('저장').disabled).toBe(false);
  });
});
