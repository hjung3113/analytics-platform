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
import { BatchActionBar, type BatchAction, type BatchRowOutcome } from '../BatchActionBar';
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

  it('ignores selectAll() while isRowLocked is given on the public hook', () => {
    const getRowId = (row: Row) => row.id;
    const setAll = vi.fn();
    const { result } = renderHook(() => {
      const [ids, setIds] = useState<Record<string, boolean>>({});
      return useTableSelection({ enabled: true, selectAllResults: false, rows: withLock('r2'), getRowId, total: 10, resultOk: true, isRowLocked: row => !!row.locked },
        { ids, setIds, all: null, setAll });
    });
    act(() => { result.current.selectAll(); });
    expect(setAll).not.toHaveBeenCalled();
    expect(result.current.all).toBeNull();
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

  it('clears owned selection in the first render and resets the bar when the adapter is replaced with the same user and revision', async () => {
    const onChange = vi.fn();
    const mounted = vi.fn();
    const seen: string[][] = [];
    function Content() { useState(mounted); return <span>bar-instance</span>; }
    const content = (ids: string[]) => { seen.push(ids); return <Content />; };
    const firstSession = testSession(['platform:view'], { user: { id: 'user-a' } });
    const secondSession = testSession(['platform:view'], { user: { id: 'user-a' } });
    const firstAdapter = testAdapter({ session: () => firstSession });
    const secondAdapter = testAdapter({ session: () => secondSession });
    const tree = (currentAdapter: typeof firstAdapter, currentRows = rows) => (
      <I18nProvider><PlatformProvider adapter={currentAdapter} registry={registry}>
        <Owned rows={currentRows} initial={['r1']} onChange={onChange} bar={content} />
      </PlatformProvider></I18nProvider>
    );
    const view = render(tree(firstAdapter));
    await screen.findByRole('checkbox', { name: '선택 r1' });
    // An ordinary re-read with a new rows array keeps the selection and bar instance.
    view.rerender(tree(firstAdapter, [...rows]));
    expect(onChange).not.toHaveBeenCalled();
    expect(mounted).toHaveBeenCalledOnce();
    seen.length = 0;
    // Replacing the adapter with the same user id and revision (0) must clear on the very first render and remount the bar.
    view.rerender(tree(secondAdapter));
    expect(onChange.mock.calls).toEqual([[[]]]);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.flat()).toEqual([]);
    expect(mounted).toHaveBeenCalledTimes(2);
  });

  it('keeps page 2 and the selected row on an ordinary table when the adapter is replaced with the same user and revision', async () => {
    const firstSession = testSession(['platform:view'], { user: { id: 'user-a' } });
    const secondSession = testSession(['platform:view'], { user: { id: 'user-a' } });
    const firstAdapter = testAdapter({ session: () => firstSession });
    const secondAdapter = testAdapter({ session: () => secondSession });
    const tree = (currentAdapter: typeof firstAdapter) => (
      <I18nProvider><PlatformProvider adapter={currentAdapter} registry={registry}>
        <PlatformDataTable<Row> {...base} rows={rows} pageSize={2}
          bulkActions={ids => <span data-testid="bulk-ids">{ids.join(',')}</span>} />
      </PlatformProvider></I18nProvider>
    );
    const view = render(tree(firstAdapter));
    await screen.findByRole('checkbox', { name: '선택 r1' });
    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    await screen.findByRole('checkbox', { name: '선택 r3' });
    fireEvent.click(box('r3'));
    expect(screen.getByTestId('bulk-ids')).toHaveTextContent('r3');
    // Replacing the adapter with the same user id and revision (0) keeps page 2 and the selected row.
    view.rerender(tree(secondAdapter));
    expect(await screen.findByRole('checkbox', { name: '선택 r3' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('bulk-ids')).toHaveTextContent('r3');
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

describe('result block above the actions row', () => {
  type Action = BatchAction<Row, Row>;
  function Page({ action, initial = ['r1', 'r2', 'r3'], filters = [], notice }: { action: Partial<Action> & Pick<Action, 'send'>; initial?: string[]; filters?: ColumnFilter[]; notice?: string }) {
    const [selectedIds, setSelectedIds] = useState<readonly string[]>(initial);
    return <PlatformDataTable<Row> {...base} rows={rows} getRowLabel={row => row.name} urlState={{ page: 1, sorting: [], filters, onChange: () => {} }} rowSelection={{
      selectedIds, onChange: setSelectedIds,
      bar: ids => <>
        {notice && <p>{notice}</p>}
        <BatchActionBar rows={rows} selectedIds={ids} getRowId={row => row.id} getRowLabel={row => row.name}
          actions={[{ id: 'apply', label: 'Apply', reason: 'forbidden', canSend: () => null, prepare: row => row, ...action }]}
          onRowsSucceeded={done => setSelectedIds(current => current.filter(id => !done.includes(id)))} />
      </>,
    }} />;
  }
  const failing = (failure: BatchRowOutcome): Action['send'] => async row => row.id === 'r2' ? failure : { kind: 'done' };
  const refused = failing({ kind: 'refused', message: 'Busy' });
  const undo: Action['undo'] = async () => ({ ok: true, value: null });
  const inBar = () => within(bar());
  const button = (name: string) => inBar().getByRole('button', { name });
  const actionsRow = () => bar().lastElementChild as HTMLElement;
  const expectOrder = (...elements: HTMLElement[]) => elements.slice(1).forEach((element, index) =>
    expect(elements[index]!.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING, `${elements[index]!.textContent} before ${element.textContent}`).toBeTruthy());
  async function start(page: ReactNode) {
    render(frame(page));
    await screen.findAllByRole('checkbox', { name: /^선택 / });
    button('Apply').focus();
    fireEvent.click(button('Apply'));
  }

  it('reads the notice, the whole result, then one row with the count and every action', async () => {
    await start(<Page action={{ send: refused, undo }} filters={byLine('A')} notice="Saved Alpha" />);
    await waitFor(() => expect(button('실패한 행만 다시 시도')).toHaveFocus());
    expectOrder(inBar().getByText('Saved Alpha'), inBar().getByRole('status'), inBar().getByText('완료: Alpha, Gamma'), inBar().getByRole('listitem'),
      button('실패한 행만 다시 시도'), button('일괄 변경 되돌리기'), inBar().getByTestId('selected-count'), button('Apply'), button('보이는 항목만 남기기'), button('선택 해제'));
    expect(inBar().getAllByText(/개 선택/)).toHaveLength(1);
    for (const name of ['Apply', '보이는 항목만 남기기', '선택 해제']) expect(actionsRow()).toContainElement(button(name));
    for (const name of ['실패한 행만 다시 시도', '일괄 변경 되돌리기']) expect(actionsRow()).not.toContainElement(button(name));
  });

  it('shows only the block once nothing is selected, and ends an undo on the result text', async () => {
    await start(<Page action={{ send: async () => ({ kind: 'done' }), undo }} initial={['r1']} />);
    await waitFor(() => expect(button('일괄 변경 되돌리기')).toHaveFocus());
    expect(actionsRow()).toHaveClass('hidden');
    expect(actionsRow()).toHaveTextContent('');
    fireEvent.click(button('일괄 변경 되돌리기'));
    await waitFor(() => expect(inBar().getByRole('status')).toHaveFocus());
    expect(inBar().getByRole('status')).toHaveTextContent('1개를 되돌렸습니다.');
  });

  it('keeps the focused action mounted when a result appears and goes, and returns a refused confirm to it', async () => {
    let settle!: (outcome: BatchRowOutcome) => void;
    const confirm = vi.fn(async () => confirm.mock.calls.length > 1);
    await start(<Page action={{ send: () => new Promise(resolve => { settle = resolve; }), confirm, undo }} initial={['r2']} />);
    const apply = button('Apply');
    await act(async () => {});
    expect(apply).toHaveFocus();
    fireEvent.click(apply);
    await waitFor(() => expect(inBar().getByRole('status')).toHaveTextContent('처리 중'));
    expectOrder(inBar().getByRole('status'), inBar().getByTestId('selected-count'), apply);
    // Focus the user moved meanwhile stays, on the same element.
    const clear = button('선택 해제');
    clear.focus();
    await act(async () => settle({ kind: 'refused', message: 'Busy' }));
    expect(button('실패한 행만 다시 시도')).toBeEnabled();
    expect(clear).toHaveFocus();
    expect(button('Apply')).toBe(apply);
  });

  it('puts waiting rows and a retained unknown result into the block', async () => {
    const outcomes: BatchRowOutcome[] = [{ kind: 'unknown', message: 'No answer' }, { kind: 'refused', message: 'Busy' }, { kind: 'retry-after', seconds: 60, message: 'Slow down' }];
    await start(<Page action={{ send: async () => outcomes.shift()! }} initial={['r2']} />);
    await inBar().findByText('No answer', { exact: false });
    fireEvent.click(box('Beta'));
    fireEvent.click(box('Alpha'));
    fireEvent.click(button('Apply'));
    expectOrder(await inBar().findByRole('list', { name: '이전 실행의 미확정 결과' }), button('Apply 결과 확인'), inBar().getByTestId('selected-count'));
    fireEvent.click(button('Apply'));
    expectOrder(await inBar().findByText('Alpha · 대기 중'), inBar().getByTestId('selected-count'));
  });

  it('counts done, failed and unknown apart, retries only failed rows, confirms unknown with the original key, and moves focus after each', async () => {
    const prepare = vi.fn((row: Row) => ({ row, token: Symbol(row.id) }));
    const send = vi.fn<BatchAction<Row, { row: Row; token: symbol }>['send']>()
      .mockResolvedValueOnce({ kind: 'done' })
      .mockResolvedValueOnce({ kind: 'refused', message: 'Busy' })
      .mockResolvedValueOnce({ kind: 'unknown', message: 'No answer' })
      // Retry failed: only r2 is sent and succeeds
      .mockResolvedValueOnce({ kind: 'done' })
      // Confirm unknown: only r3 is sent with original token and succeeds
      .mockResolvedValueOnce({ kind: 'done' });
    function SeparatePage() {
      const [selectedIds, setSelectedIds] = useState<readonly string[]>(['r1', 'r2', 'r3']);
      return <PlatformDataTable<Row> {...base} rows={rows} getRowLabel={row => row.name} rowSelection={{
        selectedIds, onChange: setSelectedIds,
        bar: ids => <BatchActionBar rows={rows} selectedIds={ids} getRowId={row => row.id} getRowLabel={row => row.name}
          actions={[{ id: 'apply', label: 'Apply', reason: 'forbidden', canSend: () => null, prepare, send, undo }]}
          onRowsSucceeded={done => setSelectedIds(current => current.filter(id => !done.includes(id)))} />,
      }} />;
    }
    await start(<SeparatePage />);
    await waitFor(() => expect(button('실패한 행만 다시 시도')).toHaveFocus());
    expect(inBar().getByRole('status')).toHaveTextContent('1개 완료 · 1개 실패 · 1개 미확정');
    expect(inBar().getByText('완료: Alpha')).toBeInTheDocument();
    expect(inBar().getByText('Busy', { exact: false })).toBeInTheDocument();
    expect(inBar().getByRole('list', { name: '미확정 결과' })).toHaveTextContent('Gamma · No answer');
    expect(button('Apply 결과 확인')).toBeEnabled();

    // Retry failed sends only r2 (with a newly prepared request) and leaves r3 unconfirmed.
    fireEvent.click(button('실패한 행만 다시 시도'));
    await waitFor(() => expect(button('Apply 결과 확인')).toHaveFocus());
    expect(send).toHaveBeenCalledTimes(4);
    expect(send.mock.calls[3]?.[0].row.id).toBe('r2');
    expect(send.mock.calls[3]?.[1].attempt).toBe('first');
    expect(inBar().getByRole('status')).toHaveTextContent('2개 완료 · 0개 실패 · 1개 미확정');
    expect(inBar().queryByRole('button', { name: '실패한 행만 다시 시도' })).toBeNull();

    // Confirm unknown sends only r3 with its original prepared token and attempt: 'after-unknown'.
    const originalR3Request = prepare.mock.results[2]?.value;
    fireEvent.click(button('Apply 결과 확인'));
    await waitFor(() => expect(button('일괄 변경 되돌리기')).toHaveFocus());
    expect(send).toHaveBeenCalledTimes(5);
    expect(send.mock.calls[4]?.[0]).toBe(originalR3Request);
    expect(send.mock.calls[4]?.[1].attempt).toBe('after-unknown');
    expect(inBar().getByRole('status')).toHaveTextContent('3개 완료 · 0개 실패');
    expect(inBar().queryByRole('button', { name: 'Apply 결과 확인' })).toBeNull();
  });

  it('reports failures and unknowns separately on unmount during a wait in the table bar', async () => {
    const onLeaveDuringWait = vi.fn();
    const send = vi.fn<Action['send']>()
      .mockResolvedValueOnce({ kind: 'done' })
      .mockResolvedValueOnce({ kind: 'refused', message: 'Busy' })
      .mockResolvedValueOnce({ kind: 'unknown', message: 'Lost' })
      .mockResolvedValueOnce({ kind: 'retry-after', seconds: 60, message: 'Slow down' });
    function LeavePage() {
      const [selectedIds, setSelectedIds] = useState<readonly string[]>(['r1', 'r2', 'r3', 'r4']);
      return <PlatformDataTable<Row> {...base} rows={rows} getRowLabel={row => row.name} rowSelection={{
        selectedIds, onChange: setSelectedIds,
        bar: ids => <BatchActionBar rows={rows} selectedIds={ids} getRowId={row => row.id} getRowLabel={row => row.name}
          actions={[{ id: 'apply', label: 'Apply', reason: 'forbidden', canSend: () => null, prepare: row => row, send }]}
          onRowsSucceeded={done => setSelectedIds(current => current.filter(id => !done.includes(id)))}
          onLeaveDuringWait={onLeaveDuringWait} />,
      }} />;
    }
    const view = render(frame(<LeavePage />));
    await screen.findAllByRole('checkbox', { name: /^선택 / });
    fireEvent.click(button('Apply'));
    await inBar().findByText('Delta · 대기 중');
    view.unmount();
    expect(onLeaveDuringWait).toHaveBeenCalledExactlyOnceWith(
      1,
      [{ rowId: 'r2', label: 'Beta', reason: 'Busy' }],
      [{ rowId: 'r3', label: 'Gamma', reason: 'Lost' }],
    );
  });

  it('asks confirm again on retry in the table bar when a retried row key changed', async () => {
    const confirm = vi.fn<NonNullable<Action['confirm']>>()
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(true);
    const send = vi.fn<Action['send']>()
      .mockResolvedValueOnce({ kind: 'done' })
      .mockResolvedValueOnce({ kind: 'refused', message: 'Busy' })
      .mockResolvedValueOnce({ kind: 'done' });
    let bumpVersion!: () => void;
    function RetryConfirmPage() {
      const [selectedIds, setSelectedIds] = useState<readonly string[]>(['r1', 'r2']);
      const [version, setVersion] = useState(1);
      bumpVersion = () => setVersion(2);
      return <PlatformDataTable<Row> {...base} rows={rows} getRowLabel={row => row.name} rowSelection={{
        selectedIds, onChange: setSelectedIds,
        bar: ids => <BatchActionBar rows={rows} selectedIds={ids} getRowId={row => row.id} getRowLabel={row => row.name}
          actions={[{
            id: 'apply', label: 'Apply', reason: 'optional', canSend: () => null, prepare: row => row, send, confirm,
            rowConfirmKey: row => `${row.id}:${row.id === 'r2' ? version : 1}`,
          }]}
          onRowsSucceeded={done => setSelectedIds(current => current.filter(id => !done.includes(id)))} />,
      }} />;
    }
    render(frame(<RetryConfirmPage />));
    await screen.findAllByRole('checkbox', { name: /^선택 / });
    fireEvent.change(inBar().getByRole('textbox'), { target: { value: 'Audit' } });
    fireEvent.click(button('Apply'));
    const retry = await inBar().findByRole('button', { name: '실패한 행만 다시 시도' });
    act(() => bumpVersion());
    fireEvent.click(retry);
    await waitFor(() => expect(send).toHaveBeenCalledTimes(3));
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(confirm.mock.calls[1]).toEqual([[rows[1]], 'Audit']);
  });
});

it('centres the header checkbox like the row checkboxes: a flex item of its cell, not text in a line', async () => {
  render(frame(<Owned />));
  await screen.findByRole('checkbox', { name: '선택 r1' });
  expect(pageBox().parentElement).toBe(screen.getAllByRole('columnheader')[0]);
  expect(box('r1').parentElement).toHaveAttribute('role', 'cell');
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

  const acceptSelection = (input: Parameters<typeof useTableSelection<Row>>[0]) => input;
  acceptSelection({ enabled: true, selectAllResults: true, rows, getRowId: row => row.id, total: 4, resultOk: true });
  acceptSelection({ enabled: true, selectAllResults: false, rows, getRowId: row => row.id, total: 4, resultOk: true, isRowLocked: row => !!row.locked });
  // @ts-expect-error locked rows cannot be combined with selectAllResults in useTableSelection
  acceptSelection({ enabled: true, selectAllResults: true, rows, getRowId: row => row.id, total: 4, resultOk: true, isRowLocked: row => !!row.locked });
});

describe('table state transitions (ordinary vs owned selection)', () => {
  type Transition = 'user change' | 'revision change' | 'Context change' | 'filterKey change' | 'adapter replaced';
  const cases = [
    ['ordinary', 'user change'],
    ['ordinary', 'revision change'],
    ['ordinary', 'Context change'],
    ['ordinary', 'filterKey change'],
    ['ordinary', 'adapter replaced'],
    ['owned', 'user change'],
    ['owned', 'revision change'],
    ['owned', 'Context change'],
    ['owned', 'filterKey change'],
    ['owned', 'adapter replaced'],
  ] as const;

  it.each(cases)('%s table handles page, selection, cell focus, and held page on %s', async (kind, transition: Transition) => {
    let currentSession = testSession(['platform:view'], { user: { id: 'user-a' } });
    const listeners = new Set<() => void>();
    const makeAdapter = () => testAdapter({
      session: () => currentSession,
      subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    });
    let activeAdapter = makeAdapter();
    let platform: ReturnType<typeof usePlatform> | undefined;
    function Capture() { platform = usePlatform(); return null; }
    const mountedBar = vi.fn();
    function BarContent() { useState(mountedBar); return <span>bar</span>; }
    const onOwnedChange = vi.fn();
    function Harness({ filterKey, rowsLoading }: { filterKey: string; rowsLoading: boolean }) {
      const [selectedIds, setSelectedIds] = useState<readonly string[]>(['r3']);
      const shared = {
        ...base,
        rows,
        pageSize: 2,
        filterKey,
        rowsLoading,
        withholdRowsWhileLoading: true,
        onSelectCell: () => {},
      };
      return <I18nProvider><PlatformProvider adapter={activeAdapter} registry={registry}>
        <Capture />
        {kind === 'owned'
          ? <PlatformDataTable<Row> {...shared} rowSelection={{
              selectedIds,
              onChange: ids => { onOwnedChange(ids); setSelectedIds(ids); },
              bar: () => <BarContent />,
            }} />
          : <PlatformDataTable<Row> {...shared} bulkActions={ids => <span data-testid="bulk-ids">{ids.join(',')}</span>} />}
      </PlatformProvider></I18nProvider>;
    }
    const view = render(<Harness filterKey="f1" rowsLoading={false} />);
    await screen.findByRole('checkbox', { name: '선택 r1' });
    // Move to page 2, select r3, and move cell focus to r4's Name cell.
    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    await screen.findByRole('checkbox', { name: '선택 r3' });
    if (kind === 'ordinary') fireEvent.click(box('r3'));
    const r4Cell = rowOf('r4').querySelector<HTMLElement>('[data-column="name"]')!;
    act(() => r4Cell.focus());
    expect(r4Cell).toHaveFocus();

    let nextFilterKey = 'f1';
    const trigger = (loading: boolean) => {
      if (transition === 'user change') {
        currentSession = testSession(['platform:view'], { user: { id: 'user-b' } });
        act(() => { listeners.forEach(l => l()); });
      } else if (transition === 'revision change') {
        act(() => { listeners.forEach(l => l()); });
      } else if (transition === 'Context change') {
        act(() => platform?.setGlobal({ ppid: 'PP-NEW' }));
      } else if (transition === 'filterKey change') {
        nextFilterKey = 'f2';
        view.rerender(<Harness filterKey={nextFilterKey} rowsLoading={loading} />);
      } else {
        activeAdapter = makeAdapter();
        view.rerender(<Harness filterKey={nextFilterKey} rowsLoading={loading} />);
      }
    };

    const resetsTable = transition !== 'adapter replaced';
    trigger(false);
    if (resetsTable) {
      // Page resets to 1 (r1 visible, r3 not visible), selection clears, cell focus resets to r1.
      expect(await screen.findByRole('checkbox', { name: '선택 r1' })).toHaveAttribute('aria-checked', 'false');
      expect(screen.queryByRole('checkbox', { name: '선택 r3' })).toBeNull();
      expect(rowOf('r1').querySelector('[data-column="name"]')).toHaveFocus();
      if (kind === 'owned') {
        expect(onOwnedChange).toHaveBeenCalledWith([]);
        expect(mountedBar).toHaveBeenCalledTimes(transition === 'filterKey change' ? 1 : 2);
      } else {
        expect(screen.queryByTestId('bulk-ids')).toBeNull();
      }
    } else {
      // Adapter replaced with same user & revision keeps page 2 and cell focus on r4; only owned selection clears & bar remounts.
      expect(await screen.findByRole('checkbox', { name: '선택 r3' })).toHaveAttribute('aria-checked', kind === 'ordinary' ? 'true' : 'false');
      expect(rowOf('r4').querySelector('[data-column="name"]')).toHaveFocus();
      if (kind === 'owned') {
        expect(onOwnedChange).toHaveBeenCalledWith([]);
        expect(mountedBar).toHaveBeenCalledTimes(2);
      } else {
        expect(screen.getByTestId('bulk-ids')).toHaveTextContent('r3');
      }
    }

    // Verify held page: measure body height, enter loading, then trigger the same transition again.
    const bodyGroup = view.container.querySelectorAll<HTMLElement>('[role="rowgroup"]')[1]!;
    bodyGroup.getBoundingClientRect = () => ({ height: 160, width: 800, top: 32, bottom: 192, left: 0, right: 800, x: 0, y: 32, toJSON: () => ({}) });
    view.rerender(<Harness filterKey={nextFilterKey} rowsLoading={true} />);
    expect(view.container.querySelector<HTMLElement>('[data-table-held-body]')?.style.height).toBe('160px');
    if (transition === 'user change') {
      currentSession = testSession(['platform:view'], { user: { id: 'user-c' } });
      act(() => { listeners.forEach(l => l()); });
    } else if (transition === 'revision change') {
      act(() => { listeners.forEach(l => l()); });
    } else if (transition === 'Context change') {
      act(() => platform?.setGlobal({ ppid: 'PP-NEW-2' }));
    } else if (transition === 'filterKey change') {
      nextFilterKey = 'f3';
      view.rerender(<Harness filterKey={nextFilterKey} rowsLoading={true} />);
    } else {
      activeAdapter = makeAdapter();
      view.rerender(<Harness filterKey={nextFilterKey} rowsLoading={true} />);
    }
    if (resetsTable) {
      expect(view.container.querySelector('[data-table-held-body]')).toBeNull();
    } else {
      expect(view.container.querySelector<HTMLElement>('[data-table-held-body]')?.style.height).toBe('160px');
    }
  });

  it.each(['user change', 'revision change', 'Context change', 'filterKey change', 'adapter replaced'] as const)('ordinary table handles collapsed group folds on %s', async (transition: Transition) => {
    let currentSession = testSession(['platform:view'], { user: { id: 'user-a' } });
    const listeners = new Set<() => void>();
    const makeAdapter = () => testAdapter({
      session: () => currentSession,
      subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    });
    let activeAdapter = makeAdapter();
    let platform: ReturnType<typeof usePlatform> | undefined;
    function Capture() { platform = usePlatform(); return null; }
    const groupedColumns: PlatformColumn<Row>[] = [
      { id: 'name', header: 'Name' },
      { id: 'line', header: 'Line', groupable: true },
    ];
    const loadPage: NonNullable<PlatformDataTableProps<Row>['loadPage']> = async () => ({
      outcome: 'ok',
      data: {
        rows: [rows[0]!, rows[2]!],
        total: 2,
        groups: [{ key: 'A', label: 'A', count: 2, start: 0, length: 2, continued: false }],
      },
      assessments: [],
      trust: null,
      correlationId: 'g-1',
    });
    function GroupedHarness({ filterKey }: { filterKey: string }) {
      return <I18nProvider><PlatformProvider adapter={activeAdapter} registry={registry}>
        <Capture />
        <PlatformDataTable<Row> {...base} columns={groupedColumns} loadPage={loadPage} filterKey={filterKey} />
      </PlatformProvider></I18nProvider>;
    }
    const user = userEvent.setup();
    const view = render(<GroupedHarness filterKey="f1" />);
    await user.click(await screen.findByRole('button', { name: /^그룹: / }));
    await user.click(await screen.findByRole('menuitemradio', { name: 'Line' }));
    const groupToggle = await screen.findByRole('button', { name: 'A 그룹 접기' });
    fireEvent.click(groupToggle);
    expect(screen.getByRole('button', { name: 'A 그룹 펼치기' })).toHaveAttribute('aria-expanded', 'false');

    if (transition === 'user change') {
      currentSession = testSession(['platform:view'], { user: { id: 'user-b' } });
      act(() => { listeners.forEach(l => l()); });
    } else if (transition === 'revision change') {
      act(() => { listeners.forEach(l => l()); });
    } else if (transition === 'Context change') {
      act(() => platform?.setGlobal({ ppid: 'PP-NEW' }));
    } else if (transition === 'filterKey change') {
      view.rerender(<GroupedHarness filterKey="f2" />);
    } else {
      activeAdapter = makeAdapter();
      view.rerender(<GroupedHarness filterKey="f1" />);
    }

    if (transition !== 'adapter replaced') {
      expect(await screen.findByRole('button', { name: 'A 그룹 접기' })).toHaveAttribute('aria-expanded', 'true');
    } else {
      expect(screen.getByRole('button', { name: 'A 그룹 펼치기' })).toHaveAttribute('aria-expanded', 'false');
    }
  });
});
