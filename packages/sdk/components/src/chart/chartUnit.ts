import { formatNumber } from '@ap/contracts';
import { formatText, type Lang } from '@ap/kernel';
import { COMPONENTS_MESSAGES } from '../messages';
import { ROW_LABEL_MIN, rowLabelGutter } from './analysisChartGeometry';
import { GUTTER_ROOM, MIN_LABEL_TEXT, rowGroup, rowLabel, type ChartRowGroups } from './chartRowGroups';
import { CANVAS_INSET, TICK_CLEARANCE, type FitTitle } from './chartTextFit';
import { bareLabel, bareUnit, leastUnitWidth, ownUnit, unitWidth, withUnit } from './chartUnitText';

export { bareLabel, bareUnit, bareValue, columnHeader, ownUnit, valueWithUnit, withUnit, type UnitColumn } from './chartUnitText';

/**
 * Where a chart picture says its unit, and what it says (chart contract §16 (15)). A picture says each unit once: on the value axis as its name,
 * or, with no value axis or no room for the name, on one line at the head of the legend row. Readings (tooltip, keyboard, summary) keep the unit
 * on every value; a table and its CSV keep it in the column header.
 *
 * The place follows from what the chart declares. Neither a font nor a language is asked, so nothing that arrives later can move it.
 */

export type UnitAxis = {
  unit: string;
  /**
   * Px the unit has at its axis whatever the chart's size, data window and names are, so it never moves while the panel, the zoom or the legend
   * changes. Beside a label it is what `LEAST_LABEL` leaves. 0 = the picture has no such axis.
   */
  room: number;
  /** What the axis measures, said together with the unit. It stays on the axis when the unit does not, and has no say in the unit's place. */
  label?: string;
  /** The second value axis. Its unit is said to be the right one when it leaves the axis. */
  right?: boolean;
};
/** `onAxis`: the axis says the unit; otherwise the unit line does, where there is a unit. */
export type UnitPlace = UnitAxis & { onAxis: boolean };
export function placeUnits(axes: readonly UnitAxis[]): UnitPlace[] {
  return axes.map(axis => {
    const { room, label } = axis;
    const unit = bareUnit(axis.unit);
    return { ...axis, unit, ...(label !== undefined && { label: bareLabel(label, unit) }), onAxis: !!unit && room > 0 && unitWidth(unit) <= room };
  });
}
/**
 * Px that a label keeps beside its unit: three of the broadest letters with an ellipsis, a space and the brackets. A constant and not the label
 * itself, which a menu may translate or shorten while the chart is up. The drawn label gives way to the unit (`fitTitle`).
 */
export const LEAST_LABEL = unitWidth('WWW… ()');

/** One unit on the unit line. `word` says that it is a unit, and which; `name` says of what, and `joint` stands between the two. */
export type UnitPart = { word?: string; name?: string; joint?: string; unit: string };
export const unitLineText = (parts: readonly UnitPart[]) => parts.map(({ word = '', name = '', joint = '', unit }) => `${word}${name}${joint}${unit}`).join(UNIT_GAP);
/** Between two units on that line. */
export const UNIT_GAP = ' · ';

/** What is written at those places: one name per axis, in order, and the parts of the unit line. */
export function unitTexts(places: readonly UnitPlace[], lang: Lang): { names: string[]; line: UnitPart[] } {
  return {
    names: places.map(({ unit, label = '', onAxis }) => onAxis ? label ? withUnit(label, unit) : unit : label),
    line: places.flatMap(({ unit, label, right, onAxis }) => {
      if (!unit || onAxis) return [];
      const word = formatText(COMPONENTS_MESSAGES[right ? 'chartUnitLineRight' : 'chartUnitLine'], lang, { unit: '' });
      return [label ? { word, name: label, joint: ' ', unit: `(${unit})` } : { word, unit }];
    }),
  };
}

/** The unit of one measure in the picture. */
type MeasureUnit = { name: string; unit: string; /** What its axis does not say of it; '' = the axis says it. */ own: string };
/**
 * The units of a Frame's series, trimmed here once: a series without one has that of its axis. The legend, the readings, the column headers and
 * the captured picture all ask this, so they cannot disagree. `shares`: every series is drawn as a part of 100 and its axis says `%`.
 */
export function seriesUnits<S extends { name: string; unit?: string; axis?: string }>({ unit, rightUnit, shares }: { unit: string; rightUnit?: string; shares: boolean }) {
  const of = ({ name, unit: declared, axis }: S): MeasureUnit => {
    const axisUnit = bareUnit(axis === 'right' ? rightUnit ?? unit : unit);
    const own = bareUnit(declared) || axisUnit;
    return { name, unit: own, own: shares ? '' : ownUnit(own, axisUnit) };
  };
  return {
    of,
    /** Names the series that no axis speaks for, for a picture without the legend that does. */
    line: (series: readonly S[]): UnitPart[] => {
      const parts = series.map(of).flatMap(({ name, own }) => own ? [{ name, joint: ': ', unit: own }] : []);
      return [...new Map(parts.map(part => [unitLineText([part]), part])).values()];
    },
  };
}

/** A name on a value axis, and what of it may be cut; nothing where the axis says nothing. */
export const axisName = (name: string, title: FitTitle = { name: '', unit: name }) => name ? { name, fitTitle: title } : { name };
/** The name of an axis with a label. `named` is what `placeUnits` left there: the label with its unit or without it. */
export function labelledAxisName(label: string, unit: string | undefined, named: string) {
  const name = bareLabel(label, unit);
  return axisName(named, { name, unit: named === name ? '' : bareUnit(unit) });
}

