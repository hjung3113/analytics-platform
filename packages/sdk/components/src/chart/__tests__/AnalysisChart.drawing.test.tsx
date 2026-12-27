import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, useI18n } from '@ap/kernel';
import { DeclaredQueryPanelContext } from '../../workspace/panelContext';
import { AnalysisChart, type ChartSpec, type DonutSpec } from '../AnalysisChart';
import { itemAt } from '../../itemAt';

const probe = await vi.hoisted(async () => (await import('../../testing-engines')).mockEchartsCanvas());
await import('../EChartImpl');

beforeEach(() => {
  probe.options.length = 0;
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const donut = (value = 3): DonutSpec => ({ kind: 'donut', slices: [{ id: 'a', label: 'A', value }] });
const heatmap: ChartSpec = { kind: 'heatmap', xLabels: ['A'], yLabels: ['B'], cells: [{ x: 'A', y: 'B', value: 3 }] };
const topN: ChartSpec = { kind: 'topNBar', expanded: true, items: [{ id: 'a', label: 'A', value: 3, colorToken: 'chart-series-1' }] };

function ChangeLanguage() {
  const { lang, setLang } = useI18n();
  return <button onClick={() => setLang(lang === 'ko' ? 'en' : 'ko')}>Change language</button>;
}

function chart(spec: ChartSpec, { hold = true, unit = 'ms' } = {}) {
  const plot = <AnalysisChart chartId="drawing" title="Plot" unit={unit} spec={spec} />;
  return <I18nProvider>
    <ChangeLanguage />
    {hold ? <DeclaredQueryPanelContext.Provider value={{ trust: null, lang: 'ko' }}>{plot}</DeclaredQueryPanelContext.Provider> : plot}
  </I18nProvider>;
}

async function mountDrawing(element: ReturnType<typeof chart>) {
  const before = probe.options.length;
  const view = render(element);
  const plot = await screen.findByRole('img', { name: 'Plot' });
  await waitFor(() => expect(probe.options.length).toBeGreaterThan(before));
  return { ...view, plot, calls: probe.options.length };
}

describe('declared panel drawing (#3094)', () => {
  it('skips setOption for equal inputs and still calls the latest click handler', async () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender, plot, calls } = await mountDrawing(chart({ ...donut(), onSelectedChange: first }));
    rerender(chart({ ...donut(), onSelectedChange: second }));
    expect(probe.options).toHaveLength(calls);
    act(() => probe.handlers.get(plot)?.get('click')?.({ componentType: 'series', seriesIndex: 0, dataIndex: 0 }));
    expect(second).toHaveBeenCalledOnce();
    expect(first).not.toHaveBeenCalled();
  });

  it('still calls setOption when the series data changes', async () => {
    const { rerender, calls } = await mountDrawing(chart(donut()));
    rerender(chart(donut(9)));
    expect(probe.options.length).toBeGreaterThan(calls);
  });

  it('still calls setOption for equal inputs after a language change', async () => {
    const { rerender, calls } = await mountDrawing(chart(donut()));
    rerender(chart(donut()));
    expect(probe.options).toHaveLength(calls);
    fireEvent.click(screen.getByRole('button', { name: 'Change language' }));
    expect(probe.options.length).toBeGreaterThan(calls);
  });

  it('skips setOption for equal inputs outside a declared panel, and calls it for changed data (#4426)', async () => {
    const { rerender, calls } = await mountDrawing(chart(donut(), { hold: false }));
    rerender(chart(donut(), { hold: false }));
    expect(probe.options).toHaveLength(calls);
    rerender(chart(donut(9), { hold: false }));
    expect(probe.options.length).toBeGreaterThan(calls);
  });
});

type Drawing = {
  tooltip: { formatter: (params: { dataIndex: number }) => string };
  series: { label: { formatter: (params: { data: { labelText: string } }) => string }; data: { labelText: string }[] }[];
};
const lastDrawing = () => probe.options.at(-1) as Drawing;

it.each([
  { spec: heatmap, prefix: 'A · B: ', suffix: '' },
  { spec: donut(), prefix: 'A: ', suffix: ' · 100%' },
])('reads the live unit from the held $spec.kind tooltip', async ({ spec, prefix, suffix }) => {
  const { rerender, calls } = await mountDrawing(chart(spec));
  const { formatter } = lastDrawing().tooltip;
  expect(formatter({ dataIndex: 0 })).toBe(`${prefix}3 ms${suffix}`);
  rerender(chart({ ...spec }, { unit: 's' }));
  expect(formatter({ dataIndex: 0 })).toBe(`${prefix}3 s${suffix}`);
  // Neither paints a unit: the unit line is beside the plot.
  expect(probe.options.length).toBe(calls);
  const unitLine = document.querySelector('[data-chart-unit]');
  expect(unitLine).toBeVisible();
  expect(unitLine?.textContent).toBe('단위: s');
});

it('updates the unit a drawn Top N names on its value axis', async () => {
  const { rerender, calls } = await mountDrawing(chart(topN));
  rerender(chart(topN, { unit: 's' }));
  expect(probe.options.length).toBeGreaterThan(calls);
  expect((probe.options.at(-1) as { xAxis: { name: string } }).xAxis.name).toBe('s');
});

it('draws donut slices with square corners without padding the slice angles or changing tiny values', async () => {
  await mountDrawing(chart({ kind: 'donut', slices: [{ id: 'a', label: 'A', value: 999 }, { id: 'b', label: 'B', value: 1 }] }));
  expect(probe.options.at(-1)).toMatchObject({
    series: [{ type: 'pie', itemStyle: { borderRadius: 0 }, data: [{ value: 999 }, { value: 1 }] }],
  });
  expect(probe.options.at(-1)).not.toMatchObject({ series: [{ padAngle: expect.any(Number) }] });
});

it('gives fill swatches rounded corners', async () => {
  await mountDrawing(chart(donut()));
  const swatch = screen.getByText('A · 3 · 100%').querySelector('span[aria-hidden]');
  expect(swatch).toHaveStyle({ borderRadius: '2px' });
});

it('aligns the Top N gesture helper with the regular card title padding', async () => {
  await mountDrawing(chart(topN, { hold: false }));
  const card = screen.getByRole('region', { name: 'Plot' });
  const helper = Array.from(card.querySelectorAll('p')).find(node => node.classList.contains('break-keep'));
  expect(helper).toHaveClass('px-4');
});
