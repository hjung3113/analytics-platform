export type RangeGrip = 'sweep' | 'start' | 'end' | 'band';
export type RangeIndices = readonly [number, number];

const SETTLE_MS = 250;
const DAMPING = 48;
// Critical damping at unit mass (stiffness 576).
const DECAY = DAMPING / 2;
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

export function settleRange(grip: RangeGrip, initial: RangeIndices, anchor: number, position: number, count: number): RangeIndices {
  const [start, end] = changeRange(grip, initial, anchor, position, count);
  return [Math.round(start), Math.round(end)];
}

// Unit mass, with time in seconds and incoming velocity in categories per millisecond.
export function springRange(from: number, to: number, velocity: number, elapsed: number) {
  if (elapsed >= SETTLE_MS) return to;
  const time = elapsed / 1000;
  const distance = from - to;
  return to + Math.exp(-DECAY * time) * (distance + (velocity * 1000 + DECAY * distance) * time);
}
