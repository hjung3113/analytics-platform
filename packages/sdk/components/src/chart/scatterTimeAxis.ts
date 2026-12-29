import type { ScatterSpec, TimeScatterSpec } from './AnalysisChart';
import { MINUTE_MS } from './chartTimeLabels';
import { timelineTicks } from './timeline/timelineTicks';

/** The last and, below zero, the first ms that is a date. */
const LAST_DATE_MS = 8.64e15;
export const isDate = (time: number) => Number.isFinite(time) && Math.abs(time) <= LAST_DATE_MS;
export const isTimeScatter = (spec: ScatterSpec | TimeScatterSpec): spec is TimeScatterSpec => 'xType' in spec && spec.xType === 'time';
/** Room beside the outermost times. */
const PADDING = 0.05;
/** A plot that was not drawn yet has no width: the first drawing takes this one, and the next its own. */
const FIRST_WIDTH = 480;

/** The time axis of a scatter: all of the given times, with the ticks and the texts of a timeline. */
export function scatterTimeAxis(times: readonly number[], width = FIRST_WIDTH) {
  let from = Infinity, to = -Infinity;
  for (const time of times) { if (!isDate(time)) continue; from = Math.min(from, time); to = Math.max(to, time); }
  if (from > to) return {};
  // Times are counted from 1970, so a part of the time itself, as other numbers take it, would be years.
  const room = from === to ? MINUTE_MS / 2 : (to - from) * PADDING;
  const min = Math.max(-LAST_DATE_MS, from - room), max = Math.min(LAST_DATE_MS, to + room);
  let ticks = timelineTicks([min, max], width, undefined);
  // One time alone gives no scale: a narrow plot takes the ticks of a wider one. Texts that then meet are left out by `hideOverlap`.
  for (let times = 2; ticks.length < 2 && times <= 4; times++) ticks = timelineTicks([min, max], width * times, undefined);
  const customValues = ticks.map(({ time }) => time), tickTexts = ticks.map(({ text }) => text);
  const indexByTime = new Map(customValues.map((time, index) => [time, index]));
  // `tickTexts` is not read by ECharts; `sameDrawing` compares it so text-only width changes replace the held option.
  return {
    min, max, axisTick: { customValues },
    axisLabel: { customValues, tickTexts, hideOverlap: true, showMinLabel: undefined, showMaxLabel: undefined, formatter: (time: number) => tickTexts[indexByTime.get(time) ?? -1] ?? '' },
  };
}
