import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { I18nProvider } from '@ap/kernel';
import { afterEach, expect, it, vi } from 'vitest';
import { AnalysisChart } from '../AnalysisChart';
import type { HeatmapCell, HeatmapSpec } from '../heatmapOption';
import type { EChartProps } from '../EChart';
import { heatmapStates } from '../heatmap.design';

let plot: EChartProps;
vi.mock('../EChartImpl', () => ({ default: (props: EChartProps) => {
  plot = props;
  return <div role="img" aria-label={props.ariaLabel} />;
} }));
afterEach(() => { cleanup(); delete document.documentElement.dataset.theme; vi.unstubAllGlobals(); });

const variants = ['default', 'rest', 'scale-diverging', 'scale-diverging-reversed', 'scale-threshold', 'scale-flat', 'categorical'] as const;
const locales = {
  ko: { table: '표로 보기', summary: '선택 요약', status: '상태', select: '선택', unknown: '미확인', missing: '미측정', held: '비교 보류', label: '일부 미측정 — 판정 불가' },
  en: { table: 'Show as table', summary: 'Selection summary', status: 'Status', select: 'Select', unknown: 'Unknown', missing: 'Not measured', held: 'Held', label: 'Partly not measured — not judgeable' },
} as const;
type Variant = (typeof variants)[number];
type Lang = keyof typeof locales;
const themes = ['blue', 'violet'] as const;
type Theme = (typeof themes)[number];
const cases = variants.flatMap(variant => (['ko', 'en'] as const).flatMap(lang =>
  themes.map(theme => ({ variant, lang, theme }))));
const status = { tone: 'warning', label: 'Review', reason: 'Shared reason' } as const;

function specimen(variant: Variant, cells: HeatmapCell[]): HeatmapSpec {
  const { scale, categories } = heatmapStates[variant === 'default' ? 'rest' : variant].sample.spec;
  return { kind: 'heatmap', xLabels: ['A', 'B', 'Sparse'], yLabels: ['Row'], cells, categories,
    scale: variant === 'default' ? undefined : scale, valueFormat: value => value.toFixed(1) };
}

function mount(spec: HeatmapSpec, lang: Lang, theme: Theme = 'blue') {
  if (theme === 'violet') document.documentElement.dataset.theme = theme;
  vi.stubGlobal('localStorage', { getItem: () => lang, setItem: () => undefined });
  const chart = (next: HeatmapSpec) => <I18nProvider><AnalysisChart chartId="heat-reading" title="Heat reading" unit="s" spec={next} /></I18nProvider>;
  const view = render(chart(spec));
  return (next: HeatmapSpec) => view.rerender(chart(next));
}

function appearance() {
  return plot.option.series as { id?: string; data: { itemStyle?: { color: string }; label?: { formatter: () => string } }[] }[];
}

const tooltip = (dataIndex: number) => (plot.option.tooltip as { formatter: (p: { dataIndex: number }) => string }).formatter({ dataIndex });
const click = (dataIndex: number) => act(() => plot.onEvents?.click?.({ componentType: 'series', seriesIndex: 0, dataIndex }, {} as never));

it.each([
  { lang: 'ko', count: '1칸 선택' },
  { lang: 'en', count: '1 selected' },
] as const)('separates the selected count and value in $lang', async ({ lang, count }) => {
  const reading = { label: locales[lang].label, reason: 'Explanation' };
  mount(specimen('default', [{ x: 'A', y: 'Row', value: 30, reading }]), lang);
  await screen.findByRole('img');
  click(0);
  expect(screen.getByRole('region', { name: locales[lang].summary })).toHaveTextContent(
    `Row · A · ${count} · 30.0 s · ${reading.label} · ${reading.reason}`,
  );
});

it('separates the selected count and value only when both appear', async () => {
  const reading = { label: 'Review', reason: 'Explanation' };
  const base = specimen('default', [{ x: 'A', y: 'Row', value: 30, reading }, { x: 'B', y: 'Row', value: 10 }]);
  const update = mount({ ...base, selectedCell: { x: 'B', y: 'Row', label: 'Controlled B' } }, 'en');
  await screen.findByRole('img');
  const summary = screen.getByRole('region', { name: 'Selection summary' });
  expect(summary).toHaveTextContent(/^Controlled B · 1 selected$/);
  update({ ...base, selectedCell: { x: 'A', y: 'Row', label: 'Controlled A' } });
  expect(summary).toHaveTextContent(/^Controlled A · 1 selected · 30\.0 s · Review · Explanation$/);
  update(base);
  fireEvent.click(screen.getByRole('button', { name: 'Show as table' }));
  const first = screen.getByRole('checkbox', { name: /^Select Row · A/ });
  const second = screen.getByRole('checkbox', { name: /^Select Row · B/ });
  fireEvent.click(first);
  fireEvent.click(second);
  expect(first).toBeChecked();
  expect(second).toBeChecked();
  expect(summary).toHaveTextContent('Row · A, Row · B · 2 selected');
  expect(summary).toHaveTextContent('Row · A · 30.0 s · Review · Explanation');
  expect(summary).not.toHaveTextContent('2 selected ·');
});

