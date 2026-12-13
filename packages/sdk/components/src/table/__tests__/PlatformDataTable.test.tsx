import { stubCompactTableGeometry } from '../../testing';
import { PageDensityProvider } from '../../pageDensity';
import type { ReactElement } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useEffect, useState, type ReactNode } from 'react';
import { House } from 'lucide-react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry, useI18n, usePlatform } from '@ap/kernel';
import { PaneScreenProvider } from '@ap/kernel/host';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { DetailDrawer } from '../../drawer/DetailDrawer';
import { ManagementLayout } from '../../archetypes/ManagementLayout';
import { toColumnDef } from '../columnDef';
import { exportColumns } from '../tableExport';
import * as publicApi from '../../index';
import { InWorkspacePanelProvider } from '../../workspace/panelContext';
import { readXlsx } from './xlsxTestReader';
import { PlatformDataTable, type PageQuery, type PageResult, type PlatformDataTableProps, type TableExportRequest, type TableLoadPage, type TableUrlState } from '../PlatformDataTable';
import { memoryStorage, noContext, testAdapter, testSession, testSpace , useToastsForTest } from '@ap/kernel/testing';
import { groupId, spaceId, type ApiResponse, type GlobalContext, type PageSort } from '@ap/contracts';
import { itemAt } from '../../itemAt';

afterEach(cleanup);

const unstubbedOffsetWidth = document.createElement('div').offsetWidth;

const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'overview', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] }],
});

const session = testSession(['platform:view'], { user: { id: 'user-a' } });
const adapter = testAdapter({ session: () => session });

type Row = { id: string; status: string };
const columns: PlatformDataTableProps<Row>['columns'] = [
  { id: 'status', header: 'Status', cell: row => String(row.status) },
];

function makeLoadPage(total: number) {
  return vi.fn(async (q: PageQuery): Promise<ApiResponse<PageResult<Row>>> => ({
    outcome: 'ok',
    data: { rows: Array.from({ length: Math.min(3, total) }, (_, i) => ({ id: `r${q.page * q.pageSize + i + 1}`, status: `s${i}` })), total },
    assessments: [], trust: null, correlationId: 'c',
  }));
}

function Harness(props: { page: number | null; sorting: PageSort[]; onChange: TableUrlState['onChange']; loadPage: TableLoadPage<Row>; filterKey?: string }) {
  return <I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={adapter} registry={registry}>
    <PlatformDataTable
      title="T" ariaLabel="table" columns={columns} getRowId={r => r.id}
      loadPage={props.loadPage} filterKey={props.filterKey ?? 'f'} preferenceKey="test-table"
      pageSize={25} height={200}
      urlState={{ page: props.page, sorting: props.sorting, onChange: props.onChange }}
    />
  </PlatformProvider></I18nProvider>;
}

function UncontrolledHarness(props: { loadPage: TableLoadPage<Row> }) {
  return <I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={adapter} registry={registry}>
    <PlatformDataTable
      title="T" ariaLabel="table" columns={columns} getRowId={r => r.id}
      loadPage={props.loadPage} filterKey="f" preferenceKey="test-table" pageSize={25} height={200}
    />
  </PlatformProvider></I18nProvider>;
}

it('wraps the mixed trust badge in the table status line', async () => {
  const loadPage: TableLoadPage<Row> = async () => ({
    outcome: 'ok', data: { rows: [{ id: 'r1', status: 's' }], total: 1 }, assessments: [], correlationId: 'c',
    trust: { updatedAt: '2026-10-16T09:00:00', dataThrough: null, coverage: 1, source: 'fixture', provisional: true, sourceLogicVersions: ['v1', 'v2'] },
  });
  render(<UncontrolledHarness loadPage={loadPage} />);
  const badge = await screen.findByText('로직 버전 혼재');
  const button = screen.getByRole('button', { name: '데이터 신뢰 · 문제 없음 · 잠정 · 로직 버전 혼재' });
  expect(badge.parentElement).toBe(button);
  expect(button).toHaveClass('max-w-full', 'flex-wrap');
});

describe('PlatformDataTable inside a workspace panel', () => {
  it('draws its title heading visually hidden (the panel tab names it) and keeps the accessible name', async () => {
    const view = render(<InWorkspacePanelProvider value><UncontrolledHarness loadPage={makeLoadPage(3)} /></InWorkspacePanelProvider>);
    const heading = await screen.findByRole('heading', { name: 'T' });
    expect(heading).toHaveClass('sr-only');
    view.unmount();
    render(<UncontrolledHarness loadPage={makeLoadPage(3)} />);
    expect(await screen.findByRole('heading', { name: 'T' })).not.toHaveClass('sr-only');
  });
});

describe('PlatformDataTable wheel chaining at the row area edge (#700, 06 §15)', () => {
  const table = <PlatformDataTable title="T" ariaLabel="table" columns={columns} getRowId={r => r.id} loadPage={makeLoadPage(3)} filterKey="f" preferenceKey="test-table" pageSize={25} height={200} />;
  const pane = () => <I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={adapter} registry={registry}>
    <PaneScreenProvider paneId="a" screen={{ menuId: 'home', params: {}, query: '' }} onChange={() => {}} onLeave={() => {}}>{table}</PaneScreenProvider>
  </PlatformProvider></I18nProvider>;
  it.each([
    ['flow page', (n: ReactElement) => n, 'overscroll-contain'],
    ['workspace panel', (n: ReactElement) => <InWorkspacePanelProvider value>{n}</InWorkspacePanelProvider>, 'overscroll-auto'],
    ['board pane', () => pane(), 'overscroll-auto'],
  ])('%s: the row area is %s', async (_name, wrap, expected) => {
    render(wrap(<UncontrolledHarness loadPage={makeLoadPage(3)} />));
    const area = (await screen.findByRole('table', { name: 'table' })).parentElement;
    expect(area).toHaveClass(expected);
    expect(area).not.toHaveClass(expected === 'overscroll-auto' ? 'overscroll-contain' : 'overscroll-auto');
  });
});

