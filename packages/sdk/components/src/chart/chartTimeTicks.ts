import { itemAt, lastAt } from '../itemAt';
import { toMs } from './analysisChartShared';
import type { ChartSeries } from './AnalysisChartFrame';
import { DAY_MS, HOUR_MS, isMonthly, minimumGap, monthIndex, timeLabelsFit, timeTickLabels, utcTick, type TimeTickStep } from './chartTimeLabels';
import { sameDrawing } from './chartDrawing';
import { rowAxisFont } from './chartMarks';
import type { ChartTextFont } from './chartTextMeasure';
import { MIN_TICK_PITCH } from './valueAxisTicks';

const SHORTEST_MONTH_MS = 28 * DAY_MS;
const HOUR_TICK_STEPS = [1, 2, 3, 4, 6, 8, 12, 24].map(hours => hours * HOUR_MS);
const DAY_TICK_STEPS = [1, 2, 7, 14].map(days => days * DAY_MS);
const MONTH_TICK_STEPS = [1, 2, 3, 6, 12];

type TimeBuckets = {
  boundaries: number[];
  step?: number;
  calendar?: { boundaries: number[]; step: number; inferred: boolean };
};

export function timeBucketStep(series: readonly Pick<ChartSeries, 'points'>[]): TimeBuckets {
  const values = new Set<string>();
  for (const { points } of series) {
    for (const [x] of points) values.add(x);
  }
  const boundaries = [...values].map(toMs).sort((a, b) => a - b);
  const buckets: TimeBuckets = { boundaries };
  if (boundaries.length > 1) {
    const step = minimumGap(boundaries);
    buckets.step = step;
    if (step >= DAY_MS) {
      const months = boundaries.map(monthIndex);
      if (isMonthly(boundaries, step)) {
        buckets.calendar = { boundaries, step: minimumGap(months), inferred: true };
      } else {
        // For a coarse grid on shorter buckets, keep the first on-phase boundary of each month.
        const first = itemAt(boundaries, 0);
        const monthStarts = new Map<number, number>();
        for (const [index, value] of boundaries.entries()) {
          const month = itemAt(months, index);
          if ((value - first) % step === 0 && !monthStarts.has(month)) monthStarts.set(month, value);
        }
        buckets.calendar = { boundaries: [...monthStarts.values()], step: 1, inferred: false };
      }
    }
  }
  // Recomputed on every option build: a cache keyed by array identity would keep stale ticks when points change in place.
  return buckets;
}

function niceTickStep(ladder: readonly number[], bucketStep: number, minStep: number) {
  if (minStep <= bucketStep) return bucketStep;
  return ladder.find(candidate => candidate >= minStep && candidate % bucketStep === 0);
}

/** Beyond the ladder: whole days when the buckets fill a day, so the ticks stay on one clock time. */
function wholeSteps(bucketStep: number, minStep: number) {
  const unit = DAY_MS % bucketStep === 0 ? DAY_MS : bucketStep;
  return Math.ceil(minStep / unit) * unit;
}

function lowerBound(values: readonly number[], target: number) {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (itemAt(values, middle) < target) low = middle + 1;
    else high = middle;
  }
  return low;
}

// ECharts dataZoom rounds percent endpoints to the nearest ordinal index or millisecond.
export function zoomEndpoint(first: number, last: number, percent: number) {
  return Number((first + (last - first) * (percent / 100)).toFixed(0));
}

/** The tooltip header reads this label: it keeps the full date and time whatever the tick text shortens. */
const FULL_TIME_POINTER = { label: { formatter: ({ value }: { value: number }) => utcTick(value) } };

function labelledTicks(customValues: number[], step: TimeTickStep) {
  // Built for these ticks: the engine drops none of them, so each label's previous tick is the one drawn before it.
  const labels = new Map(timeTickLabels(customValues, step).map((label, index) => [itemAt(customValues, index), label]));
  return {
    axisTick: { customValues },
    axisLabel: { hideOverlap: true, customValues, formatter: (value: number) => labels.get(value) ?? '' },
    axisPointer: FULL_TIME_POINTER,
  };
}

/** Whole-day ticks read as days. Ticks further apart than a day that miss its boundary keep their clock time. */
function subDayLabelStep(tickStep: number) {
  return tickStep % DAY_MS === 0 ? tickStep : Math.min(tickStep, DAY_MS - 1);
}

type FittedAxis = { boundaries: readonly number[]; zoom: readonly [number, number]; width: number; font: string; axis: ReturnType<typeof fitTimeAxis> };
const FITTED_AXES = 8;
/** The axes fitted last, over all charts. Compared by content, because points may change in place. */
const fittedAxes: FittedAxis[] = [];

