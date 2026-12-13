/**
 * #1175: the table's error/empty result takes part in the page's OutcomeScope (by its `ariaLabel`), like a QueryView:
 * two widgets with the same response → one banner + compact widget states; alone (or without a scope) → today's full state.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry, type QueryState } from '@ap/kernel';
import { noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { groupId, spaceId, type ApiResponse, type PageResult } from '@ap/contracts';
import { OutcomeBanners, OutcomeScope } from '../../filters/OutcomeScope';
import { QueryView } from '../../StateView';
import { PlatformDataTable, type PlatformDataTableProps, type TableLoadPage } from '../PlatformDataTable';

// jsdom reports zero layout; the same fixed metrics as the other table suites keep the table rendering.
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get() { return (this as Element).getAttribute('role') === 'row' ? 32 : 420; } });
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get() { return 800; } });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const height = this.getAttribute('role') === 'row' ? 32 : 420;
    return { height, width: 800, top: 0, left: 0, right: 800, bottom: height, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  });
});
afterAll(() => { vi.restoreAllMocks(); delete (HTMLElement.prototype as unknown as Record<string, unknown>).offsetHeight; delete (HTMLElement.prototype as unknown as Record<string, unknown>).offsetWidth; });
afterEach(cleanup);

const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'overview', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] }],
});
const session = testSession(['platform:view'], { user: { id: 'user-a' } });
const adapter = testAdapter({ session: () => session });
const equipmentAxes = [{ id: 'stgroup', label: { ko: 'StGroup', en: 'StGroup' }, membershipHistory: false }];
type Row = { id: string };
const columns: PlatformDataTableProps<Row>['columns'] = [{ id: 'id', header: 'ID', cell: row => row.id }];

const failure = (outcome: 'error' | 'empty', message = 'Same response'): ApiResponse<PageResult<Row>> =>
  ({ outcome, message, data: outcome === 'empty' ? { rows: [], total: 0 } : null, assessments: [], trust: null, correlationId: 'corr-table', recovery: outcome === 'error' ? { retryable: true } : undefined });
const query = (outcome: 'error' | 'empty', refetch = vi.fn(), message = 'Same response'): QueryState<unknown> =>
  ({ response: failure(outcome, message), refetch, missing: [], completedAt: null, status: 'done' });

function Page({ loadPage, sibling, scoped = true, emptyText, emptyBody, pageSize = 25 }: { loadPage: TableLoadPage<Row>; sibling?: QueryState<unknown>; scoped?: boolean; emptyText?: string; emptyBody?: string; pageSize?: number }) {
  const body = <>
    {scoped && <OutcomeBanners />}
    {sibling && <QueryView query={sibling} widgetName="Sibling">{() => <p>Success</p>}</QueryView>}
    <PlatformDataTable title="T" ariaLabel="지표 표" columns={columns} getRowId={r => r.id} loadPage={loadPage} filterKey="f" preferenceKey="scope-table" pageSize={pageSize} height={200} emptyText={emptyText} emptyBody={emptyBody} />
  </>;
  return <I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={adapter} registry={registry}>{scoped ? <div data-outcome-focus-target tabIndex={-1}><OutcomeScope>{body}</OutcomeScope></div> : body}</PlatformProvider></I18nProvider>;
}

describe('PlatformDataTable in an OutcomeScope (#1175)', () => {
  it.each(['error', 'empty'] as const)('groups its %s with a sibling QueryView: one banner, compact table state', async outcome => {
    const loadPage = vi.fn(async () => failure(outcome));
    render(<Page loadPage={loadPage} sibling={query(outcome)} />);
    const banner = await screen.findByRole('group', { name: '위젯 상태 요약' });
    expect(banner).toHaveTextContent('위젯 2개가 같은 이유로');
    expect(screen.getAllByRole('group', { name: '위젯 상태 요약' })).toHaveLength(1);
    // Grouped table state: named group (name line hidden — the toolbar title names the table), no live region of its own.
    const state = await screen.findByRole('group', { name: '지표 표' });
    expect(state).toHaveAttribute('data-widget-state');
    expect(within(state).queryByText('지표 표')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('group', { name: 'Sibling' })).toBeInTheDocument();
  });

  it('banner retry refetches the table too', async () => {
    const loadPage = vi.fn(async () => failure('error'));
    const siblingRefetch = vi.fn();
    render(<Page loadPage={loadPage} sibling={query('error', siblingRefetch)} />);
    const banner = await screen.findByRole('group', { name: '위젯 상태 요약' });
    await waitFor(() => expect(loadPage).toHaveBeenCalledTimes(1));
    await act(async () => { fireEvent.click(within(banner).getByRole('button', { name: '다시 시도' })); });
    expect(siblingRefetch).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(loadPage).toHaveBeenCalledTimes(2));
  });

  it.each(['error', 'empty'] as const)('alone in a scope, %s keeps the full state and no banner', async outcome => {
    render(<Page loadPage={async () => failure(outcome)} />);
    await screen.findByText(outcome === 'error' ? '데이터를 불러오지 못했습니다' : '조회는 성공했고 결과가 0건입니다.');
    expect(screen.queryByRole('group', { name: '위젯 상태 요약' })).toBeNull();
    expect(document.querySelector('[data-widget-state]')).toBeNull();
  });

  it('a different sibling response does not group the table', async () => {
    render(<Page loadPage={async () => failure('error')} sibling={query('error', vi.fn(), 'Other')} />);
    await screen.findByRole('alert');
    expect(screen.queryByRole('group', { name: '위젯 상태 요약' })).toBeNull();
  });

  it('without a scope it keeps the full state', async () => {
    render(<Page scoped={false} loadPage={async () => failure('error')} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('데이터를 불러오지 못했습니다');
    expect(document.querySelector('[data-widget-state]')).toBeNull();
  });
  const okQuery = (): QueryState<unknown> =>
    ({ response: { outcome: 'ok', message: '', data: {}, assessments: [], trust: null, correlationId: 'ok' }, refetch: vi.fn(), missing: [], completedAt: null, status: 'done' });

  // C1: a grouped table's refresh is announced by the scope alone, and the widget wrapper keeps a stable busy state.
  it('grouped banner retry: one refreshing announcement (the scope\'s) and a busy table wrapper that settles', async () => {
    let release: (r: ApiResponse<PageResult<Row>>) => void = () => {};
    let calls = 0;
    const loadPage = vi.fn(() => ++calls === 1 ? Promise.resolve(failure('error')) : new Promise<ApiResponse<PageResult<Row>>>(r => { release = r; }));
    render(<Page loadPage={loadPage} sibling={query('error')} />);
    const banner = await screen.findByRole('group', { name: '위젯 상태 요약' });
    await screen.findByRole('group', { name: '지표 표' });
    const wrapper = () => document.querySelector('section > div[aria-busy]') as HTMLElement;
    expect(wrapper()).toHaveAttribute('aria-busy', 'false');
    await act(async () => { fireEvent.click(within(banner).getByRole('button', { name: '다시 시도' })); });
    await waitFor(() => expect(loadPage).toHaveBeenCalledTimes(2));
    expect(wrapper()).toHaveAttribute('aria-busy', 'true');
    // The table's own refreshing label is no live region, and the count is not a polite region while grouped.
    const live = screen.getAllByText('같은 조건으로 갱신 중').filter(n => n.closest('[role="status"]') || n.closest('[aria-live="polite"]'));
    expect(live.filter(n => n.closest('section'))).toHaveLength(0);
    expect(document.querySelector('section [data-table-status-line] [aria-live="off"]')).toHaveAttribute('aria-live', 'off');
    await act(async () => { release(failure('error')); });
    await waitFor(() => expect(wrapper()).toHaveAttribute('aria-busy', 'false'));
  });

  it.each([
    ['joins', 'ok', 'error'],
    ['leaves', 'error', 'ok'],
  ] as const)('preserves a focus destination when the sibling %s the group', async (change, from, to) => {
    const loadPage = vi.fn(async () => failure('error'));
    const make = (o: 'ok' | 'error') => o === 'ok' ? okQuery() : query('error');
    const { rerender } = render(<Page loadPage={loadPage} sibling={make(from)} />);
    const before = from === 'error'
      ? within(await screen.findByRole('group', { name: '위젯 상태 요약' })).getByRole('button', { name: '다시 시도' })
      : within(await screen.findByRole('alert')).getByRole('button', { name: '다시 시도' });
    act(() => { before.focus(); });
    expect(before).toHaveFocus();
    rerender(<Page loadPage={loadPage} sibling={make(to)} />);
    const after = change === 'joins'
      ? within(screen.getByRole('group', { name: '위젯 상태 요약' })).getByRole('button', { name: '다시 시도' })
      : document.querySelector('[data-outcome-focus-target]');
    expect(after).toHaveFocus();
  });

  it('does not steal focus that moved away before the sibling changes', async () => {
    const loadPage = vi.fn(async () => failure('error'));
    const { rerender } = render(<Page loadPage={loadPage} sibling={okQuery()} />);
    await waitFor(() => expect(document.querySelector('section [role="alert"]')).not.toBeNull());
    const outside = document.createElement('button');
    document.body.appendChild(outside);
    const retry = within(document.querySelector('section > div[aria-busy]') as HTMLElement).getByRole('button', { name: '다시 시도' });
    act(() => { retry.focus(); });
    act(() => { outside.focus(); });
    rerender(<Page loadPage={loadPage} sibling={query('error')} />);
    await screen.findByRole('group', { name: '지표 표' });
    expect(outside).toHaveFocus();
    outside.remove();
  });

  it('keeps the grouped empty result free of retry actions', async () => {
    const loadPage = vi.fn(async () => failure('empty'));
    render(<Page loadPage={loadPage} sibling={query('empty')} />);
    await screen.findByRole('group', { name: '위젯 상태 요약' });
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
    expect(loadPage).toHaveBeenCalledTimes(1);
  });

  it('keeps declared table guidance out of a shared banner', async () => {
    const emptyText = '등록된 지표가 없습니다.';
    const emptyBody = '지표를 등록한 뒤 조회하세요.';
    render(<Page loadPage={async () => failure('empty')} sibling={query('empty')} emptyText={emptyText} emptyBody={emptyBody} />);

    const state = await screen.findByRole('group', { name: '지표 표' });
    expect(screen.queryByRole('group', { name: '위젯 상태 요약' })).toBeNull();
    expect(state).not.toHaveAttribute('aria-describedby');
    expect(state).toHaveTextContent(emptyText);
    expect(state).toHaveTextContent(emptyBody);
    expect(state).not.toHaveTextContent('위 안내 참고(0건)');
    expect(state).not.toHaveTextContent('조건에 맞는 결과가 없습니다');
    expect(state).not.toHaveTextContent('조회는 성공했고 결과가 0건입니다.');
  });

  it('keeps a retained declared empty out of the shared banner during refresh', async () => {
    const emptyText = '등록된 지표가 없습니다.';
    const sibling = query('empty');
    const loadPage = vi.fn<TableLoadPage<Row>>()
      .mockImplementationOnce(async () => failure('empty'))
      .mockImplementationOnce(() => new Promise(() => {}));
    const props = { loadPage, sibling, emptyText };
    const { rerender } = render(<Page {...props} />);
    expect(await screen.findByText(emptyText)).toBeVisible();
    expect(screen.queryByRole('group', { name: '위젯 상태 요약' })).toBeNull();

    rerender(<Page {...props} pageSize={50} />);
    await waitFor(() => expect(loadPage).toHaveBeenCalledTimes(2));

    expect(screen.queryByRole('group', { name: '위젯 상태 요약' })).toBeNull();
    expect(screen.getByRole('group', { name: '지표 표' })).not.toHaveAttribute('aria-describedby');
    const siblingState = screen.getByRole('group', { name: 'Sibling' });
    expect(siblingState).not.toHaveAttribute('data-widget-state');
    expect(siblingState).not.toHaveAttribute('aria-describedby');
    expect(within(siblingState).getByText('조회는 성공했고 결과가 0건입니다.')).toBeVisible();
    expect(screen.queryByText(emptyText)).toBeNull();
  });

  it('groups a confirmed empty cause even when the table declares empty text', async () => {
    const emptyText = '등록된 지표가 없습니다.';
    const detail = 'Confirmed source explanation';
    const response: ApiResponse<PageResult<Row>> = {
      ...failure('empty'),
      assessments: [{ kind: 'collection', state: 'confirmed', explainsEmpty: true, detail, statusSource: 'worker', observedAt: '2026-10-04' }],
    };
    render(<Page loadPage={async () => response} sibling={{ ...query('empty'), response }} emptyText={emptyText} />);

    const banner = await screen.findByRole('group', { name: '위젯 상태 요약' });
    expect(banner).toHaveTextContent(detail);
    const state = screen.getByRole('group', { name: '지표 표' });
    expect(state).toHaveAttribute('aria-describedby', banner.id);
    expect(state).toHaveTextContent('위 안내 참고(0건)');
    expect(screen.queryByText(emptyText)).toBeNull();
  });
});
