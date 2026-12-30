import { timeTickLabel, utcTick } from '../chartTimeLabels';
import { laneTickLabel, niceTicks } from '../laneTimelineGeometry';
import type { AxisTick } from './timelineHost';

export type NamedTicks = (view: readonly [number, number], width: number) => readonly AxisTick[];

/** Keep the place covering the left edge and the starts that fall in the view. */
export function namedTicks(ticks: readonly AxisTick[], [from, to]: readonly [number, number]): AxisTick[] {
  let earlier: AxisTick | undefined;
  const inView: AxisTick[] = [];
  for (const tick of ticks) {
    if (!Number.isFinite(tick.time) || !tick.text || tick.time > to) continue;
    if (tick.time >= from) inView.push(tick);
    else if (!earlier || earlier.time < tick.time) earlier = tick;
  }
  inView.sort((a, b) => a.time - b.time);
  if (earlier && inView[0]?.time !== from) inView.unshift(earlier);
  return inView;
}

const SECOND_MS = 1_000;
/** Steps under a minute. A log is read to the millisecond, so the axis goes on below the minutes of a lane timeline. */
const FINE_STEPS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1_000, 2_000, 5_000, 10_000, 15_000, 30_000];
/** Between two ticks, in px. */
const SPACING = 160;
/** Widths in this bucket use exactly the same tick times and default labels. */
export const timelineTickWidth = (width: number) => Math.max(1, Math.floor(width / SPACING)) * SPACING;
const millis = (time: number) => `.${String(new Date(time).getUTCMilliseconds()).padStart(3, '0')}`;

/** The ticks of an analysis timeline, down to single milliseconds. */
export function timelineTicks(view: readonly [number, number], width: number, format: ((time: number) => string) | undefined): AxisTick[] {
  const span = view[1] - view[0], wanted = span / (timelineTickWidth(width) / SPACING);
  // The minutes of a lane timeline, unless none of them falls in the view.
  const coarse = wanted > 30 * SECOND_MS ? niceTicks([view[0], view[1]], width, SPACING) : [];
  const step = coarse.length ? undefined : FINE_STEPS.find(each => each >= wanted && each <= span) ?? FINE_STEPS.filter(each => each <= span).at(-1) ?? 1;
  const times = [...coarse];
  if (step !== undefined) for (let time = Math.ceil(view[0] / step) * step; time <= view[1]; time += step) times.push(time);
  const text = (time: number, first: boolean) => {
    if (step === undefined) return laneTickLabel(time, first);
    // As in `laneTickLabel`: the millisecond before is of another day exactly where the day changed.
    return timeTickLabel(time, first ? undefined : time - 1, SECOND_MS) + (step < SECOND_MS ? millis(time) : '');
  };
  return times.map((time, index) => ({ time, text: format?.(time) ?? text(time, index === 0) }));
}

/** A time to the second, and to the millisecond where it is off one: two bars of the same second have other texts. */
export const exactTime = (time: number) => new Date(time).getUTCMilliseconds() === 0 ? utcTick(time) : utcTick(time) + millis(time);
/** From one time to another; the day of the second only where it is another one. */
function fromTo(start: string, end: string) {
  const [day = ''] = start.split(' '); return `${start} – ${end.startsWith(`${day} `) ? end.slice(day.length + 1) : end}`;
}
export const exactTimes = (from: number, to: number) => fromTo(exactTime(from), exactTime(to));
export const secondTimes = (from: number, to: number) => fromTo(utcTick(from), utcTick(to));
