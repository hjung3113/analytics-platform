import { itemAt } from '../../itemAt';
import type { TimelineChunk, TimelinePlacement } from '../timelineTypes';

export type OverviewChunk = {
  chunk: TimelineChunk;
  placement: TimelinePlacement | undefined;
  colors: Uint8Array | undefined;
};

/** Coverage in fractions of a CSS pixel. Clip at chunk boundaries so carried bars count once. */
export class OverviewPixels {
  readonly #lanes: (Float64Array | undefined)[][];
  readonly #scale: number;

  constructor(readonly width: number, readonly laneCount: number, readonly colorCount: number, readonly domain: readonly [number, number]) {
    this.#scale = width / (domain[1] - domain[0]);
    this.#lanes = Array.from({ length: laneCount }, () => []);
  }

  columnAt(time: number) {
    return (time - this.domain[0]) * this.#scale;
  }

  add({ chunk, placement, colors }: OverviewChunk, from: number, to: number) {
    if (!placement) return;
    const [start, end] = this.domain;
    for (let i = from; i < to; i++) {
      const lane = this.#lanes[itemAt(placement.row, i)];
      if (!lane) continue;
      const bar = 'bar' in placement ? itemAt(placement.bar, i) : i;
      const left = this.columnAt(Math.max(start, chunk.from, itemAt(chunk.start, bar)));
      const right = this.columnAt(Math.min(end, chunk.to, itemAt(chunk.end, bar)));
      if (!(right > left)) continue;
      const index = colors?.[bar] ?? 0;
      const color = index < this.colorCount ? index : 0;
      const coverage = lane[color] ??= new Float64Array(this.width);
      for (let x = Math.floor(left); x < Math.min(this.width, right); x++) {
        coverage[x] = itemAt(coverage, x) + (Math.min(x + 1, right) - Math.max(x, left));
      }
    }
  }

  paint(from: number, to: number, visit: (lane: number, x: number, color: number, opacity: number) => void) {
    for (let row = 0; row < this.laneCount; row++) {
      const lane = itemAt(this.#lanes, row);
      for (let x = from; x < to; x++) {
        let winner = 0, best = 0, total = 0;
        for (let color = 0; color < lane.length; color++) {
          const cover = lane[color]?.[x] ?? 0;
          total += cover;
          if (cover > 0 && cover >= best) { winner = color; best = cover; }
        }
        if (best > 0) visit(row, x, winner, 0.2 + 0.8 * Math.min(1, total));
      }
    }
  }
}
