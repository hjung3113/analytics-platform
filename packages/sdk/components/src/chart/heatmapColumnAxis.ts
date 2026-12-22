import { init, type ECharts, type EChartsCoreOption } from 'echarts/core';
import { reportChartUnavailable } from './ChartUnavailable';
import { isOptionObject, sameDrawing } from './chartDrawing';
import { chartEChartsTheme } from './chartMarks';
import { getChartFontGeneration } from './chartTextMeasure';
import { repaintText } from './chartMotion';
import { chartGridRect } from './heatmapGridContext';

const fitsOwnLabels = (axis: unknown) => isOptionObject(axis) && isOptionObject(axis.axisLabel) && typeof axis.axisLabel.interval === 'function';

/** Owns the axis renderer for one main engine. The stage and tooltip keep their original height. */
export function createHeatmapColumnAxis(plot: HTMLElement, frame: HTMLElement) {
  let strip: { host: HTMLElement; canvas: HTMLCanvasElement; engine: ECharts; option?: EChartsCoreOption; fontGeneration?: number } | undefined;
  const failedHosts = new WeakSet<HTMLElement>();

  function clear() {
    if (!strip) return;
    const { host, canvas, engine } = strip;
    strip = undefined;
    plot.style.removeProperty('clip-path');
    frame.style.removeProperty('margin-bottom');
    host.hidden = true;
    try {
      engine.dispose();
    } catch (cause) {
      reportChartUnavailable(cause);
    } finally {
      canvas.remove();
    }
  }

  function layout(main: ECharts, host: HTMLElement, resolved: EChartsCoreOption) {
    if (strip?.host !== host) clear();
    if (failedHosts.has(host)) return;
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
    let canvas = strip?.canvas;
    try {
      if (!strip) {
        canvas = host.ownerDocument.createElement('canvas');
        host.appendChild(canvas);
        // Give ECharts the exact canvas we checked. A null context would also break disposal before ECharts unregisters the engine.
        if (!canvas.getContext('2d')) throw new Error('Heatmap column axis requires a 2D canvas context');
        canvas.style.display = 'block';
        canvas.style.width = `${width}px`;
        canvas.style.height = `${gutter}px`;
        const engine = init(canvas, chartEChartsTheme(plot), { renderer: 'canvas', width, height: gutter, devicePixelRatio: main.getDevicePixelRatio() });
        strip = { host, canvas, engine };
      }
      const { engine } = strip;
      const resize = width !== engine.getWidth() || gutter !== engine.getHeight();
      // Time columns fit their labels to the font as they are laid out, so an arrived font lays them out again.
      const fontGeneration = getChartFontGeneration();
      const refit = fitsOwnLabels(resolved.xAxis) && strip.fontGeneration !== fontGeneration;
      if (resize || refit || !sameDrawing(strip.option, option, { compareFunctions: true })) {
        engine.setOption(option, { notMerge: true, silent: true, lazyUpdate: resize });
        if (resize) engine.resize({ width, height: gutter, silent: true });
        engine.getZr().flush();
        strip.option = option;
        strip.fontGeneration = fontGeneration;
      }
    } catch (cause) {
      failedHosts.add(host);
      if (strip) clear();
      else canvas?.remove();
      reportChartUnavailable(cause);
      return;
    }
    host.style.height = `${gutter}px`;
    host.hidden = false;
    // The sibling takes over exactly the original gutter's space in the scroll content.
    frame.style.marginBottom = `-${gutter}px`;
    plot.style.clipPath = `inset(0 0 ${gutter}px)`;
  }

  return { layout, clear, repaintText: () => { if (strip) repaintText(strip.engine); } };
}
