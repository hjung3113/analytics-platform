import { formatText, type Lang } from '@ap/kernel';
import { COMPONENTS_MESSAGES } from '../messages';
import { ROW_LABEL_MIN, rowLabelGutter } from './analysisChartGeometry';
import { MIN_LABEL_TEXT } from './chartRowGroups';
import { rowAxisFont } from './chartMarks';
import { fitsLine } from './chartTextFit';
import { measureChartText, type TextWidthOf } from './chartTextMeasure';
import { bareUnit, withUnit } from './chartUnitText';

export { ownUnit, valueWithUnit, withUnit } from './chartUnitText';

/**
 * Where a chart picture says its unit, and what it says (chart contract §16 (15)). A picture says each unit once: on the value axis as its name,
 * or, with no value axis or no room for the name, on one line at the head of the legend row. Readings (tooltip, keyboard, summary) keep the unit
 * on every value; a table and its CSV keep it in the column header.
 */

export type UnitAxis = {
  unit: string;
  /**
   * Px the name has at its axis whatever the chart's size, data window and names are, so the name never moves while the panel, the zoom or the
   * legend changes. 0 = the picture has no such axis.
   */
  room: number;
  /** What the axis measures, said together with the unit. It stays on the axis when the unit does not. */
  label?: string;
  /** The second value axis. Its unit is said to be the right one when it leaves the axis. */
  right?: boolean;
};
/** One name per axis, in order, and the text of the unit line; '' = nothing is said there. */
export type UnitPlaces = { names: readonly string[]; line: string };

/** A web font that arrives after the decision may draw the name this much wider. */
const LATE_FONT_ROOM = 2;

export function placeUnits(axes: readonly UnitAxis[], lang: Lang, measure?: TextWidthOf): UnitPlaces {
  const lines: string[] = [];
  const names = axes.map(({ unit, room, label, right }) => {
    if (!bareUnit(unit)) return label ?? '';
    const text = label ? withUnit(label, unit) : bareUnit(unit);
    if (room > 0 && fitsLine(text, room - LATE_FONT_ROOM, rowAxisFont(), measure)) return text;
    lines.push(formatText(COMPONENTS_MESSAGES[right ? 'chartUnitLineRight' : 'chartUnitLine'], lang, { unit: text }));
    return label ?? '';
  });
  return { names, line: lines.join(' · ') };
}

/** From the canvas edge to the axis line of a vertical chart, left and right: the room of the names above them. */
const VERTICAL_ROOM = 52;
/** From the axis line to the row names. */
const ROW_NAME_MARGIN = 8;
/** From a horizontal axis's start to its unit. The first tick is centred on that start: `0`, or a number as long as `-100`. */
const START_GAP = { zero: 8, negative: 24 } as const;

/** The value axes of a Frame chart and, on a horizontal one, how far before the axis its name ends. */
export function frameUnitPlaces({ unit, rightUnit, horizontal, lanes, rowPitch, rowLabelWidth, narrowsRows, negative, lang }: {
  unit: string;
  rightUnit?: string;
  horizontal: boolean;
  /** Start-aligned pieces draw lane names in place of a value axis. */
  lanes: boolean;
  rowPitch?: number;
  rowLabelWidth?: 'auto' | number;
  /** Row groups or declared row labels narrow the column of names with the chart. */
  narrowsRows?: 'groups' | 'labels';
  /** The data, drawn or not, reaches below 0. */
  negative: boolean;
  lang: Lang;
}, measure?: TextWidthOf): UnitPlaces & { startGap: number } {
  const startGap = START_GAP[negative ? 'negative' : 'zero'];
  let room = VERTICAL_ROOM;
  if (lanes) room = 0;
  else if (horizontal && rowPitch === undefined && narrowsRows !== 'groups') room = VERTICAL_ROOM + ROW_NAME_MARGIN - startGap;
  else if (horizontal) {
    // A column as wide as its names, or one that gives way in a narrow chart, promises only its least width.
    const least = rowLabelWidth === 'auto' ? ROW_LABEL_MIN : rowLabelGutter(rowLabelWidth, []);
    room = Math.min(least, narrowsRows === 'groups' ? ROW_LABEL_MIN : narrowsRows === 'labels' ? MIN_LABEL_TEXT : Infinity) - startGap;
  }
  return {
    ...placeUnits([{ unit, room }, ...(rightUnit === undefined ? [] : [{ unit: rightUnit, room: VERTICAL_ROOM, right: true }])], lang, measure),
    startGap,
  };
}

/** The name of a horizontal value axis: before its first tick, on the line of the ticks, under the row names. */
export function rowValueAxisName(name: string, startGap: number) {
  return {
    name, nameLocation: 'start', nameGap: startGap,
    // ECharts would otherwise move a name it finds near a tick label.
    nameMoveOverlap: false,
    nameTextStyle: { align: 'right', verticalAlign: 'top', padding: [ROW_NAME_MARGIN, 0, 0, 0] },
  };
}

/** The value axis of a ranked bar chart. The names take the room they need, so the axis promises what its shortest name needs, up to a short word. */
export function rankedUnitAxis({ unit, left, names, negative }: { unit: string; left: number; names: readonly string[]; negative: boolean }, measure: TextWidthOf = measureChartText): UnitAxis & { startGap: number } {
  const startGap = START_GAP[negative ? 'negative' : 'zero'];
  if (!bareUnit(unit)) return { unit, room: 0, startGap };
  const font = rowAxisFont();
  const shortest = names.reduce((least, name) => Math.min(least, measure(name, font)), MIN_LABEL_TEXT);
  return { unit, room: left + shortest + ROW_NAME_MARGIN - startGap, startGap };
}