/** The ticks and their text. An equal axis is not laid out again, so a rebuild for a selection measures no text. */
export function timeAxisTicks(buckets: TimeBuckets, zoom: readonly [number, number], width: number) {
  const { boundaries } = buckets;
  const font = rowAxisFont();
  const fontKey = JSON.stringify(font);
  const index = fittedAxes.findIndex(held => held.width === width && held.zoom[0] === zoom[0] && held.zoom[1] === zoom[1]
    && held.font === fontKey && sameDrawing(held.boundaries, boundaries));
  const [held] = index === -1 ? [] : fittedAxes.splice(index, 1);
  const fitted = held ?? { boundaries: [...boundaries], zoom: [zoom[0], zoom[1]], width, font: fontKey, axis: fitTimeAxis(buckets, zoom, width, font) };
  fittedAxes.unshift(fitted);
  if (fittedAxes.length > FITTED_AXES) fittedAxes.pop();
  return fitted.axis;
}

function fitTimeAxis({ step, boundaries, calendar }: TimeBuckets, zoom: readonly [number, number], width: number, font: ChartTextFont) {
  if (!boundaries.length) return { axisLabel: { hideOverlap: true }, axisPointer: FULL_TIME_POINTER };
  if (step === undefined) {
    const only = itemAt(boundaries, 0);
    return labelledTicks([only], only % DAY_MS === 0 ? DAY_MS : HOUR_MS);
  }

  const first = itemAt(boundaries, 0);
  const span = lastAt(boundaries) - first;
  const minStep = span * (zoom[1] - zoom[0]) / 100 * MIN_TICK_PITCH / Math.max(width, 1);
  // Round the window as ECharts' dataZoom does (nearest millisecond, `toFixed(0)`), so the slice and the fallback test see exactly the
  // ticks the engine keeps: no edge bucket is dropped, and no clipped candidate suppresses the fallback.
  const from = zoomEndpoint(first, lastAt(boundaries), zoom[0]);
  const to = zoomEndpoint(first, lastAt(boundaries), zoom[1]);
  const visible = (values: readonly number[]) => values.slice(lowerBound(values, from), lowerBound(values, to + 1));
  let customValues: number[];
  let labelStep: TimeTickStep;
  if (calendar && (calendar.inferred || minStep > Math.max(step, lastAt(DAY_TICK_STEPS)))) {
    const minMonths = minStep / SHORTEST_MONTH_MS;
    const tickMonths = niceTickStep(MONTH_TICK_STEPS, calendar.step, minMonths)
      ?? Math.ceil(minMonths / calendar.step) * calendar.step;
    const firstMonth = monthIndex(first);
    customValues = visible(calendar.boundaries).filter(value => (monthIndex(value) - firstMonth) % tickMonths === 0);
    if (!customValues.length) {
      const observed = visible(boundaries);
      if (observed.length) {
        const anchorMonth = monthIndex(itemAt(observed, 0));
        const ticksByMonth = new Map<number, number>();
        for (const value of observed) {
          const month = monthIndex(value);
          if ((month - anchorMonth) % tickMonths === 0 && !ticksByMonth.has(month)) ticksByMonth.set(month, value);
        }
        customValues = [...ticksByMonth.values()];
      }
    }
    labelStep = 'month';
  } else {
    const subDay = step < DAY_MS;
    const ladder = subDay ? HOUR_TICK_STEPS : DAY_TICK_STEPS;
    const observed = visible(boundaries);
    const pixels = Math.max(width, 1) / Math.max(to - from, 1);
    let pitch = minStep;
    for (;;) {
      const tickStep = niceTickStep(ladder, step, pitch) ?? wholeSteps(step, pitch);
      // The encoding uses UTC digits for wall-clock time. Use its midnight grid when the buckets share that phase.
      const anchor = (DAY_MS % tickStep === 0 || (subDay && tickStep % DAY_MS === 0)) && first % step === 0 ? 0 : first;
      const onGrid = observed.filter(value => (value - anchor) % tickStep === 0);
      const start = observed[0];
      customValues = onGrid.length || start === undefined ? onGrid : observed.filter(value => (value - start) % tickStep === 0);
      labelStep = subDay ? subDayLabelStep(tickStep) : tickStep;
      const ticks = customValues;
      // A dated label is wider than the pitch allows for: take the next step instead of letting the engine drop it.
      if (ticks.length < 2 || timeLabelsFit(timeTickLabels(ticks, labelStep), index => itemAt(ticks, index) * pixels, font)) break;
      pitch = tickStep + 1;
    }
  }
  return { minInterval: step, ...labelledTicks(customValues, labelStep) };
}
