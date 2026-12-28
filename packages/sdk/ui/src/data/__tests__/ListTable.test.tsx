import * as React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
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

  it('leaves a plain row out of the press behavior while forwarding refs and test IDs', () => {
    const ref = React.createRef<HTMLDivElement>();
    const onSelect = vi.fn();
    const shortColumns = [{ id: 'key', label: 'Key' }, { id: 'value', label: 'Value' }];
    render(
      <ListTable label="Pairs" columns={shortColumns} gridClassName="grid-cols-[5rem_1fr]" rowSize="one-line">
        <ListTableRow data-testid="plain" ref={ref}>
          <ListTableCell column="key">A</ListTableCell>
          <ListTableCell column="value">North</ListTableCell>
        </ListTableRow>
        <ListTableRow data-testid="pressable" onSelect={onSelect} selected>
          <ListTableCell column="key">B</ListTableCell>
          <ListTableCell column="value">South</ListTableCell>
        </ListTableRow>
      </ListTable>,
    );
    const plain = screen.getByTestId('plain');
    expect(plain === ref.current).toBe(true);
    expect(plain).toHaveClass('min-h-row-compact', 'grid-cols-[5rem_1fr]');
    expect(plain).not.toHaveClass('cursor-pointer', 'hover:bg-surface-row-hover');
    expect(plain).not.toHaveAttribute('tabindex');
    expect(plain).not.toHaveAttribute('aria-selected');
    fireEvent.click(plain);
    expect(fireEvent.keyDown(plain, { key: 'Enter' })).toBe(true);
    expect(fireEvent.keyDown(plain, { key: ' ' })).toBe(true);
    expect(onSelect).not.toHaveBeenCalled();

    const pressable = screen.getByTestId('pressable');
    pressable.focus();
    expect(pressable).toHaveFocus();
    expect(pressable).toHaveAttribute('aria-selected', 'true');
    expect(pressable).toHaveClass('bg-surface-row-selected', 'focus-visible:-outline-offset-2');
    expect(pressable).not.toHaveClass('hover:bg-surface-row-hover');
    fireEvent.click(pressable);
    expect(fireEvent.keyDown(pressable, { key: 'Enter' })).toBe(false);
    expect(fireEvent.keyDown(pressable, { key: ' ' })).toBe(false);
    expect(onSelect).toHaveBeenCalledTimes(3);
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