describe('PlatformDataTable controlled mode (urlState)', () => {
  it('renders the given sort and page, and loadPage receives the 0-based page', async () => {
    const loadPage = makeLoadPage(30);
    render(<Harness page={2} sorting={[{ id: 'status', desc: false }]} onChange={vi.fn()} loadPage={loadPage} />);
    expect(await screen.findByText(/2\/2/)).toBeTruthy(); // pager shows 1-based page 2 of 2
    const header = screen.getByRole('columnheader', { name: /Status/ });
    expect(header).toHaveAttribute('aria-sort', 'ascending');
    expect(loadPage).toHaveBeenCalledWith({ page: 1, pageSize: 25, sorting: [{ id: 'status', desc: false }] }, expect.anything());
  });

  it('column headers on the sunken header row use secondary text, not muted (DESIGN.md pairing: muted on sunken is 4.47:1)', async () => {
    render(<Harness page={null} sorting={[]} onChange={vi.fn()} loadPage={makeLoadPage(3)} />);
    const header = await screen.findByRole('columnheader', { name: /Status/ });
    expect(header.className).toContain('bg-surface-sunken');
    expect(header.className).toContain('text-text-secondary');
    expect(header.className).not.toContain('text-text-muted');
  });

  it('header click reports the next sorting with page reset to null, reason user', async () => {
    const onChange = vi.fn();
    render(<Harness page={2} sorting={[]} onChange={onChange} loadPage={makeLoadPage(30)} />);
    await screen.findByText(/2\/2/);
    fireEvent.click(screen.getByRole('button', { name: 'Status' }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith({ sorting: [{ id: 'status', desc: false }], page: null }, 'user');
  });

  it('preserves the declared case on a sortable header', async () => {
    render(<Harness page={null} sorting={[]} onChange={vi.fn()} loadPage={makeLoadPage(3)} />);
    const header = await screen.findByRole('columnheader', { name: 'Status' });
    const sortButton = within(header).getByRole('button', { name: 'Status' });
    expect(sortButton.className).not.toMatch(/\b(?:uppercase|lowercase|capitalize)\b/);
  });

  it('Next reports the same sorting with the 1-based page, Previous from page 2 reports null', async () => {
    const onChange = vi.fn();
    const loadPage = makeLoadPage(30);
    const view = render(<Harness page={null} sorting={[{ id: 'status', desc: true }]} onChange={onChange} loadPage={loadPage} />);
    await screen.findByText(/1\/2/);
    expect(screen.getByRole('button', { name: '이전' })).toBeDisabled();
    expect(loadPage).toHaveBeenCalledWith(expect.objectContaining({ page: 0 }), expect.anything());
    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith({ sorting: [{ id: 'status', desc: true }], page: 2 }, 'user');

    view.rerender(<Harness page={2} sorting={[{ id: 'status', desc: true }]} onChange={onChange} loadPage={loadPage} />);
    await screen.findByText(/2\/2/);
    fireEvent.click(screen.getByRole('button', { name: '이전' }));
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenLastCalledWith({ sorting: [{ id: 'status', desc: true }], page: null }, 'user');
  });

  it('a filterKey change does not call onChange — the page owns resets', async () => {
    const onChange = vi.fn();
    const loadPage = makeLoadPage(30);
    const view = render(<Harness page={2} sorting={[{ id: 'status', desc: false }]} onChange={onChange} loadPage={loadPage} />);
    await screen.findByText(/2\/2/);
    view.rerender(<Harness page={2} sorting={[{ id: 'status', desc: false }]} onChange={onChange} loadPage={loadPage} filterKey="g" />);
    await waitFor(() => expect(loadPage).toHaveBeenCalledTimes(2)); // refetches under the new context identity
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('PlatformDataTable out-of-range page clamp (#314)', () => {
  const keptSort: PageSort[] = [{ id: 'status', desc: true }];

  function ClampHarness(props: { page: number | null; onChange: TableUrlState['onChange']; loadPage: TableLoadPage<Row> }) {
    return <I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={adapter} registry={registry}>
      <PlatformDataTable
        title="T" ariaLabel="table" columns={columns} getRowId={r => r.id}
        loadPage={props.loadPage} filterKey="f" preferenceKey="test-table-clamp"
        pageSize={20} height={200}
        urlState={{ page: props.page, sorting: keptSort, onChange: props.onChange }}
      />
    </PlatformProvider></I18nProvider>;
  }

  it('clamps a page-9 deeplink after a normal page 1 to the last page once, keeping the sort', async () => {
    const loadPage = makeLoadPage(54);
    const onChange = vi.fn();
    const view = render(<ClampHarness page={1} onChange={onChange} loadPage={loadPage} />);
    expect(await screen.findByText(/1\/3/)).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();
    view.rerender(<ClampHarness page={9} onChange={onChange} loadPage={loadPage} />);
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
    expect(onChange).toHaveBeenCalledWith({ sorting: keptSort, page: 3 }, 'clamp');
    expect(screen.queryByText(/9\/3/)).toBeNull();
    expect(screen.getByText('54건 · 3페이지')).toBeTruthy();
  });

  it('a settled out-of-range response the consumer ignored stops loading and shows count and total pages only', async () => {
    const loadPage = makeLoadPage(54);
    const onChange = vi.fn();
    const view = render(<ClampHarness page={9} onChange={onChange} loadPage={loadPage} />);
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
    expect(onChange).toHaveBeenCalledWith({ sorting: keptSort, page: 3 }, 'clamp');
    expect(screen.queryByText('불러오는 중…')).toBeNull();
    expect(screen.queryByText(/9\/3/)).toBeNull();
    expect(screen.getByText('54건 · 3페이지')).toBeTruthy();
    // A fresh urlState object with the same values must not re-notify the clamp or refetch.
    view.rerender(<ClampHarness page={9} onChange={onChange} loadPage={loadPage} />);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(loadPage).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('불러오는 중…')).toBeNull();
    expect(screen.getByText('54건 · 3페이지')).toBeTruthy();
  });

  it('keeps the loading text while a reflected clamp refetch is in flight, then shows the clamped page', async () => {
    const settle: ((response: ApiResponse<PageResult<Row>>) => void)[] = [];
    const loadPage = vi.fn(() => new Promise<ApiResponse<PageResult<Row>>>(done => { settle.push(done); }));
    const onChange = vi.fn();
    function Host() {
      const [page, setPage] = useState<number | null>(9);
      return <ClampHarness page={page} loadPage={loadPage} onChange={(next, reason) => { onChange(next, reason); setPage(next.page); }} />;
    }
    render(<Host />);
    await act(async () => { itemAt(settle, 0)({ outcome: 'ok', data: { rows: [{ id: 'r9', status: 's' }], total: 54 }, assessments: [], trust: null, correlationId: 'p9' }); });
    expect(onChange).toHaveBeenCalledWith({ sorting: keptSort, page: 3 }, 'clamp');
    expect(screen.getByText('불러오는 중…')).toBeTruthy();
    expect(screen.queryByText(/9\/3/)).toBeNull();
    await act(async () => { itemAt(settle, 1)({ outcome: 'ok', data: { rows: [{ id: 'r3', status: 's' }], total: 54 }, assessments: [], trust: null, correlationId: 'p3' }); });
    expect(await screen.findByText(/3\/3/)).toBeTruthy();
  });

  it('clamps each page-9 response once when the controlled page returns to 9 after 3', async () => {
    const loadPage = makeLoadPage(54);
    const clamps: { page: number | null; sorting: PageSort[] }[] = [];
    function Host() {
      const [page, setPage] = useState<number | null>(1);
      return <>
        <button type="button" onClick={() => setPage(9)}>deeplink</button>
        <ClampHarness page={page} loadPage={loadPage} onChange={(next, reason) => {
          if (reason === 'clamp') clamps.push(next);
          setPage(next.page);
        }} />
      </>;
    }
    render(<Host />);
    expect(await screen.findByText(/1\/3/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'deeplink' }));
    await waitFor(() => expect(clamps).toEqual([{ sorting: keptSort, page: 3 }]));
    expect(await screen.findByText(/3\/3/)).toBeTruthy();
    expect(screen.queryByText(/9\/3/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'deeplink' }));
    await waitFor(() => expect(clamps).toEqual([{ sorting: keptSort, page: 3 }, { sorting: keptSort, page: 3 }]));
    expect(await screen.findByText(/3\/3/)).toBeTruthy();
    expect(loadPage.mock.calls.map(call => call[0].page)).toEqual([0, 8, 2, 8, 2]);
  });

  it.each([
    ['ok', makeLoadPage(0)],
    ['empty', vi.fn(async (): Promise<ApiResponse<PageResult<Row>>> => ({ outcome: 'empty', data: { rows: [], total: 0 }, assessments: [], trust: null, correlationId: 'empty' }))],
  ])('clamps a %s response with total 0 on page 2 to the first page', async (_name, loadPage) => {
    const onChange = vi.fn();
    render(<ClampHarness page={2} onChange={onChange} loadPage={loadPage} />);
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
    expect(onChange).toHaveBeenCalledWith({ sorting: keptSort, page: null }, 'clamp');
  });

  it.each(['error', 'timeout', 'forbidden', 'too_large'] as const)('does not clamp a %s response on page 9', async outcome => {
    const onChange = vi.fn();
    const loadPage = vi.fn(async () => ({ outcome, data: null, assessments: [], trust: null, correlationId: 'e' }));
    render(<ClampHarness page={9} onChange={onChange} loadPage={loadPage} />);
    await waitFor(() => expect(loadPage).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByText('불러오는 중…')).toBeNull());
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.queryByText(/9\/3/)).toBeNull();
  });

  it('clamps an uncontrolled page to the last page the response still covers and keeps the sort', async () => {
    let total = 40;
    const loadPage = vi.fn(async (q: PageQuery): Promise<ApiResponse<PageResult<Row>>> => {
      if (q.page > 0) total = 10;
      return { outcome: 'ok', data: { rows: [{ id: `r${q.page}`, status: 's' }], total }, assessments: [], trust: null, correlationId: 'c' };
    });
    render(<UncontrolledHarness loadPage={loadPage} />);
    expect(await screen.findByText(/1\/2/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Status' }));
    await waitFor(() => expect(screen.getByRole('columnheader', { name: /Status/ })).toHaveAttribute('aria-sort', 'ascending'));
    await waitFor(() => expect(screen.getByRole('button', { name: '다음' })).not.toHaveAttribute('aria-disabled'));
    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    expect(await screen.findByText(/1\/1/)).toBeTruthy();
    expect(screen.queryByText(/2\/1/)).toBeNull();
    expect(screen.getByRole('columnheader', { name: /Status/ })).toHaveAttribute('aria-sort', 'ascending');
    expect(loadPage).toHaveBeenLastCalledWith(expect.objectContaining({ page: 0, sorting: [{ id: 'status', desc: false }] }), expect.anything());
  });

  it('moves focus to the opposite pager when the out-of-range response disables the focused one', async () => {
    let resolve!: (response: ApiResponse<PageResult<Row>>) => void;
    const loadPage = vi.fn(() => new Promise<ApiResponse<PageResult<Row>>>(done => { resolve = done; }));
    const onChange = vi.fn();
    function Host() {
      const [page, setPage] = useState<number | null>(9);
      return <ClampHarness page={page} loadPage={loadPage} onChange={(next, reason) => { onChange(next, reason); setPage(next.page); }} />;
    }
    render(<Host />);
    const next = screen.getByRole('button', { name: '다음' });
    act(() => next.focus());
    expect(next).toHaveFocus();
    const response = await makeLoadPage(54)({ page: 8, pageSize: 20, sorting: keptSort });
    await act(async () => { resolve(response); });
    await waitFor(() => expect(onChange).toHaveBeenCalledWith({ sorting: keptSort, page: 3 }, 'clamp'));
    expect(screen.getByRole('button', { name: '이전' })).toHaveFocus();
  });
});

describe('PlatformDataTable pager focus', () => {
  const ok = (page = 0): ApiResponse<PageResult<Row>> => ({
    outcome: 'ok', data: { rows: [{ id: `r${page}`, status: 'ready' }], total: 30 },
    assessments: [], trust: null, correlationId: 'pager',
  });

  async function setup(startPage = 1) {
    let resolve!: (response: ApiResponse<PageResult<Row>>) => void;
    const loadPage = vi.fn<TableLoadPage<Row>>()
      .mockResolvedValueOnce(ok(startPage - 1))
      .mockImplementation(() => new Promise(done => { resolve = done; }));
    const onChange = vi.fn();
    function Controlled() {
      const [page, setPage] = useState<number | null>(startPage);
      return <><input aria-label="elsewhere" /><Harness page={page} sorting={[]} loadPage={loadPage}
        onChange={(next, reason) => { onChange(next, reason); setPage(next.page); }} /></>;
    }
    render(<Controlled />);
    await screen.findByText(new RegExp(`${startPage}/2`));
    const button = screen.getByRole('button', { name: startPage === 1 ? '다음' : '이전' });
    act(() => button.focus());
    fireEvent.click(button);
    await waitFor(() => expect(loadPage).toHaveBeenCalledTimes(2));
    return { button, onChange, finish: async (response: ApiResponse<PageResult<Row>>) => {
      await act(async () => resolve(response));
    } };
  }

  it.each([1, 2])('keeps page %i request enabled with aria-disabled until settled', async startPage => {
    const { button, finish } = await setup(startPage);
    expect(button).not.toBeDisabled();
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).toHaveFocus();
    await finish(ok(startPage === 1 ? 1 : 0));
    expect(button).toBeDisabled();
    expect(button).not.toHaveAttribute('aria-disabled');
  });

  it.each([1, 2])('moves owned focus to the opposite pager at the boundary from page %i', async startPage => {
    const { finish } = await setup(startPage);
    await finish(ok(startPage === 1 ? 1 : 0));
    expect(screen.getByRole('button', { name: startPage === 1 ? '이전' : '다음' })).toHaveFocus();
  });

  it.each([
    ['error', true], ['timeout', true], ['error', false],
    ['forbidden', false], ['too_large', false], ['empty', false],
  ] as const)('moves owned focus after %s with retryable = %s', async (outcome, retryable) => {
    const { finish } = await setup(outcome === 'empty' ? 2 : 1);
    await finish({ outcome, data: null, assessments: [], trust: null, correlationId: 'failed',
      ...(retryable ? { recovery: { retryable: true } } : {}) });
    const section = screen.getByRole('region', { name: 'table' });
    if (retryable) {
      expect(within(section).getByRole('button', { name: '다시 시도' })).toHaveFocus();
    } else {
      expect(section).toHaveFocus();
      expect(section).toHaveAttribute('tabindex', '-1');
    }
    if (outcome !== 'empty') {
      expect(within(section).queryByText(/\d+건/)).toBeNull();
      expect(within(section).queryByText(/\d+\/\d+ 페이지/)).toBeNull();
    }
  });

  it.each(['error', 'timeout', 'forbidden', 'too_large'] as const)('preserves #299 count omission after delayed %s', async outcome => {
    const { finish } = await setup();
    await finish({ outcome, data: null, assessments: [], trust: null, correlationId: 'failed' });
    const section = screen.getByRole('region', { name: 'table' });
    expect(within(section).queryByText(/\d+건/)).toBeNull();
    expect(within(section).queryByText(/\d+\/\d+ 페이지/)).toBeNull();
    expect(within(section).getByRole('button', { name: '이전' })).toBeDisabled();
    expect(within(section).getByRole('button', { name: '다음' })).toBeDisabled();
  });

  it('ignores repeat activation while loading', async () => {
    const { button, onChange, finish } = await setup();
    fireEvent.click(button);
    expect(onChange).toHaveBeenCalledTimes(1);
    await finish(ok(1));
  });

  it.each(['ok', 'error', 'forbidden'] as const)('does not steal focus moved elsewhere before %s', async outcome => {
    const { finish } = await setup();
    const input = screen.getByRole('textbox', { name: 'elsewhere' });
    act(() => input.focus());
    await finish(outcome === 'ok' ? ok(1) : { outcome, data: null, assessments: [], trust: null, correlationId: 'failed' });
    expect(input).toHaveFocus();
  });

  // #338 UX fold: Enter on "다시 시도" succeeds → the outcome state becomes the viewport and the button is gone;
  // focus must follow to the row viewport, not drop to body.
  it('moves owned focus to the row viewport when a successful retry removes the button', async () => {
    const { finish } = await setup();
    await finish({ outcome: 'error', data: null, assessments: [], trust: null, correlationId: 'failed', recovery: { retryable: true } });
    const retry = screen.getByRole('button', { name: '다시 시도' });
    expect(retry).toHaveFocus();
    fireEvent.click(retry);
    await finish(ok(1));
    expect(screen.getByLabelText('스크롤 가능한 행 영역')).toHaveFocus();
  });

  // #338 UX fold: Enter on "다시 시도" that settles on `empty` succeeds without rows — the outcome state
  // stays (no viewport), so the owned focus must land on the section, not drop to body.
  it('moves owned focus to the section when a retry settles on empty', async () => {
    const { finish } = await setup();
    await finish({ outcome: 'error', data: null, assessments: [], trust: null, correlationId: 'failed', recovery: { retryable: true } });
    const retry = screen.getByRole('button', { name: '다시 시도' });
    expect(retry).toHaveFocus();
    fireEvent.click(retry);
    await finish({ outcome: 'empty', data: { rows: [], total: 0 }, assessments: [], trust: null, correlationId: 'empty' });
    const section = screen.getByRole('region', { name: 'table' });
    expect(section).toHaveFocus();
    expect(section).toHaveAttribute('tabindex', '-1');
    expect(screen.queryByLabelText('스크롤 가능한 행 영역')).toBeNull(); // empty renders the outcome state, not the viewport
  });

  // #338 UX fold: while a request is in flight an identity change empties `shown`; the failure is not
  // decided yet, so the focused button must stay natively enabled (aria-disabled only) until settle.
  it('keeps the focused pager natively enabled while an identity change request is in flight, then recovers focus after a failure', async () => {
    let resolve!: (response: ApiResponse<PageResult<Row>>) => void;
    const loadPage = vi.fn<TableLoadPage<Row>>()
      .mockResolvedValueOnce(ok(1))
      // Repo lib is ES2022 (tooling/tsconfig/base.json): no Promise.withResolvers typing — same executor
      // shape as the setup() helper above, which rebinds `resolve` per call.
      .mockImplementation(() => new Promise<ApiResponse<PageResult<Row>>>(done => { resolve = done; }));
    const view = render(<Harness page={2} sorting={[]} onChange={vi.fn()} loadPage={loadPage} filterKey="f" />);
    await screen.findByText(/2\/2/);
    const previous = screen.getByRole('button', { name: '이전' });
    act(() => previous.focus());
    view.rerender(<Harness page={2} sorting={[]} onChange={vi.fn()} loadPage={loadPage} filterKey="g" />);
    await waitFor(() => expect(loadPage).toHaveBeenCalledTimes(2));
    expect(previous).not.toBeDisabled();
    expect(previous).toHaveAttribute('aria-disabled', 'true');
    await act(async () => resolve({ outcome: 'error', data: null, assessments: [], trust: null, correlationId: 'failed', recovery: { retryable: true } }));
    expect(screen.getByRole('button', { name: '다시 시도' })).toHaveFocus();
    expect(previous).toBeDisabled();
  });

  // #338 UX fold, the original repro: 이전 from page 2 (page 0 request in flight) → a Context change
  // empties `shown` and collapses shownPage to effectivePage 0. The failure is not decided, so the
  // focused button must stay natively enabled until the response settles; a failure then recovers
  // focus onto the retry button.
  it('keeps the focused 이전 natively enabled when a Context change lands while its page request is in flight', async () => {
    let resolve!: (response: ApiResponse<PageResult<Row>>) => void;
    const loadPage = vi.fn<TableLoadPage<Row>>()
      .mockResolvedValueOnce(ok(1))
      .mockImplementation(() => new Promise<ApiResponse<PageResult<Row>>>(done => { resolve = done; }));
    function Host({ filterKey }: { filterKey: string }) {
      const [page, setPage] = useState<number | null>(2);
      return <Harness page={page} sorting={[]} loadPage={loadPage} filterKey={filterKey}
        onChange={next => setPage(next.page)} />;
    }
    const view = render(<Host filterKey="f" />);
    await screen.findByText(/2\/2/);
    const previous = screen.getByRole('button', { name: '이전' });
    act(() => previous.focus());
    fireEvent.click(previous); // reports page null → the page 0 request is in flight
    await waitFor(() => expect(loadPage).toHaveBeenCalledTimes(2));
    view.rerender(<Host filterKey="g" />); // Context change while that request is unsettled
    await waitFor(() => expect(loadPage).toHaveBeenCalledTimes(3));
    expect(previous).not.toBeDisabled();
    expect(previous).toHaveAttribute('aria-disabled', 'true');
    expect(previous).toHaveFocus();
    await act(async () => resolve({ outcome: 'error', data: null, assessments: [], trust: null, correlationId: 'failed', recovery: { retryable: true } }));
    expect(screen.getByRole('button', { name: '다시 시도' })).toHaveFocus();
    expect(previous).toBeDisabled();
  });
});

describe('PlatformDataTable active row marker (06 §26: never color alone)', () => {
  // jsdom reports zero layout; the same fixed metrics as the #160 block keep the virtual rows rendered.
  const originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
  const originalOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
  beforeAll(() => {
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get() { return (this as Element).getAttribute('role') === 'row' ? 32 : 420; } });
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get() { return 800; } });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const height = this.getAttribute('role') === 'row' ? 32 : 420;
      return { height, width: 800, top: 0, left: 0, right: 800, bottom: height, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    });
  });
  afterAll(() => {
    vi.restoreAllMocks();
    if (originalOffsetHeight) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', originalOffsetHeight);
    if (originalOffsetWidth) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', originalOffsetWidth);
  });

  it.each([
    ['without an action column', false],
    ['with a trailing action column', true],
  ])('marks the active row with aria-current, one scroll-pinned bar and weight on the first data cell (%s)', async (_name, withAction) => {
    render(<I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={adapter} registry={registry}>
      <PlatformDataTable
        title="T" ariaLabel="table" columns={columns} getRowId={r => r.id}
        loadPage={makeLoadPage(3)} filterKey="f" preferenceKey={withAction ? 'test-table-active-action' : 'test-table-active'} pageSize={25} height={200}
        activeRowId="r2"
        rowAction={withAction ? row => <button type="button">{row.id} 열기</button> : undefined}
      />
    </PlatformProvider></I18nProvider>);
    await screen.findByText('s1'); // r2's status: the first page has rendered, not just the header row
    const rows = screen.getAllByRole('row').filter(row => row.getAttribute('data-row-id'));
    expect(rows).toHaveLength(3);
    const active = rows.find(row => row.getAttribute('data-row-id') === 'r2');
    if (!active) throw new Error('active row not rendered');
    expect(active).toHaveAttribute('aria-current', 'true');
    // Exactly one bar, on the zero-width marker pinned to the scrollport's left edge — not inside a cell (UXA-5).
    const markers = active.querySelectorAll('[data-active-row-marker]');
    expect(markers).toHaveLength(1);
    expect(markers[0]?.className).toContain('sticky');
    // No selection consumer (export off, no bulk actions): no checkbox column; the first data cell carries the weight.
    expect(active.querySelector('[data-column="_select"]')).toBeNull();
    expect(active.querySelector('[role="cell"]')).toHaveAttribute('data-column', 'status');
    const statusCell = active.querySelector('[data-column="status"]');
    expect(statusCell?.className).toContain('font-medium');
    for (const other of rows.filter(row => row.getAttribute('data-row-id') !== 'r2')) {
      expect(other.getAttribute('aria-current')).toBeNull();
      expect(other.querySelector('[data-active-row-marker]')).toBeNull();
    }
  });
});

