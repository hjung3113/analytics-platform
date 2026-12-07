import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { House } from 'lucide-react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { groupId, spaceId, type ApiResponse, type PageResult } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '../../testing';
import { PlatformDataTable, type PlatformColumn, type PlatformDataTableProps, type TableLoadPage } from '../PlatformDataTable';

const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'table' })],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'table', group: groupId('overview'), primary: true, label: { ko: '표', en: 'Table' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'management', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] }],
});
const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });
const rows = [{ id: 'first' }, { id: 'second' }];
const columns: PlatformColumn<(typeof rows)[number]>[] = [{ id: 'id', header: 'ID', sortable: false }, { id: 'detail', header: '상세', sortable: false }];
let restoreGeometry: () => void;
let toolbarWidth: number;
beforeEach(() => {
  toolbarWidth = 1440;
  restoreGeometry = stubCompactTableGeometry();
  vi.stubGlobal('localStorage', memoryStorage());
  window.history.replaceState(null, '', '/');
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: ResizeObserverCallback) {}
    observe(target: Element) {
      const width = target.hasAttribute('data-table-toolbar') ? toolbarWidth : 160;
      this.callback([{ target, contentRect: { width, height: 300 } } as ResizeObserverEntry], this as unknown as ResizeObserver);
    }
    unobserve() {}
    disconnect() {}
  });
});
afterEach(() => { cleanup(); restoreGeometry(); vi.unstubAllGlobals(); });

function HelperTable({ compact, readings = rows, externalPagination, pageOwnedToolbar }: {
  compact?: boolean;
  readings?: typeof rows;
  externalPagination?: PlatformDataTableProps<(typeof rows)[number]>['externalPagination'];
  pageOwnedToolbar?: PlatformDataTableProps<(typeof rows)[number]>['pageOwnedToolbar'];
}) {
  const frame = compact === undefined ? {} : { compact };
  return <I18nProvider><PlatformProvider equipmentAxes={[]} adapter={adapter} registry={registry}>
    <PlatformDataTable {...frame} title="보조 목록" ariaLabel="보조 목록" columns={columns} rows={readings} getRowId={row => row.id} pageSize={2}
      preferenceKey="compact-frame-test" externalPagination={externalPagination} pageOwnedToolbar={pageOwnedToolbar} />
  </PlatformProvider></I18nProvider>;
}

const region = () => screen.getByRole('region', { name: '보조 목록' });
const settings = () => screen.getByRole('button', { name: '표 설정' });

it('contains the hidden refresh notice while keeping it measurable', async () => {
  render(<HelperTable compact />);
  await screen.findByText('2건');
  const notice = screen.getByText('같은 조건으로 갱신 중');
  expect(notice).toHaveAttribute('aria-hidden', 'true');
  expect(notice).toHaveClass('w-max');
  expect(notice.parentElement).toHaveClass('absolute', 'w-0', 'overflow-hidden');
});

it.each([
  { lang: 'ko', name: '표 설정' },
  { lang: 'en', name: 'Table settings' },
])('shows the compact settings label on hover ($lang)', async ({ lang, name }) => {
  localStorage.setItem('platform:lang', lang);
  render(<HelperTable compact />);
  await screen.findByRole('cell', { name: 'first' });
  const trigger = screen.getByRole('button', { name });
  await userEvent.setup().hover(trigger);
  expect(await screen.findByRole('tooltip', { name })).toBeVisible();
  expect(trigger).toHaveAccessibleName(name);
});

it('keeps the default wide toolbar and one-page pager', async () => {
  render(<HelperTable />);
  await screen.findByText('2건 · 1/1 페이지');
  expect(screen.getByRole('button', { name: '표 크기: 보통' })).toBeVisible();
  expect(screen.getByRole('button', { name: '컬럼' })).toBeVisible();
  expect(screen.queryByRole('button', { name: '표 설정' })).toBeNull();
  expect(screen.getByRole('button', { name: '이전' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '다음' })).toBeDisabled();
});

