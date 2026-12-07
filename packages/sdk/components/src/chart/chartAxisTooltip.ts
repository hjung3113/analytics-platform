import type { ECharts, Model, SeriesModel } from 'echarts/core';
import type { BarSeriesOption } from 'echarts/charts';
import { CHART_TOOLTIP_FIT } from './EChart';
import { cutTooltipLines, type TooltipLine } from './chartTooltipRows';
import { itemAt } from '../itemAt';

type Pixel = readonly [number, number];
type PlottedPoint = { seriesIndex: number; dataIndex: number; category: string | number; value: number };
export type AxisTooltipRow = TooltipLine & { point?: PlottedPoint };
type FitOptions = { horizontal: boolean; header?: string; fixed: readonly string[]; summary: (omitted: number) => string };
export type AxisTooltip = {
  fit: (rows: readonly AxisTooltipRow[], options: FitOptions) => string[];
  position: (pointer: Pixel, size: Pixel, tooltip: HTMLElement) => Pixel;
};

/** ECharts exposes its runtime model, but the public TypeScript interface makes getModel private. */
function chartModel(instance: ECharts) {
  return (instance as unknown as { getModel?: () => {
    getComponent: (type: 'tooltip') => Model | undefined;
    getSeriesByIndex: (index: number) => SeriesModel | undefined;
  } }).getModel?.();
}

type ValueExtent = readonly [start: number, end: number];

function valueExtent(instance: ECharts, point: PlottedPoint, horizontal: boolean): ValueExtent | undefined {
  const { seriesIndex, dataIndex, category } = point;
  const series = chartModel(instance)?.getSeriesByIndex(seriesIndex);
  const data = series?.getData();
  const index = data?.indexOfRawIndex(dataIndex) ?? -1;
  if (horizontal && series?.subType === 'bar' && (series as SeriesModel<BarSeriesOption>).get('stack') && index >= 0) {
    const bar = data?.getItemLayout(index) as { x: number; width: number } | undefined;
    if (bar && Number.isFinite(bar.x) && Number.isFinite(bar.width)) {
      const end = bar.x + bar.width;
      return [Math.min(bar.x, end), Math.max(bar.x, end)];
    }
  }
  const stacked = data?.getCalculationInfo('stackResultDimension');
  // The engine handles stack strategy, signs, missing points and zoom. Read the same cumulative value its layout uses.
  const value = data && stacked ? Number(data.get(stacked, index)) : point.value;
  if (!Number.isFinite(value)) return undefined;
  const pixels = instance.convertToPixel({ seriesIndex }, horizontal ? [value, category] : [category, value]);
  const pixel = pixels ? itemAt(pixels, horizontal ? 0 : 1) : undefined;
  return typeof pixel === 'number' && Number.isFinite(pixel) ? [pixel, pixel] : undefined;
}

function nearest(extents: readonly (ValueExtent | undefined)[], coordinate: number | undefined) {
  if (coordinate === undefined) return undefined;
  let index: number | undefined;
  let distance = Infinity;
  extents.forEach((extent, candidate) => {
    if (!extent) return;
    const [start, end] = extent;
    const next = Math.max(start - coordinate, coordinate - end, 0);
    if (next < distance) {
      index = candidate;
      distance = next;
    }
  });
  return index;
}

/** Same font, box and wrap rules as the ECharts 6.1 HTML tooltip (TooltipHTMLContent.assembleCssText). */
function tooltipProbe(root: HTMLElement, model: Model, width: number) {
  const probe = root.ownerDocument.createElement('div');
  const text = model.getModel('textStyle');
  // ECharts' HTML default when padding is unset (tooltipMarkup.getPaddingFromTooltipModel).
  const padding = model.get('padding') ?? 10;
  const border = model.get('borderWidth');
  probe.dataset.chartTooltipProbe = '';
  probe.style.cssText = `position:absolute;left:0;top:0;visibility:hidden;pointer-events:none;border:${border}px solid transparent;${CHART_TOOLTIP_FIT.extraCssText}`;
  probe.style.padding = (Array.isArray(padding) ? padding : [padding]).map(value => `${value}px`).join(' ');
  probe.style.font = text.getFont();
  probe.style.lineHeight = `${text.get('lineHeight') ?? Math.round(text.get('fontSize') * 3 / 2)}px`;
  probe.style.maxWidth = `${width}px`;
  root.append(probe);
  return probe;
}

type Hover = { width: number; height: number; pin?: { axis: 0 | 1; extents: (ValueExtent | undefined)[]; index: number | undefined } };

/**
 * HTML elements laid out as atomic inline boxes while `display` computes to `inline`: an inline fieldset (HTML §15.3.12)
 * and an inline button (HTML §15.5.3–15.5.4) behave as inline-block.
 */
const ATOMIC_INLINE_ELEMENTS: ReadonlySet<string> = new Set(['fieldset', 'button']);
const HTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';