describe('PlatformDataTable uncontrolled (no urlState) keeps internal state', () => {
  it('sort and page changes stay internal and loadPage is refetched', async () => {
    const loadPage = makeLoadPage(30);
    render(<UncontrolledHarness loadPage={loadPage} />);
    expect(await screen.findByText(/1\/2/)).toBeTruthy();
    const header = screen.getByRole('columnheader', { name: /Status/ });
    expect(header).toHaveAttribute('aria-sort', 'none');
    fireEvent.click(screen.getByRole('button', { name: 'Status' }));
    expect(header).toHaveAttribute('aria-sort', 'ascending');
    await waitFor(() => expect(screen.getByRole('button', { name: '다음' })).not.toHaveAttribute('aria-disabled')); // sort refetch settles
    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    expect(await screen.findByText(/2\/2/)).toBeTruthy();
    expect(loadPage).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1 }), expect.anything());
  });
});

describe('PlatformColumn conversion defaults (#160)', () => {
  // jsdom reports zero layout, so @tanstack/react-virtual computes an empty virtual range and no
  // table row renders (the tests outside this block only assert the footer/header). Small fixed
  // metrics — rows 32px, other elements 420px/800px — keep getVirtualItems() populated for the
  // cell-render assertions below, scoped to this block and restored after it. observeElementRect
  // reads offsetWidth/Height; measureElement reads getBoundingClientRect.
  const originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
  const originalOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
  beforeAll(() => {
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get() { return (this as Element).getAttribute('role') === 'row' ? 32 : 420; } });
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get() { return 800; } });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const height = this.getAttribute('role') === 'row' ? 32 : 420;
      return { height, width: 800, top: 0, left: 0, right: 800, bottom: height, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    });
  });
  afterAll(() => {
    vi.restoreAllMocks();
    if (originalOffsetHeight) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', originalOffsetHeight);
    if (originalOffsetWidth) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', originalOffsetWidth);
  });

  type Plain = { id: string; status: string | null; visits: number };
  const plainRows: Plain[] = [
    { id: 'r1', status: 's1', visits: 3 },
    { id: 'r2', status: null, visits: 4 },
  ];
  // No value/cell: the defaults must read row[id] and render String(value), '' for null.
  const plainColumns: PlatformDataTableProps<Plain>['columns'] = [
    { id: 'status', header: 'Status' },
    { id: 'visits', header: 'Visits', align: 'right' },
    { id: 'fixed', header: 'Fixed', sortable: false, hideable: false },
  ];

  function PlainHarness(props: { onChange?: TableUrlState['onChange'] }) {
    const loadPage = vi.fn(async (): Promise<ApiResponse<PageResult<Plain>>> => ({
      outcome: 'ok', data: { rows: plainRows, total: plainRows.length }, assessments: [], trust: null, correlationId: 'c',
    }));
    return <I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={adapter} registry={registry}>
      <PlatformDataTable<Plain>
        title="T" ariaLabel="table" columns={plainColumns} getRowId={r => r.id}
        loadPage={loadPage} filterKey="f" preferenceKey="plain-table" pageSize={25} height={200}
        urlState={{ page: null, sorting: [], onChange: props.onChange ?? (() => {}) }}
      />
    </PlatformProvider></I18nProvider>;
  }

  const cellOf = (rowId: string, column: string) => document.querySelector(`[data-row-id="${rowId}"] [data-column="${column}"]`);

  it('cell defaults to String(row[id]) with "" for null; align right renders the tabular class', async () => {
    render(<PlainHarness />);
    expect(await screen.findByText('s1')).toBeTruthy(); // value default row[id], cell default String(value)
    expect(cellOf('r2', 'status')!.textContent).toBe(''); // null/undefined renders ''
    expect(screen.getByText('3')).toBeTruthy(); // number renders via String(), not raw ReactNode
    expect(cellOf('r1', 'visits')!.className).toContain('justify-end text-right tabular');
  });

  it('sortable: false renders no sort button; hideable: false has no visibility checkbox in the column menu (#556a: it still lists, to move)', async () => {
    render(<PlainHarness />);
    await screen.findByText('s1');
    expect(screen.queryByRole('button', { name: 'Fixed' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '컬럼' }));
    const menu = (await screen.findByText('컬럼 설정 (브라우저에 저장)')).parentElement!;
    expect(within(menu).queryByRole('checkbox', { name: 'Fixed' })).toBeNull();
    expect(within(menu).getByRole('button', { name: 'Fixed 위로' })).toBeTruthy();
    expect(within(menu).getByText('Status')).toBeTruthy();
  });

  // #239 (ADR-0024): width is set by dragging the header edge only; the Columns popover has a visibility checkbox and a
  // pin toggle per column, pinned columns grouped on top, and a reset.
  // The table keeps column preferences in localStorage; this environment has none, so these tests stub it.
  function stubStorage(initial: Record<string, string> = {}) {
    vi.stubGlobal('localStorage', memoryStorage());
    for (const [key, value] of Object.entries(initial)) localStorage.setItem(key, value);
  }

  it('column popover: no width slider, a pin toggle per column, pinned group on top, and reset to defaults', async () => {
    stubStorage();
    render(<PlainHarness />);
    await screen.findByText('s1');
    fireEvent.click(screen.getByRole('button', { name: '컬럼' }));
    const popover = await screen.findByRole('dialog');
    expect(within(popover).queryByRole('slider')).toBeNull();
    const pin = within(popover).getByRole('button', { name: 'Status 왼쪽 고정' });
    expect(pin).toHaveAttribute('aria-pressed', 'false');
    expect(within(popover).queryByText('고정됨')).toBeNull();
    pin.focus();
    fireEvent.click(pin);
    // the row moved to the pinned group; focus follows the same column's toggle
    expect(within(popover).getByRole('button', { name: 'Status 왼쪽 고정' })).toHaveAttribute('aria-pressed', 'true');
    expect(document.activeElement).toBe(within(popover).getByRole('button', { name: 'Status 왼쪽 고정' }));
    const pinnedGroup = within(popover).getByText('고정됨').parentElement!;
    expect(within(pinnedGroup).getByText('Status')).toBeTruthy();
    expect(within(popover).getByText('나머지')).toBeTruthy();
    fireEvent.click(within(popover).getByRole('button', { name: 'Status 왼쪽 고정' }));
    expect(document.activeElement).toBe(within(popover).getByRole('button', { name: 'Status 왼쪽 고정' }));
    expect(within(popover).getByRole('button', { name: 'Status 왼쪽 고정' })).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(within(popover).getByRole('button', { name: 'Status 왼쪽 고정' }));
    fireEvent.click(within(popover).getByRole('checkbox', { name: 'Visits' }));
    expect(within(popover).getByRole('checkbox', { name: 'Visits' })).toHaveAttribute('data-state', 'unchecked');
    fireEvent.click(within(popover).getByRole('button', { name: '기본값으로' }));
    expect(within(popover).getByRole('checkbox', { name: 'Visits' })).toHaveAttribute('data-state', 'checked');
    expect(within(popover).getByRole('button', { name: 'Status 왼쪽 고정' })).toHaveAttribute('aria-pressed', 'false');
    expect(within(popover).queryByText('고정됨')).toBeNull();
    vi.unstubAllGlobals();
  });

  // #556a: order controls in the Columns popover; the header order, the saved object and reset follow them.
  const headerOrder = () => [...document.querySelectorAll('[role="columnheader"][data-column]')].map(h => h.getAttribute('data-column'));

  it('column order: down/up buttons move a column, edges are disabled, focus stays, the move is announced, saved, and reset restores', async () => {
    stubStorage();
    render(<PlainHarness />);
    await screen.findByText('s1');
    expect(headerOrder()).toEqual(['status', 'visits', 'fixed']);
    fireEvent.click(screen.getByRole('button', { name: '컬럼' }));
    const popover = await screen.findByRole('dialog');
    expect(within(popover).getByRole('button', { name: 'Status 위로' })).toBeDisabled();
    expect(within(popover).getByRole('button', { name: 'Fixed 아래로' })).toBeDisabled();
    within(popover).getByRole('button', { name: 'Status 아래로' }).focus();
    fireEvent.click(within(popover).getByRole('button', { name: 'Status 아래로' }));
    expect(headerOrder()).toEqual(['visits', 'status', 'fixed']);
    expect(document.activeElement).toBe(within(popover).getByRole('button', { name: 'Status 아래로' }));
    expect(within(popover).getByText('Status 2번째로 이동')).toBeTruthy();
    expect(JSON.parse(localStorage.getItem('platform:columns:v1:user-a:plain-table')!).order).toEqual(['visits', 'status', 'fixed']);
    // at the edge the pressed button is disabled now: focus moves to its opposite
    fireEvent.click(within(popover).getByRole('button', { name: 'Status 아래로' }));
    expect(headerOrder()).toEqual(['visits', 'fixed', 'status']);
    expect(document.activeElement).toBe(within(popover).getByRole('button', { name: 'Status 위로' }));
    fireEvent.click(within(popover).getByRole('button', { name: '기본값으로' }));
    expect(headerOrder()).toEqual(['status', 'visits', 'fixed']);
    expect(JSON.parse(localStorage.getItem('platform:columns:v1:user-a:plain-table')!).order).toEqual([]);
    vi.unstubAllGlobals();
  });

  it('column order: a pinned column moves only inside the pinned group; pinning keeps the saved order', async () => {
    stubStorage({ 'plain-table': JSON.stringify({ sizing: {}, visibility: {}, pinning: { left: ['fixed', 'visits'] }, order: ['visits', 'status', 'fixed'] }) });
    render(<PlainHarness />);
    await screen.findByText('s1');
    expect(headerOrder()).toEqual(['visits', 'fixed', 'status']);
    fireEvent.click(screen.getByRole('button', { name: '컬럼' }));
    const popover = await screen.findByRole('dialog');
    expect(within(popover).getByRole('button', { name: 'Fixed 아래로' })).toBeDisabled();
    fireEvent.click(within(popover).getByRole('button', { name: 'Fixed 위로' }));
    expect(headerOrder()).toEqual(['fixed', 'visits', 'status']);
    vi.unstubAllGlobals();
  });

  it('column order: an old stored object without order loads in declaration order', async () => {
    stubStorage({ 'plain-table': JSON.stringify({ sizing: {}, visibility: {}, pinning: { left: [], right: [] } }) });
    render(<PlainHarness />);
    await screen.findByText('s1');
    expect(headerOrder()).toEqual(['status', 'visits', 'fixed']);
    vi.unstubAllGlobals();
  });

  it('column order: pointer drag on the handle moves the row within its group', async () => {
    stubStorage();
    render(<PlainHarness />);
    await screen.findByText('s1');
    fireEvent.click(screen.getByRole('button', { name: '컬럼' }));
    const popover = await screen.findByRole('dialog');
    const rows = [...popover.querySelectorAll<HTMLElement>('[data-column-pref-row]')];
    rows.forEach((row, i) => { row.getBoundingClientRect = () => ({ top: i * 30, bottom: i * 30 + 30, left: 0, right: 100, width: 100, height: 30, x: 0, y: i * 30, toJSON: () => ({}) }); });
    const handle = rows[0]?.querySelector<HTMLElement>('span[aria-hidden]')!;
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientY: 10 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 80 });
    fireEvent.pointerUp(handle, { pointerId: 1, clientY: 80 });
    expect(headerOrder()).toEqual(['visits', 'fixed', 'status']);
    vi.unstubAllGlobals();
  });

  // #556a F2: the first order write starts from what is shown, so a legacy pin list (pin order, not declaration order) is untouched by an unpinned move.
  const legacyColumns: PlatformDataTableProps<Plain>['columns'] = ['a', 'b', 'c', 'd'].map(id => ({ id, header: id.toUpperCase(), value: (r: Plain) => r.status }));
  function LegacyPinHarness() {
    const loadPage = vi.fn(async (): Promise<ApiResponse<PageResult<Plain>>> => ({
      outcome: 'ok', data: { rows: plainRows, total: plainRows.length }, assessments: [], trust: null, correlationId: 'c',
    }));
    return <I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={adapter} registry={registry}>
      <PlatformDataTable<Plain> title="T" ariaLabel="table" columns={legacyColumns} getRowId={r => r.id}
        loadPage={loadPage} filterKey="f" preferenceKey="legacy-pins" pageSize={25} height={200}
        urlState={{ page: null, sorting: [], onChange: () => {} }} />
    </PlatformProvider></I18nProvider>;
  }
  const legacyPins = () => ({ 'legacy-pins': JSON.stringify({ sizing: {}, visibility: {}, pinning: { left: ['c', 'a'], right: [] } }) });

  it('column order: the first unpinned button move keeps a legacy pin list unchanged; reload and export follow the same order', async () => {
    stubStorage(legacyPins());
    const view = render(<LegacyPinHarness />);
    await screen.findAllByText('s1');
    expect(headerOrder()).toEqual(['c', 'a', 'b', 'd']);
    fireEvent.click(screen.getByRole('button', { name: '컬럼' }));
    const popover = await screen.findByRole('dialog');
    fireEvent.click(within(popover).getByRole('button', { name: 'B 아래로' }));
    expect(headerOrder()).toEqual(['c', 'a', 'd', 'b']);
    const saved = JSON.parse(localStorage.getItem('platform:columns:v1:user-a:legacy-pins')!);
    expect(exportColumns(legacyColumns, saved).map(c => c.id)).toEqual(['c', 'a', 'd', 'b']);
    view.unmount();
    render(<LegacyPinHarness />);
    await screen.findAllByText('s1');
    expect(headerOrder()).toEqual(['c', 'a', 'd', 'b']);
    vi.unstubAllGlobals();
  });

  it('column order: the first unpinned drag move keeps a legacy pin list unchanged', async () => {
    stubStorage(legacyPins());
    render(<LegacyPinHarness />);
    await screen.findAllByText('s1');
    fireEvent.click(screen.getByRole('button', { name: '컬럼' }));
    const popover = await screen.findByRole('dialog');
    const rows = [...popover.querySelectorAll<HTMLElement>('[data-column-pref-row]')];
    rows.forEach((row, i) => { row.getBoundingClientRect = () => ({ top: i * 30, bottom: i * 30 + 30, left: 0, right: 100, width: 100, height: 30, x: 0, y: i * 30, toJSON: () => ({}) }); });
    // Rows are the pinned group [c, a] then the others [b, d]: drag b (row 2) to the end.
    const handle = rows[2]?.querySelector<HTMLElement>('span[aria-hidden]')!;
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientY: 70 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 200 });
    fireEvent.pointerUp(handle, { pointerId: 1, clientY: 200 });
    expect(headerOrder()).toEqual(['c', 'a', 'd', 'b']);
    vi.unstubAllGlobals();
  });

  it('double-clicking a header resize handle restores that column to its default width', async () => {
    stubStorage({ 'plain-table': JSON.stringify({ sizing: { status: 320 }, visibility: {}, pinning: { left: [], right: [] } }) });
    render(<PlainHarness />);
    await screen.findByText('s1');
    const header = () => document.querySelector<HTMLElement>('[role="columnheader"][data-column="status"]')!;
    expect(header().style.width).toBe('320px');
    fireEvent.doubleClick(header().querySelector('[data-column-resizer]')!);
    expect(header().style.width).not.toBe('320px');
    vi.unstubAllGlobals();
  });

  it('a header sort gesture reports the column id as PageSort[]', async () => {
    const onChange = vi.fn();
    render(<PlainHarness onChange={onChange} />);
    await screen.findByText('s1');
    fireEvent.click(screen.getByRole('button', { name: 'Visits' }));
    expect(onChange).toHaveBeenCalledWith({ sorting: [{ id: 'visits', desc: true }] satisfies PageSort[], page: null }, 'user');
  });
});

