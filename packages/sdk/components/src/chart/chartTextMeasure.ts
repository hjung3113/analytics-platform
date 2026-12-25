import { useSyncExternalStore } from 'react';

export type ChartTextFont = {
  fontFamily: string;
  fontSize: number;
  fontWeight: number | 'bold';
  fontStyle?: 'normal' | 'italic' | 'oblique';
};

/** The font in which the page draws the text of an element. */
export function elementTextFont(element: Element): ChartTextFont {
  const { fontFamily, fontSize, fontWeight } = getComputedStyle(element);
  return { fontFamily, fontSize: Number.parseFloat(fontSize) || 12, fontWeight: Number.parseFloat(fontWeight) || (fontWeight === 'bold' ? 'bold' : 400) };
}

/** Answers as `measureChartText` does. */
export type TextWidthOf = (text: string, font: ChartTextFont) => number;

type TextMeasurer = (text: string, font: string) => number;

const GLYPH_WIDTH = 7;
const WIDE_GLYPH_WIDTH = 12;
// Bound the retained text from successive chart datasets while covering repeated labels across ordinary layouts.
const CACHE_LIMIT = 512;
const cache = new Map<string, number>();
let injected: TextMeasurer | undefined;
let context: CanvasRenderingContext2D | null | undefined;

let generation = 0;
const listeners = new Set<() => void>();
let stopWatching: (() => void) | undefined;
type FontState = { fonts: FontFaceSet; status: FontFaceSetLoadStatus; faces: Set<FontFace> | undefined };
let counted: FontState | undefined;

function fontsChanged() {
  cache.clear();
  generation += 1;
  for (const listener of listeners) listener();
}

function readFontState(fonts: FontFaceSet): FontState {
  const faces = typeof fonts.forEach === 'function' ? new Set<FontFace>() : undefined;
  if (faces) fonts.forEach(face => { if (face.status === 'loaded') faces.add(face); });
  return { fonts, status: fonts.status, faces };
}

function countArrival(fonts: FontFaceSet, signal: 'subscribe' | 'loadingdone') {
  const previous = counted;
  if (previous?.fonts !== fonts) return;
  const next = readFontState(fonts);
  const arrived = next.faces
    ? Array.from(next.faces).some(face => !previous.faces?.has(face))
    : signal === 'loadingdone' || (next.status === 'loaded' && previous.status !== 'loaded');
  counted = next;
  if (arrived) fontsChanged();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    const fonts = typeof document === 'undefined' ? undefined : document.fonts;
    if (fonts) {
      let disposed = false;
      const loadingDone = () => countArrival(fonts, 'loadingdone');
      fonts.addEventListener?.('loadingdone', loadingDone);
      if (counted?.fonts !== fonts) {
        if (typeof fonts.forEach === 'function') {
          // A set that lists its faces starts from none counted: faces already loaded count once, below, before this chart's
          // first draw. One comparison (`countArrival`) decides every later signal, so each arrival counts once in any order.
          counted = { fonts, status: fonts.status, faces: new Set() };
        } else {
          // A set that lists no faces (test doubles) keeps the readiness signal: fonts may have settled between the first
          // measurement and this subscription. It cannot tell a replayed subscription from a new one.
          counted = readFontState(fonts);
          if (fonts.status === 'loaded') {
            const initialGeneration = generation;
            void fonts.ready?.then(() => { if (!disposed && initialGeneration === generation) fontsChanged(); });
          }
        }
      }
      // Catch an uncounted arrival before the subscribing chart's first draw (#3658).
      countArrival(fonts, 'subscribe');
      stopWatching = () => {
        disposed = true;
        fonts.removeEventListener?.('loadingdone', loadingDone);
        cache.clear();
      };
    }
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      stopWatching?.();
      stopWatching = undefined;
    }
  };
}

export const getChartFontGeneration = () => generation;
const getServerGeneration = () => 0;
const noSubscription = () => () => {};

