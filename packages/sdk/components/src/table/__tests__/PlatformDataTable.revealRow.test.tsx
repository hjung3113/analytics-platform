import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { House } from 'lucide-react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { groupId, spaceId, type ApiResponse, type PageResult, type PageSort } from '@ap/contracts';
import { stubCompactTableGeometry } from '../../testing';
import { PlatformDataTable, type PlatformColumn, type PlatformDataTableProps } from '../PlatformDataTable';

type Row = { id: string; name: string; value: number; kind: string };
const ROWS: Row[] = Array.from({ length: 60 }, (_, i) => ({ id: `r${i}`, name: `row ${i}`, value: i, kind: i < 30 ? 'A' : 'B' }));
const columns: PlatformColumn<Row>[] = [
  { id: 'name', header: 'Name' }, { id: 'value', header: 'Value', align: 'right' }, { id: 'kind', header: 'Kind', groupable: true },
];
const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'management', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] }],
});
const session = testSession(['platform:view'], { user: { id: 'user-a' } });
const adapter = testAdapter({ session: () => session });

// jsdom has no layout: the shared compact geometry makes every box, rows included, 800px, so the virtualizer mounts a small window.
let restore: (() => void) | undefined;
beforeEach(() => {
  restore = stubCompactTableGeometry(800);
  // jsdom has no scrolling: the virtualizer's scrollTo moves scrollTop and fires the scroll it would cause.
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value(this: HTMLElement, options?: ScrollToOptions) {
    this.scrollTop = options?.top ?? 0;
    fireEvent.scroll(this);
  } });
  // Without a scroll height the virtualizer clamps every target to zero.
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => ROWS.length * 800 });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); restore?.(); for (const key of ['scrollTo', 'scrollHeight']) Reflect.deleteProperty(HTMLElement.prototype, key); });

type Given = Partial<PlatformDataTableProps<Row>>;
const ui = (props: Given) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
  <PlatformDataTable<Row> {...{ title: 'T', ariaLabel: 'table', columns, getRowId: (r: Row) => r.id, rows: ROWS, preferenceKey: 'reveal', pageSize: 60, height: 420, ...props } as PlatformDataTableProps<Row>} />
</PlatformProvider></I18nProvider>;
const port = () => document.querySelector<HTMLElement>('.scrollbar-panel.overflow-auto')!;
const drawn = () => [...document.querySelectorAll<HTMLElement>('[role="rowgroup"] > [role="row"][data-row-id]')].map(row => row.dataset.rowId);
// The virtualizer corrects its target over the next animation frames, once the rows there are measured.
const settle = () => act(async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => requestAnimationFrame(resolve)); });