describe('PlatformColumn size default (#160 review P3-1)', () => {
  it('a column without size carries no own size key, so the table defaultColumn.size applies', () => {
    expect(Object.prototype.hasOwnProperty.call(toColumnDef({ id: 'a', header: 'A' }), 'size')).toBe(false);
    expect(toColumnDef({ id: 'b', header: 'B', size: 90 }).size).toBe(90);
  });

  // #160 review N1: the conversion stays internal — the public entry never exposes an engine type.
  it('keeps toColumnDef out of the public @ap/components entry', () => {
    expect('toColumnDef' in publicApi).toBe(false);
  });
});

describe('jsdom layout stub stays scoped to the #160 block (review P3-3)', () => {
  it('offsetWidth and getBoundingClientRect are restored after the block', () => {
    expect(document.createElement('div').offsetWidth).toBe(unstubbedOffsetWidth);
    expect(vi.isMockFunction(Element.prototype.getBoundingClientRect)).toBe(false);
  });
});

// ---- table-owned export (#173) ----

const exportRegistry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'export-menu' })],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'export-menu', group: groupId('overview'), primary: true, label: { ko: '내보내기', en: 'Export' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'management', features: { export: true, savedView: false, annotate: false, compare: false }, pageKeys: [] }],
});

/** 조회 정보 global rows (#173 P2-3): same menu shape, but it applies every Context key the sheet must render. */
const contextRegistry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'export-menu' })],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'export-menu', group: groupId('overview'), primary: true, label: { ko: '내보내기', en: 'Export' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: false,
    context: { ...noContext, roomNames: 'apply', condition: 'apply', selection: 'apply', lot: 'apply', ppid: 'apply', recipe: 'apply', metric: 'apply' },
    pageType: 'management', features: { export: true, savedView: false, annotate: false, compare: false }, pageKeys: [] }],
});

/** 기간/Scope gate (#173 review N-P2-1): time referenced only vs time applied + Scope required. */
const gateRegistry = (time: 'reference' | 'apply', requiresScope: boolean) => createRegistry({
  spaces: [testSpace({ homeMenuId: 'export-menu' })],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'export-menu', group: groupId('overview'), primary: true, label: { ko: '내보내기', en: 'Export' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope,
    context: { ...noContext, time }, pageType: 'management', features: { export: true, savedView: false, annotate: false, compare: false }, pageKeys: [] }],
});
const timeReferenceRegistry = gateRegistry('reference', false);
const timeApplyRegistry = gateRegistry('apply', true);

/** File-name sanitize (#173 P3-12): a menu id with a space and a dot must become a safe file name base. */
const dirtyMenuRegistry = createRegistry({
  // Space-less: a space menu's canonical path is built from its id and rejects whitespace; a platform menu keeps its manifest path.
  platformHomeMenuId: 'ex port.menu',
  spaces: [testSpace({ homeMenuId: 'space-home' })],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: null }, { id: groupId('equipment'), label: { ko: '설비', en: 'Equipment' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'space-home', group: groupId('equipment'), primary: true, label: { ko: '공간 홈', en: 'Space home' }, description: { ko: '', en: '' }, path: '/space-home', icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'management', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] },
    { id: 'ex port.menu', group: groupId('overview'), primary: true, label: { ko: '내보내기', en: 'Export' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'management', features: { export: true, savedView: false, annotate: false, compare: false }, pageKeys: [] }],
});

/** Sets the global Context once on mount (initial) and on click (context-change abort tests). */
function GlobalControls({ initial }: { initial?: Partial<GlobalContext> }) {
  const { setGlobal } = usePlatform();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- sets the Context once on mount, as documented above
  useEffect(() => { if (initial) setGlobal(initial); }, []);
  return <button type="button" onClick={() => setGlobal({ ppid: 'PP-CHANGED' })}>bump-ppid</button>;
}

/** Switches the I18nProvider to English on mount (storage is not writable in this environment). */
function SetLangEn() {
  const { setLang } = useI18n();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- switches the language once on mount, as documented above
  useEffect(() => { setLang('en'); }, []);
  return null;
}

type Download = { name: string; blob: Blob };
const downloads: Download[] = [];
const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;

/** Stands in for the shell's Toasts: body text plus the named detail note (F2, like StateMessage's 서버 세부). */
function ToastProbe() {
  const toasts = useToastsForTest();
  const { t } = useI18n();
  return <div data-testid="toast-probe">{toasts.map(toast => <p key={toast.id}>{toast.text}
    {toast.detail && <span role="note" aria-label={t('serverDetail')}>{toast.detail}</span>}
  </p>)}</div>;
}

function ExportHarness(props: {
  loadPage: TableLoadPage<Row>;
  exportRows?: NonNullable<PlatformDataTableProps<Row>['export']>['rows'] | undefined;
  exportNote?: string;
  exportFilterSummary?: NonNullable<PlatformDataTableProps<Row>['export']>['filterSummary'];
  exportContext?: NonNullable<PlatformDataTableProps<Row>['export']>['context'];
  filterKey?: string;
  /** Controlled sort (§6.1): the export request must carry the table's active sorting (#173 UX P2-6). */
  sorting?: PageSort[];
  registry?: typeof exportRegistry;
  /** Rendered inside the same PlatformProvider (global-Context controls for export tests). */
  probe?: ReactNode;
  columns?: PlatformDataTableProps<Row>['columns'];
}) {
  return <I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={adapter} registry={props.registry ?? exportRegistry}>
    <PlatformDataTable<Row>
      title="T" ariaLabel="table" columns={props.columns ?? columns} getRowId={r => r.id}
      loadPage={props.loadPage} filterKey={props.filterKey ?? 'f'} preferenceKey="test-export-table"
      pageSize={25} height={200} export={props.exportRows ? {
        rows: props.exportRows, note: props.exportNote, filterSummary: props.exportFilterSummary, context: props.exportContext,
      } : undefined}
      urlState={props.sorting === undefined ? undefined : { page: null, sorting: props.sorting, onChange: () => {} }}
    />
    {props.probe}
    <ToastProbe />
  </PlatformProvider></I18nProvider>;
}

const ok = (rows: Row[], trust?: ApiResponse<Row[]>['trust']): ApiResponse<Row[]> => ({ outcome: 'ok', data: rows, assessments: [], trust: trust ?? null, correlationId: 'c' });
const refused = (outcome: 'forbidden' | 'too_large' | 'error' | 'timeout'): ApiResponse<Row[]> => ({ outcome, data: null, assessments: [], trust: null, correlationId: 'c' });

// Same scoped jsdom layout stubs as the #160 block: without them the virtualizer renders no rows, so the
// row checkboxes (selection) never appear. Restored in this block's afterAll.
const originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
const originalOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
const blobText = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.onerror = () => reject(reader.error);
  reader.readAsText(blob);
});
const emptyEnvelope: ApiResponse<Row[]> = { outcome: 'empty', data: null, assessments: [], trust: null, correlationId: 'c' };
// FileReader.readAsText goes through the UTF-8 decoder, which consumes the BOM — so text assertions compare
// the payload and the BOM itself is asserted from the raw leading bytes (EF BB BF).
const blobHasBom = (blob: Blob) => new Promise<boolean>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer).slice(0, 3).toString() === '239,187,191');
  reader.onerror = () => reject(reader.error);
  reader.readAsArrayBuffer(blob);
});

const infoRows = (info: Record<string, unknown>) => Object.fromEntries(Object.keys(info).filter(k => k.startsWith('A')).map(k => [String(info[k]), info['B' + k.slice(1)]]));
const exportTrigger = () => screen.getByRole('button', { name: /^내보내기/ });
/** Toolbar D: open [내보내기 ▾] with the keyboard (Radix opens on Enter) and choose the item by its accessible name. */
async function exportVia(name: string | RegExp) {
  fireEvent.keyDown(exportTrigger(), { key: 'Enter' });
  fireEvent.click(await screen.findByRole('menuitem', { name }));
}
const FILTERED_CSV = /^필터 결과 전체 \d+행을 CSV로 내보내기$/;

