/** #4694: locked rows, a page-owned selection with its bar below the rows, and opening a row. */
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { House } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry, usePlatform } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { groupId, spaceId, type ColumnFilter } from '@ap/contracts';
import { renderHook } from '@testing-library/react';
import { stubCompactTableGeometry } from '../../testing';
import { BatchActionBar } from '../BatchActionBar';
import { PlatformDataTable, type PlatformColumn, type PlatformDataTableProps, type TableRowSelection, type TableUrlState } from '../PlatformDataTable';
import { useTableSelection } from '../useTableSelection';

type Row = { id: string; name: string; line: string; locked?: string };
const rows: Row[] = [
  { id: 'r1', name: 'Alpha', line: 'A' },
  { id: 'r2', name: 'Beta', line: 'B' },
  { id: 'r3', name: 'Gamma', line: 'A' },
  { id: 'r4', name: 'Delta', line: 'B' },
];
const withLock = (id: string, reason = 'Archived') => rows.map(row => row.id === id ? { ...row, locked: reason } : row);
const columns: PlatformColumn<Row>[] = [
  { id: 'name', header: 'Name' },
  { id: 'line', header: 'Line', filter: { kind: 'text' } },
];
const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'management', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] }],
});
const session = testSession(['platform:view'], { user: { id: 'user-a' } });
const adapter = testAdapter({ session: () => session });

