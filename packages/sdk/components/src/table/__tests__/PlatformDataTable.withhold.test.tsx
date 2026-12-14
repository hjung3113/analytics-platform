import { useLayoutEffect } from 'react';
import { flushSync } from 'react-dom';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { groupId, spaceId, type ApiResponse, type ColumnFilter } from '@ap/contracts';
import { stubCompactTableGeometry } from '../../testing';
import { PlatformDataTable, type PlatformColumn, type TableLoadPage, type TableSelection, type TableUrlState } from '../PlatformDataTable';

import { downloadBlob } from '../download';

vi.mock(import('../download'), async importOriginal => ({ ...await importOriginal(), downloadBlob: vi.fn() }));

type Row = { id: string; secret: string; line: string };

const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'export-menu' })],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{
    id: 'export-menu', group: groupId('overview'), primary: true,
    label: { ko: '표', en: 'Table' }, description: { ko: '', en: '' }, path: '/', icon: House,
    permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'management',
    features: { export: true, savedView: false, annotate: false, compare: false }, pageKeys: [],
  }],
});

const axes = [{ id: 'maker', label: { ko: 'Maker', en: 'Maker' }, membershipHistory: false }];
const session = testSession(['platform:view'], { user: { id: 'user-a' } });
const adapter = testAdapter({ session: () => session });

let restoreGeometry: (() => void) | undefined;
beforeEach(() => {
  restoreGeometry = stubCompactTableGeometry(800);
  window.history.replaceState(null, '', '/');
});
afterEach(() => {
  cleanup();
  restoreGeometry?.();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  delete (navigator as { clipboard?: Clipboard }).clipboard;
});

const columns: PlatformColumn<Row>[] = [
  { id: 'secret', header: 'Secret', size: 220, cell: r => r.secret },
  { id: 'line', header: 'Line', size: 140, cell: r => r.line, filter: { kind: 'text', ops: ['equals'] }, filterChoices: rows => ({ exactId: true, options: rows.map(r => ({ value: r.line, label: r.line })) }) },
];

const rowsA: Row[] = [
  { id: 'r1', secret: 'SNTL-ROW-ALPHA', line: 'LINE-ONE' },
  { id: 'r2', secret: 'SNTL-ROW-BETA', line: 'LINE-TWO' },
  { id: 'r3', secret: 'SNTL-ROW-GAMMA', line: 'LINE-THREE' },
];

type ExportRows = NonNullable<Parameters<typeof PlatformDataTable<Row>>[0]['export']>['rows'];

function RowsHarness({
  rows, rowsLoading = false, filterKey = 'k1', urlState, externalPagination, exportRows, pageSize = 25,
  withholdRowsWhileLoading = true, bulkActions, bulkSelectionActions, onCommit, pinnedRowId, loadPage, onSelectCell, compact,
}: {
  rows: readonly Row[];
  rowsLoading?: boolean;
  filterKey?: string;
  urlState?: TableUrlState;
  externalPagination?: { summary: string; controls: string };
  exportRows?: ExportRows;
  pageSize?: number;
  withholdRowsWhileLoading?: boolean;
  compact?: boolean;
  bulkActions?: (ids: string[]) => React.ReactNode;
  bulkSelectionActions?: (selection: TableSelection) => React.ReactNode;
  loadPage?: TableLoadPage<Row>;
  onSelectCell?: () => void;
  onCommit?: () => void;
  pinnedRowId?: string;
}) {
  useLayoutEffect(() => { onCommit?.(); });
  const source = loadPage ? { loadPage, selectAllResults: true } : { rows, rowsLoading, withholdRowsWhileLoading };
  return <I18nProvider><PlatformProvider equipmentAxes={axes} adapter={adapter} registry={registry}>
    <PlatformDataTable<Row>
      title="Withheld table" ariaLabel="withheld-table" columns={columns} getRowId={r => r.id} compact={compact}
      {...source} filterKey={filterKey} urlState={urlState}
      externalPagination={externalPagination} preferenceKey="withheld-rows-table" pageSize={pageSize} height={300}
      bulkSelectionActions={bulkSelectionActions}
      export={exportRows ? { rows: exportRows } : undefined}
      pinnedRowId={pinnedRowId} onSelectCell={onSelectCell}
      bulkActions={bulkActions ?? (ids => <span data-testid="bulk-ids">{ids.join(',')}</span>)}
    />
  </PlatformProvider></I18nProvider>;
}