describe('PlatformDataTable table-owned export (#173)', () => {
  beforeAll(() => {
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get() { return (this as Element).getAttribute('role') === 'row' ? 32 : 420; } });
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get() { return 800; } });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const height = this.getAttribute('role') === 'row' ? 32 : 420;
      return { height, width: 800, top: 0, left: 0, right: 800, bottom: height, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    });
    // Exports release their blob URLs on a 1s timer (#666): fake setTimeout so this block can flush those timers
    // instead of sleeping. shouldAdvanceTime keeps the fake clock moving with real time, so waitFor/findBy timeouts and
    // Radix timers behave as they do on real timers.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    URL.createObjectURL = (blob: Blob) => { downloads.push({ name: '', blob }); return 'blob:test'; };
    URL.revokeObjectURL = () => {};
    vi.spyOn(HTMLElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      const last = downloads[downloads.length - 1];
      if (last) last.name = this.download;
    });
  });
  afterAll(() => {
    // Fire the last 1s revoke timers while the stub is still in place: jsdom's revokeObjectURL is absent, so a timer
    // firing after the restore below would throw after this block.
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    if (originalOffsetHeight) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', originalOffsetHeight);
    if (originalOffsetWidth) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', originalOffsetWidth);
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
  });
  beforeEach(() => { downloads.length = 0; window.history.replaceState(null, '', '/'); }); // an alias entry redirects (ADR-0093): every test starts at the same address
  it('shows the button only when exportRows is given AND the manifest declares features.export', async () => {
    const loadPage = makeLoadPage(3);
    const { unmount } = render(<I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={adapter} registry={registry}>
      <PlatformDataTable<Row> title="T" ariaLabel="table" columns={columns} getRowId={r => r.id}
        loadPage={loadPage} filterKey="f" preferenceKey="test-export-table" pageSize={25} height={200}
        export={{ rows: (_request, _signal) => Promise.resolve(ok([])) }} />
    </PlatformProvider></I18nProvider>);
    await screen.findByText(/1\/1/);
    expect(screen.queryByRole('button', { name: /내보내기/ })).toBeNull(); // features.export false in this registry
    unmount();

    render(<ExportHarness loadPage={loadPage} />); // no exportRows
    await screen.findByText(/1\/1/);
    expect(screen.queryByRole('button', { name: /내보내기/ })).toBeNull();
  });

  it('exports the filtered set when nothing is selected: BOM + CRLF CSV from the column definitions, count toast', async () => {
    const exportRows = vi.fn(async () => ok([{ id: 'r1', status: 'a' }, { id: 'r2', status: 'b' }]));
    render(<ExportHarness loadPage={makeLoadPage(3)} exportRows={exportRows} />);
    await screen.findByText(/1\/1/);
    await exportVia(FILTERED_CSV);
    await waitFor(() => expect(downloads.length).toBe(1));
    expect(exportRows).toHaveBeenCalledWith({ scope: { kind: 'filtered' }, sorting: [] }, expect.anything());
    expect(downloads[0]?.name).toMatch(/^export-menu-\d{8}-\d{4}\.csv$/);
    expect(await blobText(itemAt(downloads, 0)?.blob)).toBe('Status\r\na\r\nb\r\n');
    expect(await blobHasBom(itemAt(downloads, 0)?.blob)).toBe(true);
    expect(screen.getByText('필터 결과 전체 2행을 CSV 파일로 내보냈습니다')).toBeTruthy();
  });

  it('shows a mixed page header after partial selection and selects the remaining page rows', async () => {
    render(<ExportHarness loadPage={makeLoadPage(3)} exportRows={async () => ok([])} />);
    await screen.findByText(/1\/1/);
    fireEvent.click(screen.getByRole('checkbox', { name: '선택 r1' }));
    const header = screen.getByRole('checkbox', { name: '현재 페이지 전체 선택' });
    expect(header).toHaveAttribute('aria-checked', 'mixed');
    expect(header.querySelector('.lucide-minus')).not.toBeNull();
    fireEvent.click(header);
    expect(header).toHaveAttribute('aria-checked', 'true');
    for (const id of ['r1', 'r2', 'r3']) {
      expect(screen.getByRole('checkbox', { name: `선택 ${id}` })).toHaveAttribute('aria-checked', 'true');
    }
  });

  it('exports only the selection, reconciles by getRowId and says which selected rows are gone', async () => {
    const exportRows = vi.fn(async (request: TableExportRequest) =>
      request.scope.kind === 'selected' ? ok([{ id: 'r1', status: 'a' }]) : ok([]));
    render(<ExportHarness loadPage={makeLoadPage(3)} exportRows={exportRows} />);
    await screen.findByText(/1\/1/);
    fireEvent.click(screen.getByRole('checkbox', { name: '선택 r1' }));
    fireEvent.click(screen.getByRole('checkbox', { name: '선택 r2' }));
    await exportVia('선택 2행을 CSV로 내보내기');
    await waitFor(() => expect(downloads.length).toBe(1));
    expect(exportRows).toHaveBeenCalledWith({ scope: { kind: 'selected', ids: ['r1', 'r2'] }, sorting: [] }, expect.anything());
    expect(await blobText(itemAt(downloads, 0)?.blob)).toBe('Status\r\na\r\n');
    expect(screen.getByText('선택 2행 중 1행 · 1행은 현재 결과에 없음')).toBeTruthy();
    expect(screen.getByText('선택 1행을 CSV 파일로 내보냈습니다')).toBeTruthy();
  });

  it.each(['forbidden', 'too_large', 'error', 'timeout'] as const)('builds no file for %s and toasts the reason', async outcome => {
    render(<ExportHarness loadPage={makeLoadPage(3)} exportRows={vi.fn(async () => refused(outcome))} />);
    await screen.findByText(/1\/1/);
    await exportVia(FILTERED_CSV);
    await waitFor(() => expect(screen.getByTestId('toast-probe').textContent).toContain('내보'));
    expect(downloads.length).toBe(0);
    const text = screen.getByTestId('toast-probe').textContent ?? '';
    expect(text).toContain(outcome === 'too_large' ? '내보내기 상한을 넘었습니다' : outcome === 'forbidden' ? '거부' : outcome === 'timeout' ? '시간 초과' : '수행하지 못했습니다');
  });

  it('empty outcome writes a header-only file', async () => {
    render(<ExportHarness loadPage={makeLoadPage(3)} exportRows={vi.fn(async () => emptyEnvelope)} />);
    await screen.findByText(/1\/1/);
    await exportVia(FILTERED_CSV);
    await waitFor(() => expect(downloads.length).toBe(1));
    expect(await blobText(itemAt(downloads, 0)?.blob)).toBe('Status\r\n');
    expect(screen.getByText('필터 결과 전체 0행을 CSV 파일로 내보냈습니다')).toBeTruthy();
  });

  it('suffixes -provisional before the extension and tells the data-through time in the toast; unknown stays unknown', async () => {
    render(<ExportHarness loadPage={makeLoadPage(3)} exportRows={vi.fn(async () => ok([{ id: 'r1', status: 'a' }], { updatedAt: '2026-10-02T09:00:00+09:00', dataThrough: null, coverage: null, provisional: true, source: 'mart' }))} />);
    await screen.findByText(/1\/1/);
    await exportVia(FILTERED_CSV);
    await waitFor(() => expect(downloads.length).toBe(1));
    expect(downloads[0]?.name).toMatch(/^export-menu-\d{8}-\d{4}-provisional\.csv$/);
    // dataThrough is null → “기준 시각 미확인”; updatedAt is never substituted as the data-through time.
    expect(screen.getByText('필터 결과 전체 1행을 CSV 파일로 내보냈습니다 · 잠정 데이터(기준 시각 미확인)')).toBeTruthy();
    expect(screen.getByTestId('toast-probe').textContent).not.toContain('2026-10-02 09:00');
  });

  it('appends exportNote to the completion toast', async () => {
    render(<ExportHarness loadPage={makeLoadPage(3)} exportRows={vi.fn(async () => ok([]))} exportNote="페이지 조건이 적용된 목록입니다" />);
    await screen.findByText(/1\/1/);
    await exportVia(FILTERED_CSV);
    await waitFor(() => expect(screen.getByText(/페이지 조건이 적용된 목록입니다/)).toBeTruthy());
    expect(screen.getByText('필터 결과 전체 0행을 CSV 파일로 내보냈습니다 · 페이지 조건이 적용된 목록입니다')).toBeTruthy();
  });

  it('refuses to build a file over the defensive client cap and says why', async () => {
    const rows = Array.from({ length: 100_001 }, (_, i) => ({ id: `r${i}`, status: 's' }));
    render(<ExportHarness loadPage={makeLoadPage(3)} exportRows={vi.fn(async () => ok(rows))} />);
    await screen.findByText(/1\/1/);
    await exportVia(FILTERED_CSV);
    await waitFor(() => expect(screen.getByTestId('toast-probe').textContent).toContain('100,000'));
    expect(downloads.length).toBe(0);
  });

  it('aborts an in-flight export on filterKey change, marks the trigger aria-disabled while running, and stays silent', async () => {
    let signal: AbortSignal | undefined;
    const exportRows = vi.fn((_request: unknown, s: AbortSignal) => new Promise<ApiResponse<Row[]>>(resolve => {
      signal = s;
      s.addEventListener('abort', () => resolve(refused('error')));
    }));
    const loadPage = makeLoadPage(3);
    const view = render(<ExportHarness loadPage={loadPage} exportRows={exportRows} />);
    await screen.findByText(/1\/1/);
    const button = exportTrigger() as HTMLButtonElement;
    await exportVia(FILTERED_CSV);
    await waitFor(() => expect(exportRows).toHaveBeenCalled());
    // aria-disabled + aria-busy, never native disabled: the trigger must stay focusable (UX P2-2).
    expect(button).not.toBeDisabled();
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(button.getAttribute('aria-busy')).toBe('true');

    view.rerender(<ExportHarness loadPage={loadPage} exportRows={exportRows} filterKey="g" />);
    await waitFor(() => expect(signal?.aborted).toBe(true));
    await waitFor(() => expect(exportTrigger().getAttribute('aria-disabled')).toBeNull());
    expect(downloads.length).toBe(0);
    expect(screen.getByTestId('toast-probe').textContent).toBe('');
  });

  // ---- toolbar D export menu (#173 step 2, #172 confirmed D) ----
  it('without a selection the menu has one group "필터 결과 전체 N행" with Excel then CSV, names carrying the target', async () => {
    render(<ExportHarness loadPage={makeLoadPage(3)} exportRows={vi.fn(async () => ok([]))} />);
    await screen.findByText(/1\/1/);
    fireEvent.keyDown(exportTrigger(), { key: 'Enter' });
    const menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map(item => item.getAttribute('aria-label')))
      .toEqual(['필터 결과 전체 3행을 Excel(.xlsx)로 내보내기', '필터 결과 전체 3행을 CSV로 내보내기']);
    expect(within(menu).getByText('필터 결과 전체 3행')).toBeTruthy();
    expect(within(menu).queryByText(/^선택/)).toBeNull();
  });

  it('with a selection the menu offers 선택 N행 and 필터 결과 전체 N행; choosing all-filtered exports {kind:filtered} without clearing the selection', async () => {
    const exportRows = vi.fn(async (_request: TableExportRequest) => ok([{ id: 'r1', status: 'a' }, { id: 'r2', status: 'b' }, { id: 'r3', status: 'c' }]));
    render(<ExportHarness loadPage={makeLoadPage(3)} exportRows={exportRows} />);
    await screen.findByText(/1\/1/);
    fireEvent.click(screen.getByRole('checkbox', { name: '선택 r1' }));
    fireEvent.keyDown(exportTrigger(), { key: 'Enter' });
    const menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map(item => item.getAttribute('aria-label'))).toEqual([
      '선택 1행을 Excel(.xlsx)로 내보내기', '선택 1행을 CSV로 내보내기',
      '필터 결과 전체 3행을 Excel(.xlsx)로 내보내기', '필터 결과 전체 3행을 CSV로 내보내기',
    ]);
    expect(within(menu).getByRole('separator')).toBeTruthy();
    fireEvent.click(within(menu).getByRole('menuitem', { name: '필터 결과 전체 3행을 CSV로 내보내기' }));
    await waitFor(() => expect(downloads.length).toBe(1));
    expect(exportRows).toHaveBeenCalledWith({ scope: { kind: 'filtered' }, sorting: [] }, expect.anything());
    expect(await blobText(itemAt(downloads, 0)?.blob)).toBe('Status\r\na\r\nb\r\nc\r\n');
    expect(screen.getByTestId('selected-count').textContent).toBe('1행 선택'); // selection kept (UX P3-1: row unit)
    expect(screen.getByText('필터 결과 전체 3행을 CSV 파일로 내보냈습니다')).toBeTruthy();
  });

  it('Escape closes the menu and returns focus to the trigger', async () => {
    render(<ExportHarness loadPage={makeLoadPage(3)} exportRows={vi.fn(async () => ok([]))} />);
    await screen.findByText(/1\/1/);
    fireEvent.keyDown(exportTrigger(), { key: 'Enter' });
    const menu = await screen.findByRole('menu');
    fireEvent.keyDown(menu, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(document.activeElement).toBe(exportTrigger());
  });

  it('selection Excel export: .xlsx with numbers kept, 조회 정보 from the response trust, Excel toast', async () => {
    const trust = { updatedAt: '2026-10-02T09:00:00+09:00', dataThrough: '2026-10-02T08:00:00+09:00', coverage: 0.97, metricVersion: '3', provisional: true, source: 'mart' };
    const exportRows = vi.fn(async () => ({ ...ok([{ id: 'r1', status: '=1+1' }, { id: 'r2', status: 'b' }], trust), correlationId: 'corr-1' }));
    render(<ExportHarness loadPage={makeLoadPage(3)} exportRows={exportRows} />);
    await screen.findByText(/1\/1/);
    fireEvent.click(screen.getByRole('checkbox', { name: '선택 r1' }));
    fireEvent.click(screen.getByRole('checkbox', { name: '선택 r2' }));
    await exportVia('선택 2행을 Excel(.xlsx)로 내보내기');
    await waitFor(() => expect(downloads.length).toBe(1));
    expect(exportRows).toHaveBeenCalledWith({ scope: { kind: 'selected', ids: ['r1', 'r2'] }, sorting: [] }, expect.anything());
    expect(downloads[0]?.name).toMatch(/^export-menu-\d{8}-\d{4}-provisional\.xlsx$/);
    const { sheetNames, sheets } = await readXlsx(itemAt(downloads, 0)?.blob);
    const data = itemAt(sheets, 0);
    const info = itemAt(sheets, 1);
    expect(sheetNames).toEqual(['데이터', '조회 정보']);
    expect([data?.A1, data?.A2, data?.A3]).toEqual(['Status', '=1+1', 'b']);
    const rows = Object.fromEntries(Object.keys(info).filter(k => k.startsWith('A')).map(k => [info?.[k], info?.['B' + k.slice(1)]]));
    // Values render like the screen (#173 P3-1): space-separated times, coverage as a "97.0%" string.
    expect(rows).toMatchObject({
      메뉴: 'export-menu', 대상: '선택 2행', '갱신 시각': '2026-10-02 09:00', '데이터 기준 시각': '2026-10-02 08:00',
      커버리지: '97.0%', '지표 버전': '3', '잠정 여부': '잠정', 원천: 'mart', 'Correlation ID': 'corr-1',
    });
    expect(rows.Scope).toBeUndefined(); // no Scope in this Context → empty, never invented
    expect(rows['내보낸 시각']).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    expect(screen.getByText('선택 2행을 Excel 파일로 내보냈습니다 · 잠정 데이터(데이터 기준 시각 2026-10-02 08:00)')).toBeTruthy();
  });

  // ---- #173 review fixes ----

  it('carries the table’s active sorting in the export request, so the export can follow the screen order (UX P2-6)', async () => {
    const exportRows = vi.fn(async () => ok([]));
    render(<ExportHarness loadPage={makeLoadPage(3)} exportRows={exportRows} sorting={[{ id: 'status', desc: true }]} />);
    await screen.findByText(/1\/1/);
    await exportVia(FILTERED_CSV);
    await waitFor(() => expect(downloads.length).toBe(1));
    expect(exportRows).toHaveBeenCalledWith({ scope: { kind: 'filtered' }, sorting: [{ id: 'status', desc: true }] }, expect.anything());
  });

  it('a column producing a Date is a serializer error, not a server failure: dev console.error names the column, no file', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const dateColumns: PlatformDataTableProps<Row>['columns'] = [...columns, { id: 'badAt', header: 'At', value: () => new Date('2026-10-02T00:00:00Z') }];
      render(<ExportHarness loadPage={makeLoadPage(3)} exportRows={vi.fn(async () => ok([{ id: 'r1', status: 'a' }]))} columns={dateColumns} />);
      await screen.findByText(/1\/1/);
      await exportVia(FILTERED_CSV);
      await waitFor(() => expect(screen.getByTestId('toast-probe').textContent).toContain('내보내기를 수행하지 못했습니다'));
      expect(downloads.length).toBe(0);
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(String(errorSpy.mock.calls[0]?.[0])).toContain('badAt');
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('releases the object URL after the click settles, not synchronously (Safari cancels synchronous revokes)', async () => {
    const revocations: string[] = [];
    const stubbedRevoke = URL.revokeObjectURL;
    const stubbedCreate = URL.createObjectURL;
    // A URL unique to this test: earlier tests release their own URLs on the same 1s timers.
    URL.revokeObjectURL = (url: string) => { revocations.push(url); };
    URL.createObjectURL = (blob: Blob) => { downloads.push({ name: '', blob }); return 'blob:revoke-test'; };
    try {
      render(<ExportHarness loadPage={makeLoadPage(3)} exportRows={vi.fn(async () => ok([{ id: 'r1', status: 'a' }]))} />);
      await screen.findByText(/1\/1/);
      await exportVia(FILTERED_CSV);
      await waitFor(() => expect(downloads.length).toBeGreaterThanOrEqual(1));
      expect(revocations).not.toContain('blob:revoke-test'); // synchronous revoke would race the download
      vi.advanceTimersByTime(1000); // the block's fake clock (beforeAll)
      expect(revocations).toContain('blob:revoke-test');
    } finally {
      URL.revokeObjectURL = stubbedRevoke;
      URL.createObjectURL = stubbedCreate;
    }
  });

  it('while a delayed export runs the trigger keeps focus and announces the target; the menu items are disabled', async () => {
    let finish: ((response: ApiResponse<Row[]>) => void) | undefined;
    const exportRows = vi.fn(() => new Promise<ApiResponse<Row[]>>(resolve => { finish = resolve; }));
    render(<ExportHarness loadPage={makeLoadPage(3)} exportRows={exportRows} />);
    await screen.findByText(/1\/1/);
    fireEvent.click(screen.getByRole('checkbox', { name: '선택 r1' }));
    const trigger = exportTrigger() as HTMLButtonElement;
    // The live region is mounted (empty) before the export starts, so the later text change is announced (N-P3-2).
    const status = screen.getByTestId('export-status');
    expect(status.getAttribute('role')).toBe('status');
    expect(status.textContent).toBe('');
    await exportVia('선택 1행을 Excel(.xlsx)로 내보내기');
    await waitFor(() => expect(trigger.getAttribute('aria-busy')).toBe('true'));
    // Radix returns focus to the trigger after the item runs — possible only because it is not natively disabled.
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(screen.getByTestId('export-status')).toBe(status); // same element, only its text changed
    expect(status.textContent).toBe('선택 1행을 Excel 파일로 준비 중입니다');

    // The keyboard can still open the menu while busy; every item is disabled, so a second choice is visibly unavailable (N-P3-1).
    fireEvent.keyDown(trigger, { key: 'Enter' });
    const busyMenu = await screen.findByRole('menu');
    const items = within(busyMenu).getAllByRole('menuitem');
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) expect(item.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(within(busyMenu).getByRole('menuitem', { name: '선택 1행을 CSV로 내보내기' }));
    expect(exportRows).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(busyMenu, { key: 'Escape' });

    finish!(ok([{ id: 'r1', status: 'a' }]));
    await waitFor(() => expect(downloads.length).toBe(1));
    await waitFor(() => expect(trigger.getAttribute('aria-busy')).toBeNull());
    expect(screen.getByTestId('export-status').textContent).toBe('');
  });

  it('without an ok result the filtered group label shows no count, and item names follow', async () => {
    const errorPage: TableLoadPage<Row> = async () => ({ outcome: 'error', data: null, assessments: [], trust: null, correlationId: 'c', message: 'boom' });
    render(<ExportHarness loadPage={errorPage} exportRows={vi.fn(async () => ok([]))} />);
    await screen.findByText('데이터를 불러오지 못했습니다');
    fireEvent.keyDown(exportTrigger(), { key: 'Enter' });
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByText('필터 결과 전체')).toBeTruthy(); // no “0행”: the count is unknown, not zero
    expect(within(menu).getAllByRole('menuitem').map(item => item.getAttribute('aria-label')))
      .toEqual(['필터 결과 전체를 Excel(.xlsx)로 내보내기', '필터 결과 전체를 CSV로 내보내기']);
  });

  it('sanitizes the file name base: only [A-Za-z0-9._-] survives (P3-12)', async () => {
    render(<ExportHarness registry={dirtyMenuRegistry} loadPage={makeLoadPage(3)} exportRows={vi.fn(async () => ok([]))} />);
    await screen.findByText(/1\/1/);
    await exportVia(FILTERED_CSV);
    await waitFor(() => expect(downloads.length).toBe(1));
    expect(downloads[0]?.name).toMatch(/^ex-port\.menu-\d{8}-\d{4}\.csv$/); // 'ex port.menu' → 'ex-port.menu'
  });

  it('조회 정보 carries the menu’s filter summary and the applied global Context keys, readably (P2-3)', async () => {
    const initial = {
      roomNames: ['PHOTO', 'ETCH'],
      condition: { stgroup: ['Etch-A'] } as GlobalContext['condition'],
      selection: Array.from({ length: 12 }, (_, i) => `EQ${i}`),
      lotIds: ['LOT-1'],
      ppid: 'PP-9',
      recipeIds: ['RCP-1'],
      metricId: 'cycle_time',
      metricVersion: '4',
    };
    render(<ExportHarness
      registry={contextRegistry}
      loadPage={makeLoadPage(3)}
      exportRows={vi.fn(async () => ok([{ id: 'r1', status: 'a' }]))}
      exportFilterSummary={[['검색어', 'etch'], ['상태', '사용중'], ['Maker', 'ACME']]}
      probe={<GlobalControls initial={initial} />}
    />);
    await screen.findByText(/1\/1/);
    await waitFor(() => expect(screen.getByRole('button', { name: 'bump-ppid' })).toBeTruthy());
    await exportVia('필터 결과 전체 3행을 Excel(.xlsx)로 내보내기');
    await waitFor(() => expect(downloads.length).toBe(1));
    const info = itemAt((await readXlsx(itemAt(downloads, 0)?.blob)).sheets, 1);
    const rows = Object.fromEntries(Object.keys(info).filter(k => k.startsWith('A')).map(k => [info?.[k], info?.['B' + k.slice(1)]]));
    // The kernel normalizes id sets (sorted unique) before the sheet sees them.
    const sortedRooms = [...initial.roomNames].sort();
    const sortedSelection = [...initial.selection].sort();
    expect(rows).toMatchObject({
      검색어: 'etch', 상태: '사용중', Maker: 'ACME',
      공정: sortedRooms.join(', '), '설비 그룹 조건': 'StGroup: Etch-A',
      '설비 선택': `12개: ${sortedSelection.slice(0, 10).join(', ')} …`, // ids, not exported rows (N-P3-6)
      Lot: '1개: LOT-1', PPID: 'PP-9', Recipe: '1개: RCP-1', '지표·버전': 'cycle_time v4',
    });
  });

  it('the export endpoint’s Context declaration wins over the manifest: keys it does not apply are omitted (R-P2-1)', async () => {
    // contextRegistry applies every key (like a catalog manifest applying metric for another endpoint), but the export
    // endpoint declares context {} → no global row and no 기간 row, even with a full global Context.
    render(<ExportHarness
      registry={contextRegistry}
      exportContext={{}}
      loadPage={makeLoadPage(3)}
      exportRows={vi.fn(async () => ok([]))}
      probe={<GlobalControls initial={{ roomNames: ['PHOTO'], ppid: 'PP-9', metricId: 'cycle_time', metricVersion: '4' }} />}
    />);
    await screen.findByText(/1\/1/);
    await waitFor(() => expect(screen.getByRole('button', { name: 'bump-ppid' })).toBeTruthy());
    await exportVia('필터 결과 전체 3행을 Excel(.xlsx)로 내보내기');
    await waitFor(() => expect(downloads.length).toBe(1));
    const info = (await readXlsx(itemAt(downloads, 0)?.blob)).sheets[1] as Record<string, unknown>;
    const names = Object.keys(info).filter(k => k.startsWith('A')).map(k => String(info[k]));
    expect(names).not.toContain('지표·버전');
    expect(names).not.toContain('공정');
    expect(names).not.toContain('PPID');
    expect(names).not.toContain('기간');
  });

  it('applied global keys outside the menu’s capabilities are omitted, never invented', async () => {
    // exportRegistry applies no Context key at all, yet the global Context is full → none of the rows appear.
    render(<ExportHarness
      loadPage={makeLoadPage(3)}
      exportRows={vi.fn(async () => ok([]))}
      probe={<GlobalControls initial={{ roomNames: ['PHOTO'], ppid: 'PP-9', metricId: 'cycle_time', metricVersion: '4' }} />}
    />);
    await screen.findByText(/1\/1/);
    await waitFor(() => expect(screen.getByRole('button', { name: 'bump-ppid' })).toBeTruthy());
    await exportVia('필터 결과 전체 3행을 Excel(.xlsx)로 내보내기');
    await waitFor(() => expect(downloads.length).toBe(1));
    const info = itemAt((await readXlsx(itemAt(downloads, 0)?.blob)).sheets, 1);
    const labels = Object.keys(info).filter(k => k.startsWith('A')).map(k => String(info?.[k]));
    expect(labels).not.toContain('공정');
    expect(labels).not.toContain('PPID');
    expect(labels).not.toContain('지표·버전');
  });

  it('aborts an in-flight export on unmount and on a global-Context change', async () => {
    const signals: AbortSignal[] = [];
    const exportRows = vi.fn((_request: unknown, s: AbortSignal) => {
      signals.push(s);
      return new Promise<ApiResponse<Row[]>>((resolve) => {
        s.addEventListener('abort', () => resolve(refused('error')));
      });
    });
    const loadPage = makeLoadPage(3);
    let view = render(<ExportHarness loadPage={loadPage} exportRows={exportRows} />);
    await screen.findByText(/1\/1/);
    await exportVia(FILTERED_CSV);
    await waitFor(() => expect(exportRows).toHaveBeenCalled());
    view.unmount();
    expect(signals[0]?.aborted).toBe(true);
    expect(downloads.length).toBe(0);

    view = render(<ExportHarness loadPage={loadPage} exportRows={exportRows} probe={<GlobalControls />} />);
    await screen.findByText(/1\/1/);
    await exportVia(FILTERED_CSV);
    await waitFor(() => expect(signals.length).toBe(2));
    fireEvent.click(screen.getByRole('button', { name: 'bump-ppid' }));
    await waitFor(() => expect(signals[1]?.aborted).toBe(true));
    expect(downloads.length).toBe(0);
    expect(screen.getByTestId('toast-probe').textContent).toBe(''); // cancelled exports stay silent
  });

  it('기간 and Scope rows appear only when the menu applies them (N-P2-1)', async () => {
    // exportRegistry: time 'unsupported' (none), requiresScope false — a full global Context must not leak into the sheet.
    render(<ExportHarness
      loadPage={makeLoadPage(3)}
      exportRows={vi.fn(async () => ok([]))}
      probe={<GlobalControls initial={{ scopeId: 'FAB1', from: '2026-09-01T00:00:00', to: '2026-09-02T00:00:00' }} />}
    />);
    await screen.findByText(/1\/1/);
    await waitFor(() => expect(screen.getByRole('button', { name: 'bump-ppid' })).toBeTruthy());
    await exportVia('필터 결과 전체 3행을 Excel(.xlsx)로 내보내기');
    await waitFor(() => expect(downloads.length).toBe(1));
    const info = itemAt((await readXlsx(itemAt(downloads, 0)?.blob)).sheets, 1);
    const labels = Object.keys(info).filter(k => k.startsWith('A')).map(k => String(info?.[k]));
    expect(labels).not.toContain('기간');
    expect(labels).not.toContain('Scope');
  });

  it('a time-reference menu writes no 기간 row; a time-apply, Scope-requiring menu writes both (N-P2-1)', async () => {
    const initial = { scopeId: 'FAB1', from: '2026-09-01T00:00:00', to: '2026-09-02T00:00:00' };
    const view = render(<ExportHarness registry={timeReferenceRegistry} loadPage={makeLoadPage(3)} exportRows={vi.fn(async () => ok([]))} probe={<GlobalControls initial={initial} />} />);
    await screen.findByText(/1\/1/);
    await waitFor(() => expect(screen.getByRole('button', { name: 'bump-ppid' })).toBeTruthy());
    await exportVia('필터 결과 전체 3행을 Excel(.xlsx)로 내보내기');
    await waitFor(() => expect(downloads.length).toBe(1));
    let rows = infoRows(itemAt((await readXlsx(itemAt(downloads, 0)?.blob)).sheets, 1));
    expect(rows['기간']).toBeUndefined();
    view.unmount();

    render(<ExportHarness registry={timeApplyRegistry} loadPage={makeLoadPage(3)} exportRows={vi.fn(async () => ok([]))} probe={<GlobalControls initial={initial} />} />);
    await screen.findByText(/1\/1/);
    await waitFor(() => expect(screen.getByRole('button', { name: 'bump-ppid' })).toBeTruthy());
    await exportVia('필터 결과 전체 3행을 Excel(.xlsx)로 내보내기');
    await waitFor(() => expect(downloads.length).toBe(2));
    rows = infoRows(itemAt((await readXlsx(itemAt(downloads, 1)?.blob)).sheets, 1));
    expect(rows['기간']).toBe(`${initial.from} – ${initial.to}`);
    expect(rows.Scope).toBe('FAB1');
  });

  it('in the en UI the workbook follows the UI language: sheet names, table labels, global-key labels, id-set counts (N-P3-4, N-P3-6)', async () => {
    render(<ExportHarness
      registry={contextRegistry}
      loadPage={makeLoadPage(3)}
      exportRows={vi.fn(async () => ok([{ id: 'r1', status: 'a' }], { updatedAt: '2026-10-02T09:00:00+09:00', dataThrough: '2026-10-02T08:00:00+09:00', coverage: 0.5, metricVersion: '1', provisional: false, source: 'mart' }))}
      exportFilterSummary={[['Search', 'etch']]}
      probe={<><SetLangEn /><GlobalControls initial={{ lotIds: ['LOT-1', 'LOT-2'], condition: { team: ['T1'] } as GlobalContext['condition'] }} /></>}
    />);
    await screen.findByText(/1\/1/);
    await waitFor(() => expect(screen.getByRole('button', { name: 'bump-ppid' })).toBeTruthy());
    fireEvent.keyDown(screen.getByRole('button', { name: /^Export/ }), { key: 'Enter' });
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Export all 3 filtered rows as Excel/ }));
    await waitFor(() => expect(downloads.length).toBe(1));
    const { sheetNames, sheets } = await readXlsx(itemAt(downloads, 0)?.blob);
    const info = itemAt(sheets, 1);
    expect(sheetNames).toEqual(['Data', 'Query info']);
    const rows = infoRows(info);
    expect(rows).toMatchObject({ Menu: 'export-menu', Target: 'all 1 filtered row', 'Updated at': '2026-10-02 09:00', Provisional: 'Final', Source: 'mart', Search: 'etch', Lot: '2 ids: LOT-1, LOT-2' });
    expect(Object.keys(rows).filter(label => /[가-힣]/.test(label))).toEqual([]);
    expect(Object.values(rows).filter(value => /[가-힣]/.test(String(value)))).toEqual([]);
  });

  it('an error refusal keeps the next action and puts the server message in the named detail (N-P3-3, R-P3-1, #304 F2)', async () => {
    const withMessage: ApiResponse<Row[]> = { outcome: 'error', data: null, assessments: [], trust: null, correlationId: 'corr-7', message: '시간 도메인이 다른 실행을 함께 내보낼 수 없습니다' };
    render(<ExportHarness loadPage={makeLoadPage(3)} exportRows={vi.fn(async () => withMessage)} />);
    await screen.findByText(/1\/1/);
    await exportVia(FILTERED_CSV);
    // The body names cause and action only; the server original stays as the named detail, never deleted (#304 F2).
    await waitFor(() => expect(screen.getByTestId('toast-probe').textContent).toContain('관리자에게 문의하세요'));
    const note = within(screen.getByTestId('toast-probe')).getByRole('note', { name: '서버 세부' });
    // The body is the text node beside the note (textContent would include the note itself).
    const body = note.previousSibling?.textContent ?? '';
    expect(body).toContain('관리자에게 문의하세요');
    expect(body).not.toContain('시간 도메인이 다른 실행을 함께 내보낼 수 없습니다');
    expect(note.textContent).toContain('시간 도메인이 다른 실행을 함께 내보낼 수 없습니다');
    expect(note.textContent).toContain('correlationId: corr-7');
  });

  it('an error refusal appends the response correlationId as named detail and names the next action', async () => {
    const withCorrelation: ApiResponse<Row[]> = { outcome: 'error', data: null, assessments: [], trust: null, correlationId: 'corr-9x' };
    render(<ExportHarness loadPage={makeLoadPage(3)} exportRows={vi.fn(async () => withCorrelation)} />);
    await screen.findByText(/1\/1/);
    await exportVia(FILTERED_CSV);
    await waitFor(() => expect(screen.getByTestId('toast-probe').textContent).toContain('관리자에게 문의하세요'));
    expect(within(screen.getByTestId('toast-probe')).getByRole('note', { name: '서버 세부' }).textContent).toContain('correlationId: corr-9x');
  });

  it('a copy of refused rows keeps the server message out of the body and in the named detail (#304 F2)', async () => {
    // The async-clipboard gesture needs a secure context, ClipboardItem and clipboard.write; the write rejects
    // after the row read refused, so the refusal (not the clipboard error) must surface.
    const secure = Object.getOwnPropertyDescriptor(window, 'isSecureContext');
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const ClipboardItemDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'ClipboardItem');
    class FakeClipboardItem { constructor(readonly entries: Record<string, Promise<Blob>>) {} }
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
    Object.defineProperty(globalThis, 'ClipboardItem', { configurable: true, value: FakeClipboardItem });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write: vi.fn(() => Promise.reject(new DOMException('denied', 'NotAllowedError'))) } });
    try {
      const withMessage: ApiResponse<Row[]> = { outcome: 'error', data: null, assessments: [], trust: null, correlationId: 'corr-11', message: '시간 도메인이 다른 실행을 함께 내보낼 수 없습니다' };
      render(<ExportHarness loadPage={makeLoadPage(3)} exportRows={vi.fn(async () => withMessage)} />);
      await screen.findByText(/1\/1/);
      fireEvent.click(screen.getByRole('checkbox', { name: '선택 r1' }));
      fireEvent.click(screen.getByRole('button', { name: '1행 복사' }));
      await waitFor(() => expect(screen.getByTestId('toast-probe').textContent).toContain('관리자에게 문의하세요'));
      const note = within(screen.getByTestId('toast-probe')).getByRole('note', { name: '서버 세부' });
      const body = note.previousSibling?.textContent ?? '';
      expect(body).toContain('관리자에게 문의하세요');
      expect(body).not.toContain('시간 도메인이 다른 실행을 함께 내보낼 수 없습니다');
      expect(note.textContent).toContain('시간 도메인이 다른 실행을 함께 내보낼 수 없습니다');
      expect(note.textContent).toContain('correlationId: corr-11');
    } finally {
      if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard); else Reflect.deleteProperty(navigator, 'clipboard');
      if (ClipboardItemDescriptor) Object.defineProperty(globalThis, 'ClipboardItem', ClipboardItemDescriptor); else Reflect.deleteProperty(globalThis, 'ClipboardItem');
      if (secure) Object.defineProperty(window, 'isSecureContext', secure); else Reflect.deleteProperty(window, 'isSecureContext');
    }
  });

  it('English refusal texts also name the next action (forbidden does not claim a cause)', async () => {
    render(<ExportHarness loadPage={makeLoadPage(3)} exportRows={vi.fn(async () => refused('forbidden'))} probe={<SetLangEn />} />);
    await screen.findByText(/1\/1/);
    fireEvent.keyDown(screen.getByRole('button', { name: /^Export/ }), { key: 'Enter' });
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Export all 3 filtered rows as CSV$/ }));
    await waitFor(() => expect(screen.getByTestId('toast-probe').textContent).toContain('Check the current scope and your access rights.'));
  });

  it('menu items get this menu’s visible focus ring (inset, focus token) on top of the soft background (UX P2-1)', async () => {
    render(<ExportHarness loadPage={makeLoadPage(3)} exportRows={vi.fn(async () => ok([]))} />);
    await screen.findByText(/1\/1/);
    fireEvent.keyDown(exportTrigger(), { key: 'Enter' });
    const menu = await screen.findByRole('menu');
    for (const item of within(menu).getAllByRole('menuitem')) {
      expect(item.className).toContain('focus-visible:ring-focus-ring');
      expect(item.className).toContain('focus-visible:ring-inset');
      // ADR-0023 C2: the menu no longer overrides the item focus tint; the shared primitive's applies.
      expect(item.className).not.toContain('focus:bg-accent-primary-soft');
    }
  });
});

