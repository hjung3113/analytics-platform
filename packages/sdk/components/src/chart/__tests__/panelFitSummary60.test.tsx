import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useEffect, type ReactElement } from 'react';
import { House } from 'lucide-react';
import { groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryPanelContentContext } from '../../workspace/panelContext';
import { AnalysisChart, type ChartSpec } from '../AnalysisChart';
import { AnalysisChartFrame, type ChartSeries } from '../AnalysisChartFrame';
import { chartPointKey } from '../chartStatus';
import { AXIS_LINES, LEAST_CHOSEN_PLOT, LEAST_PLOT } from '../chartTextFit';
import { setChartTextMeasurer } from '../chartTextMeasure';
import type { EChartProps } from '../EChart';
import { focusChartPlot } from '../useFrameFocus';

let plot: EChartProps | undefined;
vi.mock('../EChartImpl', () => {
  const Engine = (props: EChartProps) => {
    useEffect(() => { plot = props; });
    return <div role="img" aria-label={props.ariaLabel} />;
  };
  return { loadSankeySeries: () => import('../sankeySeries'), default: Engine };
});

const TOOLBAR = 32;
const LINE = 20;
const ENTRY = 100;
const SIDE_GAP = 4;
let legendRow = LINE;
let legendGap = 0;
let sideGap = SIDE_GAP;
let rampHeight = 24;
const panel = { width: 550, height: 170 };

const inFlow = (el: Element): Element[] => [...el.children].flatMap(child => {
  const { display, position } = getComputedStyle(child);
  return display === 'contents' ? inFlow(child) : display === 'none' || position === 'absolute' ? [] : [child];
});
const perLine = () => Math.max(1, Math.floor(panel.width / ENTRY));

function lineCount(el: Element): number {
  const { display, position } = getComputedStyle(el);
  if (display === 'none' || position === 'absolute') return 0;
  if (el.tagName === 'P' || el.tagName === 'FORM' || el.tagName === 'LI') return 1;
  if (el.tagName === 'UL') return inFlow(el).reduce((n, child) => n + lineCount(child), 0);
  if (el.hasAttribute('data-reveal-x')) {
    const stats = el.querySelector('[role="group"][aria-label]');
    const statsLines = stats && getComputedStyle(stats).display !== 'none' ? 1 : 0;
    return 1 + statsLines;
  }
  const hasDirectText = [...el.childNodes].some(node => node.nodeType === Node.TEXT_NODE && Boolean(node.textContent?.trim()));
  const children = inFlow(el);
  if (!children.length) return hasDirectText ? 1 : 0;
  return (hasDirectText ? 1 : 0) + children.reduce((n, child) => n + lineCount(child), 0);
}

function rectOf(element: Element): DOMRect {
  const style = getComputedStyle(element);
  if (style.display === 'none' || style.position === 'absolute') return new DOMRect();
  const { width } = panel;
  const own = Number.parseFloat((element as HTMLElement).style.height);
  const part = (element as HTMLElement).dataset.fillPart;
  if (part === 'toolbar') return new DOMRect(0, 0, width, TOOLBAR);
  if (part === 'hint') return new DOMRect(0, 0, width, LINE);
  if (part === 'quiet' || part === 'extra') return new DOMRect(0, 0, width, Math.max(1, lineCount(element)) * LINE);
  // A button line is higher than a line of text.
  if (element.hasAttribute('data-fill-popover-trigger')) return new DOMRect(0, 0, 60, 32);
  if (part === 'instead') return new DOMRect(0, 0, width, 36);
  if (part === 'slack') return new DOMRect(0, 0, width, (element as HTMLElement).style.height === 'auto' ? LINE : 36);
  if (part === 'legend') {
    const rows = Math.ceil(inFlow(element).length / perLine());
    const naturalH = rows ? rows * legendRow + (rows - 1) * legendGap + 8 : 0;
    return new DOMRect(0, 0, width, own || naturalH);
  }
  if (part === 'side') {
    const items = inFlow(element);
    const heightOf = (item: Element) => item.querySelector('[data-heatmap-step]') ? rampHeight : legendRow;
    const naturalH = items.length ? items.reduce((sum, item) => sum + heightOf(item), 0) + (items.length - 1) * sideGap + 8 : 0;
    return new DOMRect(0, 0, 128, own || naturalH);
  }
  if (part === 'table') return new DOMRect(0, 0, width, 600);
  const legendList = element.closest('[data-fill-part="legend"]');
  if (legendList && legendList !== element) {
    const at = inFlow(legendList).indexOf(element);
    if (at >= 0) return new DOMRect((at % perLine()) * ENTRY, 4 + Math.floor(at / perLine()) * (legendRow + legendGap), ENTRY - 10, legendRow);
  }
  const sideList = element.closest('[data-fill-part="side"]');
  if (sideList && sideList !== element) {
    const items = inFlow(sideList);
    const at = items.indexOf(element);
    if (at >= 0) {
      const heightOf = (item: Element) => item.querySelector('[data-heatmap-step]') ? rampHeight : legendRow;
      let top = 4;
      for (let i = 0; i < at; i += 1) top += heightOf(items[i]!) + sideGap;
      return new DOMRect(8, top, 112, heightOf(element));
    }
  }
  if (element.hasAttribute('data-reveal-x')) return new DOMRect(0, 0, width, lineCount(element) * LINE);
  if (element.matches('[aria-label="선택 요약"]')) return new DOMRect(0, 0, width, lineCount(element) * LINE);
  if (element.tagName === 'P' || element.tagName === 'UL' || element.tagName === 'FORM') return new DOMRect(0, 0, width, lineCount(element) * LINE);
  return new DOMRect();
}