function stubHeight(node: Element, height: number) {
  const rect = node.getBoundingClientRect();
  node.getBoundingClientRect = () => ({ ...rect, height, bottom: rect.top + height });
}

function deferredAnswer() {
  let resolve: (response: ApiResponse<Row[]>) => void = () => {};
  const promise = new Promise<ApiResponse<Row[]>>(settle => { resolve = settle; });
  return { promise, resolve };
}

const answer = (data: Row[]): ApiResponse<Row[]> => ({
  outcome: 'ok', data, assessments: [], trust: null, correlationId: 'c1',
});

describe('PlatformDataTable withholdRowsWhileLoading', () => {
  it('withholds previous rows from DOM, accessibility, selection, copy and export while keeping headers, column sizes and measured body size', async () => {
    const exportRows = vi.fn(async () => ({ outcome: 'ok' as const, data: rowsA, assessments: [], trust: null, correlationId: 'c1' }));
    const view = render(<RowsHarness rows={rowsA} externalPagination={{ summary: '3건', controls: 'pager' }} exportRows={exportRows} />);
    await waitFor(() => expect(screen.getByText('SNTL-ROW-ALPHA')).toBeInTheDocument());

    // Select a row before re-read starts.
    fireEvent.click(screen.getByRole('checkbox', { name: '선택 r1' }));
    expect(screen.getByTestId('bulk-ids')).toHaveTextContent('r1');

    // Mock the rendered body rowgroup's measured block size before re-read starts.
    const rowgroups = view.container.querySelectorAll<HTMLElement>('[role="rowgroup"]');
    const bodyGroup = rowgroups[1]!;
    expect(bodyGroup).toBeTruthy();
    const origRect = bodyGroup.getBoundingClientRect.bind(bodyGroup);
    bodyGroup.getBoundingClientRect = () => ({ ...origRect(), height: 288, width: 800, top: 32, bottom: 320, left: 0, right: 800, x: 0, y: 32, toJSON: () => ({}) });

    // Record header width before re-read.
    const secretHeaderBefore = screen.getByRole('columnheader', { name: /Secret/ }).style.width;

    // Trigger re-read for the same filterKey.
    view.rerender(<RowsHarness rows={rowsA} rowsLoading filterKey="k1" externalPagination={{ summary: '0건', controls: 'pager' }} exportRows={exportRows} />);

    // Headers and column sizes remain mounted and unchanged.
    expect(screen.getByRole('columnheader', { name: /Secret/ })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /Secret/ }).style.width).toBe(secretHeaderBefore);
    expect(screen.getByRole('table', { name: 'withheld-table' })).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('table', { name: 'withheld-table' })).toHaveAttribute('aria-rowcount', '-1');

    // Measured body block size is preserved on the loading placeholder.
    const heldPlaceholder = view.container.querySelector<HTMLElement>('[data-table-held-body]');
    expect(heldPlaceholder).not.toBeNull();
    expect(heldPlaceholder?.style.height).toBe('288px');

    // No previous row anywhere in DOM, accessibility tree, selection, copy or export.
    expect(document.body.textContent).not.toContain('SNTL-ROW-ALPHA');
    expect(document.body.textContent).not.toContain('SNTL-ROW-BETA');
    expect(document.body.textContent).not.toContain('SNTL-ROW-GAMMA');
    expect(screen.queryByTestId('bulk-ids')).toBeNull();
    expect(screen.queryByText('0건')).toBeNull();
    expect(screen.queryByText('3건')).toBeNull();
    expect(screen.queryByText('조건에 맞는 결과가 없습니다')).toBeNull();
    expect(screen.getByText('불러오는 중…')).toBeInTheDocument();

    // Ctrl+C and Copy button must not copy or trigger export.rows while withheld.
    fireEvent.keyDown(view.container.querySelector('section')!, { key: 'c', ctrlKey: true });
    expect(exportRows).not.toHaveBeenCalled();

    // Export button must be disabled / guarded while withheld.
    const exportButton = screen.getByRole('button', { name: /내보내기/ });
    expect(exportButton).toHaveAttribute('aria-disabled', 'true');

    // Reveal with new rows drops the held placeholder and renders the new rows.
    const rowsB: Row[] = [{ id: 'r4', secret: 'SNTL-ROW-DELTA', line: 'LINE-FOUR' }];
    view.rerender(<RowsHarness rows={rowsB} rowsLoading={false} filterKey="k1" externalPagination={{ summary: '1건', controls: 'pager' }} exportRows={exportRows} />);
    await waitFor(() => expect(screen.getByText('SNTL-ROW-DELTA')).toBeInTheDocument());
    expect(view.container.querySelector('[data-table-held-body]')).toBeNull();
    expect(document.body.textContent).not.toContain('SNTL-ROW-ALPHA');
  });

  it('drops the kept body block size when filterKey, column filters, or page changes during loading', async () => {
    const filtersA: ColumnFilter[] = [];
    const filtersB: ColumnFilter[] = [{ id: 'line', op: 'equals', value: 'LINE-ONE' }];
    const makeUrl = (page: number, filters: ColumnFilter[]): TableUrlState => ({ page, sorting: [], filters, onChange: () => {} });

    const view = render(<RowsHarness rows={rowsA} filterKey="k1" urlState={makeUrl(1, filtersA)} pageSize={2} />);
    await waitFor(() => expect(screen.getByText('SNTL-ROW-ALPHA')).toBeInTheDocument());

    const setHeight = (h: number) => {
      const bg = view.container.querySelectorAll<HTMLElement>('[role="rowgroup"]')[1]!;
      bg.getBoundingClientRect = () => ({ height: h, width: 800, top: 32, bottom: 32 + h, left: 0, right: 800, x: 0, y: 32, toJSON: () => ({}) });
    };

    // 1. filterKey change drops kept size.
    setHeight(192);
    view.rerender(<RowsHarness rows={rowsA} rowsLoading filterKey="k1" urlState={makeUrl(1, filtersA)} pageSize={2} />);
    expect(view.container.querySelector<HTMLElement>('[data-table-held-body]')?.style.height).toBe('192px');
    view.rerender(<RowsHarness rows={rowsA} rowsLoading filterKey="k2" urlState={makeUrl(1, filtersA)} pageSize={2} />);
    expect(view.container.querySelector('[data-table-held-body]')).toBeNull();

    // Settle on k2, then test page change drop.
    view.rerender(<RowsHarness rows={rowsA} rowsLoading={false} filterKey="k2" urlState={makeUrl(1, filtersA)} pageSize={2} />);
    await waitFor(() => expect(screen.getByText('SNTL-ROW-ALPHA')).toBeInTheDocument());
    setHeight(160);
    view.rerender(<RowsHarness rows={rowsA} rowsLoading filterKey="k2" urlState={makeUrl(1, filtersA)} pageSize={2} />);
    expect(view.container.querySelector<HTMLElement>('[data-table-held-body]')?.style.height).toBe('160px');
    view.rerender(<RowsHarness rows={rowsA} rowsLoading filterKey="k2" urlState={makeUrl(2, filtersA)} pageSize={2} />);
    expect(view.container.querySelector('[data-table-held-body]')).toBeNull();

    // Settle, then test column filter change drop.
    view.rerender(<RowsHarness rows={rowsA} rowsLoading={false} filterKey="k2" urlState={makeUrl(1, filtersA)} pageSize={2} />);
    await waitFor(() => expect(screen.getByText('SNTL-ROW-ALPHA')).toBeInTheDocument());
    setHeight(160);
    view.rerender(<RowsHarness rows={rowsA} rowsLoading filterKey="k2" urlState={makeUrl(1, filtersA)} pageSize={2} />);
    expect(view.container.querySelector<HTMLElement>('[data-table-held-body]')?.style.height).toBe('160px');
    view.rerender(<RowsHarness rows={rowsA} rowsLoading filterKey="k2" urlState={makeUrl(1, filtersB)} pageSize={2} />);
    expect(view.container.querySelector('[data-table-held-body]')).toBeNull();
  });

  it('drops measured geometry when given rows settle empty', async () => {
    const view = render(<RowsHarness rows={rowsA} />);
    await screen.findByText('SNTL-ROW-ALPHA');
    stubHeight(screen.getAllByRole('rowgroup')[1]!, 224);
    view.rerender(<RowsHarness rows={rowsA} rowsLoading />);
    expect(view.container.querySelector<HTMLElement>('[data-table-held-body]')?.style.height).toBe('224px');
    view.rerender(<RowsHarness rows={[]} />);
    expect(view.container.querySelector('[data-table-held-body]')).toBeNull();
    expect(screen.queryByText('SNTL-ROW-ALPHA')).toBeNull();
    view.rerender(<RowsHarness rows={[]} rowsLoading />);
    expect(view.container.querySelector('[data-table-held-body]')).toBeNull();
  });

  it('withholds selection and bulk callbacks from the first commit and recovers lost plain-table focus', async () => {
    const bulkActions = vi.fn(() => <span>Bulk action</span>);
    const view = render(<RowsHarness rows={rowsA} bulkActions={bulkActions} />);
    const selected = await screen.findByRole('checkbox', { name: '선택 r1' });
    act(() => selected.focus());
    fireEvent.click(selected);
    expect(bulkActions).toHaveBeenCalledWith(['r1']);
    bulkActions.mockClear();

    const onCommit = vi.fn(() => {
      expect(screen.queryByTestId('selected-count')).toBeNull();
      expect(screen.queryByText('Bulk action')).toBeNull();
      expect(screen.queryByText('SNTL-ROW-ALPHA')).toBeNull();
      expect(bulkActions).not.toHaveBeenCalled();
    });
    view.rerender(<RowsHarness rows={rowsA} rowsLoading bulkActions={bulkActions} onCommit={onCommit} />);
    expect(onCommit).toHaveBeenCalled();
    expect(screen.getByRole('table').parentElement).toHaveFocus();
  });

  it('discards an inherited all-results selection when switching to withheld given rows', async () => {
    const loadPage: TableLoadPage<Row> = async () => ({
      ...answer(rowsA),
      data: { rows: rowsA, total: 54 },
    });
    const bulkSelectionActions = vi.fn(() => <span>Bulk selection action</span>);
    const view = render(<RowsHarness rows={rowsA} loadPage={loadPage} bulkSelectionActions={bulkSelectionActions} />);
    await screen.findByText('SNTL-ROW-ALPHA');
    fireEvent.click(screen.getByRole('checkbox', { name: '현재 페이지 전체 선택' }));
    fireEvent.click(await screen.findByRole('button', { name: '필터 결과 전체 54행 선택' }));
    expect(bulkSelectionActions).toHaveBeenLastCalledWith({ kind: 'all', excludedIds: [], total: 54 }, { filters: [], sorting: [] });
    bulkSelectionActions.mockClear();

    const onCommit = vi.fn(() => {
      expect(screen.queryByTestId('selected-count')).toBeNull();
      expect(bulkSelectionActions).not.toHaveBeenCalled();
    });
    view.rerender(<RowsHarness rows={rowsA} rowsLoading bulkSelectionActions={bulkSelectionActions} onCommit={onCommit} />);
    expect(onCommit).toHaveBeenCalled();
  });

  it('preserves focus already outside the table on the withholding edge', async () => {
    const renderTree = (rowsLoading: boolean) => <>
      <button type="button">Outside</button>
      <RowsHarness rows={rowsA} rowsLoading={rowsLoading} />
    </>;
    const view = render(renderTree(false));
    const selected = await screen.findByRole('checkbox', { name: '선택 r1' });
    act(() => selected.focus());
    act(() => screen.getByRole('button', { name: 'Outside' }).focus());
    view.rerender(renderTree(true));
    expect(screen.getByRole('button', { name: 'Outside' })).toHaveFocus();
  });

  it('closes an open row-fed filter editor including its draft value', async () => {
    const view = render(<RowsHarness rows={rowsA} />);
    const trigger = screen.getByRole('button', { name: /Line.*필터/ });
    fireEvent.click(trigger);
    const option = await screen.findByRole('radio', { name: 'LINE-ONE' });
    fireEvent.click(option);
    const draft = screen.getByDisplayValue('LINE-ONE');
    act(() => draft.focus());

    view.rerender(<RowsHarness rows={rowsA} rowsLoading />);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByDisplayValue('LINE-ONE')).toBeNull();
    expect(trigger).toBeInTheDocument();
    expect(screen.getByRole('table').parentElement).toHaveFocus();

    view.rerender(<RowsHarness rows={rowsA} />);
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByDisplayValue('LINE-ONE')).toBeNull();
  });

  it('includes measured pinned row height in the body spacer', async () => {
    const view = render(<RowsHarness rows={rowsA} pinnedRowId="r1" />);
    await screen.findByText('SNTL-ROW-ALPHA');
    stubHeight(screen.getAllByRole('rowgroup')[1]!, 224);
    stubHeight(screen.getByRole('row', { name: /SNTL-ROW-ALPHA/ }), 52);
    view.rerender(<RowsHarness rows={rowsA} rowsLoading pinnedRowId="r1" />);
    expect(view.container.querySelector<HTMLElement>('[data-table-held-body]')?.style.height).toBe('276px');
    expect(screen.queryByText('SNTL-ROW-ALPHA')).toBeNull();
  });

  it('abandons the scroll follower before applying a new Context', async () => {
    const view = render(<RowsHarness rows={rowsA} />);
    const viewport = (await screen.findByRole('table')).parentElement!;
    viewport.scrollTop = 230;
    view.rerender(<RowsHarness rows={rowsA} rowsLoading />);
    view.rerender(<RowsHarness rows={rowsA.slice(0, 1)} />);
    expect(viewport.scrollTop).toBe(230);
    view.rerender(<RowsHarness rows={rowsA} filterKey="k2" />);
    expect(viewport.scrollTop).toBe(0);
    await act(async () => { await new Promise(resolve => requestAnimationFrame(resolve)); });
    expect(viewport.scrollTop).toBe(0);
  });

  it('clears export ownership and status, ignores a late answer, and starts a new export', async () => {
    const oldRead = deferredAnswer();
    const newRead = deferredAnswer();
    const exportRows = vi.fn<ExportRows>().mockReturnValueOnce(oldRead.promise).mockReturnValueOnce(newRead.promise);
    const view = render(<RowsHarness rows={rowsA} exportRows={exportRows} />);
    await screen.findByText('SNTL-ROW-ALPHA');
    const start = async () => {
      fireEvent.keyDown(screen.getByRole('button', { name: /^내보내기/ }), { key: 'Enter' });
      fireEvent.click(await screen.findByRole('menuitem', { name: /^필터 결과 전체 \d+행을 CSV/ }));
    };
    await start();
    expect(screen.getByTestId('export-status')).not.toBeEmptyDOMElement();

    const onCommit = vi.fn(() => expect(screen.getByTestId('export-status')).toBeEmptyDOMElement());
    view.rerender(<RowsHarness rows={rowsA} rowsLoading exportRows={exportRows} onCommit={onCommit} />);
    expect(onCommit).toHaveBeenCalled();
    expect(exportRows.mock.calls[0]?.[1].aborted).toBe(true);

    view.rerender(<RowsHarness rows={rowsA.slice(1)} exportRows={exportRows} />);
    await start();
    expect(exportRows).toHaveBeenCalledTimes(2);
    await act(async () => oldRead.resolve(answer(rowsA)));
    expect(downloadBlob).not.toHaveBeenCalled();
    expect(screen.getByTestId('export-status')).not.toBeEmptyDOMElement();
    await act(async () => newRead.resolve(answer(rowsA.slice(1))));
    expect(downloadBlob).toHaveBeenCalledTimes(1);
  });

  it('cancels the pending clipboard payload before the row read settles and allows the next copy', async () => {
    const oldRead = deferredAnswer();
    const newRead = deferredAnswer();
    const exportRows = vi.fn<ExportRows>().mockReturnValueOnce(oldRead.promise).mockReturnValueOnce(newRead.promise);
    const publish = vi.fn();
    class TestClipboardItem {
      constructor(readonly items: Record<string, Promise<Blob>>) {}
    }
    const write = vi.fn(async (items: TestClipboardItem[]) => {
      const blobs = await Promise.all(items.flatMap(item => Object.values(item.items)));
      publish(blobs);
    });
    vi.stubGlobal('isSecureContext', true);
    vi.stubGlobal('ClipboardItem', TestClipboardItem);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write } });
    const copy = async (id: string) => {
      const checkbox = await screen.findByRole('checkbox', { name: '선택 ' + id });
      fireEvent.click(checkbox);
      fireEvent.keyDown(checkbox, { ctrlKey: true, key: 'c' });
    };

    const view = render(<RowsHarness rows={rowsA} exportRows={exportRows} />);
    await copy('r1');
    expect(write).toHaveBeenCalledTimes(1);
    const oldWrite = write.mock.results[0]!.value;
    const discardedPayload = vi.fn();
    void oldWrite.catch(discardedPayload);
    view.rerender(<RowsHarness rows={rowsA} rowsLoading exportRows={exportRows} />);
    expect(screen.getByTestId('export-status')).toBeEmptyDOMElement();
    await waitFor(() => expect(discardedPayload).toHaveBeenCalledOnce());
    view.rerender(<RowsHarness rows={rowsA.slice(1)} exportRows={exportRows} />);
    await copy('r2');
    expect(write).toHaveBeenCalledTimes(2);
    await act(async () => oldRead.resolve(answer(rowsA)));
    expect(publish).not.toHaveBeenCalled();
    await act(async () => newRead.resolve(answer(rowsA.slice(1))));
    expect(publish).toHaveBeenCalledOnce();
  });
});