it.each(cases)('$variant/$lang/$theme reads a judgment without painting a marker, across plot and table selection', async ({ variant, lang, theme }) => {
  const words = locales[lang];
  const reading = { label: words.label, reason: '<script>synthetic</script>' };
  const base = specimen(variant, [{ x: 'A', y: 'Row', value: 0, category: 'ok' }, { x: 'B', y: 'Row', value: -30, category: 'missing' }]);
  const update = mount(base, lang, theme);
  await screen.findByRole('img');
  const paint = appearance().map(series => series.data.map(item => [item.itemStyle?.color, item.label?.formatter()]));
  const spec = { ...base, cells: base.cells.map(cell => cell.x === 'A' ? { ...cell, reading } : cell) };
  update(spec);
  expect(appearance().map(series => series.data.map(item => [item.itemStyle?.color, item.label?.formatter()]))).toEqual(paint);
  expect(screen.queryByText(reading.label)).toBeNull();
  expect(tooltip(0)).toMatch(/0\.0 s/);
  expect(tooltip(0)).toContain(reading.label);
  expect(tooltip(0)).toContain('&lt;script&gt;synthetic&lt;/script&gt;');
  expect(tooltip(1)).not.toContain(reading.label);
  expect(tooltip(2)).toBe('');

  click(0);
  const summary = screen.getByRole('region', { name: words.summary });
  expect(summary).toHaveTextContent(reading.label);
  expect(summary).toHaveTextContent(reading.reason);
  expect(summary.textContent?.match(/0\.0 s/g)).toHaveLength(1);
  expect(appearance().some(series => series.id === '__selectionOutline')).toBe(true);
  click(0);
  fireEvent.click(screen.getByRole('button', { name: words.table }));
  const table = within(screen.getByRole('table'));
  expect(table.getByRole('columnheader', { name: words.status })).toBeVisible();
  expect(table.getByRole('cell', { name: `${reading.label} · ${reading.reason}` })).toBeVisible();
  const box = table.getByRole('checkbox', { name: new RegExp(`^${words.select} Row · A .*${reading.label}`) });
  expect(box).toHaveAccessibleName(/0\.0 s/);
  fireEvent.click(box);
  expect(summary).toHaveTextContent(reading.label);
  expect(table.getByRole('checkbox', { name: new RegExp(`^${words.select} Row · B`) })).not.toHaveAccessibleName(new RegExp(reading.label));
  // A column without a cell is named, with no reading and nothing to select (#4618).
  const sparse = within(table.getByRole('row', { name: /^Sparse/ }));
  const [x, y, value, ...rest] = sparse.getAllByRole('cell').map(cell => cell.textContent);
  expect([x, y, value]).toEqual(['Sparse', '', lang === 'ko' ? '데이터 없음' : 'No data']);
  expect(rest.join('')).toBe('');
  expect(sparse.queryByRole('checkbox')).toBeNull();

  update({ ...spec, cells: spec.cells.map(cell => cell.x === 'A' ? { ...cell, reading: { ...reading, reason: 'Current reason' } } : cell) });
  expect(summary).toHaveTextContent('Current reason');
  expect(tooltip(0)).toContain('Current reason');
  expect(box).toHaveAccessibleName(/Current reason/);
  expect(table.getByRole('cell', { name: `${reading.label} · Current reason` })).toBeVisible();
  expect(summary).not.toHaveTextContent(reading.reason);
});

it.each(cases)('$variant/$lang/$theme distinguishes explicit null, a missing category and a missing coordinate', async ({ variant, lang, theme }) => {
  const words = locales[lang];
  const spec = specimen(variant, [{ x: 'A', y: 'Row', value: null, category: 'ok', status }, { x: 'B', y: 'Row', value: -30 }]);
  const update = mount(spec, lang, theme);
  await screen.findByRole('img');
  expect(appearance()[0]?.data[0]?.label?.formatter()).toContain(words.missing);
  expect(tooltip(0)).toContain(words.missing);
  expect(tooltip(0)).toContain('Shared reason');
  expect(tooltip(1)).toContain('-30.0 s');
  expect(tooltip(1)).not.toContain(words.missing);
  if (variant === 'categorical') expect(tooltip(1)).toContain(words.unknown);
  expect(tooltip(2)).toBe('');
  click(0);
  const summary = screen.getByRole('region', { name: words.summary });
  expect(summary).toHaveTextContent(words.missing);
  fireEvent.click(screen.getByRole('button', { name: words.table }));
  const table = within(screen.getByRole('table'));
  expect(table.getByRole('cell', { name: words.missing })).toBeVisible();
  expect(table.getByRole('checkbox', { name: new RegExp(`^${words.select} Row · A .*${words.missing}`) })).toBeChecked();
  update({ ...spec, nullLabel: words.held });
  expect(summary).toHaveTextContent(words.held);
  expect(table.getByRole('cell', { name: words.held })).toBeVisible();
});

