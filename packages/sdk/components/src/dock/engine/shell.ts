export type Edge = 'left' | 'right' | 'top' | 'bottom';
export type Box = { x: number; y: number; width: number; height: number };
export type CornerAlignment = 'center' | 'full' | 'left' | 'right';

type ShellParts = Partial<Record<Edge, number>>;
type Alignment = Partial<Record<'top' | 'bottom', CornerAlignment>>;

/** Lay out the strips around the free area. Center gives the corners to the side rails. */
export function shellFrame(outer: Box, parts: ShellParts, { align = {}, stripHeight = 0 }: { align?: Alignment; stripHeight?: number } = {}) {
  const header = { ...outer, height: Math.min(outer.height, stripHeight) };
  const box = { ...outer, y: outer.y + header.height, height: outer.height - header.height };
  const left = Math.min(box.width, parts.left ?? 0);
  const right = Math.min(box.width - left, parts.right ?? 0);
  const top = Math.min(box.height, parts.top ?? 0);
  const bottom = Math.min(box.height - top, parts.bottom ?? 0);
  const free: Box = {
    x: box.x + left, y: box.y + top,
    width: box.width - left - right, height: box.height - top - bottom,
  };
  function strip(edge: 'top' | 'bottom', y: number, height: number) {
    const alignment = align[edge] ?? 'center';
    const takeLeft = alignment === 'left' || alignment === 'full';
    const takeRight = alignment === 'right' || alignment === 'full';
    const x = takeLeft ? box.x : free.x;
    return { x, y, width: free.width + (takeLeft ? left : 0) + (takeRight ? right : 0), height };
  }
  const upper = strip('top', box.y, top);
  const lower = strip('bottom', free.y + free.height, bottom);
  function rail(x: number, width: number, overlaps: (strip: Box) => boolean) {
    const y = box.y + (overlaps(upper) ? top : 0);
    return { x, y, width, height: box.height - (y - box.y) - (overlaps(lower) ? bottom : 0) };
  }
  return {
    strip: header,
    top: upper,
    bottom: lower,
    left: rail(box.x, left, strip => strip.x < free.x),
    right: rail(free.x + free.width, right, strip => strip.x + strip.width > free.x + free.width),
    free,
  };
}