it.each([
  { lang: 'ko', menuName: '표 설정', columnsName: '컬럼', smallName: '작게' },
  { lang: 'en', menuName: 'Table settings', columnsName: 'Columns', smallName: 'Small' },
])('opens the single named settings menu by keyboard and applies the existing size choice ($lang)', async ({ lang, menuName, columnsName, smallName }) => {
  const user = userEvent.setup();
  localStorage.setItem('platform:lang', lang);
  render(<HelperTable compact />);
  await screen.findByRole('cell', { name: 'first' });
  const trigger = screen.getByRole('button', { name: menuName });
  const toolbar = trigger.closest<HTMLElement>('[data-table-toolbar]')!;
  expect(within(toolbar).getAllByRole('button')).toEqual([trigger]);
  trigger.focus();
  await user.keyboard('{Enter}');
  const menu = await screen.findByRole('menu', { name: menuName });
  expect(within(menu).getByRole('menuitem', { name: columnsName })).toBeVisible();
  await user.keyboard('{ArrowRight}');
  const small = await screen.findByRole('menuitemradio', { name: smallName });
  await user.click(small);
  expect(region()).toHaveAttribute('data-table-size', 'small');
  await waitFor(() => expect(trigger).toHaveFocus());
});

it('opens the existing Columns popover from settings and restores focus on close', async () => {
  const user = userEvent.setup();
  render(<HelperTable compact />);
  await screen.findByRole('cell', { name: 'first' });
  settings().focus();
  await user.keyboard('{Enter}');
  const menu = await screen.findByRole('menu', { name: '표 설정' });
  await user.click(within(menu).getByRole('menuitem', { name: '컬럼' }));
  const columnsDialog = await screen.findByRole('dialog', { name: '컬럼 설정 (브라우저에 저장)' });
  await user.click(within(columnsDialog).getByRole('checkbox', { name: '상세' }));
  expect(screen.queryByRole('columnheader', { name: '상세' })).toBeNull();
  await user.keyboard('{Escape}');
  await waitFor(() => expect(settings()).toHaveFocus());
});

it('keeps the title, count and settings on the toolbar band when the default band would split', async () => {
  toolbarWidth = 440;
  render(<HelperTable compact />);
  const count = await screen.findByText('2건');
  const heading = screen.getByRole('heading', { name: '보조 목록' });
  const toolbar = heading.closest('[data-table-toolbar]')!;
  expect(toolbar.firstElementChild).toContainElement(heading);
  expect(toolbar.lastElementChild).toContainElement(count);
  expect(toolbar.lastElementChild).toContainElement(settings());
});

it('omits the one-page pager and retains only the result announcement', async () => {
  render(<HelperTable compact />);
  const count = await screen.findByText('2건');
  expect(screen.queryByRole('button', { name: '이전' })).toBeNull();
  expect(screen.queryByRole('button', { name: '다음' })).toBeNull();
  expect([...region().querySelectorAll('[aria-live]')]).toEqual([count.closest('[aria-live]')]);
});

it('navigates a second page and hands off focus if the pager disappears', async () => {
  const user = userEvent.setup();
  const readings = [...rows, { id: 'third' }];
  const { rerender } = render(<HelperTable compact readings={readings} />);
  await screen.findByText('3건 · 1/2 페이지');
  await user.click(screen.getByRole('button', { name: '다음' }));
  expect(await screen.findByText('3건 · 2/2 페이지')).toBeVisible();
  expect(screen.getByRole('button', { name: '이전' })).toHaveFocus();
  rerender(<HelperTable compact />);
  await screen.findByText('2건');
  expect(screen.queryByRole('button', { name: '이전' })).toBeNull();
  expect(region()).toHaveFocus();
});

