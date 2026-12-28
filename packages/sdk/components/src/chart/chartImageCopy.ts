import type { ECharts } from 'echarts/core';
import { formatText, type Lang } from '@ap/kernel';
import { readColorToken } from '@ap/ui/theme';
import { CHART_MESSAGES } from './messages';
import { downloadBlob } from '../table/download';
import { chartAxisTextStyle, rowAxisFont } from './chartMarks';
import { wrapText } from './chartTextFit';
import { chartTextLineHeight } from './chartTextMeasure';
import { chartTheme } from './EChart';
import { look as lookLaneScroll } from './laneTimelineRenderer';
import type { TimelineFrame } from './timeline/timelineHost';

export type ImageCopyOutcome = 'copied' | 'downloaded' | 'failed';

/** Same feature detection as the table's row copy (`table/useTableTransfer.ts`): never `.catch` on a missing `navigator.clipboard`, which is undefined in an insecure context (in-house HTTP). */
function asyncClipboard(): boolean {
  return typeof window !== 'undefined' && window.isSecureContext && typeof navigator.clipboard?.write === 'function' && typeof ClipboardItem !== 'undefined';
}

/**
 * Copies a PNG. Must run synchronously inside the click: `produce` is called there, and the clipboard write starts there with a promised blob.
 * No secure clipboard, or a rejected write: the same PNG is downloaded as `fileName`. `'failed'` = neither worked.
 */
export function copyChartImage(produce: () => Blob | Promise<Blob>, fileName: string): Promise<ImageCopyOutcome> {
  let blob: Promise<Blob>;
  try { blob = Promise.resolve(produce()); } catch { return Promise.resolve('failed'); }
  blob.catch(() => {}); // observed below; avoids an unhandled rejection while the write is pending
  const download = async (): Promise<ImageCopyOutcome> => {
    try { downloadBlob(await blob, fileName); return 'downloaded'; } catch { return 'failed'; }
  };
  if (!asyncClipboard()) return download();
  let write: Promise<void>;
  try { write = navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]); } catch { return download(); }
  return write.then<ImageCopyOutcome, ImageCopyOutcome>(() => 'copied', download);
}

const IMAGE_COPY_KEY = {
  copied: 'chartImageCopied',
  downloaded: 'chartImageDownloaded',
  failed: 'chartImageFailed',
} as const satisfies Record<ImageCopyOutcome, keyof typeof CHART_MESSAGES>;

export function imageCopyText(outcome: ImageCopyOutcome, lang: Lang): string {
  return formatText(CHART_MESSAGES[IMAGE_COPY_KEY[outcome]], lang);
}

const blobToDataUrl = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(new Error('unreadable image'));
  reader.readAsDataURL(blob);
});

/** How long a finished `print()` call keeps blocking the next print when the browser never reports `afterprint`. */
const PRINT_GUARD_MS = 60_000;
let printBusyUntil = 0;

export function imagePrintFailedText(lang: Lang): string {
  return formatText(CHART_MESSAGES.chartPrintFailed, lang);
}

/**
 * Prints one PNG under its title from a hidden iframe, so the page itself needs no print stylesheet. The image goes in as `data:` because the
 * production CSP's `img-src` has no `blob:`; the title is set as text, never markup. `afterprint` removes the frame. A browser that never fires it
 * leaves one hidden frame, which the first print after `PRINT_GUARD_MS` replaces. One print at a time across all charts: a request while another is
 * capturing or its print UI may be open is ignored, because some browsers return from `print()` with the UI still open and removing the frame would
 * cancel it. `false` = a request that was not ignored sent nothing to print.
 */
export async function printChartImage(produce: () => Blob | Promise<Blob>, title: string): Promise<boolean> {
  if (Date.now() < printBusyUntil) return true;
  printBusyUntil = Infinity;
  document.querySelectorAll('iframe[data-chart-print]').forEach(old => old.remove());
  let frame: HTMLIFrameElement | null = null;
  try {
    const src = await blobToDataUrl(await produce());
    const created = document.createElement('iframe');
    frame = created;
    created.dataset.chartPrint = ''; created.setAttribute('aria-hidden', 'true'); created.tabIndex = -1;
    created.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
    document.body.append(created);
    const win = created.contentWindow; const doc = created.contentDocument;
    if (!win || !doc) throw new Error('no print frame');
    const heading = doc.createElement('h1');
    heading.textContent = title; heading.style.cssText = 'font:600 14px sans-serif;margin:0 0 8px';
    const image = doc.createElement('img');
    image.alt = title; image.style.cssText = 'display:block;max-width:100%;max-height:90vh';
    doc.body.append(heading, image);
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve(); image.onerror = () => reject(new Error('image failed'));
      image.src = src;
    });
    win.addEventListener('afterprint', () => { created.remove(); printBusyUntil = 0; }, { once: true });
    win.focus(); win.print();
    if (created.isConnected) printBusyUntil = Date.now() + PRINT_GUARD_MS;
    return true;
  } catch {
    frame?.remove();
    printBusyUntil = 0;
    return false;
  }
}

/** `data:` URL to Blob without `fetch`: a CSP may block `data:` fetches. */
export function dataUrlToBlob(dataUrl: string): Blob {
  const comma = dataUrl.indexOf(',');
  const head = dataUrl.slice(5, comma);
  const type = head.split(';')[0] || 'image/png';
  const body = dataUrl.slice(comma + 1);
  if (!head.endsWith(';base64')) return new Blob([decodeURIComponent(body)], { type });
  const bytes = atob(body);
  const out = new Uint8Array(bytes.length);
  for (let n = 0; n < bytes.length; n++) out[n] = bytes.charCodeAt(n);
  return new Blob([out], { type });
}