describe('withheld table counts', () => {
  it('keeps the ordinary eight-bar placeholder for a small page', () => {
    render(<RowsHarness rows={[]} pageSize={4} rowsLoading withholdRowsWhileLoading={false} />);
    const table = screen.getByRole('table');
    expect(table.querySelectorAll('[aria-hidden="true"] > .animate-pulse')).toHaveLength(8);
  });

  it.each([[4, 4], [8, 8], [16, 8]])('holds a %i-row page with %i loading bars and an unknown count', (pageSize, bars) => {
    const view = render(<RowsHarness rows={rowsA} pageSize={pageSize} />);
    const table = screen.getByRole('table');
    expect(table).toHaveAttribute('aria-rowcount', '4');

    view.rerender(<RowsHarness rows={rowsA} pageSize={pageSize} rowsLoading />);
    expect(table).toHaveAttribute('aria-rowcount', '-1');
    expect(table.querySelector('[data-table-held-loader]')?.children).toHaveLength(bars);

    view.rerender(<RowsHarness rows={rowsA} pageSize={pageSize} />);
    expect(table).toHaveAttribute('aria-rowcount', '4');
  });
});

const restoredOffset = 230;
const shortLimit = 40;
const selectCell = () => {};

function watchScrollFrames(viewport: HTMLElement) {
  const frames = new Map<number, FrameRequestCallback>();
  let nextFrame = 0;
  let offset = restoredOffset;
  let maxOffset = restoredOffset;
  const writes: number[] = [];
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++nextFrame, callback);
    return nextFrame;
  });
  vi.stubGlobal('cancelAnimationFrame', (frame: number) => { frames.delete(frame); });
  Object.defineProperty(viewport, 'scrollTop', {
    get: () => offset,
    set: (target: number) => { writes.push(target); offset = Math.min(target, maxOffset); },
  });
  return {
    writes,
    layout(max: number) { maxOffset = max; offset = Math.min(offset, maxOffset); },
    tick() {
      const scheduled = [...frames.keys()];
      act(() => {
        for (const frame of scheduled) {
          const callback = frames.get(frame);
          frames.delete(frame);
          callback?.(performance.now());
        }
      });
    },
  };
}

