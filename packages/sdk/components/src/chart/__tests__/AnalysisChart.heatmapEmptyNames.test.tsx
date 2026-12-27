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
/** The key of every table row element that is built, so a skipped rebuild is a count and not a time. */
const builtRows = vi.hoisted((): string[] => []);
vi.mock('react/jsx-dev-runtime', async importOriginal => {
  const actual = await importOriginal<typeof import('react/jsx-dev-runtime')>();
  return { ...actual, jsxDEV: (...args: Parameters<typeof actual.jsxDEV>) => {
    if (args[0] === 'tr' && args[2] !== undefined) builtRows.push(String(args[2]));
    return actual.jsxDEV(...args);
  } };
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
/** The lines under the header, without the headings of the row groups. */
const bodyRows = () => within(screen.getByRole('table')).getAllByRole('row').slice(1).filter(row => !row.querySelector('th'));
const texts = () => bodyRows().map(row => within(row).getAllByRole('cell').map(cell => cell.textContent));
/** Every row group under the header: its heading, if it has one, and its lines. */
const groups = () => within(screen.getByRole('table')).getAllByRole('rowgroup').slice(1).map(group => {
  const [first, ...rest] = [...group.querySelectorAll('tr')];
  const heading = first?.querySelector('th') ?? null;
  const lines = heading ? rest : [first, ...rest].filter(row => row !== undefined);
  return { heading: heading?.textContent ?? null, lines: lines.map(row => [...row.querySelectorAll('td')].map(cell => cell.textContent)) };
});

it('keeps the cells in a group of their own, then heads the columns and the rows without a cell', () => {
  render(chart(heat));
  openTable();
  expect([...screen.getByRole('table').querySelectorAll('thead th')].map(cell => cell.textContent)).toContain('값 (s)');
  expect(groups()).toEqual([
    { heading: null, lines: [['A', 'Row 1', '5', ''], ['B', 'Row 1', '0', ''], ['C', 'Row 3', '미측정', '']] },
    { heading: '칸이 없는 열 1개', lines: [['D', '', '데이터 없음', '']] },
    { heading: '칸이 없는 행 1개', lines: [['', 'Row 2', '데이터 없음', '']] },
  ]);
  const headings = [...screen.getByRole('table').querySelectorAll<HTMLTableCellElement>('tbody th')];
  expect(headings.map(({ scope, colSpan }) => ({ scope, colSpan }))).toEqual([{ scope: 'rowgroup', colSpan: 4 }, { scope: 'rowgroup', colSpan: 4 }]);
});

it('tells a null cell whose nullLabel is the missing word from a column without a cell', () => {
  render(chart({ ...heat, xLabels: ['Alpha', 'Beta'], yLabels: [''], nullLabel: 'No data', cells: [{ x: 'Alpha', y: '', value: null }] }));
  openTable();
  fireEvent.click(screen.getByRole('button', { name: 'english' }));
  expect(groups()).toEqual([
    { heading: null, lines: [['Alpha', '', 'No data', '']] },
    { heading: 'Columns without cells: 1', lines: [['Beta', '', 'No data', '']] },
  ]);
});

it('tells which axis a blank name without a cell belongs to', () => {
  render(chart({ ...heat, xLabels: [''], yLabels: ['', ' \t'], cells: [] }));
  openTable();
  expect(groups()).toEqual([
    { heading: null, lines: [] },
    { heading: '칸이 없는 열 1개', lines: [['', '', '데이터 없음', '']] },
    { heading: '칸이 없는 행 2개', lines: [['', '', '데이터 없음', ''], ['', ' \t', '데이터 없음', '']] },
  ]);
});

it.each([
  { missing: 'columns', xLabels: heat.xLabels, yLabels: ['Row 1', 'Row 3'], headings: [null, '칸이 없는 열 1개'] },
  { missing: 'rows', xLabels: ['A', 'B', 'C'], yLabels: heat.yLabels, headings: [null, '칸이 없는 행 1개'] },
  { missing: 'nothing', xLabels: ['A', 'B', 'C'], yLabels: ['Row 1', 'Row 3'], headings: [null] },
])('heads only a group that has names, with $missing missing', ({ xLabels, yLabels, headings }) => {
  render(chart({ ...heat, xLabels, yLabels }));
  openTable();
  expect(groups().map(({ heading }) => heading)).toEqual(headings);
});

it('counts and translates the headings on a language switch', () => {
  render(chart({ ...heat, cells: [] }));
  openTable();
  expect(groups().map(({ heading }) => heading)).toEqual([null, '칸이 없는 열 4개', '칸이 없는 행 3개']);
  fireEvent.click(screen.getByRole('button', { name: 'english' }));
  expect(groups().map(({ heading }) => heading)).toEqual([null, 'Columns without cells: 4', 'Rows without cells: 3']);
});

it('builds the lines again only when a name, an accepted cell, the language or the headers change', () => {
  const lines = () => builtRows.splice(0).filter(key => /^(x:|y:)?(D|Row 2|Row 4)$/.test(key));
  // New arrays and a new callback on every render, as a menu passes them.
  const spec = (change: Partial<HeatmapSpec> = {}): HeatmapSpec => ({
    ...heat, xLabels: [...heat.xLabels], yLabels: [...heat.yLabels], cells: heat.cells.map(cell => ({ ...cell })), onCellClick: () => {}, ...change,
  });
  const view = render(chart(spec()));
  openTable();
  expect(lines()).not.toEqual([]);
  view.rerender(chart(spec()));
  expect(lines()).toEqual([]);
  fireEvent.click(screen.getAllByRole('checkbox')[0]!);
  expect(lines()).toEqual([]);

  view.rerender(chart(spec({ yLabels: [...heat.yLabels, 'Row 4'] })));
  expect(lines().map(key => key.replace(/^y:/, ''))).toEqual(['Row 2', 'Row 4']);
  view.rerender(chart(spec({ cells: [...heat.cells, { x: 'D', y: 'Row 2', value: 1 }] })));
  expect(groups()).toHaveLength(1);
  builtRows.length = 0;
  view.rerender(chart(spec()));
  expect(lines()).toHaveLength(2);
  fireEvent.click(screen.getByRole('button', { name: 'english' }));
  expect(lines()).toHaveLength(2);
  view.rerender(chart(spec({ categories: [] })));
  expect(lines()).toHaveLength(2);
  expect(groups()[1]!.lines).toEqual([['D', '', 'No data', '', '']]);
});

it('names every column and row without a cell once, apart from 0 and null', () => {
  render(chart(heat));
  openTable();
  expect(texts()).toEqual([
    ['A', 'Row 1', '5', ''], ['B', 'Row 1', '0', ''], ['C', 'Row 3', '미측정', ''],
    ['D', '', '데이터 없음', ''], ['', 'Row 2', '데이터 없음', ''],
  ]);
});

it('keeps a nullLabel for null cells only and follows a language switch', () => {
  render(chart({ ...heat, nullLabel: '비교 보류' }));
  openTable();
  expect(texts().slice(2).map(row => row[2])).toEqual(['비교 보류', '데이터 없음', '데이터 없음']);
  fireEvent.click(screen.getByRole('button', { name: 'english' }));
  expect(texts().slice(2).map(row => row[2])).toEqual(['비교 보류', 'No data', 'No data']);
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
    ['A', '', '데이터 없음'], ['B', '', '데이터 없음'], ['C', '', '데이터 없음'], ['D', '', '데이터 없음'],
    ['', 'Row 1', '데이터 없음'], ['', 'Row 2', '데이터 없음'], ['', 'Row 3', '데이터 없음'],
  ]);
  expect(screen.getByText('데이터 없음', { selector: 'p' })).toBeVisible();
});