it.each(['marker', 'border'] as const)('keeps a shared judgment once in each reading with %s status and a controlled label', async statusDisplay => {
  const base = specimen('scale-diverging', [{ x: 'A', y: 'Row', value: -30, status }]);
  const spec: HeatmapSpec = { ...base, statusDisplay, selectedCell: { x: 'A', y: 'Row', label: 'Controlled A' },
    cells: base.cells.map(cell => ({ ...cell, reading: { label: status.label, reason: status.reason } })) };
  mount(spec, 'en');
  await screen.findByRole('img');
  expect(appearance().some(series => series.id === '__statusOutline')).toBe(true);
  expect(appearance()[0]?.data[0]?.label?.formatter().includes('{status|')).toBe(statusDisplay === 'marker');
  expect(tooltip(0).match(/Shared reason/g)).toHaveLength(1);
  const summary = screen.getByRole('region', { name: 'Selection summary' });
  expect(summary).toHaveTextContent('Controlled A · 1 selected');
  expect(summary.textContent?.match(/Shared reason/g)).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Show as table' }));
  const box = screen.getByRole('checkbox', { name: /Select Row · A .*Shared reason/ });
  expect(box.getAttribute('aria-label')?.match(/Shared reason/g)).toHaveLength(1);
  expect(screen.getByRole('cell', { name: '◆ Review · Shared reason' })).toBeVisible();
});

it.each(['ko', 'en'] as const)('reads the held override with a controlled null cell in %s', async lang => {
  const words = locales[lang];
  const base = specimen('scale-diverging', [{ x: 'A', y: 'Row', value: null }]);
  mount({ ...base, nullLabel: words.held, selectedCell: { x: 'A', y: 'Row', label: 'Controlled A' } }, lang);
  await screen.findByRole('img');
  const summary = screen.getByRole('region', { name: words.summary });
  expect(summary).toHaveTextContent(`Controlled A · ${words.held}`);
  expect(tooltip(0)).toContain(words.held);
  fireEvent.click(screen.getByRole('button', { name: words.table }));
  expect(screen.getByRole('cell', { name: words.held })).toBeVisible();
  const checkbox = screen.getByRole('checkbox', { name: new RegExp(words.held) });
  expect(checkbox).not.toBeChecked();
  fireEvent.click(checkbox);
  expect(checkbox).toBeChecked();
});

it('reads the judgment when a controlled label replaces an identical category', async () => {
  const base = specimen('categorical', [{ x: 'A', y: 'Row', value: 30, category: 'review', reading: { label: 'Review' } }]);
  mount({ ...base, categories: [{ id: 'review', label: { ko: '검토', en: 'Review' }, tone: 'info' }], selectedCell: { x: 'A', y: 'Row', label: 'Controlled A' } }, 'en');
  await screen.findByRole('img');
  const summary = screen.getByRole('region', { name: 'Selection summary' });
  expect(summary).toHaveTextContent('Controlled A · 1 selected');
  expect(summary).toHaveTextContent('30.0 s · Review');
  expect(tooltip(0).match(/Review/g)).toHaveLength(1);
});

it('keeps an independent status and reads the judgment when the category is hidden by a controlled title', async () => {
  const reading = { label: 'Requires review', reason: 'Missing baseline', categoryCoversLabel: true };
  const independent = { tone: 'warning', label: 'Delayed', reason: 'Late arrival' } as const;
  const spec = { ...specimen('categorical', [{ x: 'A', y: 'Row', value: 30, category: 'review', status: independent, reading }]),
    categories: [{ id: 'review', label: { ko: '검토', en: 'Review' }, tone: 'info' }] } satisfies HeatmapSpec;
  const update = mount(spec, 'en');
  await screen.findByRole('img');
  click(0);
  const summary = screen.getByRole('region', { name: 'Selection summary' });
  expect(summary).toHaveTextContent('Row · A · Review · 1 selected');
  expect(summary).toHaveTextContent('Delayed · Late arrival · Missing baseline');
  expect(summary).not.toHaveTextContent(reading.label);
  fireEvent.click(screen.getByRole('button', { name: 'Show as table' }));
  expect(screen.getByRole('cell', { name: '◆ Delayed · Late arrival · Missing baseline' })).toBeVisible();
  update({ ...spec, selectedCell: { x: 'A', y: 'Row', label: 'Controlled A' } });
  expect(summary).toHaveTextContent('Controlled A · 1 selected');
  expect(summary).toHaveTextContent('Delayed · Late arrival · Requires review · Missing baseline');
});
