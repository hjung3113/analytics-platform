import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import type { ECharts, EChartsCoreOption } from 'echarts/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';

// The seam replaces `echarts/core` before the chart chunk loads, as its consumers do (#3579).
const probe = await vi.hoisted(async () => (await import('../testing-engines')).mockEchartsCanvas());
const { EChart } = await import('../chart/EChart');

afterEach(cleanup);

type Events = Record<string, (params: unknown, chart: ECharts) => void>;
const chart = (name: string, onEvents: Events, option: EChartsCoreOption = { series: [] }) => (
  <I18nProvider><EChart ariaLabel={name} option={option} onEvents={onEvents} /></I18nProvider>
);

/** The handlers of the chart named `name`, once its effects have registered `event` (they run after the named image commits, #3577). */
async function handlersOf(name: string, event: string) {
  // The first mount loads the lazy chart chunk; a loaded worker can need more than the 1 s default.
  const plot = await screen.findByRole('img', { name }, { timeout: 5000 });
  const find = () => [...probe.handlers].find(([element]) => plot.contains(element))?.[1];
  await waitFor(() => expect(find()?.has(event)).toBe(true));
  return { plot, events: find()! };
}

describe('mockEchartsCanvas engine event handlers', () => {
  it('hands a test the handler the chart registered on its own element', async () => {
    const onClick = vi.fn();
    render(chart('Probe chart', { click: onClick }));
    const { events } = await handlersOf('Probe chart', 'click');
    act(() => events.get('click')!({ dataIndex: 2 }));
    expect(onClick).toHaveBeenCalledWith({ dataIndex: 2 }, expect.anything());
  });

  it('removes a handler the chart turns off while it stays mounted, and drops the element when the chart is disposed', async () => {
    const view = render(chart('Rebound chart', { click: vi.fn() }));
    const { plot, events } = await handlersOf('Rebound chart', 'click');
    view.rerender(chart('Rebound chart', { datazoom: vi.fn() }));
    await waitFor(() => expect(events.has('datazoom')).toBe(true));
    expect(events.has('click')).toBe(false);
    view.unmount();
    expect(probe.dispose).toHaveBeenCalled();
    expect([...probe.handlers.keys()].some(element => plot.contains(element))).toBe(false);
  });

  it('moves each instance\'s own zoom before its datazoom handler reads getOption, as the engine does', async () => {
    const read: Record<string, unknown> = {};
    const reader = (name: string): Events => ({ datazoom: (_, instance) => { read[name] = (instance.getOption() as { dataZoom: unknown[] }).dataZoom; } });
    const zoomed = { series: [], dataZoom: [{ type: 'inside', start: 0, end: 100 }] };
    render(<>{chart('Left chart', reader('left'), zoomed)}{chart('Right chart', reader('right'), zoomed)}</>);
    const left = await handlersOf('Left chart', 'datazoom');
    const right = await handlersOf('Right chart', 'datazoom');
    act(() => left.events.get('datazoom')!({ batch: [{ start: 30, end: 60 }] }));
    act(() => right.events.get('datazoom')!({ start: 10, end: 20 }));
    expect(read.left).toEqual([{ type: 'inside', start: 30, end: 60 }]);
    expect(read.right).toEqual([{ type: 'inside', start: 10, end: 20 }]);
    // An event without a range moves nothing: the left chart still holds its own zoom after the right one moved.
    act(() => left.events.get('datazoom')!({}));
    expect(read.left).toEqual([{ type: 'inside', start: 30, end: 60 }]);
  });
});
