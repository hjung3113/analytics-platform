import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { House } from 'lucide-react';
import type { ReactNode } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { groupId, spaceId, type ApiResponse, type TableQuery } from '@ap/contracts';
import { stubCompactTableGeometry } from '../../testing';
import { PlatformDataTable, type PageResult, type PlatformColumn } from '../PlatformDataTable';

// #1940: an empty table result gets «조건 초기화» by default only while column filters are applied; a menu's `emptyAction` wins.
afterEach(cleanup);
vi.setConfig({ testTimeout: 20000 });

type Row = { id: string; name: string };
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'm' })],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'm', group: groupId('overview'), primary: true, label: { ko: '메뉴', en: 'Menu' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'management', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] }],
});
const session = testSession(['platform:view'], { user: { id: 'user-a' } });
const adapter = testAdapter({ session: () => session });
const axes = [{ id: 'maker', label: { ko: 'Maker', en: 'Maker' }, membershipHistory: false }];
const columns: PlatformColumn<Row>[] = [{ id: 'name', header: '이름', filter: { kind: 'text' } }];
const empty: ApiResponse<PageResult<Row>> = { outcome: 'empty', assessments: [], trust: null, correlationId: 'c', data: { rows: [], total: 0 } };
const rows: ApiResponse<PageResult<Row>> = { outcome: 'ok', assessments: [], trust: null, correlationId: 'c', data: { rows: [{ id: 'r1', name: 'n1' }], total: 1 } };
// Empty only while a filter is applied, like a server that matched nothing.
const makeLoad = (whenUnfiltered: ApiResponse<PageResult<Row>>) => vi.fn(async (q: TableQuery, _s: AbortSignal) => (q.filters?.length ? empty : whenUnfiltered));

function Harness({ loadPage, emptyAction, emptyText, emptyBody, pageSize = 25 }: { loadPage: (q: TableQuery, s: AbortSignal) => Promise<ApiResponse<PageResult<Row>>>; emptyAction?: ReactNode; emptyText?: string; emptyBody?: string; pageSize?: number }) {
  return <I18nProvider><PlatformProvider equipmentAxes={axes} adapter={adapter} registry={registry}>
    <PlatformDataTable<Row> title="T" ariaLabel="table" columns={columns} getRowId={r => r.id} loadPage={loadPage} emptyAction={emptyAction} emptyText={emptyText} emptyBody={emptyBody}
      filterKey="f" preferenceKey="test-empty-default" pageSize={pageSize} height={200} />
  </PlatformProvider></I18nProvider>;
}
async function applyText(value: string) {
  fireEvent.click(await screen.findByRole('button', { name: '이름 필터' }));
  fireEvent.change(await screen.findByLabelText('값'), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: '적용' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: '적용' })).toBeNull());
}

let restoreGeometry: () => void;
beforeAll(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLElement.prototype.hasPointerCapture = () => false;
  HTMLElement.prototype.releasePointerCapture = () => {};
  restoreGeometry = stubCompactTableGeometry(800);
});

describe('PlatformDataTable empty message (#3764)', () => {
  const message = { title: '등록된 항목이 없습니다', body: '첫 항목을 등록하세요.' };

  it('keeps the default title and body in the status card without a message', async () => {
    render(<Harness loadPage={makeLoad(empty)} />);
    const title = await screen.findByText('조건에 맞는 결과가 없습니다');
    expect(title.closest('[role="status"]')).toContainElement(screen.getByText('조회는 성공했고 결과가 0건입니다.'));
  });

  it.each([undefined, message.body])('replaces the empty title and displays only the supplied body (%s)', async body => {
    render(<Harness loadPage={makeLoad(empty)} emptyText={message.title} emptyBody={body} emptyAction={<button type="button">메뉴 버튼</button>} />);
    const title = await screen.findByText(message.title);
    expect(title.closest('[role="status"]')).toContainElement(screen.getByRole('button', { name: '메뉴 버튼' }));
    if (body) expect(screen.getByText(body)).toBeVisible();
    expect(screen.queryByText('조건에 맞는 결과가 없습니다')).toBeNull();
    expect(screen.queryByText('조회는 성공했고 결과가 0건입니다.')).toBeNull();
    expect(screen.queryByRole('button', { name: '기술 정보' })).toBeNull();
  });

  it.each(['ok', 'error', 'forbidden'] as const)('keeps the usual loading and %s states', async outcome => {
    let resolve!: (response: ApiResponse<PageResult<Row>>) => void;
    render(<Harness loadPage={() => new Promise(r => { resolve = r; })} emptyText={message.title} emptyBody={message.body} />);
    expect(screen.getByRole('table', { name: 'table' })).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByText(message.title)).toBeNull();
    resolve({ ...rows, outcome, data: outcome === 'ok' ? rows.data : null });
    await screen.findByText({ ok: 'n1', error: '데이터를 불러오지 못했습니다', forbidden: '이 Scope에 접근 권한이 없습니다' }[outcome]);
    expect(screen.queryByText(message.title)).toBeNull();
    expect(screen.queryByText(message.body)).toBeNull();
  });

  it('hides the declared guidance while refreshing a previously empty page', async () => {
    const loadPage = vi.fn(async () => empty);
    loadPage.mockImplementationOnce(async () => empty).mockImplementationOnce(() => new Promise(() => {}));
    const props = { loadPage, emptyText: message.title, emptyBody: message.body };
    const { rerender } = render(<Harness {...props} />);
    await screen.findByText(message.title);

    rerender(<Harness {...props} pageSize={50} />);
    await screen.findByText('같은 조건으로 갱신 중');
    expect(screen.queryAllByText(text => text === message.title || text === message.body)).toHaveLength(0);
  });
});
afterAll(() => { restoreGeometry(); });

describe('PlatformDataTable empty default action (#1940)', () => {
  it('offers «조건 초기화» once a filter produced the empty result, and clearing it reloads without filters', async () => {
    const load = makeLoad(rows);
    render(<Harness loadPage={load} />);
    await applyText('zzz');
    const reset = await screen.findByRole('button', { name: '조건 초기화' });
    fireEvent.click(reset);
    await waitFor(() => expect(load.mock.calls.at(-1)![0]).not.toHaveProperty('filters'));
    await waitFor(() => expect(screen.queryByRole('button', { name: '조건 초기화' })).toBeNull());
  });

  it('draws no button when an empty result has no filter applied', async () => {
    render(<Harness loadPage={makeLoad(empty)} />);
    await screen.findByText('조건에 맞는 결과가 없습니다');
    expect(screen.queryByRole('button', { name: '조건 초기화' })).toBeNull();
  });

  it('shows only the menu\'s own emptyAction when it passes one', async () => {
    render(<Harness loadPage={makeLoad(rows)} emptyAction={<button type="button">메뉴 버튼</button>} />);
    await applyText('zzz');
    expect(await screen.findByRole('button', { name: '메뉴 버튼' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '조건 초기화' })).toBeNull();
  });
});