let restore: (() => void) | undefined;
beforeEach(() => { restore = stubCompactTableGeometry(800); vi.stubGlobal('localStorage', memoryStorage()); });
afterEach(() => { cleanup(); restore?.(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const frame = (table: ReactNode) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>{table}</PlatformProvider></I18nProvider>;
const base = { title: 'T', ariaLabel: 'table', columns, getRowId: (row: Row) => row.id, preferenceKey: 'selection-options', height: 300 };
const rowLockReason = (row: Row) => row.locked;
const byLine = (value: string): ColumnFilter[] => [{ id: 'line', op: 'contains', value }] as ColumnFilter[];

const box = (id: string) => screen.getByRole('checkbox', { name: `선택 ${id}` });
const pageBox = () => screen.getByRole('checkbox', { name: '현재 페이지 전체 선택' });
const bar = () => document.querySelector<HTMLElement>('[data-table-selection-bar]')!;
const rowOf = (id: string) => document.querySelector<HTMLElement>(`[data-row-id="${id}"]`)!;

type OwnedProps = {
  rows?: readonly Row[]; initial?: string[]; filters?: ColumnFilter[]; page?: number; pageSize?: number; filterKey?: string;
  rowsLoading?: boolean; withhold?: boolean; sorting?: TableUrlState['sorting']; onChange?: (ids: string[]) => void;
  bar?: TableRowSelection['bar']; lock?: boolean;
};
function Owned({ rows: given = rows, initial = [], filters = [], page = 1, pageSize = 10, filterKey, rowsLoading, withhold, sorting = [], onChange, bar: content, lock }: OwnedProps) {
  const [selectedIds, setSelectedIds] = useState<readonly string[]>(initial);
  return <PlatformDataTable<Row> {...base} rows={given} rowsLoading={rowsLoading} withholdRowsWhileLoading={withhold} filterKey={filterKey} pageSize={pageSize}
    urlState={{ page, sorting, filters, onChange: () => {} }} rowLockReason={lock ? rowLockReason : undefined}
    rowSelection={{ selectedIds, onChange: ids => { onChange?.(ids); setSelectedIds(ids); }, bar: content ?? (ids => <span data-testid="sent">{ids.join(',')}</span>) }} />;
}

describe('locked rows', () => {
  const table = (given: readonly Row[]) => frame(<PlatformDataTable<Row> {...base} rows={given} rowLockReason={rowLockReason}
    bulkActions={ids => <span data-testid="ids">{ids.join(',')}</span>} />);

  it('puts a lock in place of the checkbox that keyboard and screen reader reach', async () => {
    render(table(withLock('r2')));
    await screen.findByRole('checkbox', { name: '선택 r1' });
    expect(screen.queryByRole('checkbox', { name: '선택 r2' })).toBeNull();
    const lock = within(rowOf('r2')).getByRole('button', { name: 'r2 선택 잠김' });
    expect(lock).toHaveAccessibleDescription('Archived');
    expect(lock).toHaveAttribute('aria-disabled', 'true');
    act(() => lock.focus());
    expect(lock).toHaveFocus();
    expect(rowOf('r2')).not.toHaveAttribute('aria-selected');
    expect(rowOf('r1')).toHaveAttribute('aria-selected', 'false');
  });

  it('skips locked rows from the header and counts selectable rows only', async () => {
    render(table(withLock('r2')));
    await screen.findByRole('checkbox', { name: '선택 r1' });
    fireEvent.click(pageBox());
    expect(screen.getByTestId('ids')).toHaveTextContent('r1,r3,r4');
    expect(pageBox()).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(box('r3'));
    expect(pageBox()).toHaveAttribute('aria-checked', 'mixed');
  });

  it('disables the header checkbox when every row is locked', async () => {
    render(table(rows.map(row => ({ ...row, locked: 'Archived' }))));
    await screen.findByRole('button', { name: 'r1 선택 잠김' });
    expect(pageBox()).toBeDisabled();
  });

  it('drops a row that becomes locked while selected, also on another page', async () => {
    const view = render(table(rows));
    await screen.findByRole('checkbox', { name: '선택 r1' });
    fireEvent.click(box('r1'));
    fireEvent.click(box('r2'));
    view.rerender(table(withLock('r2')));
    expect(screen.getByTestId('ids')).toHaveTextContent(/^r1$/);
    await screen.findByRole('button', { name: 'r2 선택 잠김' });
    // Unlocking later does not bring the old choice back.
    view.rerender(table(rows));
    await waitFor(() => expect(box('r2')).toHaveAttribute('aria-checked', 'false'));
    expect(screen.getByTestId('ids')).toHaveTextContent(/^r1$/);
  });

  it('skips locked rows in a range selection of the public hook', () => {
    const getRowId = (row: Row) => row.id;
    const { result } = renderHook(() => {
      const [ids, setIds] = useState<Record<string, boolean>>({});
      return useTableSelection({ enabled: true, selectAllResults: false, rows: withLock('r2'), getRowId, total: 4, resultOk: true, isRowLocked: row => !!row.locked },
        { ids, setIds, all: null, setAll: () => {} });
    });
    act(() => { result.current.setDisplayedRange('r1', 'r3', { selected: true }); });
    expect(result.current.selectedIds).toEqual(['r1', 'r3']);
  });
});

it('names the row checkbox and lock by the label the page gives', async () => {
  render(frame(<PlatformDataTable<Row> {...base} rows={withLock('r2')} rowLockReason={rowLockReason} getRowLabel={row => row.name} bulkActions={() => null} />));
  expect(await screen.findByRole('checkbox', { name: '선택 Alpha' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Beta 선택 잠김' })).toHaveAccessibleDescription('Archived');
});

describe('page-owned selection', () => {
  it('tells the bar how many selected rows the column filters hide', async () => {
    const hidden = (_ids: string[], { hiddenCount }: { hiddenCount: number }) => <span data-testid="hidden">{hiddenCount}</span>;
    const view = render(frame(<Owned initial={['r1', 'r2']} bar={hidden} />));
    await screen.findByRole('checkbox', { name: '선택 r1' });
    expect(screen.getByTestId('hidden')).toHaveTextContent('0');
    view.rerender(frame(<Owned filters={byLine('A')} bar={hidden} />));
    await waitFor(() => expect(screen.getByTestId('hidden')).toHaveTextContent('1'));
  });

  it('keeps the selection over a column filter, sort and page change', async () => {
    const onChange = vi.fn();
    const view = render(frame(<Owned initial={['r1', 'r2']} onChange={onChange} />));
    await screen.findByRole('checkbox', { name: '선택 r1' });
    expect(box('r1')).toHaveAttribute('aria-checked', 'true');
    view.rerender(frame(<Owned filters={byLine('A')} onChange={onChange} />));
    await waitFor(() => expect(screen.queryByRole('checkbox', { name: '선택 r2' })).toBeNull());
    fireEvent.click(box('r3'));
    expect(onChange.mock.calls).toEqual([[['r1', 'r2', 'r3']]]);
    view.rerender(frame(<Owned sorting={[{ id: 'name', desc: true }]} pageSize={2} page={2} onChange={onChange} />));
    await waitFor(() => expect(box('r1')).toHaveAttribute('aria-checked', 'true'));
    expect(screen.getByTestId('sent')).toHaveTextContent('r1,r2,r3');
    expect(onChange).toHaveBeenCalledOnce();
  });

  it('empties through the callback on a filterKey change, before the page can send the old set', async () => {
    const onChange = vi.fn();
    const sent: string[] = [];
    const content = (ids: string[]) => { sent.push(ids.join(',')); return <span data-testid="sent">{ids.join(',')}</span>; };
    const view = render(frame(<Owned filterKey="one" initial={['r1', 'r2']} onChange={onChange} bar={content} />));
    await screen.findByRole('checkbox', { name: '선택 r1' });
    sent.length = 0;
    view.rerender(frame(<Owned filterKey="two" onChange={onChange} bar={content} />));
    expect(onChange.mock.calls).toEqual([[[]]]);
    expect(sent.every(ids => ids === '')).toBe(true);
    await waitFor(() => expect(box('r1')).toHaveAttribute('aria-checked', 'false'));
    fireEvent.click(box('r1'));
    expect(onChange).toHaveBeenLastCalledWith(['r1']);
  });

  it('empties while rows are withheld', async () => {
    const onChange = vi.fn();
    const view = render(frame(<Owned withhold initial={['r1']} onChange={onChange} />));
    await screen.findByRole('checkbox', { name: '선택 r1' });
    view.rerender(frame(<Owned withhold rowsLoading onChange={onChange} />));
    await waitFor(() => expect(onChange.mock.calls).toEqual([[[]]]));
  });

  it('reports ids that left the given rows and never hands them to the bar', async () => {
    const onChange = vi.fn();
    const sent: string[] = [];
    const content = (ids: string[]) => { sent.push(ids.join(',')); return null; };
    const view = render(frame(<Owned initial={['r1', 'r2']} onChange={onChange} bar={content} />));
    await screen.findByRole('checkbox', { name: '선택 r1' });
    sent.length = 0;
    view.rerender(frame(<Owned rows={[]} rowsLoading onChange={onChange} bar={content} />));
    expect(onChange).not.toHaveBeenCalled();
    sent.length = 0;
    view.rerender(frame(<Owned rows={rows.slice(1)} onChange={onChange} bar={content} />));
    expect(onChange.mock.calls).toEqual([[['r2']]]);
    expect(new Set(sent)).toEqual(new Set(['r2']));
  });

  it('reports a row that became locked', async () => {
    const onChange = vi.fn();
    const view = render(frame(<Owned lock pageSize={2} initial={['r1', 'r4']} onChange={onChange} />));
    await screen.findByRole('checkbox', { name: '선택 r1' });
    view.rerender(frame(<Owned lock pageSize={2} rows={withLock('r4')} onChange={onChange} />));
    expect(onChange.mock.calls).toEqual([[['r1']]]);
  });
});

describe('selected-rows bar below the rows', () => {
  it('sits last in the card, replaces the bar above and leaves out the policy sentence', async () => {
    render(frame(<Owned initial={['r1']} />));
    await screen.findByRole('checkbox', { name: '선택 r1' });
    const section = screen.getByRole('region', { name: 'table' });
    expect(section.lastElementChild).toBe(bar());
    expect(bar()).toHaveClass('sticky', 'bottom-0');
    expect(within(bar()).getByTestId('selected-count')).toHaveTextContent('1개 선택');
    expect(screen.getAllByTestId('selected-count')).toHaveLength(1);
    expect(section).not.toHaveTextContent('Context 변경 시 해제됩니다');
    expect(within(bar()).queryByRole('button', { name: '보이는 항목만 남기기' })).toBeNull();
  });

  it('counts the selected rows a filter hides on every page and keeps only the visible ones on request', async () => {
    const onChange = vi.fn();
    render(frame(<Owned initial={['r1', 'r2', 'r3']} filters={byLine('A')} pageSize={1} onChange={onChange} />));
    await screen.findByRole('checkbox', { name: '선택 r1' });
    // r3 matches the filter but sits on page 2: only r2 is hidden by the filter.
    expect(bar()).toHaveTextContent('3개 선택 · 필터로 숨겨진 1개 포함');
    fireEvent.click(within(bar()).getByRole('button', { name: '보이는 항목만 남기기' }));
    expect(onChange.mock.calls).toEqual([[['r1', 'r3']]]);
    expect(within(bar()).queryByRole('button', { name: '보이는 항목만 남기기' })).toBeNull();
    expect(within(bar()).getByTestId('selected-count')).toHaveFocus();
  });

  it('keeps the page content mounted after the selection is empty and moves focus to the rows', async () => {
    const mounted = vi.fn();
    function Content({ ids }: { ids: string[] }) {
      useState(mounted);
      return <span>{ids.length ? 'actions' : 'Saved 1'}</span>;
    }
    render(frame(<Owned initial={['r1']} bar={ids => <Content ids={ids} />} />));
    await screen.findByRole('checkbox', { name: '선택 r1' });
    const clear = within(bar()).getByRole('button', { name: '선택 해제' });
    clear.focus();
    fireEvent.click(clear);
    expect(bar()).toHaveTextContent('Saved 1');
    expect(within(bar()).queryByTestId('selected-count')).toBeNull();
    expect(mounted).toHaveBeenCalledOnce();
    expect(screen.getByLabelText('스크롤 가능한 행 영역')).toHaveFocus();
  });

  it('empties and starts the page content over on a global Context change', async () => {
    const onChange = vi.fn();
    const mounted = vi.fn();
    let platform: ReturnType<typeof usePlatform> | undefined;
    function Capture() { platform = usePlatform(); return null; }
    function Content() { useState(mounted); return <span>content</span>; }
    const seen: string[][] = [];
    const content = (ids: string[]) => { seen.push(ids); return <Content />; };
    render(frame(<><Capture /><Owned initial={['r1']} onChange={onChange} bar={content} /></>));
    await screen.findByRole('checkbox', { name: '선택 r1' });
    seen.length = 0;
    act(() => platform?.setGlobal({ ppid: 'PP-CHANGED' }));
    expect(onChange.mock.calls).toEqual([[[]]]);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.flat()).toEqual([]);
    expect(mounted).toHaveBeenCalledTimes(2);
  });

  it('keeps the page content mounted when only a filterKey changes', async () => {
    const mounted = vi.fn();
    function Content() { useState(mounted); return <span>content</span>; }
    const content = () => <Content />;
    const view = render(frame(<Owned bar={content} filterKey="one" />));
    await screen.findByRole('checkbox', { name: '선택 r1' });
    view.rerender(frame(<Owned bar={content} filterKey="two" />));
    expect(mounted).toHaveBeenCalledOnce();
  });

  it('lends its count and clear to a BatchActionBar inside it', async () => {
    const send = vi.fn().mockResolvedValue({ kind: 'done' });
    function Page() {
      const [selectedIds, setSelectedIds] = useState<readonly string[]>(['r1']);
      return <PlatformDataTable<Row> {...base} rows={rows} rowSelection={{
        selectedIds, onChange: setSelectedIds,
        bar: ids => <BatchActionBar rows={rows} selectedIds={ids} getRowId={row => row.id} getRowLabel={row => row.name}
          actions={[{ id: 'apply', label: 'Apply', reason: 'forbidden', canSend: () => null, prepare: (row: Row) => row, send }]}
          onRowsSucceeded={done => setSelectedIds(current => current.filter(id => !done.includes(id)))} />,
      }} />;
    }
    render(frame(<Page />));
    await screen.findByRole('checkbox', { name: '선택 r1' });
    expect(within(bar()).getAllByText('1개 선택')).toHaveLength(1);
    expect(bar().querySelector('.border.bg-surface-card')).toBeNull();
    fireEvent.click(within(bar()).getByRole('button', { name: 'Apply' }));
    expect(await within(bar()).findByText('1개 완료 · 0개 실패')).toBeInTheDocument();
    expect(within(bar()).queryByTestId('selected-count')).toBeNull();
  });
});

describe('opening a row', () => {
  const open = vi.fn();
  beforeEach(() => { open.mockReset(); });
  const table = () => frame(<PlatformDataTable<Row> {...base} rows={rows} onRowOpen={open} bulkActions={() => null}
    rowAction={row => <button type="button">Act {row.id}</button>} />);

  it('opens by click on a cell and by Enter on the focused row', async () => {
    const user = userEvent.setup();
    render(table());
    await user.click(await screen.findByText('Alpha'));
    expect(open.mock.calls).toEqual([[rows[0]]]);
    act(() => rowOf('r2').focus());
    expect(rowOf('r2')).toHaveFocus();
    expect(rowOf('r2')).toHaveAccessibleDescription('Enter 키로 열기');
    await user.keyboard('{Enter}');
    expect(open.mock.lastCall).toEqual([rows[1]]);
  });

  it('leaves clicks and keys of controls, the select cell and modified clicks alone', async () => {
    const user = userEvent.setup();
    render(table());
    const action = await screen.findByRole('button', { name: 'Act r1' });
    await user.click(action);
    await user.keyboard('{Enter}');
    await user.click(box('r1'));
    await user.click(rowOf('r1').querySelector('[data-column="_select"]')!);
    fireEvent.click(screen.getByText('Alpha'), { ctrlKey: true });
    expect(open).not.toHaveBeenCalled();
  });

  it('ignores a click that ends a text selection in the row', async () => {
    render(table());
    const cell = await screen.findByText('Alpha');
    getSelection()!.selectAllChildren(cell);
    fireEvent.click(cell);
    expect(open).not.toHaveBeenCalled();
    getSelection()!.removeAllRanges();
    fireEvent.click(cell);
    expect(open).toHaveBeenCalledOnce();
  });

  it('ignores a click that bubbles out of a portal and one a cell already handled', async () => {
    const portal: PlatformColumn<Row>[] = [
      { id: 'name', header: 'Name', cell: row => <>{row.name}{row.id === 'r1' && createPortal(<p>Menu item</p>, document.body)}</> },
      { id: 'line', header: 'Line', cell: row => <span onClick={event => event.preventDefault()}>{row.line} own</span> },
    ];
    render(frame(<PlatformDataTable<Row> {...base} columns={portal} rows={rows} onRowOpen={open} />));
    fireEvent.click(await screen.findByText('Menu item'));
    const own = screen.getAllByText('A own')[0]!;
    fireEvent(own, createEvent.click(own));
    expect(open).not.toHaveBeenCalled();
  });

  it('adds nothing to the rows when it is not given', async () => {
    render(frame(<PlatformDataTable<Row> {...base} rows={rows} />));
    await screen.findByText('Alpha');
    expect(rowOf('r1')).not.toHaveAttribute('tabindex');
    expect(rowOf('r1')).not.toHaveAttribute('aria-describedby');
  });
});

it('forbids combinations the table cannot make safe', () => {
  const loadPage = undefined as unknown as NonNullable<PlatformDataTableProps<Row>['loadPage']>;
  const rowSelection: TableRowSelection = { selectedIds: [], onChange: () => {}, bar: () => null };
  const accept = (props: PlatformDataTableProps<Row>) => props;
  accept({ ...base, loadPage, rowLockReason });
  accept({ ...base, rows, rowSelection, rowLockReason, onRowOpen: () => {} });
  // @ts-expect-error locked rows of other pages are unknown to a whole-result selection
  accept({ ...base, loadPage, selectAllResults: true, rowLockReason });
  // @ts-expect-error a page-owned selection needs every row, which loadPage never gives
  accept({ ...base, loadPage, rowSelection });
  // @ts-expect-error externally paged rows are one window, so a missing id says nothing
  accept({ ...base, rows, rowSelection, externalPagination: { summary: '', controls: '' } });
  // @ts-expect-error one selected-rows bar, not two
  accept({ ...base, rows, rowSelection, bulkActions: () => null });
  // @ts-expect-error a click selects a cell or opens the row
  accept({ ...base, rows, onRowOpen: () => {}, onSelectCell: () => {} });
});
