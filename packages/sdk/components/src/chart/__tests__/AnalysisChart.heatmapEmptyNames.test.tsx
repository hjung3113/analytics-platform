import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { I18nProvider, useI18n } from '@ap/kernel';
import { AnalysisChart, type AnalysisChartProps } from '../AnalysisChart';
import { downloadChartCsv } from '../analysisChartCsv';
import type { EChartProps } from '../EChart';
import type { HeatmapSpec } from '../heatmapOption';
import * as emptyNames from '../HeatmapEmptyNames';

vi.mock('../EChartImpl', () => ({ default: (props: EChartProps) => <div role="img" aria-label={props.ariaLabel} /> }));
vi.mock('../analysisChartCsv', () => ({ downloadChartCsv: vi.fn() }));
vi.mock('../HeatmapEmptyNames', async importOriginal => {
  const actual = await importOriginal<typeof import('../HeatmapEmptyNames')>();
  return { HeatmapEmptyNames: vi.fn(actual.HeatmapEmptyNames) };
});
afterEach(() => { cleanup(); vi.clearAllMocks(); localStorage.clear(); });

/** B has only a zero, C only a null, D and Row 2 have no cell; three empty pairs of the other names stay in the count only. */
const heat: HeatmapSpec = {
  kind: 'heatmap', xLabels: ['A', 'B', 'C', 'D'], yLabels: ['Row 1', 'Row 2', 'Row 3'],
  cells: [{ x: 'A', y: 'Row 1', value: 5 }, { x: 'B', y: 'Row 1', value: 0 }, { x: 'C', y: 'Row 3', value: null }],
};
function English() {
  const { setLang } = useI18n();
  return <button onClick={() => setLang('en')}>english</button>;
}
const chart = (spec: HeatmapSpec, props: Partial<AnalysisChartProps> = {}) => <I18nProvider>
  <English />
  <AnalysisChart chartId="heat" title="Heat" unit="s" exportActions={{ exportAllowed: true }} {...props} spec={spec} />
</I18nProvider>;
const openTable = () => fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
const bodyRows = () => within(screen.getByRole('table')).getAllByRole('row').slice(1);
const texts = () => bodyRows().map(row => within(row).getAllByRole('cell').map(cell => cell.textContent));

it('names every column and row without a cell once, apart from 0 and null', () => {
  render(chart(heat));
  openTable();
  expect(texts()).toEqual([
    ['A', 'Row 1', '5 s', ''], ['B', 'Row 1', '0 s', ''], ['C', 'Row 3', '미측정', ''],
    ['D', '', '비어 있음', ''], ['', 'Row 2', '비어 있음', ''],
  ]);
});

it('keeps a nullLabel for null cells only and follows a language switch', () => {
  render(chart({ ...heat, nullLabel: '비교 보류' }));
  openTable();
  expect(texts().slice(2).map(row => row[2])).toEqual(['비교 보류', '비어 있음', '비어 있음']);
  fireEvent.click(screen.getByRole('button', { name: 'english' }));
  expect(texts().slice(2).map(row => row[2])).toEqual(['비교 보류', 'Missing', 'Missing']);
});

it('gives names that start alike, or that a column and a row share, a line each', () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const long = 'PRODUCT-LINE-NORTH-CHAMBER';
  render(chart({ ...heat, xLabels: ['A', `${long}-01`, `${long}-02`, 'Same', 'Same'], yLabels: ['Row 1', 'Same'], cells: heat.cells.slice(0, 1) }));
  openTable();
  // A name declared twice is one name: the cells are matched by it.
  expect(texts().slice(1).map(row => row.slice(0, 2))).toEqual([[`${long}-01`, ''], [`${long}-02`, ''], ['Same', ''], ['', 'Same']]);
  expect(error).not.toHaveBeenCalled();
  error.mockRestore();
});

it('names every column and row of a heatmap with no cells, while the plot stays empty', () => {
  render(chart({ ...heat, cells: [] }));
  openTable();
  expect(texts().map(row => row.slice(0, 3))).toEqual([
    ['A', '', '비어 있음'], ['B', '', '비어 있음'], ['C', '', '비어 있음'], ['D', '', '비어 있음'],
    ['', 'Row 1', '비어 있음'], ['', 'Row 2', '비어 있음'], ['', 'Row 3', '비어 있음'],
  ]);
  expect(screen.getByText('데이터 없음')).toBeVisible();
});

it('counts a name whose only cell is ignored as empty', () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  render(chart({ ...heat, cells: [...heat.cells, { x: 'D', y: 'Row 2', value: Number.NaN }] }));
  openTable();
  expect(texts().slice(3).map(row => row.slice(0, 3))).toEqual([['D', '', '비어 있음'], ['', 'Row 2', '비어 있음']]);
  error.mockRestore();
});

it('adds no cell to the count, the selection or the CSV', () => {
  const onChange = vi.fn();
  render(chart({ ...heat, onCellClick: vi.fn() }, { markSelection: { keys: [], onChange } }));
  const region = screen.getByRole('region', { name: 'Heat' });
  const description = '3칸 · 9칸 비어 있음 · 1칸 미측정 · 단위 s';
  expect(region).toHaveAccessibleDescription(description);
  openTable();
  expect(region).toHaveAccessibleDescription(description);
  expect(bodyRows()).toHaveLength(5);
  for (const row of bodyRows().slice(3)) {
    expect(within(row).queryByRole('checkbox')).toBeNull();
    expect(within(row).queryByRole('button')).toBeNull();
  }
  expect(screen.getAllByRole('checkbox')).toHaveLength(3);
  fireEvent.click(screen.getByRole('button', { name: '내보내기' }));
  fireEvent.click(screen.getByRole('button', { name: '내보내기 CSV' }));
  expect(vi.mocked(downloadChartCsv).mock.calls[0]?.[2]).toEqual([['A', 'Row 1', 5], ['B', 'Row 1', 0], ['C', 'Row 3', '미측정']]);
});

it('fills the category and status columns so each line has a cell under every header', () => {
  render(chart({
    ...heat, categories: [{ id: 'ok', label: { ko: '정상', en: 'Normal' }, tone: 'success' }],
    cells: heat.cells.map(cell => ({ ...cell, category: 'ok', status: { tone: 'warning', label: '확인' } })),
  }));
  openTable();
  expect(within(screen.getByRole('table')).getAllByRole('columnheader')).toHaveLength(6);
  expect(texts().slice(3)).toEqual([['D', '', '비어 있음', '', '', ''], ['', 'Row 2', '비어 있음', '', '', '']]);
});

it('looks for empty names only while the table is open', () => {
  const names = (prefix: string) => Array.from({ length: 200 }, (_, i) => `${prefix}-${i}`);
  render(chart({ ...heat, xLabels: names('COL'), yLabels: names('ROW'), cells: [{ x: 'COL-0', y: 'ROW-0', value: 1 }] }));
  expect(emptyNames.HeatmapEmptyNames).not.toHaveBeenCalled();
  openTable();
  // One line per empty name, not one per empty pair (39,999).
  expect(bodyRows()).toHaveLength(1 + 199 + 199);
});
