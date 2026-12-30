import { inPlot, plotEnd, timelineX, type TimelineFrame } from './timelineHost';
import type { RowStretches } from './timelineStrip';

export function drawRowStretches(
  ctx: CanvasRenderingContext2D, frame: TimelineFrame, rowHeight: number, band: number, spans: RowStretches,
  font: string, text: string, line: string,
) {
  const { gutter, scroll, height } = frame, edge = plotEnd(frame);
  const x = timelineX(frame);
  inPlot(ctx, frame, () => {
    ctx.font = font;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillStyle = text;
    ctx.strokeStyle = line;
    ctx.lineWidth = 1;
    for (let row = Math.floor(scroll / rowHeight); row * rowHeight < scroll + height; row++) {
      const y = row * rowHeight - scroll + band;
      if (y <= 0) continue;
      let occupied = gutter;
      for (const span of spans.get(row) ?? []) {
        const left = Math.max(gutter, x(span.from));
        const right = Math.min(edge, x(span.to));
        if (!Number.isFinite(left) || !Number.isFinite(right) || right - left < 4) continue;
        ctx.beginPath();
        ctx.moveTo(left, y);
        ctx.lineTo(left, y - 2);
        ctx.lineTo(right, y - 2);
        ctx.lineTo(right, y);
        ctx.stroke();
        const center = (left + right) / 2;
        const half = ctx.measureText(span.text).width / 2;
        if (right - left < 2 * half + 4 || center - half < occupied) continue;
        ctx.fillText(span.text, center, y - 2);
        occupied = center + half + 4;
      }
    }
  });
}