const IMAGE_RATIO = 2;
/** The unit line over the picture, in CSS px: the row that one line takes and its distance from the left edge. */
const UNIT_ROW = { height: 24, left: 16 } as const;
/** From one line of it to the next, as a multiple of the height of the letters. */
const UNIT_LINE_HEIGHT = 1.3;

/** The chart as PNG at 2× on the current surface colour; the toolbox is left out. `unitLine` says the units that the canvas does not, and is painted over the plot. */
export function echartImageBlob(instance: ECharts | null): Blob;
export function echartImageBlob(instance: ECharts | null, unitLine: string): Blob | Promise<Blob>;
export function echartImageBlob(instance: ECharts | null, unitLine = ''): Blob | Promise<Blob> {
  if (!instance || instance.isDisposed?.()) throw new Error('chart is not ready');
  const backgroundColor = readColorToken('surface-card');
  if (!unitLine) return dataUrlToBlob(instance.getDataURL({ type: 'png', pixelRatio: IMAGE_RATIO, backgroundColor, excludeComponents: ['toolbox'] }));
  // The chart's own canvas, so no picture is decoded again, and its text, colours and font are read in the same step as the plot.
  const plot = instance.renderToCanvas({ pixelRatio: IMAGE_RATIO, backgroundColor });
  return canvasBlob(withUnitLine(plot, unitLine, backgroundColor));
}

function withUnitLine(plot: HTMLCanvasElement, text: string, backgroundColor: string): HTMLCanvasElement {
  const font = rowAxisFont();
  const lines = wrapText(text, plot.width / IMAGE_RATIO - 2 * UNIT_ROW.left, font);
  const lineHeight = Math.ceil(chartTextLineHeight(font) * UNIT_LINE_HEIGHT);
  const row = (UNIT_ROW.height + (lines.length - 1) * lineHeight) * IMAGE_RATIO;
  const out = document.createElement('canvas');
  out.width = plot.width; out.height = plot.height + row;
  const ctx = out.getContext('2d');
  if (!ctx) throw new Error('no canvas context');
  ctx.fillStyle = backgroundColor; ctx.fillRect(0, 0, out.width, out.height);
  ctx.font = `${font.fontWeight} ${font.fontSize * IMAGE_RATIO}px ${font.fontFamily}`;
  ctx.fillStyle = chartAxisTextStyle().color; ctx.textBaseline = 'middle';
  lines.forEach((line, i) => { ctx.fillText(line, UNIT_ROW.left * IMAGE_RATIO, (UNIT_ROW.height / 2 + i * lineHeight) * IMAGE_RATIO); });
  ctx.drawImage(plot, 0, row);
  return out;
}

const canvasBlob = (canvas: HTMLCanvasElement) => new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error('empty canvas'))), 'image/png'));

/**
 * Layer the visible canvases on the surface colour, then paint the fitted names in the gutter.
 * A mounted timeline supplies the frame that painted the bars. Standalone canvas composition
 * can supply its own matching scroll element.
 */
export function laneImageBlob(parts: {
  axis: HTMLCanvasElement | null; plot: HTMLCanvasElement | null; overlay?: HTMLCanvasElement | null;
  labels: HTMLElement | null; names: readonly string[];
} & ({ frame: Pick<TimelineFrame, 'scroll' | 'height' | 'ratio'> | undefined } | { scroll: HTMLElement | null })): Promise<Blob> {
  const { axis, plot, overlay, labels, names } = parts;
  if (!axis || !plot || ('frame' in parts && !parts.frame)) return Promise.reject(new Error('timeline is not ready'));
  const out = document.createElement('canvas');
  out.width = Math.max(axis.width, plot.width); out.height = axis.height + plot.height;
  const ctx = out.getContext('2d');
  if (!ctx) return Promise.reject(new Error('no canvas context'));
  ctx.fillStyle = readColorToken('surface-card'); ctx.fillRect(0, 0, out.width, out.height);
  ctx.drawImage(axis, 0, 0); ctx.drawImage(plot, 0, axis.height);
  if (overlay) ctx.drawImage(overlay, 0, axis.height); // selection layer; transient hover is never drawn on a canvas
  const viewport = 'frame' in parts ? parts.frame : parts.scroll && {
    scroll: lookLaneScroll(parts.scroll), height: parts.scroll.clientHeight,
    ratio: plot.clientWidth ? plot.width / plot.clientWidth : 1,
  };
  if (labels && viewport) {
    const { scroll: offset, height, ratio } = viewport;
    const style = getComputedStyle(labels);
    // The scroller clips a partly visible row on screen; the copy must not spill it into the axis strip.
    ctx.save(); ctx.beginPath(); ctx.rect(0, axis.height, out.width, Math.min(plot.height, height * ratio)); ctx.clip();
    ctx.fillStyle = chartTheme().axisLabel.color; ctx.font = `${12 * ratio}px ${style.fontFamily}`; ctx.textBaseline = 'middle';
    for (const [row, cell] of (Array.from(labels.children) as HTMLElement[]).entries()) {
      const top = cell.offsetTop - offset;
      if (top + cell.offsetHeight < 0 || top > height) continue;
      ctx.fillText(names[row] ?? '', 8 * ratio, axis.height + (top + cell.offsetHeight / 2) * ratio);
    }
    ctx.restore();
  }
  return canvasBlob(out);
}
