import { itemAt } from '../../itemAt';
import type { MovingWindow } from './timelineMoving';
import { bandsOf, lineBox, rankedPixel, type Band, type StripFrame } from './timelineStrip';
import { WINDOW_STEPS } from './timelineWindows';

export function createWindowSheets() {
  type Colors = { bars: Uint32Array; ground: number };
  const sameColors = (a: Colors, b: Colors) => a === b
    || (a.ground === b.ground && a.bars.length === b.bars.length && a.bars.every((color, i) => color === b.bars[i]));
  type Sheet = { canvas: HTMLCanvasElement; key: string; colors: Colors };
  type Geometry = { rowHeight: number; scroll: number; dpr: number; rowStretches: StripFrame['rowStretches']; bands: Band[]; key: string };
  type Kept = { geometry?: Geometry; sheets: [Sheet?, Sheet?] };
  const kept = new Map<MovingWindow['records'], Kept>();

  function geometryOf(records: MovingWindow['records'], frame: StripFrame): Geometry {
    const { rowHeight, scroll, dpr, rowStretches } = frame;
    const old = kept.get(records)?.geometry;
    if (old?.rowHeight === rowHeight && old.scroll === scroll && old.dpr === dpr && old.rowStretches === rowStretches) return old;
    const rows = [...records].sort(([a], [b]) => a - b), bands: Band[] = [], keys: string[] = [];
    for (const [row, record] of rows) {
      const rowBands = bandsOf(record.lines.map(({ line, count }) => ({ row, line, count, ...lineBox(frame, row, line, count) })));
      bands.push(...rowBands);
      keys.push(rowBands.map(band => band.lines.join(',')).join('/'));
    }
    return { rowHeight, scroll, dpr, rowStretches, bands, key: keys.join(';') };
  }

  function draw(ctx: CanvasRenderingContext2D, origin: number, strip: StripFrame, windows: readonly MovingWindow[], colors: Colors, from: number, to: number, alpha: boolean) {
    if (from >= to) return;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.beginPath();
    ctx.rect(origin + from, 0, to - from, Math.round(strip.height * strip.dpr));
    ctx.clip();
    for (const { records, left, right, edge } of windows) {
      if (right <= from || left >= to) continue;
      const steps = WINDOW_STEPS + 2 * edge;
      const geometry = geometryOf(records, strip), { bands, key } = geometry, mode = alpha ? 1 : 0;
      const value = kept.get(records) ?? { sheets: [] };
      value.geometry = geometry;
      const pair = value.sheets;
      let sheet = pair[mode];
      if (!sheet || sheet.key !== key || !sameColors(sheet.colors, colors)) {
        const canvas = document.createElement('canvas');
        canvas.width = WINDOW_STEPS;
        canvas.height = bands.length;
        const context = canvas.getContext('2d', { alpha });
        if (!context || !bands.length) continue;
        const image = new ImageData(WINDOW_STEPS, bands.length);
        const out = new Uint32Array(image.data.buffer);
        const palette = colors.bars.slice();
        palette[0] = alpha ? 0 : colors.ground;
        for (const [i, band] of bands.entries()) {
          const record = records.get(band.row);
          if (!record) continue;
          const dest = i * WINDOW_STEPS;
          if (band.lines.length === 1) {
            const start = itemAt(band.lines, 0) * steps + edge;
            for (let x = 0; x < WINDOW_STEPS; x++) out[dest + x] = palette[record.pixels[start + x] ?? 0] ?? 0;
          } else if (record.scores) {
            // Tied ranks carry the same palette index, so a sheet needs no owners.
            for (let x = 0; x < WINDOW_STEPS; x++) {
              const at = rankedPixel(record.pixels, record.scores, steps, band.lines, edge + x);
              out[dest + x] = palette[record.pixels[at] ?? 0] ?? 0;
            }
          }
        }
        context.putImageData(image, 0, 0);
        sheet = { canvas, key, colors };
        pair[mode] = sheet;
      }
      kept.set(records, value);
      for (let i = 0; i < bands.length;) {
        const { top, height } = itemAt(bands, i);
        let next = i, bottom = top;
        do { const band = itemAt(bands, next++); bottom = band.top + band.height; } while (bands[next]?.top === bottom && bands[next]?.height === height);
        ctx.drawImage(sheet.canvas, 0, i, WINDOW_STEPS, next - i, origin + left, top, right - left, bottom - top);
        i = next;
      }
    }
    ctx.restore();
  }

  /** Inspect the cached sheet bands and the source pixels sampled into the shown device columns. */
  function hasBar(windows: readonly MovingWindow[], columns: number, bottom: number) {
    for (const { records, left, right, edge } of windows) {
      const from = Math.max(0, left), to = Math.min(columns, right);
      if (from >= to) continue;
      const bands = kept.get(records)?.geometry?.bands ?? [];
      const steps = WINDOW_STEPS + 2 * edge;
      for (const { row, top, height, lines } of bands) {
        if (height <= 0 || top >= bottom || top + height <= 0) continue;
        const record = records.get(row);
        if (!record) continue;
        for (let x = from; x < to; x++) {
          const source = edge + Math.floor((x + 0.5 - left) * WINDOW_STEPS / (right - left));
          if (lines.some(line => record.pixels[line * steps + source])) return true;
        }
      }
    }
    return false;
  }

  function retain(windows: readonly MovingWindow[]) {
    const visible = new Set(windows.map(window => window.records));
    for (const records of kept.keys()) if (!visible.has(records)) kept.delete(records);
  }
  return { draw, hasBar, retain, clear: () => kept.clear() };
}
