import { act, cleanup, render, screen } from '@testing-library/react';
import { I18nProvider } from '@ap/kernel';
import { afterEach, expect, it, vi } from 'vitest';
import { AnalysisChartFrame } from '../AnalysisChartFrame';
import { AnalysisChart } from '../AnalysisChart';
import type { EChartProps } from '../EChart';

// chart.md §16: ⌘, Ctrl or Shift held on a point click adds it to the selection. macOS turns Ctrl + primary
// click into a `contextmenu` event (button 0) and fires no `click`, so the charts read that event as Ctrl+click.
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
/** What macOS delivers for Ctrl + primary click (and a right click when `button` is 2). */
const macMenuEvent = (button: number) => new MouseEvent('contextmenu', { ctrlKey: true, button, cancelable: true, clientX: 10, clientY: 10 });

it.each(MODIFIERS)('adds a Frame point to the selection with %s+click', async key => {
  frame();
  await screen.findByRole('img');
  act(() => plot.onEvents?.click?.({ seriesId: 's', dataIndex: 0 }, {} as never));
  act(() => plot.onEvents?.click?.({ seriesId: 't', dataIndex: 1, event: { event: { [key]: true } } }, {} as never));
  expect(screen.getByText(both)).toBeInTheDocument();
});

it.each([undefined, [{ id: 'open', label: 'Open', onSelect: () => {} }]])('reads macOS Ctrl+click on a Frame point as add, not a menu (actions: %o)', async actions => {
  frame(actions);
  await screen.findByRole('img');
  act(() => plot.onEvents?.click?.({ seriesId: 's', dataIndex: 0 }, {} as never));
  const event = macMenuEvent(0);
  act(() => plot.onEvents?.contextmenu?.({ seriesId: 't', dataIndex: 1, event: { event } }, {} as never));
  expect(event.defaultPrevented).toBe(true);
  expect(screen.getByText(both)).toBeInTheDocument();
  expect(screen.queryByRole('menu')).toBeNull();
});

it('keeps a Ctrl + right click on a Frame point opening the point menu', async () => {
  frame([{ id: 'open', label: 'Open', onSelect: () => {} }]);
  await screen.findByRole('img');
  act(() => plot.onEvents?.contextmenu?.({ seriesId: 't', dataIndex: 1, event: { event: macMenuEvent(2) } }, {} as never));
  expect(await screen.findByRole('menuitem', { name: 'Open' })).toBeInTheDocument();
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

it('reads macOS Ctrl+click on a Top N bar as add, not the browser menu', async () => {
  ranking();
  await screen.findByRole('img');
  act(() => plot.onEvents?.click?.(bar(0), {} as never));
  const event = macMenuEvent(0);
  act(() => plot.onEvents?.contextmenu?.(bar(1, event), {} as never));
  expect(event.defaultPrevented).toBe(true);
  expect(screen.getByText(/Alpha, Beta/)).toBeInTheDocument();
  const right = macMenuEvent(2);
  act(() => plot.onEvents?.contextmenu?.(bar(0, right), {} as never));
  expect(right.defaultPrevented).toBe(false);
});