/** The width of the smallest panel. */
const LEAST_CANVAS = 220;
/** The name in the middle below a numeric axis of a kind that has two. It has nearly the whole width, because it slides along its axis. */
const CENTRED_UNIT_ROOM = LEAST_CANVAS - 2 * CANVAS_INSET - LEAST_LABEL;
export const centredUnitAxis = (label: string, unit: string | undefined): UnitAxis => ({ unit: bareUnit(unit), label, room: CENTRED_UNIT_ROOM });
/** The options of that name. `named` is what `placeUnits` left on the axis: with the unit or without it. */
export const centredAxisName = (label: string, unit: string | undefined, named = withUnit(label, unit)) => ({
  nameLocation: 'middle' as const, nameGap: 32, ...labelledAxisName(label, unit, named),
});

/** From the canvas edge to the axis line of a vertical chart, left and right: the room of the names above them. */
const VERTICAL_ROOM = 52;
/** From the axis line to the row names. */
const ROW_NAME_MARGIN = 8;
/** The lowest number an axis may start at, for data down to `min`: 0, or what the engine rounds a negative one to, which is no longer than one of these. */
const startNumbers = (min: number): number[] => {
  if (!(min < 0) || !Number.isFinite(min)) return [0];
  const power = 10 ** Math.floor(Math.log10(-min));
  return [Math.floor(min / power) * power, Number((Math.floor(min / power * 10) * power / 10).toPrecision(3))];
};
/** From a horizontal axis's start to its unit: the first number, which the engine writes with its own commas, is centred on that start. */
function startGapOf(min: number): number {
  const first = Math.max(...startNumbers(min).map(value => unitWidth(formatNumber(value, 'en', { maximumFractionDigits: 20 }))));
  return TICK_CLEARANCE + Math.ceil(first / 2);
}

/** Px that names of these texts take at least, up to a short word: a narrower chart cuts them no further. */
const leastNameRoom = (names: readonly string[]) => names.reduce((least, name) => Math.min(least, leastUnitWidth(name)), MIN_LABEL_TEXT);
/** Px that the two columns of grouped rows, their names and their gaps, take at least. */
export const leastGroupGutter = (groups: ChartRowGroups, categories: readonly string[]) =>
  GUTTER_ROOM + leastNameRoom(categories.map(x => rowLabel(groups, x))) + leastNameRoom(categories.map(x => rowGroup(groups, x)));

export type FrameUnitPlaces = { places: readonly UnitPlace[]; startGap: number };
/** The value axes of a Frame chart and, on a horizontal one, how far before the axis its name ends. */
export function frameUnitPlaces({ unit, rightUnit, horizontal, lanes, rowPitch, rowLabelWidth, groupGutter, rowLabels, min }: {
  unit: string;
  rightUnit?: string;
  horizontal: boolean;
  /** Start-aligned pieces draw lane names in place of a value axis. */
  lanes: boolean;
  rowPitch?: number;
  rowLabelWidth?: 'auto' | number;
  /** Grouped rows only: the least width of their two columns, `leastGroupGutter`. */
  groupGutter?: number;
  /** Declared row labels narrow the column of names with the chart. */
  rowLabels?: boolean;
  /** How far below 0 the data reaches, drawn or not. */
  min: number;
}): FrameUnitPlaces {
  const startGap = horizontal && !lanes && bareUnit(unit) ? startGapOf(min) : 0;
  let room = VERTICAL_ROOM;
  if (lanes) room = 0;
  else if (horizontal && groupGutter !== undefined) room = groupGutter - startGap;
  else if (horizontal && rowPitch === undefined) room = VERTICAL_ROOM + ROW_NAME_MARGIN - startGap;
  else if (horizontal) {
    // A column as wide as its names, or one that gives way in a narrow chart, promises only its least width.
    const least = rowLabelWidth === 'auto' ? ROW_LABEL_MIN : rowLabelGutter(rowLabelWidth, []);
    room = Math.min(least, rowLabels ? MIN_LABEL_TEXT : Infinity) - startGap;
  }
  return {
    places: placeUnits([{ unit, room }, ...(rightUnit === undefined ? [] : [{ unit: rightUnit, room: VERTICAL_ROOM, right: true }])]),
    startGap,
  };
}

/** The name of a horizontal value axis: before its first tick, on the line of the ticks, under the row names. */
export function rowValueAxisName(name: string, startGap: number) {
  return {
    ...axisName(name), nameLocation: 'start', nameGap: startGap,
    // ECharts would otherwise move a name it finds near a tick label.
    nameMoveOverlap: false,
    nameTextStyle: { align: 'right', verticalAlign: 'top', padding: [ROW_NAME_MARGIN, 0, 0, 0] },
  };
}

/** The value axis of a ranked bar chart. The names take the room they need, so the axis promises what its shortest name needs, up to a short word. */
export function rankedUnitAxis({ unit, left, names, min }: { unit: string; left: number; names: readonly string[]; min: number }): UnitAxis & { startGap: number } {
  if (!bareUnit(unit)) return { unit, room: 0, startGap: 0 };
  const startGap = startGapOf(min);
  return { unit, room: left + leastNameRoom(names) + ROW_NAME_MARGIN - startGap, startGap };
}