describe('PlatformDataTable revealRowId (#4922)', () => {
  it('scrolls to the row when the id changes, without focus, selection or an active row', async () => {
    const view = render(ui({}));
    await screen.findByText('row 0');
    expect(drawn()).not.toContain('r40');
    view.rerender(ui({ revealRowId: 'r40' }));
    await settle();
    expect(drawn()).toContain('r40');
    expect(document.activeElement).toBe(document.body);
    expect(document.querySelector('[aria-current="true"], [aria-selected="true"]')).toBeNull();
  });

  it('moves once per id: new rows leave the reader where they scrolled, and clearing the id allows it again', async () => {
    const view = render(ui({ revealRowId: 'r40' }));
    await settle();
    expect(drawn()).toContain('r40');
    await act(async () => { port().scrollTop = 0; fireEvent.scroll(port()); });
    view.rerender(ui({ revealRowId: 'r40', rows: [...ROWS] }));
    await settle();
    expect(port().scrollTop).toBe(0);
    view.rerender(ui({ revealRowId: null }));
    view.rerender(ui({ revealRowId: 'r40' }));
    await settle();
    expect(drawn()).toContain('r40');
  });

  it('leaves a row alone that is already fully in view under the sticky header', async () => {
    const view = render(ui({}));
    await screen.findByText('row 0');
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const [top, height] = this === port() ? [0, 420] : this.dataset.rowId === 'r1' ? [64, 32] : this.dataset.rowId === 'r2' ? [16, 32] : [0, 32];
      return { top, height, bottom: top + height, left: 0, right: 0, width: 100, x: 0, y: top, toJSON: () => ({}) };
    });
    vi.spyOn(port(), 'clientHeight', 'get').mockReturnValue(420);
    const moved = vi.spyOn(port(), 'scrollTo');
    view.rerender(ui({ revealRowId: 'r1' }));
    await settle();
    expect(moved).not.toHaveBeenCalled();
    // r2 is partly under the 32px sticky header.
    view.rerender(ui({ revealRowId: 'r2' }));
    await settle();
    expect(moved).toHaveBeenCalled();
  });

  it.each([
    ['moves a row that the horizontal scrollbar partly covers', 420, 410, 416, true],
    // clientHeight is whole pixels: 420.4 reads as 420.
    ['leaves a row alone that ends with a box of fractional height', 420.4, 420, 420.4, false],
  ])('%s', async (_, box, clientHeight, rowEnd, moves) => {
    const view = render(ui({}));
    await screen.findByText('row 0');
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const [top, height] = this === port() ? [0, box] : this.dataset.rowId === 'r1' ? [rowEnd - 32, 32] : [0, 32];
      return { top, height, bottom: top + height, left: 0, right: 0, width: 100, x: 0, y: top, toJSON: () => ({}) };
    });
    vi.spyOn(port(), 'clientHeight', 'get').mockReturnValue(clientHeight);
    const moved = vi.spyOn(port(), 'scrollTo');
    view.rerender(ui({ revealRowId: 'r1' }));
    await settle();
    expect(moved.mock.calls.length > 0).toBe(moves);
  });

  it('goes to the page of a given row in the applied sort, replacing the address', async () => {
    function Paged({ id }: { id?: string }) {
      const [state, setState] = useState<{ page: number | null; sorting: PageSort[] }>({ page: null, sorting: [{ id: 'value', desc: true }] });
      const [reasons, setReasons] = useState<string[]>([]);
      return <><output>{`${state.page}|${reasons.join()}`}</output>{ui({ pageSize: 10, ...(id ? { revealRowId: id } : {}), urlState: { ...state, onChange: (next, reason) => { setState({ page: next.page, sorting: next.sorting }); setReasons(r => [...r, reason]); } } })}</>;
    }
    const view = render(<Paged />);
    await screen.findByText('row 59');
    view.rerender(<Paged id="r5" />);
    await settle();
    // Descending, r5 is the 55th row: page 6.
    expect(document.querySelector('output')!.textContent).toBe('6|clamp');
    expect(drawn()).toContain('r5');
  });

  // The address owner answers when the test says so.
  function mountHeld(first: Given = {}) {
    const asked: number[] = [];
    let turn: (page: number) => void = () => {};
    function Held(props: Given) {
      const [page, setPage] = useState<number | null>(null);
      turn = next => act(() => setPage(next));
      return ui({ pageSize: 10, urlState: { page, sorting: [], onChange: next => { asked.push(next.page ?? 1); } }, ...props });
    }
    const view = render(<Held {...first} />);
    return { asked, turn: (page: number) => turn(page), set: async (props: Given) => { view.rerender(<Held {...props} />); await settle(); } };
  }

  it('starts again for an id that comes back while another id waits for its page', async () => {
    const { asked, turn, set } = mountHeld({ revealRowId: 'r35' });
    await settle();
    turn(4);
    await settle();
    expect(drawn()).toContain('r35');
    await set({ revealRowId: 'r5' });
    await set({ revealRowId: 'r35' });
    // The first page was asked for in between, so the page of r35 is asked for again.
    expect(asked).toEqual([4, 1, 4]);
    turn(1);
    turn(4);
    await settle();
    expect(drawn()).toContain('r35');
  });

  it('waits for the page it asked for and ignores another one that arrives first', async () => {
    const { asked, turn, set } = mountHeld();
    await set({ revealRowId: 'r35' });
    turn(2);
    await settle();
    // Every row of a ten-row page is drawn, so the scroll itself shows that the wait went on.
    const moved = vi.spyOn(port(), 'scrollTo');
    turn(4);
    await settle();
    expect(asked).toEqual([4]);
    expect(drawn()).toContain('r35');
    expect(moved).toHaveBeenCalled();
  });

  it('finds the row by its id in rows that arrive while it waits', async () => {
    const { turn, set } = mountHeld();
    await set({ revealRowId: 'r35' });
    await set({ revealRowId: 'r35', rows: [...ROWS] });
    const moved = vi.spyOn(port(), 'scrollTo');
    turn(4);
    await settle();
    expect(moved).toHaveBeenCalled();
  });

  it('gives up when the pages are cut another way while it waits', async () => {
    const { asked, turn, set } = mountHeld();
    await set({ revealRowId: 'r38' });
    // Page 4 holds r38 in this cut too, but the reader asked for a new cut, not for the row.
    await set({ revealRowId: 'r38', pageSize: 12 });
    const moved = vi.spyOn(port(), 'scrollTo');
    turn(4);
    await settle();
    expect(asked).toEqual([4]);
    expect(moved).not.toHaveBeenCalled();
  });

  it('keeps keyboard focus on its cell when the revealed row is far away', async () => {
    const view = render(ui({ onSelectCell: () => {} } as Given));
    const cell = (await screen.findByText('row 0')).closest<HTMLElement>('[data-table-focus-column]')!;
    act(() => { cell.focus(); });
    expect(document.activeElement === cell).toBe(true);
    view.rerender(ui({ onSelectCell: () => {}, revealRowId: 'r40' } as Given));
    await settle();
    expect(drawn()).toContain('r40');
    expect(document.activeElement === cell).toBe(true);
    // Once focus leaves, the held row goes with the next scroll.
    act(() => { cell.blur(); });
    view.rerender(ui({ onSelectCell: () => {}, revealRowId: 'r20' } as Given));
    await settle();
    expect(drawn()).not.toContain('r0');
  });

  it('lets the held row go when focus moves to the pinned row or out of the table', async () => {
    // The pinned row's own button keeps its focus event to itself.
    const props = { onSelectCell: () => {}, pinnedRowId: 'r0', rowAction: (row: Row) => <button type="button" onFocus={event => event.stopPropagation()}>{`동작 ${row.id}`}</button> } as Given;
    const view = render(<><button type="button">밖</button>{ui(props)}</>);
    const show = async (id: string) => { view.rerender(<><button type="button">밖</button>{ui({ ...props, revealRowId: id })}</>); await settle(); };
    const cellOf = (row: string) => document.querySelector<HTMLElement>(`[data-row-id="${row}"] [data-table-focus-column]`)!;
    await screen.findByText('row 1');
    for (const [target, leave] of [['r40', () => cellOf('r0')], ['r42', () => screen.getByRole('button', { name: '동작 r0' })], ['r41', () => screen.getByRole('button', { name: '밖' })]] as const) {
      await act(async () => { port().scrollTop = 0; fireEvent.scroll(port()); });
      act(() => { cellOf('r1').focus(); });
      await show(target);
      expect(drawn()).toContain('r1');
      // The virtualizer renders once more when scrolling ends; after that only the move of focus can let the row go.
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 250)); });
      await act(async () => { leave().focus(); await new Promise(resolve => setTimeout(resolve)); });
      expect(drawn()).not.toContain('r1');
      expect(document.activeElement === leave()).toBe(true);
    }
  });

  it('keeps the held row when a control sends focus straight back to it', async () => {
    const back = () => { document.querySelector<HTMLElement>('[data-row-id="r1"] button')?.focus(); };
    const props = { pinnedRowId: 'r0', rowAction: (row: Row) => <button type="button" onFocus={row.id === 'r0' ? back : undefined}>{`동작 ${row.id}`}</button> } as Given;
    const view = render(ui(props));
    const edited = await screen.findByRole('button', { name: '동작 r1' });
    act(() => { edited.focus(); });
    view.rerender(ui({ ...props, revealRowId: 'r42' }));
    await settle();
    act(() => { screen.getByRole('button', { name: '동작 r0' }).focus(); });
    await settle();
    expect(drawn()).toContain('r42');
    expect(document.activeElement === edited).toBe(true);
  });

  it('keeps focus on its cell when a collapsed group above it opens for the row', async () => {
    const view = render(ui({ onSelectCell: () => {} } as Given));
    await screen.findByText('row 0');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /^그룹/ }));
    await user.click(await screen.findByRole('menuitemradio', { name: 'Kind' }));
    fireEvent.click(await screen.findByRole('button', { expanded: true, name: /A/ }));
    const cell = screen.getByText('row 30').closest<HTMLElement>('[data-table-focus-column]')!;
    act(() => { cell.focus(); });
    view.rerender(ui({ onSelectCell: () => {}, revealRowId: 'r5' } as Given));
    await settle();
    expect(drawn()).toContain('r5');
    expect(document.activeElement === cell).toBe(true);
  });

  it('opens the collapsed group that holds the row', async () => {
    const view = render(ui({}));
    await screen.findByText('row 0');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /^그룹/ }));
    await user.click(await screen.findByRole('menuitemradio', { name: 'Kind' }));
    const toggle = await screen.findByRole('button', { expanded: true, name: /A/ });
    fireEvent.click(toggle);
    expect(drawn()).not.toContain('r3');
    view.rerender(ui({ revealRowId: 'r3' }));
    await settle();
    expect(drawn()).toContain('r3');
  });

  it('waits for the read in progress, then gives up a row that is not on the page', async () => {
    let answer: ((value: ApiResponse<PageResult<Row>>) => void) | undefined;
    const loadPage = vi.fn(() => new Promise<ApiResponse<PageResult<Row>>>(resolve => { answer = resolve; }));
    const remote = { rows: undefined, loadPage };
    const view = render(ui({ ...remote, revealRowId: 'r40' } as Given));
    await act(async () => { answer!({ outcome: 'ok', assessments: [], trust: null, correlationId: 'c', data: { rows: ROWS, total: 120 } }); });
    await settle();
    expect(drawn()).toContain('r40');
    view.rerender(ui({ ...remote, revealRowId: 'elsewhere' } as Given));
    await settle();
    expect(loadPage).toHaveBeenCalledTimes(1);
    expect(drawn()).toContain('r40');
  });
});