describe('An AbortError the table did not cause is an error, not a cancellation (#186)', () => {
  // Same scoped jsdom layout stubs as the #160/#173 blocks: without them the virtualizer renders no rows.
  const blockOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
  const blockOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
  beforeAll(() => {
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get() { return (this as Element).getAttribute('role') === 'row' ? 32 : 420; } });
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get() { return 800; } });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const height = this.getAttribute('role') === 'row' ? 32 : 420;
      return { height, width: 800, top: 0, left: 0, right: 800, bottom: height, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    });
  });
  afterAll(() => {
    vi.restoreAllMocks();
    if (blockOffsetHeight) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', blockOffsetHeight);
    if (blockOffsetWidth) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', blockOffsetWidth);
  });

  it('loadPage rejecting with DOMException AbortError (the table did not abort) shows the error state instead of loading forever', async () => {
    // A menu loadPage with an internal timeout (#186): rejects with its own AbortError while the table's
    // controller is still live. Before #186 the name check swallowed it and the table stayed "불러오는 중" forever.
    const loadPage = async (): Promise<ApiResponse<PageResult<Row>>> => { throw new DOMException('timeout', 'AbortError'); };
    render(<UncontrolledHarness loadPage={loadPage} />);
    expect(await screen.findByText('데이터를 불러오지 못했습니다')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull(); // the error state replaced the viewport, no eternal load
  });

  it('can retry a rejected loadPage after a network interruption', async () => {
    const loadPage = vi.fn<TableLoadPage<Row>>().mockImplementation(makeLoadPage(3)).mockRejectedValueOnce(new DOMException('offline', 'NetworkError'));
    render(<UncontrolledHarness loadPage={loadPage} />);
    fireEvent.click(await screen.findByRole('button', { name: '다시 시도' }));
    expect(await screen.findByText(/1\/1/)).toBeTruthy();
    expect(loadPage).toHaveBeenCalledTimes(2);
  });

  it('exportRows rejecting with DOMException AbortError (the table did not abort) toasts the export failure advice', async () => {
    const exportRows = vi.fn((_request: unknown, _signal: AbortSignal) => Promise.reject<ApiResponse<Row[]>>(new DOMException('timeout', 'AbortError')));
    render(<ExportHarness loadPage={makeLoadPage(3)} exportRows={exportRows} />);
    await screen.findByText(/1\/1/);
    await exportVia(FILTERED_CSV);
    expect(await screen.findByText(/내보내기를 수행하지 못했습니다/)).toBeTruthy();
    await waitFor(() => expect(exportTrigger().getAttribute('aria-disabled')).toBeNull()); // trigger released
  });

  it('keeps a table-caused abort silent (filter change mid-load, loadPage rejects with AbortError)', async () => {
    let calls = 0;
    const loadPage = vi.fn((_q: PageQuery, s: AbortSignal): Promise<ApiResponse<PageResult<Row>>> => {
      calls++;
      if (calls > 1) return Promise.resolve({ outcome: 'ok', data: { rows: [{ id: 'r1', status: 'a' }], total: 1 }, assessments: [], trust: null, correlationId: 'c2' });
      // Like fetch against a server: the request hangs until the table aborts it on the filter change.
      return new Promise((_resolve, reject) => { s.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))); });
    });
    const view = render(<Harness page={null} sorting={[]} onChange={vi.fn()} loadPage={loadPage} />);
    await act(async () => {}); // the first request hangs until the table aborts it
    view.rerender(<Harness page={null} sorting={[]} onChange={vi.fn()} loadPage={loadPage} filterKey="g" />);
    expect(await screen.findByText('a')).toBeTruthy(); // the replacement request's rows render
    expect(screen.queryByText('데이터를 불러오지 못했습니다')).toBeNull(); // the superseded request stays silent
  });
});