it('counts a name whose only cell is ignored as empty', () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  render(chart({ ...heat, cells: [...heat.cells, { x: 'D', y: 'Row 2', value: Number.NaN }] }));
  openTable();
  expect(texts().slice(3).map(row => row.slice(0, 3))).toEqual([['D', '', '데이터 없음'], ['', 'Row 2', '데이터 없음']]);
  error.mockRestore();
});

it('adds no cell to the count, the selection or the CSV', () => {
  const onChange = vi.fn();
  render(chart({ ...heat, onCellClick: vi.fn() }, { markSelection: { keys: [], onChange } }));
  const region = screen.getByRole('region', { name: 'Heat' });
  const description = '3칸 · 9칸 데이터 없음 · 1칸 미측정 단위: s';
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
  expect(texts().slice(3)).toEqual([['D', '', '데이터 없음', '', '', ''], ['', 'Row 2', '데이터 없음', '', '', '']]);
});

it('looks for empty names only while the table is open', () => {
  const names = (prefix: string) => Array.from({ length: 200 }, (_, i) => `${prefix}-${i}`);
  render(chart({ ...heat, xLabels: names('COL'), yLabels: names('ROW'), cells: [{ x: 'COL-0', y: 'ROW-0', value: 1 }] }));
  expect(emptyNames.HeatmapEmptyNames).not.toHaveBeenCalled();
  openTable();
  // One line per empty name, not one per empty pair (39,999).
  expect(bodyRows()).toHaveLength(1 + 199 + 199);
});
