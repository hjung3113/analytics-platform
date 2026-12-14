import { init, type ECharts, type EChartsCoreOption } from 'echarts/core';
import { reportChartUnavailable } from './ChartUnavailable';
import { sameDrawing } from './chartDrawing';
import { chartEChartsTheme } from './chartMarks';
import { chartGridRect, heatmapColumnAxisByDom } from './heatmapGridContext';

/** Owns the axis renderer for one main engine. The stage and tooltip keep their original height. */
export function createHeatmapColumnAxis(plot: HTMLElement, frame: HTMLElement) {
  let strip: { engine: ECharts; option: EChartsCoreOption } | undefined;

  function clear() {
    if (!strip) return;
    plot.style.removeProperty('clip-path');
    frame.style.removeProperty('margin-bottom');
    const host = strip.engine.getDom();
    heatmapColumnAxisByDom.delete(plot);
    strip.engine.dispose();
    host.hidden = true;
    strip = undefined;
  }

  function layout(main: ECharts, host: HTMLElement, resolved: EChartsCoreOption) {
    const viewportHeight = host.parentElement?.clientHeight ?? 0;
    const height = main.getHeight();
    const width = main.getWidth();
    const grid = chartGridRect(main);
    const plotBottom = grid ? Math.floor(grid.y + grid.height) : 0;
    const gutter = height - plotBottom;
    if (!viewportHeight || viewportHeight >= height || !width || !grid || !plotBottom || gutter <= 0 || !resolved.xAxis) {
      clear();
      return;
    }

    const option: EChartsCoreOption = {
      animation: false,
      textStyle: resolved.textStyle,
      grid: { left: grid.x, width: grid.width, top: 0, height: 0, outerBoundsMode: 'none' },
      xAxis: resolved.xAxis,
      yAxis: { type: 'category', show: false, data: [''] },
    };
    if (strip?.engine.getDom() !== host) clear();
    const previous = strip;
    let engine: ECharts | undefined = previous?.engine;
    try {
      engine ??= init(host, chartEChartsTheme(plot), { renderer: 'canvas', width, height: gutter, devicePixelRatio: main.getDevicePixelRatio() });
      const resize = width !== engine.getWidth() || gutter !== engine.getHeight();
      if (resize || !sameDrawing(previous?.option, option, { compareFunctions: true })) {
        engine.setOption(option, { notMerge: true, silent: true, lazyUpdate: resize });
        if (resize) engine.resize({ width, height: gutter, silent: true });
        engine.getZr().flush();
      }
    } catch (cause) {
      if (!previous && engine) {
        const zr = engine.getZr();
        // A missing canvas context can make disposal throw before it removes the DOM listeners.
        try { engine.dispose(); } catch { zr.handler.dispose(); }
      }
      clear();
      reportChartUnavailable(cause);
      return;
    }
    strip = { engine, option };
    host.style.height = `${gutter}px`;
    host.hidden = false;
    heatmapColumnAxisByDom.set(plot, host);
    // The sibling takes over exactly the original gutter's space in the scroll content.
    frame.style.marginBottom = `-${gutter}px`;
    plot.style.clipPath = `inset(0 0 ${gutter}px)`;
  }

  return { layout, clear };
}