function showShortGridWithLiveFollower() {
  const shortRows = rowsA.slice(0, 1);
  const view = render(<RowsHarness rows={rowsA} onSelectCell={selectCell} />);
  const viewport = screen.getByRole('grid').parentElement!;
  const scroll = watchScrollFrames(viewport);

  view.rerender(<RowsHarness rows={rowsA} rowsLoading onSelectCell={selectCell} />);
  scroll.layout(shortLimit);
  view.rerender(<RowsHarness rows={shortRows} onSelectCell={selectCell} />);
  expect(screen.getByRole('grid').parentElement).toBe(viewport);
  expect(viewport.scrollTop).toBe(shortLimit);
  expect(scroll.writes).toContain(restoredOffset);

  scroll.writes.length = 0;
  scroll.tick();
  expect(scroll.writes).toContain(restoredOffset);
  expect(viewport.scrollTop).toBe(shortLimit);
  return { view, viewport, scroll, shortRows };
}

describe('withheld grid restore lifetime', () => {
  it('stops a live post-reveal follower when a same-Context, same-page empty result takes its place', () => {
    const { view, viewport, scroll } = showShortGridWithLiveFollower();
    view.rerender(<RowsHarness rows={[]} onSelectCell={selectCell} />);
    expect(viewport).toBeInTheDocument();
    expect(screen.getByLabelText('스크롤 가능한 행 영역')).toBe(viewport);
    expect(screen.queryByRole('grid')).toBeNull();

    // A terminal body can have scroll room of its own. Model its fresh offset and allow a pending frame to run.
    viewport.scrollTop = 0;
    scroll.layout(restoredOffset);
    scroll.writes.length = 0;
    scroll.tick();
    expect(scroll.writes).toEqual([]);
    expect(viewport.scrollTop).toBe(0);
  });

  it('keeps following through an unrelated render and retires the first target after a fast same-scope refresh', () => {
    const { view, viewport, scroll, shortRows } = showShortGridWithLiveFollower();
    view.rerender(<RowsHarness rows={shortRows} onSelectCell={selectCell} onCommit={() => {}} />);
    scroll.writes.length = 0;
    scroll.tick();
    expect(scroll.writes).toContain(restoredOffset);

    // The next refresh settles in the same batch as its start, so no second held frame commits.
    const pendingCommit = vi.fn();
    act(() => {
      view.rerender(<RowsHarness rows={shortRows} rowsLoading onSelectCell={selectCell} onCommit={pendingCommit} />);
      view.rerender(<RowsHarness rows={rowsA} onSelectCell={selectCell} />);
    });
    expect(pendingCommit).not.toHaveBeenCalled();
    expect(screen.getByText('SNTL-ROW-BETA')).toBeInTheDocument();
    expect(screen.getByRole('grid').parentElement).toBe(viewport);
    scroll.layout(restoredOffset);
    scroll.writes.length = 0;
    scroll.tick();
    expect(scroll.writes).toEqual([]);
    expect(viewport.scrollTop).toBe(shortLimit);
  });
});

