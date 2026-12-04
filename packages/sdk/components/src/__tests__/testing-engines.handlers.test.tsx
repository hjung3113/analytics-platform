import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';

// The seam replaces `echarts/core` before the chart chunk loads, as its consumers do (#3579).
const probe = await vi.hoisted(async () => (await import('../testing-engines')).mockEchartsCanvas());
const { EChart } = await import('../chart/EChart');

afterEach(cleanup);

describe('mockEchartsCanvas engine event handlers', () => {
  it('hands a test the handler the chart registered on its own element, and drops it on unmount', async () => {
    const onClick = vi.fn();
    const view = render(<I18nProvider><EChart ariaLabel="Probe chart" option={{ series: [] }} onEvents={{ click: onClick }} /></I18nProvider>);
    const plot = await screen.findByRole('img', { name: 'Probe chart' });
    // The chart registers its handlers in an effect after the named image commits (see #3577).
    const find = () => [...probe.handlers].find(([element]) => plot.contains(element) && element.isConnected);
    await waitFor(() => expect(find()?.[1].has('click')).toBe(true));
    const entry = find();
    act(() => entry![1].get('click')!({ dataIndex: 2 }));
    expect(onClick).toHaveBeenCalledWith({ dataIndex: 2 }, expect.anything());
    view.unmount();
    expect(entry![1].has('click')).toBe(false);
  });
});