const observers = new Set<() => void>();
let sheet: HTMLStyleElement;
beforeEach(() => {
  observers.clear(); plot = undefined; panel.width = 550; panel.height = 170; rampHeight = 24; legendRow = LINE; legendGap = 0; sideGap = SIDE_GAP;
  sheet = document.head.appendChild(document.createElement('style'));
  sheet.textContent = '*{margin:0;padding:0}.contents{display:contents}.hidden,[hidden]{display:none!important}.absolute,.sr-only{position:absolute}.max-h-20{max-height:80px}[data-fill-part="legend"],[data-fill-part="side"]{padding-bottom:4px;padding-left:8px;padding-top:4px}';
  setChartTextMeasurer(text => text.length * 6);
  vi.stubGlobal('ResizeObserver', class {
    private readonly targets = new Set<Element>();
    private readonly report: () => void;
    constructor(callback: ResizeObserverCallback) {
      this.report = () => { this.targets.forEach(target => { callback([{ target, contentRect: new DOMRect(0, 0, panel.width, panel.height) } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver); }); };
      observers.add(this.report);
    }
    observe(target: Element) { this.targets.add(target); }
    unobserve(target: Element) { this.targets.delete(target); }
    disconnect() { observers.delete(this.report); }
  });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => panel.width);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => panel.height);
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) { return rectOf(this).height; });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) { return rectOf(this); });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});
afterEach(() => { cleanup(); sheet.remove(); localStorage.clear(); setChartTextMeasurer(undefined); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const resize = (height: number, width = panel.width) => { Object.assign(panel, { height, width }); act(() => { observers.forEach(report => { report(); }); }); };
const ui = (chart: ReactElement) => <I18nProvider>{chart}</I18nProvider>;
async function mount(chart: ReactElement, width = 550, height = 170) {
  panel.width = width;
  panel.height = height;
  const view = render(ui(chart));
  await screen.findByRole('img');
  return view;
}

const timeSeries: ChartSeries[] = [
  { id: 's1', name: '계열 A', color: 'chart-series-1', kind: 'line', points: [['2026-01-01T00:00:00', 10], ['2026-01-02T00:00:00', 25]] },
  { id: 's2', name: '계열 B', color: 'chart-series-2', kind: 'line', points: [['2026-01-01T00:00:00', 15], ['2026-01-02T00:00:00', 18]] },
];
const boundsMap = new Map([['2026-01-01T00:00:00', { lower: 5, upper: 20 }], ['2026-01-02T00:00:00', { lower: 5, upper: 20 }]]);
const series2: ChartSeries[] = [
  { id: 's1', name: '계열 A', color: 'chart-series-1', kind: 'bar', points: [['갑', 10], ['을', 25]] },
  { id: 's2', name: '계열 B', color: 'chart-series-2', kind: 'bar', points: [['갑', 15], ['을', 18]] },
];
const slices = Array.from({ length: 7 }, (_, i) => ({ id: `s${i}`, label: `항목 ${i + 1}`, value: 10 + i }));
const chart = (spec: ChartSpec, extra?: { legendPlacement?: 'top' | 'bottom' | 'side' }) =>
  <AnalysisChart chartId="c" title="차트" unit="건" size="fill" chrome="standard" spec={spec} {...extra} />;

describe('FIX6-1: 550x170 plot share across all kinds that can have a summary', () => {
  const ROOM = 170 - TOOLBAR; // 138px
  // Kinds without a legend (and without a choice) reach >= 60% even with 48px axis text;
  // kinds without axes reach >= 60% even with a legend and a choice;
  // kinds with axes + 1 irreducible legend line (+ 1 chosen line) give the plot the exact room left after those irreducible lines.
  const cases: {
    name: string;
    /** Something is chosen, so a drawing with axes keeps `LEAST_CHOSEN_PLOT` and the panel scrolls the rest. */
    chosen?: true;
    axes: boolean;
    element: () => ReactElement;
    choose?: () => void;
    /** Minimum drawing share (room for the plot - axes) / ROOM when nothing unnecessary remains, before the least height. */
    minShare: number;
  }[] = [
    {
      name: 'Frame: bounds (nothing chosen)',
      axes: true,
      element: () => <AnalysisChartFrame chartId="f-bounds" title="차트" unit="건" size="fill" chrome="standard" xType="time" series={timeSeries} valueFormat={String}
        vertical={{ bounds: boundsMap }} />,
      // 138 - 28 (1 legend line) = 110 plot; (110 - 48) / 138 = 44.93% (0 summary lines kept)
      minShare: (110 - AXIS_LINES) / ROOM - 0.001,
    },
    {
      name: 'Frame: bounds (point chosen)',
      chosen: true,
      axes: true,
      element: () => <AnalysisChartFrame chartId="f-bounds-pick" title="차트" unit="건" size="fill" chrome="standard" xType="time" series={timeSeries} valueFormat={String}
        vertical={{ bounds: boundsMap }} markSelection={{ pointKeys: [chartPointKey({ seriesId: 's1', x: '2026-01-01T00:00:00' })], onChange: () => {} }} />,
      // 138 - 28 (legend) - 20 (chosen point 1 line) = 90 plot; bounds line moved to «i» tip
      minShare: (90 - AXIS_LINES) / ROOM - 0.001,
    },
    {
      name: 'Frame: barStatus (nothing chosen)',
      axes: true,
      element: () => <AnalysisChartFrame chartId="f-status" title="차트" unit="건" size="fill" chrome="standard" xType="category" series={series2} valueFormat={String}
        pointStatus={() => ({ tone: 'warning', label: '주의' })} />,
      minShare: (110 - AXIS_LINES) / ROOM - 0.001,
    },
    {
      name: 'Frame: barStatus (point chosen)',
      chosen: true,
      axes: true,
      element: () => <AnalysisChartFrame chartId="f-status-pick" title="차트" unit="건" size="fill" chrome="standard" xType="category" series={series2} valueFormat={String}
        pointStatus={() => ({ tone: 'warning', label: '주의' })} markSelection={{ pointKeys: [chartPointKey({ seriesId: 's1', x: '갑' })], onChange: () => {} }} />,
      minShare: (90 - AXIS_LINES) / ROOM - 0.001,
    },
    {
      name: 'Frame: rowGroups (nothing chosen)',
      axes: true,
      element: () => <AnalysisChartFrame chartId="f-rg" title="차트" unit="건" size="fill" chrome="standard" xType="category" orientation="horizontal" series={series2} valueFormat={String}
        horizontal={{ rowGroups: { header: '그룹', byCategory: new Map([['갑', { group: 'G1', label: '갑' }], ['을', { group: 'G1', label: '을' }]]) } }} />,
      minShare: (110 - AXIS_LINES) / ROOM - 0.001,
    },
    {
      name: 'Frame: extremes (nothing chosen)',
      axes: true,
      element: () => <AnalysisChartFrame chartId="f-ext" title="차트" unit="건" size="fill" chrome="standard" xType="category" orientation="horizontal" series={series2} valueFormat={String}
        horizontal={{ minMax: true }} />,
      minShare: (110 - AXIS_LINES) / ROOM - 0.001,
    },
    {
      name: 'Frame: range selected (stats move to tip)',
      chosen: true,
      axes: true,
      element: () => <AnalysisChartFrame chartId="f-range" title="차트" unit="건" size="fill" chrome="standard" xType="category" series={series2} valueFormat={String}
        vertical={{ bounds: boundsMap }} />,
      choose: () => {
        act(() => {
          (plot!.onEvents!.brushEnd as (e: object, i: object) => void)({ areas: [{ coordRange: [0, 1] }] }, { dispatchAction: () => {} });
        });
      },
      // 138 - 28 (legend) - 20 (range 1 line, stats + bounds moved to «i» tip) = 90
      minShare: (90 - AXIS_LINES) / ROOM - 0.001,
    },
    {
      name: 'Top N (nothing chosen)',
      axes: true,
      element: () => chart({ kind: 'topNBar', items: slices.map(item => ({ ...item, colorToken: 'chart-series-1' as const })), topN: 7, defaultExpanded: true }),
      minShare: 0.6,
    },
    {
      name: 'Top N (chosen)',
      chosen: true,
      axes: true,
      element: () => chart({ kind: 'topNBar', items: slices.map(item => ({ ...item, colorToken: 'chart-series-1' as const })), topN: 7, defaultExpanded: true, selectedId: 's0' }),
      // 138 - 20 (chosen 1 line) = 118; (118 - 48) / 138 = 50.72%
      minShare: (118 - AXIS_LINES) / ROOM - 0.001,
    },
    {
      name: 'Pareto (nothing chosen)',
      axes: true,
      element: () => chart({ kind: 'pareto', items: slices }),
      minShare: (110 - AXIS_LINES) / ROOM - 0.001,
    },
    {
      name: 'donut (nothing chosen)',
      axes: false,
      element: () => chart({ kind: 'donut', slices }),
      minShare: 0.6,
    },
    {
      name: 'donut (chosen)',
      chosen: true,
      axes: false,
      element: () => chart({ kind: 'donut', slices }),
      choose: () => {
        act(() => { (plot!.onEvents!.click as (e: object) => void)({ componentType: 'series', seriesIndex: 0, dataIndex: 0, event: { event: new MouseEvent('click') } }); });
      },
      // 138 - 28 (legend) - 20 (roundingNote) - 20 (chosen 1 line) = 70 (50.7% when roundingNote is present; 65.2% without roundingNote)
      minShare: 70 / ROOM - 0.001,
    },
    {
      name: 'box plot (nothing chosen)',
      axes: true,
      element: () => chart({ kind: 'boxPlot', whisker: 'minMax', groups: slices.map(({ id, label }) => ({ id, label, stats: { min: 1, q1: 2, median: 3, q3: 4, max: 5, n: 5 } })) }),
      minShare: 0.6,
    },
    {
      name: 'histogram (nothing chosen)',
      axes: true,
      element: () => chart({ kind: 'histogram', xLabel: 'x', xUnit: 'm', values: [1, 2, 2, 3, 3, 3], binning: { width: 1 } }),
      minShare: 0.6,
    },
    {
      name: 'heatmap (nothing chosen)',
      axes: true,
      element: () => chart({ kind: 'heatmap', xLabels: ['갑', '을'], yLabels: ['가'], cells: [{ x: '갑', y: '가', value: 1 }, { x: '을', y: '가', value: null }] }),
      minShare: (110 - AXIS_LINES) / ROOM - 0.001,
    },
    {
      name: 'heatmap (multi-cell with status details chosen)',
      chosen: true,
      axes: true,
      element: () => chart({
        kind: 'heatmap', xLabels: ['갑', '을'], yLabels: ['가'],
        cells: [
          { x: '갑', y: '가', value: 1, status: { tone: 'warning', label: '주의' } },
          { x: '을', y: '가', value: 2, status: { tone: 'danger', label: '위험' } },
        ],
      }),
      choose: () => {
        act(() => { (plot!.onEvents!.click as (e: object) => void)({ componentType: 'series', seriesIndex: 0, dataIndex: 0, event: { event: new MouseEvent('click') } }); });
        act(() => { (plot!.onEvents!.click as (e: object) => void)({ componentType: 'series', seriesIndex: 0, dataIndex: 1, event: { event: new MouseEvent('click', { ctrlKey: true }) } }); });
      },
      // 138 - 28 (legend) - 20 (1 selection line; status detail lines move to «i» tip) = 90
      minShare: (90 - AXIS_LINES) / ROOM - 0.001,
    },
    {
      name: 'scatter (nothing chosen)',
      axes: true,
      element: () => chart({ kind: 'scatter', xLabel: 'x', xUnit: 'm', yLabel: 'y', points: [{ id: 'a', x: 1, y: 2, group: '가' }, { id: 'b', x: 2, y: 3, group: '나' }] }),
      minShare: (110 - AXIS_LINES) / ROOM - 0.001,
    },
    {
      name: 'Sankey (nothing chosen)',
      axes: false,
      element: () => chart({ kind: 'sankey', items: slices, paths: [{ steps: ['s0', 's1'], value: 3 }, { steps: ['s0', 's2'], value: 4 }] }),
      minShare: 0.6,
    },
  ];

  /** Real vertical room the rendered wrapper leaves for the plot at `panel.height`. */
  function wrapperRoom(section: HTMLElement): number {
    let taken = 0;
    const walk = (parent: Element) => {
      for (const el of parent.children) {
        const style = getComputedStyle(el);
        if (style.display !== 'contents' && (style.display === 'none' || style.position === 'absolute')) continue;
        const part = (el as HTMLElement).dataset.fillPart;
        if (part === 'plot' || part === 'side' || part === 'more') continue;
        if (style.display === 'contents' || el.querySelector('[data-fill-part="plot"]')) { walk(el); continue; }
        taken += el.getBoundingClientRect().height;
      }
    };
    walk(section);
    return Math.max(0, panel.height - taken);
  }

  it.each(cases)('$name', async ({ axes, chosen, element, choose, minShare, name }) => {
    const { container } = await mount(element(), 550, 170);
    choose?.();
    const section = container.querySelector<HTMLElement>('section[role="region"]')!;
    const plotHeight = plot?.height ?? 0;
    const room = wrapperRoom(section);
    // Sankey sizes its canvas to its node layout inside an overflow-auto plot box; all other fitted kinds size their canvas to the room, down to the least height.
    if (!name.startsWith('Sankey')) expect(plotHeight).toBe(Math.max(axes && chosen ? LEAST_CHOSEN_PLOT : LEAST_PLOT, room));
    expect((room - (axes ? AXIS_LINES : 0)) / ROOM).toBeGreaterThanOrEqual(minShare);
  });

  it('moves extra selection lines (bounds) into the info tip when low and brings them back when tall', async () => {
    await mount(
      <AnalysisChartFrame chartId="f-tip" title="차트" unit="건" size="fill" chrome="standard" xType="time" series={timeSeries} valueFormat={String}
        vertical={{ bounds: boundsMap }} markSelection={{ pointKeys: [chartPointKey({ seriesId: 's1', x: '2026-01-01T00:00:00' })], onChange: () => {} }} />,
      550, 170,
    );
    expect(plot?.height).toBe(LEAST_CHOSEN_PLOT);
    const tip = screen.getByRole('button', { name: '차트 설명' });
    act(() => { tip.focus(); });
    expect(await screen.findByRole('tooltip')).toHaveTextContent('하한: 5 건');
    act(() => { tip.blur(); });
    resize(340);
    expect(screen.getByText(/하한: 5 건/)).toBeVisible();
  });

  it.each([['on a card', 0], ['in a dock, whose plot box has a padding of its own', 8]])('keeps a least height of the drawing, a higher one while something is chosen, and lets the panel scroll: %s', async (_, padding) => {
    sheet.textContent += `[data-fill-part="plot"]{padding-top:${padding}px}`;
    const { container } = await mount(
      <AnalysisChartFrame chartId="f-floor" title="차트" unit="건" size="fill" chrome="standard" xType="category" series={series2} valueFormat={String} />,
      550, 170,
    );
    // Nothing is chosen: a 170px panel fits without scrolling (138 - 28 of legend), and an 80px one stops at 72px.
    const before = plot?.height ?? 0;
    expect(before).toBe(110 - padding);
    resize(80);
    expect(plot?.height).toBe(LEAST_PLOT);
    // The choice alone raises the least height, with no change of size: the drawing is no lower than before it.
    resize(170);
    act(() => {
      (plot!.onEvents!.brushEnd as (e: object, i: object) => void)({ areas: [{ coordRange: [0, 1] }] }, { dispatchAction: () => {} });
    });
    expect(plot?.height).toBe(LEAST_CHOSEN_PLOT);
    expect(LEAST_CHOSEN_PLOT).toBeGreaterThanOrEqual(before);
    resize(130);
    expect(plot?.height).toBe(LEAST_CHOSEN_PLOT);
    const section = container.querySelector<HTMLElement>('section[role="region"]')!;
    const layout = container.querySelector<HTMLElement>('[data-testid="chart-legend-layout"]')!;
    const plotBox = container.querySelector<HTMLElement>('[data-fill-part="plot"]')!;
    expect(section.className).toContain('min-h-min');
    expect(layout.className).toContain('min-h-min');
    expect(plotBox.style.minHeight).toBe(`${LEAST_CHOSEN_PLOT + padding}px`);
    expect(plotBox.className).toContain('contain-size');
  });
});

it('takes the least height of a choice also when it writes no line, as for a point taken in the picker, and gives it back on reset', async () => {
  await mount(<AnalysisChartFrame chartId="f-picker" title="차트" unit="건" size="fill" chrome="standard" xType="category" series={series2} valueFormat={String} />, 550, 100);
  expect(plot?.height).toBe(LEAST_PLOT);
  fireEvent.click(screen.getByRole('button', { name: '차트 더보기' }));
  const picker = await screen.findByRole('combobox', { name: '차트 지점 선택' });
  fireEvent.change(picker, { target: { value: chartPointKey({ seriesId: 's2', x: '을' }) } });
  expect(plot?.height).toBe(LEAST_CHOSEN_PLOT);
  fireEvent.click(screen.getByRole('button', { name: '초기화', hidden: true }));
  expect(plot?.height).toBe(LEAST_PLOT);
});

describe('FIX6-2: legends show whole items only, behind +N, with no internal scroll', () => {
  it('donutSide at 550x170 cuts to whole lines with +N as the last line and no scroll', async () => {
    const seven = Array.from({ length: 7 }, (_, i) => ({ id: `s${i}`, label: `항목 ${i + 1}`, value: 10 + i }));
    await mount(chart({ kind: 'donut', slices: seven }, { legendPlacement: 'side' }), 550, 170);
    const side = document.querySelector<HTMLElement>('[data-fill-part="side"]')!;
    expect(side.className).not.toContain('overflow-y-auto');
    expect(side.className).toContain('overflow-hidden');
    const moreBtn = screen.getByRole('button', { name: /범례 모두 보기/ });
    expect(moreBtn).toHaveTextContent(/^\+\d+$/);
    // Hidden items are marked data-legend-hidden; shown items fit wholly above +N.
    const hiddenItems = side.querySelectorAll('[data-legend-hidden]');
    expect(hiddenItems.length).toBeGreaterThan(0);
    expect(moreBtn.textContent).toBe(`+${hiddenItems.length}`);
    fireEvent.click(moreBtn);
    const dialog = await screen.findByRole('dialog', { name: '범례' });
    expect(within(dialog).getByText(/항목 7/)).toBeInTheDocument();
  });

  it('donut at narrow width (340x320 with >4 lines) cuts at the 80px legend cap to whole lines with +N and no scroll', async () => {
    // 7 slices + unit at 180px wide = 8 lines (168px > 80px cap) -> cuts to whole lines <= 80px with +N and no scroll.
    const seven = Array.from({ length: 7 }, (_, i) => ({ id: `s${i}`, label: `항목 ${i + 1}`, value: 10 + i }));
    await mount(chart({ kind: 'donut', slices: seven }), 180, 320);
    const legend = document.querySelector<HTMLElement>('[data-fill-part="legend"]')!;
    expect(legend.className).not.toContain('overflow-y-auto');
    expect(legend.className).toContain('overflow-hidden');
    const moreBtn = screen.getByRole('button', { name: /범례 모두 보기/ });
    expect(moreBtn).toHaveTextContent(/^\+\d+$/);
    expect(Number.parseFloat(legend.style.height)).toBeLessThanOrEqual(80);
  });

  it('uses the 24px row pitch (16px row + 8px gap) for the 80px cap: keeps 3 whole rows (72px), places +N after them, and opens hidden keys (#4694)', async () => {
    legendRow = 16;
    legendGap = 8;
    const seven = Array.from({ length: 7 }, (_, i) => ({ id: `s${i}`, label: `항목 ${i + 1}`, value: 10 + i }));
    await mount(chart({ kind: 'donut', slices: seven }), 180, 320);
    const legend = document.querySelector<HTMLElement>('[data-fill-part="legend"]')!;
    // With 16px rows, 8px gap and 4px top/bottom padding: 3 rows = 72px <= 80px, 4 rows = 96px > 80px.
    expect(Number.parseFloat(legend.style.height)).toBe(72);
    expect(legend.className).not.toContain('overflow-y-auto');
    expect(legend.className).toContain('overflow-hidden');
    const hiddenItems = legend.querySelectorAll('[data-legend-hidden]');
    expect(hiddenItems.length).toBeGreaterThan(0);
    const moreBtn = screen.getByRole('button', { name: /범례 모두 보기/ });
    expect(moreBtn).toHaveTextContent(`+${hiddenItems.length}`);
    // +N sits inside the legend box right after the last visible item (no internal scroll).
    expect(legend.contains(moreBtn)).toBe(true);
    const visibleItems = [...legend.children].filter(el => el.tagName !== 'BUTTON' && !el.hasAttribute('data-legend-hidden'));
    const lastVisible = visibleItems.at(-1)!;
    expect(lastVisible.compareDocumentPosition(moreBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The button stands behind the last key of the third row, in that row.
    expect(lastVisible.getBoundingClientRect()).toMatchObject({ top: 52, right: 90 });
    expect(moreBtn).toHaveStyle({ top: '52px', left: '98px', height: '16px' });
    fireEvent.click(moreBtn);
    const dialog = await screen.findByRole('dialog', { name: '범례' });
    for (const hiddenItem of hiddenItems) {
      expect(within(dialog).getByText(hiddenItem.textContent!)).toBeInTheDocument();
    }
  });

  it('uses the 24px row pitch (16px row + 8px gap) for side legends: keeps whole rows, places +N after them, and opens hidden keys (#4694)', async () => {
    legendRow = 16;
    sideGap = 8;
    const seven = Array.from({ length: 7 }, (_, i) => ({ id: `s${i}`, label: `항목 ${i + 1}`, value: 10 + i }));
    await mount(chart({ kind: 'donut', slices: seven }, { legendPlacement: 'side' }), 550, 170);
    const side = document.querySelector<HTMLElement>('[data-fill-part="side"]')!;
    expect(side.className).not.toContain('overflow-y-auto');
    expect(side.className).toContain('overflow-hidden');
    const hiddenItems = side.querySelectorAll('[data-legend-hidden]');
    expect(hiddenItems.length).toBeGreaterThan(0);
    const moreBtn = screen.getByRole('button', { name: /범례 모두 보기/ });
    expect(moreBtn).toHaveTextContent(`+${hiddenItems.length}`);
    // Shown items are whole rows on a 24px pitch with 4px top/bottom padding; +N follows them inside side.
    expect(side.contains(moreBtn)).toBe(true);
    const visibleItems = inFlow(side).filter(el => !el.contains(moreBtn) && !el.hasAttribute('data-legend-hidden'));
    // Whole rows stay visible before +N; hidden items carry data-legend-hidden and match the +N count.
    expect(visibleItems.length).toBeGreaterThan(0);
    expect(visibleItems.length + hiddenItems.length).toBe(inFlow(side).filter(el => !el.contains(moreBtn)).length);
    const lastVisible = visibleItems.at(-1)!;
    expect(lastVisible.compareDocumentPosition(moreBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The button has the row after the last key: one 24px pitch lower.
    expect(lastVisible.getBoundingClientRect()).toMatchObject({ top: 52, left: 8 });
    expect(moreBtn).toHaveStyle({ top: '76px', left: '8px', height: '16px' });
    fireEvent.click(moreBtn);
    const dialog = await screen.findByRole('dialog', { name: '범례' });
    for (const hiddenItem of hiddenItems) {
      expect(within(dialog).getByText(hiddenItem.textContent!)).toBeInTheDocument();
    }
  });
});

describe('FIX6-4: focusChartPlot and C18 note-form fallback when table replaces plot', () => {
  it('focusChartPlot returns false when the plot is hidden', () => {
    const container = document.createElement('div');
    const hiddenPlot = document.createElement('div');
    hiddenPlot.setAttribute('data-chart-plot', '');
    hiddenPlot.tabIndex = 0;
    hiddenPlot.hidden = true;
    container.appendChild(hiddenPlot);
    document.body.appendChild(container);
    try {
      expect(focusChartPlot(container)).toBe(false);
    } finally {
      container.remove();
    }
  });

  it('C18: moves focus to the table toggle when a prior result removes a focused note form while the table hides the plot', async () => {
    const session = testSession(['platform:view', 'analytics:view']);
    const adapter = testAdapter({ session: () => session });
    const registry = createRegistry({
      spaces: [testSpace()],
      groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
      menus: [{ id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'analysis', query: { mode: 'live' as const }, features: { export: false, savedView: false, annotate: true, compare: true }, pageKeys: [] }],
    });
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    const frameUi = (state: 'current' | 'prior') => (
      <I18nProvider>
        <PlatformProvider adapter={adapter} registry={registry}>
          <QueryPanelContentContext.Provider value={state}>
            <AnalysisChartFrame chartId="f-c18" title="차트" unit="건" size="fill" chrome="standard" xType="category" series={series2} valueFormat={String} />
          </QueryPanelContentContext.Provider>
        </PlatformProvider>
      </I18nProvider>
    );
    panel.width = 550;
    panel.height = 170;
    const view = render(frameUi('current'));
    await screen.findByRole('img');
    // Select a range so Annotate is enabled.
    act(() => {
      (plot!.onEvents!.brushEnd as (e: object, i: object) => void)({ areas: [{ coordRange: [0, 1] }] }, { dispatchAction: () => {} });
    });
    // Open the table (in 170px it replaces the plot, hiding [data-chart-plot]).
    const tableBtn = screen.getByRole('button', { name: /표/ });
    fireEvent.click(tableBtn);
    expect(document.querySelector('[data-chart-plot]')?.closest('[hidden]')).not.toBeNull();
    // Open Annotate and focus the note input.
    fireEvent.click(screen.getAllByRole('button', { name: '주석' })[0]!);
    const input = screen.getByLabelText('주석 내용');
    act(() => { input.focus(); });
    expect(document.activeElement).toBe(input);
    // Switch to priorResult: note form and Annotate unmount, Brush disables, plot is hidden behind table.
    view.rerender(frameUi('prior'));
    await waitFor(() => {
      expect(document.activeElement).toBe(tableBtn);
    });
  });
});

describe('FIX7: F1 notes popover, F3 side legend ramp protection', () => {
  /** A Frame with a chosen range and the person's own notes; the store keeps what is saved and deleted. */
  async function mountNotes(texts: string[], height = 170, { mine = true, select = true } = {}) {
    const session = testSession(['platform:view', 'analytics:view']);
    let items = texts.map((text, i) => ({ id: `n${i + 1}`, chartId: 'f-notes', scopeId: 'MEM', from: '갑', to: '을', text, author: '나', at: `2026-01-0${i + 1}T00:00:00Z`, mine }));
    const okRes = <T,>(data: T) => ({ outcome: 'ok' as const, data, assessments: [], trust: { updatedAt: '2026-01-01T00:00:00Z', dataThrough: '2026-01-01T00:00:00Z', coverage: 1, provisional: false, source: 'test' }, correlationId: 'c1' });
    const adapter = testAdapter({
      session: () => session,
      listAnnotations: async () => okRes({ items }),
      saveAnnotation: async input => {
        const made = { ...input, id: `s${items.length + 1}`, scopeId: 'MEM', author: '나', at: '2026-02-01T00:00:00Z', mine: true };
        items = [...items, made];
        return okRes(made);
      },
      deleteAnnotation: async ({ id }) => {
        items = items.filter(a => a.id !== id);
        return okRes({ id });
      },
    });
    const registry = createRegistry({
      spaces: [testSpace()],
      groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
      menus: [{ id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'analysis', query: { mode: 'live' as const }, features: { export: false, savedView: false, annotate: true, compare: true }, pageKeys: [] }],
    });
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    panel.width = 550;
    panel.height = height;
    render(
      <I18nProvider>
        <PlatformProvider adapter={adapter} registry={registry}>
          <AnalysisChartFrame chartId="f-notes" title="차트" unit="건" size="fill" chrome="standard" xType="category" series={series2} valueFormat={String} />
        </PlatformProvider>
      </I18nProvider>,
    );
    await screen.findByRole('img');
    if (select) act(() => {
      (plot!.onEvents!.brushEnd as (e: object, i: object) => void)({ areas: [{ coordRange: [0, 1] }] }, { dispatchAction: () => {} });
    });
  }

  it('F1: moves saved notes behind a single «주석 N» button (never into the info tip), sharing the list and delete confirmation', async () => {
    await mountNotes(['첫 번째 메모', '두 번째 메모']);
    const notesBtn = await screen.findByRole('button', { name: '주석 2' });
    // Notes never go into the info tip description.
    const tip = screen.getByRole('button', { name: '차트 설명' });
    act(() => { tip.focus(); });
    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip).not.toHaveTextContent('첫 번째 메모');
    act(() => { tip.blur(); });
    // Open the popover and delete the first note with confirmation.
    fireEvent.click(notesBtn);
    const dialog = await screen.findByRole('dialog', { name: '주석 2' });
    expect(within(dialog).getByText(/첫 번째 메모/)).toBeInTheDocument();
    const deleteFirst = within(dialog).getByRole('button', { name: '삭제: 첫 번째 메모' });
    fireEvent.click(deleteFirst);
    const confirmBtn = within(dialog).getByRole('button', { name: '삭제 확정' });
    act(() => { confirmBtn.focus(); });
    fireEvent.click(confirmBtn);
    await waitFor(() => {
      expect(within(dialog).queryByText(/첫 번째 메모/)).not.toBeInTheDocument();
    });
    const deleteSecond = within(dialog).getByRole('button', { name: '삭제: 두 번째 메모' });
    await waitFor(() => {
      expect(document.activeElement).toBe(deleteSecond);
    });
    // Closing the popover and growing the panel brings the inline list back.
    fireEvent.keyDown(dialog, { key: 'Escape' });
    act(() => { (document.activeElement as HTMLElement | null)?.blur(); });
    resize(420);
    expect(screen.queryByRole('button', { name: /^주석 \d+$/ })).not.toBeInTheDocument();
    expect(screen.getByText(/두 번째 메모/)).toBeVisible();
  });

  const button = (count: number) => screen.queryByRole('button', { name: `주석 ${count}` });
  async function deleteNote(text: string) {
    fireEvent.click(within(await screen.findByRole('dialog', { name: /^주석/ })).getByRole('button', { name: `삭제: ${text}` }));
    fireEvent.click(screen.getByRole('button', { name: '삭제 확정' }));
    await waitFor(() => expect(within(document.body).queryByRole('button', { name: `삭제: ${text}` })).toBeNull());
  }
  const leave = () => { act(() => { (document.activeElement as HTMLElement | null)?.blur(); }); };

  it('notes button: gone with the last note, it comes back closed and leaves the focus alone', async () => {
    await mountNotes(['하나뿐인 메모']);
    fireEvent.click(await screen.findByRole('button', { name: '주석 1' }));
    await deleteNote('하나뿐인 메모');
    expect(button(1)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '주석 남기기' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '새 메모' } });
    fireEvent.submit(screen.getByRole('textbox').closest('form')!);
    expect(await screen.findByRole('button', { name: '주석 1' })).toBeVisible();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('notes button: the list comes back at the height that the notes of now need, not those of before', async () => {
    const least = async (texts: string[], before: () => Promise<void> = async () => {}) => {
      // The list has stood under the plot once, with all of its notes.
      await mountNotes(texts, 600);
      await screen.findByText(new RegExp(texts[0]!));
      resize(170);
      await screen.findByRole('button', { name: `주석 ${texts.length}` });
      await before();
      leave();
      let height = 170;
      while (screen.queryByRole('button', { name: /^주석 \d+$/ }) && height < 600) { height += 25; resize(height); }
      cleanup();
      return height;
    };
    const one = await least(['남는 메모']);
    const many = await least(['남는 메모', '지울 메모 가', '지울 메모 나', '지울 메모 다']);
    expect(many).toBeGreaterThan(one);
    expect(await least(['남는 메모', '지울 메모 가', '지울 메모 나', '지울 메모 다'], async () => {
      fireEvent.click(screen.getByRole('button', { name: '주석 4' }));
      for (const text of ['지울 메모 가', '지울 메모 나', '지울 메모 다']) await deleteNote(text);
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    })).toBe(one);
  });

  it('notes button: one short note of a colleague, lower than the button itself, comes back as the panel grows', async () => {
    await mountNotes(['동료 메모'], 600, { mine: false, select: false });
    const seen: boolean[] = [];
    const inline = () => !screen.queryByRole('button', { name: '주석 1' });
    await screen.findByText(/동료 메모/);
    for (let height = 600; height >= 100; height -= 20) { resize(height); seen.push(inline()); }
    expect(seen[0]).toBe(true);
    expect(seen.at(-1)).toBe(false);
    const back: boolean[] = [];
    for (let height = 100; height <= 600; height += 20) { resize(height); back.push(inline()); }
    // The same answer at the same height, in both directions.
    expect(back.reverse()).toEqual(seen);
  });

  it('16-03 step 2: category chart keeps «선택 없음» in sr-only (not hidden) when dropped in a low panel', async () => {
    await mount(chart({ kind: 'donut', slices }), 550, 170);
    const summary = screen.getByRole('region', { name: '선택 요약' });
    expect(summary).toHaveAttribute('class', expect.stringContaining('sr-only'));
    expect(summary).not.toHaveAttribute('hidden');
    expect(summary).toHaveTextContent('선택 없음');
  });

  it('F3: side legend never hides or counts the colour ramp and unit behind +N in a low numeric heatmap', async () => {
    rampHeight = 56;
    await mount(
      chart({
        kind: 'heatmap',
        xLabels: ['갑', '을'],
        yLabels: ['가', '나'],
        cells: [
          { x: '갑', y: '가', value: 10, reading: { label: '긴 인라인 읽기' }, status: { tone: 'warning', label: '주의' } },
          { x: '을', y: '가', value: 50, status: { tone: 'danger', label: '위험' } },
          { x: '갑', y: '나', value: null },
          { x: '을', y: '나', value: 90, status: { tone: 'neutral', label: '참고' } },
        ],
      }, { legendPlacement: 'side' }),
      550,
      100,
    );
    // The ramp and «+N» need 88px (4 + 56 + 4 + 20 + 4), more than the 72px the plot would keep by itself.
    expect(plot?.height).toBe(88);
    const side = document.querySelector<HTMLElement>('[data-fill-part="side"]')!;
    const rampEntry = side.querySelector('[data-heatmap-step]')!.closest('[data-fill-part="side"] > *') as HTMLElement;
    expect(rampEntry.hasAttribute('data-legend-hidden')).toBe(false);
    const moreBtn = screen.getByRole('button', { name: /범례 모두 보기/ });
    // 4 non-ramp keys: 미측정, 주의, 위험, 참고 -> all 4 hidden, ramp NOT counted (so +4, not +5).
    expect(moreBtn).toHaveTextContent('+4');
    fireEvent.click(moreBtn);
    const dialog = await screen.findByRole('dialog', { name: '범례' });
    expect(within(dialog).getByText('주의')).toBeInTheDocument();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    act(() => { (document.activeElement as HTMLElement | null)?.blur(); });
    // A chosen cell raises the least height, and the legend beside the plot uses it.
    act(() => {
      (plot!.onEvents!.click as (e: object) => void)({ componentType: 'series', seriesIndex: 0, dataIndex: 0, event: { event: new MouseEvent('click') } });
    });
    expect(plot?.height).toBe(LEAST_CHOSEN_PLOT);
    expect(screen.getByRole('button', { name: /범례 모두 보기/ })).toHaveTextContent('+3');
    expect(rampEntry.hasAttribute('data-legend-hidden')).toBe(false);
  });
});