const settingsTrigger = () => screen.getByRole('button', { name: '표 설정' });
const columnsDialogName = '컬럼 설정 (브라우저에 저장)';

function openSettings() {
  fireEvent.keyDown(settingsTrigger(), { key: 'Enter' });
  return screen.getByRole('menu', { name: '표 설정' });
}

/** Wait for the installed Radix FocusScope to dispatch the deferred close event on the old menu node. */
function settingsClosed(menu: HTMLElement) {
  return new Promise<void>(resolve => {
    menu.addEventListener('focusScope.autoFocusOnUnmount', () => resolve(), { once: true });
  });
}

describe('withheld toolbar overlays', () => {
  it('discards an interrupted Columns hand-off and allows a fresh Columns choice', async () => {
    const view = render(<RowsHarness rows={rowsA} compact />);
    const retired = openSettings();
    const retiredClose = settingsClosed(retired);
    fireEvent.click(screen.getByRole('menuitem', { name: '컬럼' }));
    view.rerender(<RowsHarness rows={rowsA} compact rowsLoading />);
    expect(screen.queryByRole('menu')).toBeNull();
    await act(() => retiredClose);
    expect(screen.queryByRole('dialog', { name: columnsDialogName })).toBeNull();

    view.rerender(<RowsHarness rows={rowsA} compact />);
    const reopened = openSettings();
    const reopenedClose = settingsClosed(reopened);
    fireEvent.keyDown(reopened, { key: 'Escape' });
    await act(() => reopenedClose);
    expect(screen.queryByRole('dialog', { name: columnsDialogName })).toBeNull();

    const fresh = openSettings();
    const freshClose = settingsClosed(fresh);
    fireEvent.click(screen.getByRole('menuitem', { name: '컬럼' }));
    await act(() => freshClose);
    expect(screen.getByRole('dialog', { name: columnsDialogName })).toBeVisible();
  });

  it('leaves a newer Columns choice for its own menu close callback', async () => {
    render(<RowsHarness rows={rowsA} compact />);
    const older = openSettings();
    const dispatch = older.dispatchEvent.bind(older);
    const dialogAfterOlderClose = vi.fn();
    vi.spyOn(older, 'dispatchEvent').mockImplementation(event => {
      if (event.type !== 'focusScope.autoFocusOnUnmount') return dispatch(event);
      const dispatched = flushSync(() => dispatch(event));
      dialogAfterOlderClose(screen.queryByRole('dialog', { name: columnsDialogName }) !== null);
      return dispatched;
    });
    fireEvent.keyDown(older, { key: 'Escape' });
    const newer = openSettings();
    const newerClose = settingsClosed(newer);
    fireEvent.click(screen.getByRole('menuitem', { name: '컬럼' }));
    await act(() => newerClose);
    expect(dialogAfterOlderClose).toHaveBeenCalledExactlyOnceWith(false);
    expect(screen.getByRole('dialog', { name: columnsDialogName })).toBeVisible();
  });

  it('clears a keyboard-open Copy hint through hold and opens it on fresh focus', async () => {
    const exportRows: ExportRows = async () => answer(rowsA);
    const view = render(<RowsHarness rows={rowsA} exportRows={exportRows} />);
    fireEvent.click(screen.getByRole('checkbox', { name: '선택 r1' }));
    const copy = screen.getByRole('button', { name: '1행 복사' });
    act(() => copy.focus());
    expect(copy).toHaveFocus();
    expect(await screen.findByRole('tooltip')).toHaveTextContent(/로 복사/);

    view.rerender(<RowsHarness rows={rowsA} exportRows={exportRows} rowsLoading />);
    expect(screen.queryByRole('tooltip')).toBeNull();
    view.rerender(<RowsHarness rows={rowsA} exportRows={exportRows} />);
    expect(copy).toHaveFocus();
    expect(screen.queryByRole('tooltip')).toBeNull();

    act(() => { copy.blur(); copy.focus(); });
    expect(await screen.findByRole('tooltip')).toHaveTextContent('복사할 행을 선택하세요');
  });
});
