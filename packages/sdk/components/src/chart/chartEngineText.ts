import * as echarts from 'echarts/core';

/** The ideograph the engine measures once per font. The result is the font's line height and its width estimate for every non-ASCII character. */
const WIDE_GLYPH = '国';
let installed = false;

/**
 * Measures the engine's wide glyph once per font family and scales it to the other sizes and weights. The app's fonts carry no
 * ideographs, so each measurement makes the browser search the system fonts for one, and an ideograph's advance follows the font size
 * at every weight. All other text is measured as before. Without a 2d context the engine keeps its own estimate.
 */
export function installChartEngineText(): void {
  if (installed || typeof CanvasRenderingContext2D === 'undefined' || !('setPlatformAPI' in echarts)) return;
  const context = document.createElement('canvas').getContext('2d');
  if (!(context instanceof CanvasRenderingContext2D)) return;
  installed = true;
  let current: string | undefined;
  const advance = new Map<string, number>();
  echarts.setPlatformAPI({
    measureText(text, font = '12px sans-serif') {
      const [, px, family] = (text === WIDE_GLYPH && /(\d*\.?\d+)px\s+(.+)$/.exec(font)) || [];
      const size = Number(px);
      const known = family === undefined ? undefined : advance.get(family);
      if (known !== undefined) return { width: known * size };
      const measured = family === undefined ? font : `${px}px ${family}`;
      if (current !== measured) { context.font = measured; current = measured; }
      const result = context.measureText(text);
      if (family !== undefined && size > 0) advance.set(family, result.width / size);
      return result;
    },
  });
}
