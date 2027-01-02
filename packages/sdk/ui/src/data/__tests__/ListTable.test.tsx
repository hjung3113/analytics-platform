import * as React from 'react';
import { createPortal } from 'react-dom';
import { act, createEvent, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  Fact,
  ListTable,
  ListTableCell,
  ListTableLoadingRow,
  ListTableLowerLine,
  ListTableRow,
  type ListTableColumn,
} from '../../index';

const columns = [
  { id: 'name', label: 'Name', placement: 'col-start-1 row-start-1' },
  { id: 'level', label: 'Level', placement: '@2xl/list-table:col-start-2', columnAt: '2xl' },
  { id: 'notes', label: 'Notes', placement: '@2xl/list-table:row-start-2', columnAt: 'never' },
  { id: 'group', label: 'Group', placement: '@4xl/list-table:col-start-3', columnAt: '4xl' },
] satisfies readonly ListTableColumn[];

const grid = 'grid-cols-[minmax(0,1fr)] @2xl/list-table:grid-cols-[minmax(0,1fr)_5rem] @4xl/list-table:grid-cols-[minmax(0,1fr)_5rem_7rem]';

describe('ListTable', () => {
  it('uses its own column IDs and announces the requested values and labels in order', () => {
    const row = (
      <ListTableRow name={[{ column: 'name', includeLabel: false }, { column: 'group' }, { column: 'level' }]}>
        <ListTableCell column="name">Maple</ListTableCell>
        <ListTableCell column="level">Gold</ListTableCell>
        <ListTableCell column="notes" layout="facts"><Fact>A12</Fact></ListTableCell>
        <ListTableCell column="group">North</ListTableCell>
      </ListTableRow>
    );
    render(
      <div className="@container/list-table">
        <ListTable label="First list" columns={columns} gridClassName={grid}>{row}</ListTable>
        <ListTable
          label="Second list"
          columns={columns.map((column) => ({ ...column, label: `Other ${column.label}` }))}
          gridClassName="grid-cols-[8rem_1fr]"
        >
          {row}
        </ListTable>
      </div>,
    );
    for (const [label, expectedName] of [
      ['First list', 'Maple Group North Level Gold'],
      ['Second list', 'Maple Other Group North Other Level Gold'],
    ] as const) {
      const table = screen.getByRole('table', { name: label });
      const item = within(table).getByRole('row', { name: expectedName });
      expect(table).toHaveClass('@container/list-table');
      expect(item).toHaveClass(label === 'First list' ? 'grid-cols-[minmax(0,1fr)]' : 'grid-cols-[8rem_1fr]');
      const ids = item.getAttribute('aria-labelledby')?.split(' ') ?? [];
      expect(ids.map((id) => table.querySelector(`[id="${id}"]`)?.textContent))
        .toEqual(['Maple', label === 'First list' ? 'Group' : 'Other Group', 'North', label === 'First list' ? 'Level' : 'Other Level', 'Gold']);
    }
  });

  it('keeps a visually hidden cell and an empty cell in column order', () => {
    render(
      <ListTable label="Items" columns={columns} gridClassName={grid}>
        <ListTableRow name={[{ column: 'name', includeLabel: false }]}>
          <ListTableCell column="name">Maple</ListTableCell>
          <ListTableCell column="level" />
          <ListTableCell column="notes" layout="facts"><Fact>A12</Fact></ListTableCell>
          <ListTableCell column="group">North</ListTableCell>
        </ListTableRow>
      </ListTable>,
    );
    const row = screen.getByRole('row', { name: 'Maple' });
    expect(screen.getAllByRole('columnheader').map((header) => header.textContent)).toEqual(['Name', 'Level', 'Notes', 'Group']);
    const cells = within(row).getAllByRole('cell');
    expect(cells.map((cell) => cell.textContent)).toEqual(['Maple', '', 'A12 ', 'North']);
    expect(cells[1]).toHaveClass('sr-only', '@2xl/list-table:not-sr-only');
    expect(cells[3]).toHaveClass('sr-only', '@4xl/list-table:not-sr-only');
    expect(cells[3]).not.toHaveAttribute('aria-hidden');
  });

  it('keeps its headings readable without drawing them, and draws them unless asked', () => {
    const table = (hide: { hideHeadings?: boolean }) => (
      <ListTable label="Items" columns={columns} gridClassName={grid} {...hide}>
        <ListTableRow><ListTableCell column="name">Maple</ListTableCell></ListTableRow>
      </ListTable>
    );
    const view = render(table({}));
    const headings = () => screen.getAllByRole('rowgroup')[0]!;
    expect(headings()).not.toHaveClass('sr-only');
    view.rerender(table({ hideHeadings: true }));
    // Out of sight, still in the table: a reader hears each cell under its column.
    expect(headings()).toHaveClass('sr-only');
    expect(within(headings()).getAllByRole('columnheader').map((heading) => heading.textContent)).toEqual(['Name', 'Level', 'Notes', 'Group']);
    expect(screen.getByRole('row', { name: /^Name Maple/ })).toBeInTheDocument();
  });

  it('hands over the group that holds the rows, without the heading row', () => {
    const body = React.createRef<HTMLDivElement>();
    render(
      <ListTable label="Items" columns={columns} gridClassName={grid} bodyRef={body}>
        <ListTableRow><ListTableCell column="name">Maple</ListTableCell></ListTableRow>
      </ListTable>,
    );
    expect(body.current).toBe(screen.getByRole('rowgroup', { name: 'Items' }));
    expect([...body.current!.children]).toEqual([screen.getByRole('row', { name: /Maple/ })]);
  });

  it('moves lower-line facts into columns without duplicating cell values', () => {
    render(
      <ListTable label="Items" columns={columns} gridClassName={grid}>
        <ListTableRow>
          <ListTableCell column="name">Maple</ListTableCell>
          <ListTableLowerLine until="2xl">
            <ListTableCell column="level" layout="fact">Gold</ListTableCell>{' '}
            <ListTableCell column="notes" layout="facts"><Fact>A12</Fact><Fact>Updated</Fact></ListTableCell>
          </ListTableLowerLine>
          <ListTableCell column="group">North</ListTableCell>
        </ListTableRow>
      </ListTable>,
    );
    const row = screen.getByRole('row', { name: 'Name Maple Level Gold Notes A12 Updated Group North' });
    expect(row).toHaveClass('min-h-row-default', '@2xl/list-table:grid-cols-[minmax(0,1fr)_5rem]');
    const level = within(row).getByRole('cell', { name: 'Gold' });
    expect(level).toHaveClass('before:size-0.5', '@2xl/list-table:before:hidden', '@2xl/list-table:col-start-2');
    expect(level.parentElement).toHaveClass('@2xl/list-table:contents');
    expect(level.parentElement?.parentElement).toHaveClass('overflow-x-clip', '@2xl/list-table:contents');
    expect(within(row).getByRole('cell', { name: 'A12 Updated' })).toHaveClass('@2xl/list-table:overflow-x-clip');
  });

  it('lets a second group of facts stay on the lower line until a wider breakpoint', () => {
    render(
      <ListTable label="Items" columns={columns} gridClassName={grid} rowSize="one-line">
        <ListTableRow className="@max-4xl/list-table:min-h-row-default">
          <ListTableCell column="name">Maple</ListTableCell>
          <ListTableLowerLine until="2xl">
            <ListTableCell column="level" layout="fact">Gold</ListTableCell>{' '}
            <ListTableCell column="notes" layout="facts"><Fact>A12</Fact></ListTableCell>
            <ListTableLowerLine until="4xl">
              <ListTableCell column="group" layout="fact">North</ListTableCell>
            </ListTableLowerLine>
          </ListTableLowerLine>
        </ListTableRow>
      </ListTable>,
    );
    const row = screen.getByRole('row', { name: 'Name Maple Level Gold Notes A12 Group North' });
    expect(row).toHaveClass('min-h-row-compact', '@max-4xl/list-table:min-h-row-default');
    const group = within(row).getByRole('cell', { name: 'North' });
    expect(group).toHaveClass('@4xl/list-table:before:hidden');
    expect(group.parentElement).toHaveClass('inline', '@2xl/list-table:-ml-3', '@4xl/list-table:contents');
    expect(group.parentElement?.parentElement).toHaveClass('inline', '@2xl/list-table:overflow-x-clip', '@4xl/list-table:contents');
  });

  it('leaves a plain row out of the press behavior while allowing programmatic focus and forwarding refs and test IDs', async () => {
    const user = userEvent.setup();
    const ref = React.createRef<HTMLDivElement>();
    const pressRef = React.createRef<HTMLElement>();
    const onSelect = vi.fn();
    const shortColumns = [{ id: 'key', label: 'Key' }, { id: 'value', label: 'Value' }];
    render(
      <ListTable label="Pairs" columns={shortColumns} openColumn="key" gridClassName="grid-cols-[5rem_1fr]" rowSize="one-line">
        <ListTableRow data-testid="plain" ref={ref}>
          <ListTableCell column="key">A</ListTableCell>
          <ListTableCell column="value">North</ListTableCell>
        </ListTableRow>
        <ListTableRow data-testid="pressable" ref={pressRef} onSelect={onSelect} selected>
          <ListTableCell column="key">B</ListTableCell>
          <ListTableCell column="value">South</ListTableCell>
        </ListTableRow>
      </ListTable>,
    );
    const plain = screen.getByTestId('plain');
    expect(plain === ref.current).toBe(true);
    expect(plain).toHaveClass('min-h-row-compact', 'grid-cols-[5rem_1fr]', 'focus-visible:-outline-offset-2');
    expect(plain).not.toHaveClass('cursor-pointer');
    expect(plain).not.toHaveClass('hover:bg-surface-row-hover');
    expect(plain).toHaveAttribute('tabindex', '-1');
    expect(plain).not.toHaveAttribute('aria-selected');

    await user.tab();
    const pressable = screen.getByTestId('pressable');
    const opener = within(pressable).getByRole('button', { name: /^Key B\b/ });
    expect(opener).toHaveFocus();
    expect(opener.tagName).toBe('BUTTON');
    expect(opener).toHaveAttribute('type', 'button');
    expect(opener).toHaveClass('pointer-events-none', 'focus-visible:-outline-offset-2');
    expect(pressable).not.toHaveAttribute('tabindex');
    expect(pressable).toHaveAccessibleName('Key B Value South');
    expect(within(pressable).getByRole('cell', { name: 'B' })).toContainElement(opener);
    expect(within(pressable).getByRole('cell', { name: 'South' })).toBeInTheDocument();

    ref.current?.focus();
    expect(plain).toHaveFocus();

    fireEvent.click(plain);
    expect(fireEvent.keyDown(plain, { key: 'Enter' })).toBe(true);
    expect(fireEvent.keyDown(plain, { key: ' ' })).toBe(true);
    expect(onSelect).not.toHaveBeenCalled();

    expect(pressable).toHaveAttribute('aria-selected', 'true');
    expect(pressable).toHaveClass('bg-surface-row-selected', 'focus-visible:-outline-offset-2');
    expect(pressable).not.toHaveClass('hover:bg-surface-row-hover');
    fireEvent.click(pressable);
    expect(opener).toHaveFocus();
    expect(onSelect).toHaveBeenCalledTimes(1);
    fireEvent.click(opener);
    expect(onSelect).toHaveBeenCalledTimes(2);
    await user.keyboard('{Enter}');
    expect(onSelect).toHaveBeenCalledTimes(3);
    await user.keyboard(' ');
    expect(onSelect).toHaveBeenCalledTimes(4);

    ref.current?.focus();
    pressRef.current?.focus();
    expect(opener).toHaveFocus();
  });

  it('ignores clicks from portals, nested controls, handled events, modifiers and text selection', () => {
    const onSelect = vi.fn();
    const shortColumns = [{ id: 'key', label: 'Key' }, { id: 'value', label: 'Value' }];
    render(
      <ListTable label="Pairs" columns={shortColumns} openColumn="key" gridClassName="grid-cols-[5rem_1fr]">
        <ListTableRow onSelect={onSelect}>
          <ListTableCell column="key">
            <span>Alpha</span>
          </ListTableCell>
          <ListTableCell column="value">
            <button type="button">Inline action</button>
            <input id="flag" type="checkbox" />
            <label htmlFor="flag">Flag this pair</label>
            {createPortal(<button type="button">Portal action</button>, document.body)}
            <span onClick={(event) => event.preventDefault()}>Handled text</span>
          </ListTableCell>
        </ListTableRow>
      </ListTable>,
    );

    const item = screen.getByRole('row', { name: /Key Alpha/ });
    expect(item).toHaveAttribute('aria-selected', 'false');
    expect(item).toHaveClass('hover:bg-surface-row-hover');
    expect(item).not.toHaveAttribute('data-selected');
    fireEvent.click(screen.getByRole('button', { name: 'Inline action' }));
    fireEvent.click(screen.getByRole('button', { name: 'Portal action' }));
    fireEvent.click(screen.getByText('Flag this pair'));
    expect(screen.getByRole('checkbox')).toBeChecked();
    const handled = screen.getByText('Handled text');
    fireEvent(handled, createEvent.click(handled));

    const alpha = screen.getByText('Alpha');
    for (const modifier of ['ctrlKey', 'shiftKey', 'metaKey', 'altKey'] as const) {
      fireEvent.click(alpha, { [modifier]: true });
    }

    window.getSelection()?.selectAllChildren(alpha);
    fireEvent.click(alpha);
    expect(onSelect).not.toHaveBeenCalled();

    window.getSelection()?.removeAllRanges();
    fireEvent.click(alpha);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it.each([
    { title: 'Maple', numbers: ['A12', 'A13'] },
    { title: '   ', numbers: ['A14'] },
  ])('names openers after their rows for $numbers', ({ title, numbers }) => {
    render(
      <ListTable label="Items" columns={columns} openColumn="name" gridClassName={grid}>
        {numbers.map((number) => (
          <ListTableRow key={number} name={[{ column: 'name', includeLabel: false }, { column: 'notes', includeLabel: false }]} onSelect={() => {}}>
            <ListTableCell column="name">{title}</ListTableCell>
            <ListTableCell column="notes" layout="facts"><Fact>{number}</Fact></ListTableCell>
          </ListTableRow>
        ))}
      </ListTable>,
    );
    for (const number of numbers) {
      const name = [title.trim(), number].filter(Boolean).join(' ');
      const row = screen.getByRole('row', { name });
      const cell = within(row).getByRole('cell', { name: title.trim() });
      expect(cell).toContainElement(screen.getByRole('button', { name }));
    }
  });

  it('keeps the ref attached to the mounted opener when row props change', () => {
    const snapshots: (HTMLElement | null)[] = [];
    const ref = (element: HTMLElement | null) => { snapshots.push(element); };
    const table = (selected: boolean) => (
      <ListTable label="Items" columns={columns} openColumn="name" gridClassName={grid}>
        <ListTableRow ref={ref} onSelect={() => {}} selected={selected}>
          <ListTableCell column="name">Maple</ListTableCell>
        </ListTableRow>
      </ListTable>
    );
    const { rerender } = render(table(false));
    const opener = screen.getByRole('button', { name: /^Name Maple\b/ });
    expect(snapshots.length).toBe(1);
    expect(snapshots[0] === opener).toBe(true);
    rerender(table(true));
    expect(snapshots.length).toBe(1);
    expect(snapshots[0] === opener).toBe(true);
  });

  it('updates the ref when the title remounts independently of its row', () => {
    const ref = React.createRef<HTMLElement>();
    function Title() {
      const [version, replace] = React.useReducer((value: number) => value + 1, 0);
      return (
        <>
          <ListTableCell key={version} column="name">Maple</ListTableCell>
          <button type="button" onClick={replace}>Replace title</button>
        </>
      );
    }
    const { unmount } = render(
      <React.StrictMode>
        <ListTable label="Items" columns={columns} openColumn="name" gridClassName={grid}>
          <ListTableRow ref={ref} onSelect={() => {}}><Title /></ListTableRow>
        </ListTable>
      </React.StrictMode>,
    );
    const original = screen.getByRole('button', { name: /^Name Maple\b/ });
    expect(ref.current === original).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Replace title' }));
    const replacement = screen.getByRole('button', { name: /^Name Maple\b/ });
    expect(replacement === original).toBe(false);
    expect(ref.current === replacement).toBe(true);
    unmount();
    expect(ref.current === null).toBe(true);
  });

  it('leaves the ref empty while the title suspends and attaches it when ready', async () => {
    const ref = React.createRef<HTMLElement>();
    let resolve!: (value: string) => void;
    const promise = new Promise<string>((fulfilled) => { resolve = fulfilled; });
    function Title() {
      return <ListTableCell column="name">{React.use(promise)}</ListTableCell>;
    }
    await act(async () => {
      render(
        <ListTable label="Items" columns={columns} openColumn="name" gridClassName={grid}>
          <ListTableRow ref={ref} onSelect={() => {}}>
            <React.Suspense fallback={<span>Loading title</span>}><Title /></React.Suspense>
          </ListTableRow>
        </ListTable>,
      );
    });
    expect(screen.getByText('Loading title')).toBeInTheDocument();
    expect(ref.current === null).toBe(true);
    await act(async () => { resolve('Maple'); });
    expect(ref.current === screen.getByRole('button', { name: /^Name Maple\b/ })).toBe(true);
  });

  it('opens once per Enter press on its opener', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <ListTable label="Items" columns={columns} openColumn="name" gridClassName={grid}>
        <ListTableRow onSelect={onSelect}><ListTableCell column="name">Maple</ListTableCell></ListTableRow>
      </ListTable>,
    );
    await user.tab();
    expect(screen.getByRole('button', { name: /^Name Maple\b/ })).toHaveFocus();
    await user.keyboard('{Enter>3/}');
    expect(onSelect).toHaveBeenCalledTimes(1);
    await user.keyboard('{Enter}');
    expect(onSelect).toHaveBeenCalledTimes(2);
  });

  it('requires openColumn on the table and an always-visible title column', () => {
    const visible = [{ id: 'name', label: 'Name' }];
    const responsive = [{ id: 'name', label: 'Name', columnAt: '2xl' }] as const;
    expect(() => render(
      <ListTable label="Items" columns={responsive} openColumn="name" gridClassName={grid}>{null}</ListTable>,
    )).toThrow(/visible at every width/);
    expect(() => render(
      <ListTable label="Items" columns={visible} gridClassName={grid}>
        <ListTableRow onSelect={() => {}}><span>Maple</span></ListTableRow>
      </ListTable>,
    )).toThrow(/require an openColumn on the table/);
    expect(() => render(
      <ListTable label="Items" columns={visible} openColumn="name" gridClassName={grid}>
        <ListTableRow onSelect={() => {}}>
          <ListTableLowerLine until="2xl"><ListTableCell column="name">Maple</ListTableCell></ListTableLowerLine>
        </ListTableRow>
      </ListTable>,
    )).toThrow(/outside the lower line/);
    expect(() => render(
      <ListTable label="Items" columns={visible} openColumn="name" gridClassName={grid}>
        <ListTableRow onSelect={() => {}}>
          <ListTableCell column="name">Maple</ListTableCell>
          <ListTableCell column="name">Spruce</ListTableCell>
        </ListTableRow>
      </ListTable>,
    )).toThrow(/only one openColumn cell/);
  });

  it('resolves row names for arbitrary unique column keys including spaces and rejects invalid compositions', () => {
    const spacedColumns = [
      { id: 'item name', label: 'Item name' },
      { id: 'team group', label: 'Team group' },
    ];
    render(
      <ListTable label="Spaced" columns={spacedColumns} gridClassName="grid-cols-[1fr_1fr]">
        <ListTableRow>
          <ListTableCell column="item name">Maple</ListTableCell>
          <ListTableCell column="team group">North</ListTableCell>
        </ListTableRow>
      </ListTable>,
    );
    const table = screen.getByRole('table', { name: 'Spaced' });
    const row = within(table).getByRole('row', { name: 'Item name Maple Team group North' });
    const ids = row.getAttribute('aria-labelledby')?.split(' ') ?? [];
    expect(ids).toHaveLength(4);
    expect(ids.map((id) => table.querySelector(`[id="${id}"]`)?.textContent))
      .toEqual(['Item name', 'Maple', 'Team group', 'North']);

    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(() => render(
        <ListTable label="Dup" columns={[{ id: 'a', label: 'A' }, { id: 'a', label: 'B' }]} gridClassName="grid-cols-2">
          <ListTableRow>
            <ListTableCell column="a">1</ListTableCell>
          </ListTableRow>
        </ListTable>,
      )).toThrow(/duplicate/i);

      expect(() => render(
        <ListTable label="Missing" columns={[{ id: 'a', label: 'A' }]} gridClassName="grid-cols-1">
          <ListTableRow>
            <ListTableCell column="b">1</ListTableCell>
          </ListTableRow>
        </ListTable>,
      )).toThrow(/undeclared/i);

      expect(() => render(<ListTableCell column="a">1</ListTableCell>)).toThrow(/ListTable/);
    } finally {
      consoleError.mockRestore();
    }
  });

  it('uses the same grid and row height while loading', () => {
    render(
      <ListTable label="Pairs" columns={columns.slice(0, 2)} gridClassName={grid} busyLabel="Loading pairs">
        <ListTableLoadingRow>
          <ListTableCell column="name"><span>Placeholder</span></ListTableCell>
          <ListTableCell column="level" />
        </ListTableLoadingRow>
      </ListTable>,
    );
    const group = screen.getByRole('rowgroup', { name: 'Loading pairs' });
    const row = within(group).getByRole('row', { busy: true });
    expect(row).toHaveClass('min-h-row-default', '@4xl/list-table:grid-cols-[minmax(0,1fr)_5rem_7rem]');
    expect(within(row).getAllByRole('cell')).toHaveLength(2);
    expect(row).not.toHaveAttribute('tabindex');
  });
});