export function useChartFontGeneration({ enabled }: { enabled: boolean }) {
  return useSyncExternalStore(enabled ? subscribe : noSubscription, enabled ? getChartFontGeneration : getServerGeneration, getServerGeneration);
}

/** Tests can supply the canvas width for the exact CSS font shorthand. */
export function setChartTextMeasurer(measurer: TextMeasurer | undefined): void {
  injected = measurer;
  cache.clear();
}

/** Width in CSS pixels of the widest line: the renderer draws each line of a text on its own. */
export function measureChartTextLines(text: string, font: ChartTextFont, widthOf: TextWidthOf = measureChartText): number {
  return Math.max(0, ...text.split('\n').map(line => widthOf(line, font)));
}

/** Height in CSS pixels of one drawn line: zrender uses the wide-character width for its default line height. */
export function chartTextLineHeight(font: ChartTextFont, widthOf: TextWidthOf = measureChartText): number {
  return Math.max(font.fontSize, widthOf('国', font));
}

/** Height of a figure as a share of the font size, rounded up from the chart fonts' 0.73. */
const FIGURE_HEIGHT = 0.75;
/** Height in CSS pixels that one drawn line covers: a plain number has nothing below its baseline, so it needs less than its line. */
export function chartTextInkHeight(text: string, font: ChartTextFont, widthOf: TextWidthOf = measureChartText): number {
  return /^[-+−]?[\d.]+$/.test(text) ? font.fontSize * FIGURE_HEIGHT : chartTextLineHeight(font, widthOf);
}

/** Width in CSS pixels of the text in the font used by its drawing style. */
export function measureChartText(text: string, { fontFamily, fontSize, fontWeight, fontStyle }: ChartTextFont): number {
  if (!text) return 0;
  const doc = typeof document === 'undefined' ? undefined : document;
  // Without a FontFaceSet, widths cannot be invalidated when web fonts change.
  const fonts = doc?.fonts;
  const style = fontStyle ? `${fontStyle} ` : '';
  const font = `${style}${fontWeight} ${fontSize}px ${fontFamily}`;
  const key = `${font}\u0000${text}`;
  const settled = fonts?.status === 'loaded';
  const cached = settled && listeners.size > 0 ? cache.get(key) : undefined;
  if (cached !== undefined) return cached;

  let width: number;
  if (injected) width = injected(text, font);
  else {
    // A context that failed once (e.g. jsdom without canvas) is not asked for again.
    if (context === undefined && doc) context = doc.createElement('canvas').getContext('2d');
    // Iteration yields a whole code point. Its first UTF-16 unit exceeds 255 exactly when the point does.
    if (!context) return [...text].reduce((sum, ch) => sum + (ch.charCodeAt(0) > 255 ? WIDE_GLYPH_WIDTH : GLYPH_WIDTH), 0);
    context.font = font;
    width = context.measureText(text).width;
  }
  // The measurement can itself start loading a dynamic font subset.
  if (settled && fonts?.status === 'loaded' && listeners.size > 0) {
    if (cache.size >= CACHE_LIMIT) {
      const oldest = cache.keys().next();
      if (!oldest.done) cache.delete(oldest.value);
    }
    cache.set(key, width);
  }
  return width;
}

export type TextWidths = { pass: () => TextWidthOf };
/**
 * The widths one chart has measured, kept by that chart: however many names it has, and whatever other charts measure, a rebuild with equal
 * texts measures none again. Each rebuild takes its own `pass`; what two in a row did not ask for is forgotten.
 */
export function createTextWidths(): TextWidths {
  let held = new Map<string, number>();
  let heldGeneration = generation;
  return {
    pass: () => {
      const before = heldGeneration === generation ? held : undefined;
      const widths = held = new Map();
      heldGeneration = generation;
      return (text, font) => {
        const key = `${font.fontStyle ?? ''} ${font.fontWeight} ${font.fontSize} ${font.fontFamily}\u0000${text}`;
        const width = widths.get(key) ?? before?.get(key) ?? measureChartText(text, font);
        widths.set(key, width);
        return width;
      };
    },
  };
}