/** CSS Containment §3.4 exempts boxless elements, non-atomic inline boxes and internal table/ruby boxes (except table cells). */
function supportsPaintContainment(element: Element, display: string): boolean {
  if (display === 'none' || display === 'contents') return false;
  if (/^inline(?: flow)?(?: list-item)?$/.test(display)) return element.namespaceURI === HTML_NAMESPACE && ATOMIC_INLINE_ELEMENTS.has(element.localName);
  if (display === 'ruby' || display === 'inline ruby') return false;
  if (/^table-(?:row(?:-group)?|column(?:-group)?|header-group|footer-group)$/.test(display)) return false;
  return !display.startsWith('ruby-');
}

/** Coordinates are relative to the chart. Overflow clips per axis and paint containment clips both axes. */
function visibleChartBox(instance: ECharts) {
  const root = instance.getDom();
  const { left: rootLeft, top: rootTop } = root.getBoundingClientRect();
  const view = root.ownerDocument.defaultView;
  let left = 0;
  let top = 0;
  let right = instance.getWidth();
  let bottom = instance.getHeight();
  for (let node = root.parentElement; node && view; node = node.parentElement) {
    const { clientHeight, clientWidth } = node;
    if (!clientHeight && !clientWidth && !node.getClientRects().length) continue;
    const rect = node.getBoundingClientRect();
    const viewportLeft = rect.left + node.clientLeft - rootLeft;
    const viewportTop = rect.top + node.clientTop - rootTop;
    const viewportRight = viewportLeft + clientWidth;
    const viewportBottom = viewportTop + clientHeight;
    const crossesX = viewportLeft > left || viewportRight < right;
    const crossesY = viewportTop > top || viewportBottom < bottom;
    if (!crossesX && !crossesY) continue;
    const style = view.getComputedStyle(node);
    const clipsPaint = (style.contain === 'strict' || style.contain === 'content' || /\bpaint\b/.test(style.contain))
      && supportsPaintContainment(node, style.display);
    const overflowX = style.overflowX || style.overflow;
    const overflowY = style.overflowY || style.overflow;
    if (crossesX && (clipsPaint || (overflowX && overflowX !== 'visible'))) {
      left = Math.max(left, viewportLeft);
      right = Math.min(right, viewportRight);
    }
    if (crossesY && (clipsPaint || (overflowY && overflowY !== 'visible'))) {
      top = Math.max(top, viewportTop);
      bottom = Math.min(bottom, viewportBottom);
    }
  }
  return { left, top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
}

/** Install before the first setOption, so the pointer and cache invalidation precede ECharts' tooltip listener. */
export function trackAxisTooltip(instance: ECharts): AxisTooltip | undefined {
  const zr = instance.getZr?.();
  if (!zr?.on || !instance.getDom) return undefined;
  let pointer: Pixel | undefined;
  let hover: Hover | undefined;

  zr.on('mousemove', event => {
    pointer = [event.offsetX, event.offsetY];
    if (!hover) return;
    const { pin } = hover;
    const { width, height } = visibleChartBox(instance);
    if ((pin && nearest(pin.extents, pointer[pin.axis]) !== pin.index) || height !== hover.height || width !== hover.width) {
      // hideTip clears TooltipView's axis-data cache. The rest of this same mousemove shows the current tip.
      instance.dispatchAction({ type: 'hideTip', escapeConnect: true });
      hover = undefined;
    }
  });
  zr.on('globalout', () => { pointer = undefined; hover = undefined; });

  return {
    fit(rows, { horizontal, header, summary, fixed }) {
      const model = instance.isDisposed() ? undefined : chartModel(instance)?.getComponent('tooltip');
      if (!model) return [...(header === undefined ? [] : [header]), ...rows.map(row => row.html), ...fixed];
      const { width, height } = visibleChartBox(instance);
      const current: Hover = { width, height };
      hover = current;
      const probe = tooltipProbe(instance.getDom(), model, width);
      try {
        return cutTooltipLines(rows, {
          header,
          fixed,
          summary,
          fits(lines) {
            probe.innerHTML = lines.join('<br/>');
            return probe.offsetHeight <= height;
          },
          pin() {
            const axis = horizontal ? 0 : 1;
            const extents = rows.map(row => row.point ? valueExtent(instance, row.point, horizontal) : undefined);
            const index = nearest(extents, pointer?.[axis]);
            current.pin = { axis, extents, index };
            return index;
          },
        });
      } finally {
        probe.remove();
      }
    },
    position([x, y], [width, height], tooltip) {
      if (instance.isDisposed()) return [x, y];
      const { left, top, width: visibleWidth, height: visibleHeight } = visibleChartBox(instance);
      const maxWidth = visibleWidth < instance.getWidth() ? `${visibleWidth}px` : '100%';
      if (tooltip.style.maxWidth !== maxWidth) {
        tooltip.style.maxWidth = maxWidth;
        width = tooltip.offsetWidth;
        height = tooltip.offsetHeight;
      }
      const right = left + visibleWidth;
      const bottom = top + visibleHeight;
      // Match ECharts' pointer gap and side flip within the visible chart.
      const gap = 20;
      const nextX = x + width + gap + 2 > right ? x - width - gap : x + gap;
      const nextY = y + height + gap > bottom ? y - height - gap : y + gap;
      return [Math.max(left, Math.min(nextX, right - width)), Math.max(top, Math.min(nextY, bottom - height))];
    },
  };
}