describe('Action DOM identity (#296)', () => {
  const originalHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
  const originalWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
  beforeAll(() => {
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => 420 });
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get: () => 800 });
  });
  afterAll(() => {
    if (originalHeight) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', originalHeight);
    if (originalWidth) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', originalWidth);
  });

  it('preserves the action button node when a parent supplies a fresh rowAction', async () => {
    const loadPage = makeLoadPage(1);
    function Parent({ label }: { label: string }) {
      return <I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={adapter} registry={registry}>
        <PlatformDataTable title="T" ariaLabel="table" preferenceKey="test-table" columns={columns} getRowId={r => r.id} loadPage={loadPage} filterKey="f" height={200}
          rowAction={row => <button>{label} {row.id}</button>} />
      </PlatformProvider></I18nProvider>;
    }
    const view = render(<Parent label="보기" />);
    const opener = await screen.findByRole('button', { name: '보기 r1' });
    opener.focus();
    view.rerender(<Parent label="새 보기" />);
    expect(screen.getByRole('button', { name: '새 보기 r1' })).toBe(opener);
    expect(opener).toHaveFocus();
  });
  it('preserves the actual action opener through detail entry, rail resize and Escape', async () => {
    let width = 1200;
    let resize: (() => void) | undefined;
    vi.stubGlobal('ResizeObserver', class {
      constructor(private callback: () => void) {}
      observe(element: Element) {
        if (element.parentElement?.getAttribute('aria-label') === 'management fixture') resize = this.callback;
      }
      unobserve() {}
      disconnect() {}
    });
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const height = this.getAttribute('role') === 'row' ? 32 : 420;
      return { width, height, top: 0, left: 0, right: width, bottom: height, x: 0, y: 0, toJSON() {} };
    });
    const loadPage = makeLoadPage(1);
    function Host() { const { ref } = useDetailPanelSlotHost(); return <aside ref={ref} />; }
    function Fixture() {
      const [open, setOpen] = useState(false);
      return <section aria-label="management fixture"><ManagementLayout
        table={<PlatformDataTable title="T" ariaLabel="table" preferenceKey="test-table"
          columns={columns} getRowId={row => row.id} loadPage={loadPage} filterKey="f" height={200}
          rowAction={row => <button onClick={() => setOpen(true)}>보기 {row.id}</button>} />}
        drawer={open && <DetailDrawer title="상세" onClose={() => setOpen(false)} tabs={[{ id: 'a', label: '속성', content: '내용' }]} />} /></section>;
    }
    const view = render(<I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={adapter} registry={registry}>
      <DetailPanelSlotProvider><Fixture /><Host /></DetailPanelSlotProvider>
    </PlatformProvider></I18nProvider>);
    const opener = await screen.findByRole('button', { name: '보기 r1' });
    opener.focus();
    fireEvent.click(opener);
    const close = screen.getByRole('button', { name: '상세 닫기' });
    expect(close).toHaveFocus();
    act(() => { width = 959; resize?.(); });
    expect(close).toHaveFocus();
    expect(screen.getByRole('button', { name: '보기 r1' })).toBe(opener);
    fireEvent.keyDown(close, { key: 'Escape' });
    expect(opener).toHaveFocus();
    view.unmount();
    rect.mockRestore();
    vi.unstubAllGlobals();
  });

});

