import { act, cleanup, render } from '@testing-library/react';
import * as echarts from 'echarts/core';
import { BarChart } from 'echarts/charts';
import { GridComponent, LegendComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import EChartImpl from '../EChartImpl';

// Own file: `setPlatformAPI` replaces zrender's measurer for the whole module and cannot be undone.
echarts.use([BarChart, GridComponent, LegendComponent, SVGRenderer]);

// The real engine draws with SVG at a fixed size (jsdom has no canvas 2d context).
vi.mock('echarts/core', async importOriginal => {
  const actual = await importOriginal<typeof import('echarts/core')>();
  return {
    ...actual,
    init: vi.fn((el: HTMLElement | null, theme?: string | object | null) => (
      actual.init(el, theme, { renderer: 'svg', width: 320, height: 200 })
    )),
  };
});

/** A web font that arrives after the first draw: 10px a glyph in the fallback face, 7px once the default chart family has loaded. */
function simulateWebFont() {
  const original = Object.getOwnPropertyDescriptor(document, 'fonts');
  let resolveReady!: () => void;
  const ready = new Promise<void>(resolve => { resolveReady = resolve; });
  const fonts = Object.assign(new EventTarget(), { status: 'loading', ready });
  Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
  let loaded = false;
  echarts.setPlatformAPI({
    measureText: (text: string, font?: string) => ({ width: [...text].length * (loaded && font?.includes('Inter Variable') ? 7 : 10) }),
  });
  onTestFinished(() => {
    if (original) Object.defineProperty(document, 'fonts', original);
    else Reflect.deleteProperty(document, 'fonts');
  });
  return async () => {
    await act(async () => {
      loaded = true;
      fonts.status = 'loaded';
      fonts.dispatchEvent(new Event('loadingdone'));
      resolveReady();
    });
    // Wait for the renderer after React's effect.
    await act(async () => { await new Promise(requestAnimationFrame); });
  };
}

// 9 glyphs: 90px in the fallback face, 63px loaded; the axis gives each label 72px, so only the fallback width cuts it.
const option = (categories: string[]) => ({
  animation: false,
  xAxis: { type: 'category', data: categories, axisLabel: { width: 72, overflow: 'truncate', interval: 0 } },
  yAxis: { type: 'value' },
  series: [{ type: 'bar', data: categories.map((_, n) => n + 1) }],
});

const axisTexts = (container: HTMLElement, prefix: string) =>
  Array.from(container.querySelectorAll('svg text'), text => text.textContent ?? '').filter(text => text.startsWith(prefix));
// ECharts' default truncation ellipsis.
const cut = (texts: string[]) => texts.some(text => text.endsWith('...'));

afterEach(cleanup);

describe('chart text after a web font arrives (#3658)', () => {
  it('redraws a mounted chart with the loaded widths', async () => {
    const loadFont = simulateWebFont();
    const categories = ['Mounted-A', 'Mounted-B'];
    const { container } = render(<EChartImpl option={option(categories)} ariaLabel="mounted" />);
    expect(cut(axisTexts(container, 'Moun')), 'fallback face cuts the label').toBe(true);

    await loadFont();
    expect(axisTexts(container, 'Moun'), 'loaded face draws every label whole').toEqual(categories);
  });

  it('measures again in a chart mounted after the font arrived, where an earlier chart cached the fallback widths', async () => {
    const loadFont = simulateWebFont();
    const categories = ['Again-001', 'Again-002'];
    // The earlier chart stays mounted, so the new one mounts in the generation the arrival set and draws in its first commit.
    const first = render(<EChartImpl option={option(categories)} ariaLabel="first" />);
    expect(cut(axisTexts(first.container, 'Agai')), 'fallback face cuts the label').toBe(true);

    await loadFont();
    const next = render(<EChartImpl option={option(categories)} ariaLabel="next" />);
    expect(axisTexts(next.container, 'Agai'), 'a new chart does not reuse the fallback widths').toEqual(categories);
  });
});
