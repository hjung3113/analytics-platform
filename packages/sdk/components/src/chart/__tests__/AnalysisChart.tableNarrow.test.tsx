import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { AnalysisChart, type HeatmapSpec } from '../AnalysisChart';
import type { EChartProps } from '../EChart';

vi.mock('../EChartImpl', () => ({ default: (props: EChartProps) => <div role="img" aria-label={props.ariaLabel} /> }));
afterEach(cleanup);

// #3655: the table view follows the SDK table primitives' narrow-width rule (as `IntervalTable`): cell spacing, one
// line per short cell, the selection controls on one line, and sideways scroll instead of wrapping.
const categories: NonNullable<HeatmapSpec['categories']> = [{ id: 'na', label: { ko: '판정 불가', en: 'N/A' }, tone: 'warning' }];
const heat: HeatmapSpec = {
  kind: 'heatmap', xLabels: ['PHOTO0103', 'PHOTO0105'], yLabels: ['PM1'], categories,
  scale: { type: 'threshold', breaks: [10, 20], labels: ['Low', 'Medium', 'High'] },
  cells: [{ x: 'PHOTO0103', y: 'PM1', value: 3.16, category: 'na' }, { x: 'PHOTO0105', y: 'PM1', value: 4 }],
  onCellClick: vi.fn(),
};

it('keeps the SDK table cell spacing and one line per cell in the table view (#3655)', async () => {
  render(<I18nProvider><AnalysisChart chartId="heat" title="Heat" unit="초" spec={heat} /></I18nProvider>);
  await screen.findByRole('img');
  fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  const table = screen.getByRole('table');
  const head = within(table).getAllByRole('columnheader');
  expect(head.map(cell => cell.textContent)).toEqual(['x', 'y', '값', '범주', '선택']);

  // Cell spacing: every header and cell is the shared `Table` primitive's, with its side padding.
  const cells = within(table).getAllByRole('cell');
  for (const cell of [...head, ...cells]) expect(cell).toHaveClass('align-middle', 'px-4');
  // One line: label, value, category and the selection controls do not wrap.
  for (const cell of cells) expect(cell).toHaveClass('whitespace-nowrap');
  const actions = cells.at(-1)!;
  expect(actions.firstElementChild).toHaveClass('flex', 'items-center', 'gap-1', 'whitespace-nowrap');
  expect(within(actions).getByRole('checkbox')).toBeVisible();
  expect(within(actions).getByRole('button', { name: '상세' })).toBeVisible();
  // Right alignment of numeric columns is covered by `aligns the numeric columns of the … data table`.
});
