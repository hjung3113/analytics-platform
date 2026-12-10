import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { I18nProvider } from '@ap/kernel';
import { afterEach, expect, it, vi } from 'vitest';
import { AnalysisChartFrame } from '../AnalysisChartFrame';
import { AnalysisChart } from '../AnalysisChart';
import type { EChartProps } from '../EChart';

// chart.md §16: ⌘, Ctrl or Shift held on a point click adds it to the selection, once per press. macOS delivers
// Ctrl + primary click as a `contextmenu`: button 0 and no `click` (Chromium), button 0 then a Ctrl `click` (Safari),
// or button 2 with only the primary button pressed (Firefox release).
let plot: EChartProps;
vi.mock('../EChartImpl', () => ({ default: (props: EChartProps) => {
  plot = props;
  return <div role="img" aria-label={props.ariaLabel} />;
} }));
afterEach(cleanup);

const MODIFIERS = ['metaKey', 'ctrlKey', 'shiftKey'] as const;
const series = [
  { id: 's', name: 'Series', color: 'chart-blue' as const, unit: 's', points: [['A', 1], ['B', 2]] as [string, number][] },
  { id: 't', name: 'Secondary', color: 'chart-series-3' as const, unit: 's', points: [['A', 1], ['B', 2]] as [string, number][] },
];
const frame = (pointActions?: { id: string; label: string; onSelect: () => void }[]) => render(<I18nProvider>
  <AnalysisChartFrame chartId="plain" title="Plain" xType="category" unit="s" series={series} pointActions={pointActions} />
</I18nProvider>);
const both = 'A · Series · 1 s / B · Secondary · 2 s';
/** The `contextmenu` of a Ctrl press: primary in Chromium/Safari, primary remapped by Firefox release, or a right click. */
const PRESS = { primary: { button: 0, buttons: 1 }, firefoxPrimary: { button: 2, buttons: 1 }, right: { button: 2, buttons: 2 } };
const macMenuEvent = (press: keyof typeof PRESS) => new MouseEvent('contextmenu', { ctrlKey: true, ...PRESS[press], cancelable: true, clientX: 10, clientY: 10 });

it.each(MODIFIERS)('adds a Frame point to the selection with %s+click', async key => {
  frame();
  await screen.findByRole('img');
  act(() => plot.onEvents?.click?.({ seriesId: 's', dataIndex: 0 }, {} as never));
  act(() => plot.onEvents?.click?.({ seriesId: 't', dataIndex: 1, event: { event: { [key]: true } } }, {} as never));
  expect(screen.getByText(both)).toBeInTheDocument();
});

it.each([
  ['primary', undefined], ['primary', [{ id: 'open', label: 'Open', onSelect: () => {} }]],
  ['firefoxPrimary', [{ id: 'open', label: 'Open', onSelect: () => {} }]],
] as const)('reads macOS Ctrl+click (%s) on a Frame point as add, not a menu (actions: %o)', async (press, actions) => {
  frame(actions ? [...actions] : undefined);
  await screen.findByRole('img');
  act(() => plot.onEvents?.click?.({ seriesId: 's', dataIndex: 0 }, {} as never));
  const event = macMenuEvent(press);
  act(() => plot.onEvents?.contextmenu?.({ seriesId: 't', dataIndex: 1, event: { event } }, {} as never));
  expect(event.defaultPrevented).toBe(true);
  expect(screen.getByText(both)).toBeInTheDocument();
  expect(screen.queryByRole('menu')).toBeNull();
});

it('keeps a Ctrl + right click on a Frame point opening the point menu', async () => {
  frame([{ id: 'open', label: 'Open', onSelect: () => {} }]);
  await screen.findByRole('img');
  act(() => plot.onEvents?.contextmenu?.({ seriesId: 't', dataIndex: 1, event: { event: macMenuEvent('right') } }, {} as never));
  expect(await screen.findByRole('menuitem', { name: 'Open' })).toBeInTheDocument();
});

