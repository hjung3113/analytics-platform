import { exactTime } from './timelineTicks';

type Period = readonly [number, number];
type MarkStep = 1 | 10 | 100 | 1_000;
/** Device columns already chosen for the plot, and device columns per CSS px. */
export type MarkGeometry = { columns: number; ratio: number };

/** Projects a time onto the raster already chosen by the surface. */
export function markColumn(time: number | null, [from, to]: Period, { columns }: Pick<MarkGeometry, 'columns'>): number | null {
  if (time === null || time < from || time > to || to <= from || columns < 1) return null;
  return Math.min(columns - 1, Math.floor((time - from) * columns / (to - from)));
}

const timePerPixel = ([from, to]: Period, { columns, ratio }: MarkGeometry) => (to - from) * ratio / columns;

export function markStep(view: Period, geometry: MarkGeometry): MarkStep {
  const pixel = timePerPixel(view, geometry);
  if (pixel < 10 / 20) return 1;
  if (pixel < 100 / 20) return 10;
  return pixel < 1_000 / 20 ? 100 : 1_000;
}

export function roundMark(time: number, [from, to]: Period, step: number): number | null {
  const first = Math.ceil(from / step), last = Math.floor(to / step);
  return first <= last ? Math.max(first, Math.min(last, Math.round(time / step))) * step : null;
}

/** The same wall-clock form in Korean and English. A saved mark can be finer than the current grid. */
export function markText(time: number, step: number): string {
  const text = exactTime(time);
  const [whole, fraction = ''] = text.split('.');
  const digits = Math.max(3 - Math.log10(step), fraction.replace(/0+$/, '').length);
  return digits ? `${whole}.${fraction.padEnd(digits, '0').slice(0, digits)}` : text;
}

export function dragMark(grabbed: number, distance: number, view: Period, geometry: MarkGeometry): number | null {
  return roundMark(grabbed + distance * timePerPixel(view, geometry), view, markStep(view, geometry));
}

export function stepMark(mark: number | null, view: Period, geometry: MarkGeometry, steps: number): number | null {
  const [from, to] = view;
  const step = markStep(view, geometry);
  if (mark === null) return roundMark(from + (to - from) / 2, view, step);
  if (mark < from || mark > to) return roundMark(mark, view, step);
  const wholeSteps = Math.ceil(timePerPixel(view, geometry) / step) * steps;
  const grid = steps > 0 ? Math.ceil(mark / step) : Math.floor(mark / step);
  return roundMark((grid + wholeSteps) * step, view, step);
}