describe('Failed responses claim neither a count nor a page (#299 B-07, 06 §19)', () => {
  const fail = (outcome: 'error' | 'timeout' | 'forbidden' | 'too_large') =>
    vi.fn(async (_q: PageQuery): Promise<ApiResponse<PageResult<Row>>> =>
      ({ outcome, data: null, assessments: [], trust: null, correlationId: 'c', message: 'fixture failure' }));

  // page={2}: on page 1 Previous is disabled anyway, so only page 2 catches a missing pager fix.
  it.each([
    ['error', '데이터를 불러오지 못했습니다'],
    ['timeout', '조회 시간이 초과되었습니다'],
    ['forbidden', '이 Scope에 접근 권한이 없습니다'],
    ['too_large', '조회 범위가 너무 큽니다'],
  ] as const)('%s hides the count/page phrase and keeps both pager buttons from reporting a page', async (outcome, title) => {
    const onChange = vi.fn();
    render(<Harness page={2} sorting={[]} onChange={onChange} loadPage={fail(outcome)} />);
    expect(await screen.findByText(title)).toBeTruthy(); // the failure state replaced the viewport
    expect(screen.queryByText(/건 · \d+\/\d+ 페이지/)).toBeNull();
    expect(screen.queryByText(/results · page \d+\/\d+/)).toBeNull();
    const prev = screen.getByRole('button', { name: '이전' });
    expect(prev).toBeDisabled();
    fireEvent.click(prev);
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '다음' })).toBeDisabled();
  });

  it.each<[string, ApiResponse<PageResult<Row>>]>([
    ['empty', { outcome: 'empty', data: { rows: [], total: 0 }, assessments: [], trust: null, correlationId: 'c' }],
    ['ok total 0', { outcome: 'ok', data: { rows: [], total: 0 }, assessments: [], trust: null, correlationId: 'c' }],
  ])('a successful zero (%s) keeps 0건 · 1/1 페이지', async (_kind, response) => {
    render(<Harness page={null} sorting={[]} onChange={vi.fn()} loadPage={async () => response} />);
    expect(await screen.findByText('0건 · 1/1 페이지')).toBeTruthy();
  });
});

describe('same-Context refresh keeps rows unfaded (#301)', () => {
  // jsdom zero layout empties the virtual range (#160 block): the same fixed metrics let rows render here.
  let rectSpy: MockInstance | undefined;
  const originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
  const originalOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
  beforeAll(() => {
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get() { return (this as Element).getAttribute('role') === 'row' ? 32 : 420; } });
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get() { return 800; } });
    rectSpy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const height = this.getAttribute('role') === 'row' ? 32 : 420;
      return { height, width: 800, top: 0, left: 0, right: 800, bottom: height, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    });
  });
  afterAll(() => {
    rectSpy?.mockRestore();
    if (originalOffsetHeight) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', originalOffsetHeight);
    if (originalOffsetWidth) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', originalOffsetWidth);
  });

  const okPage = (page: number): ApiResponse<PageResult<Row>> => ({
    outcome: 'ok',
    data: { rows: Array.from({ length: 3 }, (_, i) => ({ id: `r${page * 25 + i + 1}`, status: `s${page}-${i}` })), total: 50 },
    assessments: [], trust: null, correlationId: 'c',
  });

  it('keeps values, exposes Refreshing and aria-busy while pending, and no row fade; settles to aria-busy=false', async () => {
    let release!: (r: ApiResponse<PageResult<Row>>) => void;
    const pending = new Promise<ApiResponse<PageResult<Row>>>(resolve => { release = resolve; });
    const loadPage = vi.fn(async (q: PageQuery): Promise<ApiResponse<PageResult<Row>>> =>
      q.page === 0 ? okPage(0) : pending);
    const view = render(<Harness page={1} sorting={[]} onChange={vi.fn()} loadPage={loadPage} />);
    await screen.findByText('s0-0'); // first query settled: real rows on screen

    // A page move inside the same Context requeries; the previous rows must stay readable, not fade out.
    view.rerender(<Harness page={2} sorting={[]} onChange={vi.fn()} loadPage={loadPage} />);
    const row = screen.getByText('s0-0').closest('[role="row"]');
    expect(row).not.toBeNull();
    expect(row!.className).not.toContain('opacity-');
    const refreshing = screen.getByText('같은 조건으로 갱신 중');
    expect(refreshing).toBeVisible();
    expect(refreshing).toHaveTextContent('같은 조건으로 갱신 중');
    expect(screen.getByRole('table', { name: 'table' })).toHaveAttribute('aria-busy', 'true');

    await act(async () => { release(okPage(1)); });
    await waitFor(() => expect(screen.getByRole('table', { name: 'table' })).toHaveAttribute('aria-busy', 'false'));
    expect(screen.getByText('s1-0')).toBeTruthy();
  });

  it('keeps exactly one live region on the result line while refreshing without nested status role (R4)', async () => {
    let release!: (r: ApiResponse<PageResult<Row>>) => void;
    const pending = new Promise<ApiResponse<PageResult<Row>>>(resolve => { release = resolve; });
    const loadPage = vi.fn(async (q: PageQuery): Promise<ApiResponse<PageResult<Row>>> =>
      q.page === 0 ? okPage(0) : pending);
    const view = render(<Harness page={1} sorting={[]} onChange={vi.fn()} loadPage={loadPage} />);
    await screen.findByText('s0-0');

    view.rerender(<Harness page={2} sorting={[]} onChange={vi.fn()} loadPage={loadPage} />);
    const statusLine = document.querySelector('[data-table-status-line]')!;
    const liveRegions = statusLine.querySelectorAll('[aria-live], [role="status"], [role="alert"]');
    expect(liveRegions).toHaveLength(1);
    expect(liveRegions[0]).toHaveAttribute('aria-live', 'polite');
    expect(screen.getByText('같은 조건으로 갱신 중').closest('[aria-live]')).toBe(liveRegions[0]);
    expect(statusLine.querySelector('[role="status"]')).toBeNull();

    await act(async () => { release(okPage(1)); });
  });
});

const equipmentAxes = [
  { id: 'stgroup', label: { ko: 'StGroup', en: 'StGroup' }, membershipHistory: false },
  { id: 'team', label: { ko: '분임조', en: 'Team' }, membershipHistory: false },
  { id: 'maker', label: { ko: 'Maker', en: 'Maker' }, membershipHistory: false },
  { id: 'model', label: { ko: 'Model', en: 'Model' }, membershipHistory: false, dependsOn: 'maker' },
];


describe('compact table chrome (#1141)', () => {
  let restoreGeometry: () => void;
  beforeEach(() => { restoreGeometry = stubCompactTableGeometry(); });
  afterEach(() => { restoreGeometry(); });
  it.each([
    ['comfortable', false, true], ['comfortable', true, false], ['compact', false, true], ['compact', true, false],
  ] as const)('%s workspace=%s preserves card=%s and row/name semantics', async (density, embedded, card) => {
    render(<PageDensityProvider value={density}><InWorkspacePanelProvider value={embedded}><UncontrolledHarness loadPage={makeLoadPage(3)} /></InWorkspacePanelProvider></PageDensityProvider>);
    const table = await screen.findByRole('table', { name: 'table' });
    const section = table.closest('section')!;
    expect(section).toHaveAttribute('aria-label', 'table');
    expect(section).toHaveClass(card ? 'border' : 'border-0');
    const toolbar = section.firstElementChild!;
    // 1217c: the toolbar is one 32px-control row (R2 56px band); a panel/pane body keeps the tight 40px row.
    expect(toolbar).toHaveClass(embedded ? 'min-h-10' : 'min-h-14');
    expect(toolbar).toHaveClass(embedded ? 'py-1.5' : density === 'compact' ? 'py-3' : 'p-4');
    expect(screen.getByRole('heading', { name: 'T' }).classList.contains('sr-only')).toBe(embedded);
    expect((await within(table).findAllByRole('cell'))[0]).toHaveClass('min-h-8');
  });
});