it('leaves the browser menu to a Ctrl+click off the points of a Frame with point actions, and keeps blocking a right click there', async () => {
  frame([{ id: 'open', label: 'Open', onSelect: () => {} }]);
  const plotArea = await screen.findByRole('img');
  // No engine callback: the press hits no point and bubbles through the plot wrapper.
  expect(fireEvent.contextMenu(plotArea, { ctrlKey: true, ...PRESS.primary })).toBe(true);
  expect(fireEvent.contextMenu(plotArea, { ctrlKey: true, ...PRESS.right })).toBe(false);
});

it('leaves the browser menu alone for a Ctrl+click that hits no chart point', async () => {
  frame();
  await screen.findByRole('img');
  const offPoint = macMenuEvent('primary');
  act(() => plot.onEvents?.contextmenu?.({ componentType: 'markLine', event: { event: offPoint } }, {} as never));
  expect(offPoint.defaultPrevented).toBe(false);
  cleanup();
  ranking();
  await screen.findByRole('img');
  const offBar = macMenuEvent('primary');
  act(() => plot.onEvents?.contextmenu?.({ componentType: 'markLine', seriesIndex: 0, dataIndex: 0, event: { event: offBar } }, {} as never));
  expect(offBar.defaultPrevented).toBe(false);
});

const ranking = () => render(<I18nProvider><AnalysisChart chartId="ranking" title="Ranking" unit="min"
  spec={{ kind: 'topNBar', topN: 2, defaultExpanded: true, items: [
    { id: 'a', label: 'Alpha', value: 3, colorToken: 'chart-blue' },
    { id: 'b', label: 'Beta', value: 2, colorToken: 'chart-series-3' },
  ] }} /></I18nProvider>);
const bar = (dataIndex: number, event?: object) => ({ componentType: 'series', seriesIndex: 0, dataIndex, event: event && { event } });

it.each(MODIFIERS)('adds a Top N bar to the selection with %s+click', async key => {
  ranking();
  await screen.findByRole('img');
  act(() => plot.onEvents?.click?.(bar(0), {} as never));
  act(() => plot.onEvents?.click?.(bar(1, { [key]: true }), {} as never));
  expect(screen.getByText(/Alpha, Beta/)).toBeInTheDocument();
});

it.each(['primary', 'firefoxPrimary'] as const)('reads macOS Ctrl+click (%s) on a Top N bar as add, not the browser menu', async press => {
  ranking();
  await screen.findByRole('img');
  act(() => plot.onEvents?.click?.(bar(0), {} as never));
  const event = macMenuEvent(press);
  act(() => plot.onEvents?.contextmenu?.(bar(1, event), {} as never));
  expect(event.defaultPrevented).toBe(true);
  expect(screen.getByText(/Alpha, Beta/)).toBeInTheDocument();
  const right = macMenuEvent('right');
  act(() => plot.onEvents?.contextmenu?.(bar(0, right), {} as never));
  expect(right.defaultPrevented).toBe(false);
});

it.each([true, false])('toggles a donut slice once for Safari\'s Ctrl+click pair (contextmenu, then click with ctrlKey %s)', async ctrlKey => {
  render(<I18nProvider><AnalysisChart chartId="donut" title="Donut" unit="ea"
    spec={{ kind: 'donut', slices: [{ id: 'a', label: 'Alpha', value: 30 }, { id: 'b', label: 'Beta', value: 70 }] }} /></I18nProvider>);
  await screen.findByRole('img');
  const summary = () => screen.getByRole('region', { name: '선택 요약' });
  act(() => plot.onEvents?.mousedown?.(bar(1), {} as never));
  act(() => plot.onEvents?.contextmenu?.(bar(1, macMenuEvent('primary')), {} as never));
  act(() => plot.onEvents?.click?.(bar(1, { ctrlKey, button: 0 }), {} as never));
  expect(summary()).toHaveTextContent('Beta · 1개 선택');
  // The next press (a Windows Ctrl click) toggles again.
  act(() => plot.onEvents?.mousedown?.(bar(1), {} as never));
  act(() => plot.onEvents?.click?.(bar(1, { ctrlKey: true, button: 0 }), {} as never));
  expect(summary()).not.toHaveTextContent('Beta · 1개 선택');
});