it('keeps the focused pager through a pending identity change and hands off focus when the read fails', async () => {
  type Row = (typeof rows)[number];
  let resolve!: (response: ApiResponse<PageResult<Row>>) => void;
  const pending = new Promise<ApiResponse<PageResult<Row>>>(done => { resolve = done; });
  const loadPage = vi.fn<TableLoadPage<Row>>()
    .mockResolvedValueOnce({ outcome: 'ok', data: { rows, total: 4 }, assessments: [], trust: null, correlationId: 'first' })
    .mockImplementation(() => pending);
  function RemoteTable({ filterKey }: { filterKey: string }) {
    return <I18nProvider><PlatformProvider equipmentAxes={[]} adapter={adapter} registry={registry}>
      <PlatformDataTable compact title="보조 목록" ariaLabel="보조 목록" columns={columns} loadPage={loadPage} filterKey={filterKey}
        getRowId={row => row.id} pageSize={2} preferenceKey="compact-frame-test" />
    </PlatformProvider></I18nProvider>;
  }
  const { rerender } = render(<RemoteTable filterKey="first" />);
  await screen.findByText('4건 · 1/2 페이지');
  await userEvent.setup().click(screen.getByRole('button', { name: '다음' }));
  await waitFor(() => expect(loadPage).toHaveBeenCalledTimes(2));
  const next = screen.getByRole('button', { name: '다음' });
  expect(next).toHaveFocus();

  rerender(<RemoteTable filterKey="changed" />);
  await waitFor(() => expect(loadPage).toHaveBeenCalledTimes(3));
  expect(next).toHaveFocus();
  expect(next).not.toBeDisabled();
  expect(next).toHaveAttribute('aria-disabled', 'true');

  await act(async () => resolve({ outcome: 'error', data: null, assessments: [], trust: null, correlationId: 'failed', recovery: { retryable: true } }));
  expect(screen.queryByRole('button', { name: '다음' })).toBeNull();
  expect(screen.getByRole('button', { name: '다시 시도' })).toHaveFocus();
});

it.each([false, true])('preserves caller pagination ownership with pageOwnedToolbar=%s', async pageOwned => {
  const pageOwnedToolbar = pageOwned ? {} : undefined;
  const { rerender } = render(<HelperTable compact pageOwnedToolbar={pageOwnedToolbar} externalPagination={{ summary: '전체 건수 미확인', controls: <button>다음 기록</button> }} />);
  await screen.findByRole('cell', { name: 'first' });
  expect(screen.getByRole('button', { name: '다음 기록' })).toBeVisible();
  if (pageOwned) expect(screen.queryByText('전체 건수 미확인')).toBeNull();
  else expect(screen.getByText('전체 건수 미확인')).toBeVisible();
  const pager = screen.getByRole('button', { name: '다음 기록' }).parentElement;
  rerender(<HelperTable compact pageOwnedToolbar={pageOwnedToolbar} externalPagination={{ summary: '전체 건수 미확인', controls: null }} />);
  expect(pager).not.toBeInTheDocument();
});

function DescriptionTable({ compact, compactDescription }: Pick<PlatformDataTableProps<(typeof rows)[number]>, 'compact' | 'compactDescription'>) {
  return <I18nProvider><PlatformProvider equipmentAxes={[]} adapter={adapter} registry={registry}>
    <PlatformDataTable compact={compact} compactDescription={compactDescription} title="보조 목록" ariaLabel="보조 목록"
      columns={columns} rows={rows} getRowId={row => row.id} preferenceKey="compact-frame-test" />
  </PlatformProvider></I18nProvider>;
}

it('keeps the toolbar directly before the table body when the compact description is absent', async () => {
  render(<DescriptionTable compact />);
  const header = await screen.findByRole('columnheader', { name: 'ID' });
  const toolbar = settings().closest('[data-table-toolbar]')!;
  expect(toolbar.nextElementSibling).toContainElement(header);
});

it('puts the compact description immediately after the toolbar and before the column headers', async () => {
  render(<DescriptionTable compact compactDescription={<p>목록 설명</p>} />);
  const header = await screen.findByRole('columnheader', { name: 'ID' });
  const toolbar = settings().closest('[data-table-toolbar]')!;
  expect(toolbar.nextElementSibling).toContainElement(screen.getByText('목록 설명'));
  expect(toolbar.nextElementSibling?.nextElementSibling).toContainElement(header);
});

it('ignores the compact description on the default frame', async () => {
  render(<DescriptionTable compactDescription={<p>목록 설명</p>} />);
  await screen.findByRole('columnheader', { name: 'ID' });
  expect(screen.queryByText('목록 설명')).toBeNull();
});
