import { itemAt } from '../itemAt';
import { rowAxisFont } from './chartMarks';
import { measureChartText, type ChartTextFont } from './chartTextMeasure';

export const MINUTE_MS = 60_000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;
const SHORTEST_MONTH_MS = 28 * DAY_MS;
/** The space the engine needs between two tick labels, in px. */
const LABEL_GAP = 4;

/** Milliseconds between ticks, or `month` for ticks on calendar months, whose lengths differ. */
export type TimeTickStep = number | 'month';

/** Wall-clock to the second, extended years included (`+010000-01-01 12:34:56`). */
export function utcTick(time: number) { return new Date(time).toISOString().replace(/\.\d{3}Z$/, '').replace('T', ' '); }

/** The one rule for tick text on a time scale: the first tick and each change of day or year say so; the others stay short. */
export function timeTickLabel(tick: number, previousTick: number | undefined, step: TimeTickStep): string {
  const text = utcTick(tick);
  const split = text.indexOf(' ');
  const date = text.slice(0, split);
  const year = date.slice(0, -6);
  if (step === 'month') return date.slice(0, -3);
  const previous = previousTick === undefined ? undefined : utcTick(previousTick);
  const yearChanged = previous !== undefined && previous.slice(0, previous.indexOf(' ') - 6) !== year;
  if (step >= DAY_MS) return previous === undefined || yearChanged ? date : date.slice(-5);
  const clock = text.slice(split + 1, step < MINUTE_MS ? undefined : -3);
  if (yearChanged) return `${date} ${clock}`;
  return previous?.slice(0, previous.indexOf(' ')) === date ? clock : `${date.slice(-5)} ${clock}`;
}

/** The text of the ticks drawn. Seconds follow these ticks, not the data's step: only a tick off the whole minute needs them, and ticks under a minute apart include one. */
export function timeTickLabels(ticks: readonly number[], step: TimeTickStep): string[] {
  let textStep = step;
  if (step !== 'month' && step < DAY_MS) textStep = ticks.some(tick => tick % MINUTE_MS !== 0) ? MINUTE_MS - 1 : Math.max(step, MINUTE_MS);
  return ticks.map((tick, index) => timeTickLabel(tick, index === 0 ? undefined : itemAt(ticks, index - 1), textStep));
}

/** Whether neighbouring labels keep clear of each other and the last one ends by `end`. `x` gives a label's centre in px. Digits count as wide as `0`, so few texts are measured. */
export function timeLabelsFit(labels: readonly string[], x: (index: number) => number, font: ChartTextFont = rowAxisFont(), end = Infinity): boolean {
  const widths = new Map<string, number>();
  const half = (label: string) => {
    const shape = label.replace(/\d/g, '0');
    let width = widths.get(shape);
    if (width === undefined) widths.set(shape, width = measureChartText(shape, font));
    return width / 2;
  };
  for (let index = 1; index < labels.length; index++) {
    if (x(index) - x(index - 1) < half(itemAt(labels, index - 1)) + half(itemAt(labels, index)) + LABEL_GAP) return false;
  }
  const last = labels.length - 1;
  return end === Infinity || last < 0 || x(last) + half(itemAt(labels, last)) <= end;
}

export function minimumGap(values: readonly number[]) {
  let step = Infinity;
  for (let index = 1; index < values.length; index++) {
    step = Math.min(step, itemAt(values, index) - itemAt(values, index - 1));
  }
  return step;
}

export function monthIndex(value: number) {
  const date = new Date(value);
  return date.getUTCFullYear() * 12 + date.getUTCMonth();
}

/** Calendar-month buckets have unequal millisecond spans and at most one boundary per month. */
export function isMonthly(ascending: readonly number[], step: number) {
  return step >= SHORTEST_MONTH_MS && new Set(ascending.map(monthIndex)).size === ascending.length;
}
