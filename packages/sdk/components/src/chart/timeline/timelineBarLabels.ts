import type { ThemeColorToken } from '@ap/ui/theme';
import { labelFitsSegment } from '../chartTextFit';
import { segmentLabelInk } from '../chartValueLabels';
import { NAME_PITCH } from './timelineFit';
import { winningPixel, type Strip } from './timelineStrip';

export function timelineBarLabelPainter() {
  const measured = new Map<string, { width: number; height: number }>();
  let font = '';
  let styled: { palette: Strip['paint']['palette']; pixels: Uint32Array; ink: string[] } | undefined;
  return {
    restyle() { measured.clear(); styled = undefined; },
    draw(
      ctx: CanvasRenderingContext2D, strip: Strip, names: readonly (string | undefined)[], origin: number,
      pixels: Uint32Array, nextFont: string, color: (name: ThemeColorToken) => string,
    ) {
      const { frame: { dpr, height, rowHeight }, width, bands, owners, pixels: fills, paint: { palette } } = strip;
      if (rowHeight < NAME_PITCH || !names.some(Boolean)) return;
      if (font !== nextFont) { font = nextFont; measured.clear(); }
      if (styled?.palette !== palette || styled.pixels !== pixels) {
        const channels = new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength);
        styled = { palette, pixels, ink: palette.map(({ colorToken }, i) => {
          const rgb = (i + 1) * 4;
          return segmentLabelInk(`rgb(${channels[rgb]},${channels[rgb + 1]},${channels[rgb + 2]})`, colorToken, color);
        }) };
      }
      ctx.save();
      ctx.font = font;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      let row = -1;
      const written = new Set<number>();
      for (const band of bands) {
        const top = Math.max(0, band.top), bottom = Math.min(height * dpr, band.top + band.height);
        const high = (bottom - top) / dpr;
        if (high < NAME_PITCH) continue;
        if (band.row !== row) { row = band.row; written.clear(); }
        const offset = (band.lines[0] ?? 0) * width;
        const at = band.lines.length === 1 ? (x: number) => offset + x : (x: number) => winningPixel(strip, band, x);
        // Only a contiguous run of the same painted bar can own a whole label.
        for (let from = 0; from < width;) {
          const first = at(from), fill = fills[first] ?? 0, owner = owners[first] ?? -1;
          let to = from + 1;
          for (; to < width; to++) {
            const next = at(to);
            if ((fills[next] ?? 0) !== fill || (fill && owners[next] !== owner)) break;
          }
          const text = fill && names[fill - 1], wide = (to - from) / dpr;
          if (text && !written.has(owner)) {
            let size = measured.get(text);
            if (!size) {
              const metrics = ctx.measureText(text);
              size = {
                width: Math.max(metrics.width, 2 * (metrics.actualBoundingBoxLeft || 0), 2 * (metrics.actualBoundingBoxRight || 0)),
                height: Math.max(NAME_PITCH, 2 * (metrics.actualBoundingBoxAscent || 0) + 2, 2 * (metrics.actualBoundingBoxDescent || 0) + 2),
              };
              measured.set(text, size);
            }
            if (labelFitsSegment(size, { width: wide, height: high })) {
              ctx.fillStyle = styled.ink[fill - 1] ?? '';
              ctx.fillText(text, (origin + (from + to) / 2) / dpr, (top + bottom) / (2 * dpr));
              written.add(owner);
            }
          }
          from = to;
        }
      }
      ctx.restore();
    },
  };
}
