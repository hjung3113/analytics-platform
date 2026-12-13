export type RangeGrip = 'sweep' | 'start' | 'end' | 'band';
export type RangeIndices = readonly [number, number];

const SETTLE_MS = 440;
const PROJECTION_MS = 80;
export const RANGE_RELEASE = { duration: SETTLE_MS, rest: 95, maxSpeed: 1.8 } as const;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

export function changeRange(grip: RangeGrip, [start, end]: RangeIndices, anchor: number, position: number, count: number): RangeIndices {
  const point = clamp(position, 0, count - 1);
  switch (grip) {
    case 'sweep': return [Math.min(anchor, point), Math.max(anchor, point)];
    case 'start': return [Math.min(point, end), end];
    case 'end': return [start, Math.max(point, start)];
    case 'band': {
      const width = end - start;
      const left = clamp(start + position - anchor, 0, count - 1 - width);
      return [left, left + width];
    }
  }
}

export function settleRange(grip: RangeGrip, initial: RangeIndices, anchor: number, position: number, count: number, velocity: number): RangeIndices {
  const target = grip === 'band' ? position + velocity * PROJECTION_MS : position;
  const [start, end] = changeRange(grip, initial, anchor, target, count);
  return [Math.round(start), Math.round(end)];
}

// Unit mass, with time in seconds and incoming velocity in categories per millisecond.
export function springRange(from: number, to: number, velocity: number, elapsed: number) {
  if (elapsed >= SETTLE_MS) return to;
  const time = elapsed / 1000;
  const decay = 31 / 2;
  const frequency = Math.sqrt(430 - decay ** 2);
  const distance = from - to;
  return to + Math.exp(-decay * time) * (distance * Math.cos(frequency * time)
    + (velocity * 1000 + decay * distance) / frequency * Math.sin(frequency * time));
}
