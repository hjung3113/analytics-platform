import * as echarts from 'echarts/core';

/** The ideograph the engine measures for a font's line height. It is full width, so its advance is the font size. */
const LINE_HEIGHT_GLYPH = '国';
let installed = false;

/**
 * Answers the engine's line-height probe from the font size. The app's fonts carry no ideographs, so measuring one makes the
 * browser search the system fonts, once per font and again after each web font arrives. All other text is measured as before.
 * Without a 2d context the engine keeps its own estimate.
 */
export function installChartEngineText(): void {
  if (installed || typeof CanvasRenderingContext2D === 'undefined' || !('setPlatformAPI' in echarts)) return;
  const context = document.createElement('canvas').getContext('2d');
  if (!(context instanceof CanvasRenderingContext2D)) return;
  installed = true;
  let current: string | undefined;
  echarts.setPlatformAPI({
    measureText(text, font = '12px sans-serif') {
      if (text === LINE_HEIGHT_GLYPH) {
        const size = /(\d*\.?\d+)px/.exec(font)?.[1];
        if (size) return { width: Number(size) };
      }
      if (current !== font) { context.font = font; current = font; }
      return context.measureText(text);
    },
  });
}
