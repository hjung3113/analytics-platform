import { useSyncExternalStore } from 'react';

export type ChartTextFont = {
  fontFamily: string;
  fontSize: number;
  fontWeight: number | 'bold';
};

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

function fontsChanged() {
  cache.clear();
  generation += 1;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    const fonts = typeof document === 'undefined' ? undefined : document.fonts;
    if (fonts) {
      const initialGeneration = generation;
      let disposed = false;
      // Readiness also covers fonts that settled between the first measurement and this subscription.
      void fonts.ready?.then(() => { if (!disposed && initialGeneration === generation) fontsChanged(); });
      fonts.addEventListener?.('loadingdone', fontsChanged);
      stopWatching = () => {
        disposed = true;
        fonts.removeEventListener?.('loadingdone', fontsChanged);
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

/** Width in CSS pixels of the text in the font used by its drawing style. */
export function measureChartText(text: string, { fontFamily, fontSize, fontWeight }: ChartTextFont): number {
  if (!text) return 0;
  const doc = typeof document === 'undefined' ? undefined : document;
  // Without a FontFaceSet, widths cannot be invalidated when web fonts change.
  const fonts = doc?.fonts;
  const font = `${fontWeight} ${fontSize}px ${fontFamily}`;
  const key = `${font}\u0000${text}`;
  const settled = fonts?.status === 'loaded';
  const cached = settled && listeners.size > 0 ? cache.get(key) : undefined;
  if (cached !== undefined) return cached;

  let width: number;
  if (injected) width = injected(text, font);
  else {
    // A context that failed once (e.g. jsdom without canvas) is not asked for again.
    if (context === undefined && doc) context = doc.createElement('canvas').getContext('2d');
    if (!context) return [...text].reduce((sum, ch) => sum + (ch.codePointAt(0)! > 255 ? WIDE_GLYPH_WIDTH : GLYPH_WIDTH), 0);
    context.font = font;
    width = context.measureText(text).width;
  }
  // The measurement can itself start loading a dynamic font subset.
  if (settled && fonts?.status === 'loaded' && listeners.size > 0) {
    if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value!);
    cache.set(key, width);
  }
  return width;
}
