import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { AnalysisChart, type ChartSpec } from '../AnalysisChart';
import type { HeatmapSpec } from '../heatmapOption';
import type { EChartProps } from '../EChart';

vi.mock('../EChartImpl', () => ({ default: (props: EChartProps) => <div role="img" aria-label={props.ariaLabel} /> }));
afterEach(cleanup);

// #3655: the table view keeps the chart tables' cell spacing (`FrameTable`'s `px-3`), one line per cell, the
// selection controls on one line, and sideways scroll instead of wrapping.
const categories: NonNullable<HeatmapSpec['categories']> = [{ id: 'na', label: { ko: '판정 불가', en: 'N/A' }, tone: 'warning' }];
const heat: HeatmapSpec = {
  kind: 'heatmap', xLabels: ['PHOTO0103', 'PHOTO0105'], yLabels: ['PM1'], categories,
  scale: { type: 'threshold', breaks: [10, 20], labels: ['Low', 'Medium', 'High'] },
  cells: [{ x: 'PHOTO0103', y: 'PM1', value: 3.16, category: 'na' }, { x: 'PHOTO0105', y: 'PM1', value: 4 }],
  onCellClick: vi.fn(),
};
// Long free text (the box plot's outlier list, the status reason) wraps; the short columns stay on one line.
const longOutliers = Array.from({ length: 200 }, (_, i) => 100 + i);
const box = { kind: 'boxPlot', whisker: 'minMax', groups: [{ id: 'a', label: 'Alpha', stats: { min: 1, q1: 2, median: 3, q3: 4, max: 5, outliers: longOutliers, n: 12 } }] } satisfies ChartSpec;
const reason = '장비 보정 기간이 겹쳐 해당 구간의 측정값을 신뢰할 수 없어 판정에서 제외함 '.repeat(10).trim();
const withReason: HeatmapSpec = { ...heat, cells: heat.cells.map(cell => ({ ...cell, status: { tone: 'warning', label: '보정 중', reason } })) };
const histogram = { kind: 'histogram', xLabel: 'Duration', xUnit: 's', bins: [{ start: 6, end: 7, count: 2 }, { start: 7, end: 8, count: 3 }], binStatus: () => ({ tone: 'warning', label: '보정 중', reason }) } satisfies ChartSpec;

it.each([
  ['box plot outlier list', box, 'Box', '이상치 (초)'],
  ['heatmap status reason', withReason, 'Heat', '상태'],
  ['histogram status reason', histogram, 'Hist', '상태'],
])('wraps a long %s while the short columns stay on one line (#3655)', async (_name, spec, title, header) => {
  render(<I18nProvider><AnalysisChart chartId={title} title={title} unit="초" spec={spec} /></I18nProvider>);
  await screen.findByRole('img');
  fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  const table = screen.getByRole('table');
  const head = within(table).getAllByRole('columnheader');
  const rows = within(table).getAllByRole('row').slice(1).map(row => within(row).getAllByRole('cell'));
  for (const cell of [...head, ...rows.flat()]) expect(cell).toHaveClass('px-3');
  const column = head.findIndex(cell => cell.textContent === header);
  expect(column).toBeGreaterThan(0);
  // The long-text column wraps, every other column stays on one line.
  const wrapsOnly = (cells: HTMLElement[]) => cells.every((cell, i) => i === column ? !cell.classList.contains('whitespace-nowrap') : cell.classList.contains('whitespace-nowrap'));
  expect(wrapsOnly(head)).toBe(true);
  for (const cells of rows) expect(wrapsOnly(cells)).toBe(true);
});

it('keeps the chart table cell spacing and one line per cell in the table view (#3655)', async () => {
  render(<I18nProvider><AnalysisChart chartId="heat" title="Heat" unit="초" spec={heat} /></I18nProvider>);
  await screen.findByRole('img');
  fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  const table = screen.getByRole('table');
  const head = within(table).getAllByRole('columnheader');
  expect(head.map(cell => cell.textContent)).toEqual(['x', 'y', '값 (초)', '범주', '선택']);

  // Cell spacing: every header and cell has the chart tables' side padding.
  const cells = within(table).getAllByRole('cell');
  for (const cell of [...head, ...cells]) expect(cell).toHaveClass('px-3');
  // One line: label, value, category and the selection controls do not wrap.
  for (const cell of [...head, ...cells]) expect(cell).toHaveClass('whitespace-nowrap');
  const actions = cells.at(-1)!;
  expect(actions.firstElementChild).toHaveClass('flex', 'items-center', 'gap-1');
  expect(within(actions).getByRole('checkbox')).toBeVisible();
  expect(within(actions).getByRole('button', { name: '상세' })).toBeVisible();
  // Right alignment of numeric columns is covered by `aligns the numeric columns of the … data table`.
});
