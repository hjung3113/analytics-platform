import { chartTextLineHeight, measureChartText, type ChartTextFont, type TextWidthOf } from './chartTextMeasure';
import { withUnit } from './chartUnitText';

/**
 * The one rule for chart text that has less room than it needs (chart contract §16 (15)). A value is whole or absent. In order: name, value
 * and share; no share; the name on two lines, where there is height; a shorter name that still names one thing; no value; no name. On an
 * axis names are thinned evenly, with a dot where each hidden one was; a mark says by itself that something stands there.
 */

/** What stands in the place of an axis name that is not drawn, so the reader sees that there is one. */
export const HIDDEN_NAME = '·';
/** The ink of that dot is about this many px high. */
const DOT_HEIGHT = 3;
/** Between a name and its value. */
export const VALUE_GAP = '  ';
/** Between a value and its share, and between a name and its note. */
export const PART_GAP = ' · ';
const ELLIPSIS = '…';
/** Fewer letters than this name nothing. */
const LEAST_LETTERS = 3;
const MAX_LINES = 2;
/** Least px along the axis for one name: the width of a line under a column, the height of a row. */
const LEAST_PITCH = { column: 36, row: 16 } as const;
/** How many names, spread over the axis, tell the room that names under columns need. */
const SAMPLED_NAMES = 15;
/** Free px between the names of neighbouring columns, between names on two lines in neighbouring rows, and between two dots. */
const NAME_GAP = 4;
/** Px within which two edges count as touching. */
const SLACK = 0.01;

const widthOf = measureChartText;
/** Whether a text stands whole on one line of `width`. Whoever says that a name is cut asks this, as the fitting does. */
export const fitsLine = (text: string, width: number, font: ChartTextFont, measure: TextWidthOf = widthOf) => measure(text, font) <= width;

const namesNothing = (kept: string) => [...kept.replace(/\s/gu, '')].length < LEAST_LETTERS;

/** The largest count from `least` to `most` whose text fits, by halving; 0 when none does. */
function longestFit(least: number, most: number, words: (count: number) => string, width: number, font: ChartTextFont): number {
  let [low, high] = [least - 1, most];
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (widthOf(words(middle), font) <= width) low = middle; else high = middle - 1;
  }
  return low < least ? 0 : low;
}

/** The start of a text with an ellipsis; empty when too few letters fit. */
function fitStart(text: string, width: number, font: ChartTextFont): string {
  const letters = [...text];
  const words = (count: number) => startOf(letters, count) + ELLIPSIS;
  const count = longestFit(LEAST_LETTERS, letters.length - 1, words, width, font);
  return count && !namesNothing(letters.slice(0, count).join('')) ? words(count) : '';
}

/** The names a short form must not fit: a list, or an index of many that answers whether one other than `name` has this start and end. */
export type OtherNames = readonly string[] | ((head: string, tail: string, name: string) => boolean);
/** Whether what is kept of a name fits another name too. */
const ambiguous = (name: string, others: OtherNames, head: string, tail = '') => typeof others === 'function' ? others(head, tail, name)
  : others.some(other => other !== name && other.startsWith(head) && other.endsWith(tail));

const reversed = (text: string) => text.split('').reverse().join('');
/** The first index from `low` at which `found` holds, which it does from there on; `high` when there is none before it. */
function firstWhere(low: number, high: number, found: (index: number) => boolean): number {
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (found(middle)) high = middle; else low = middle + 1;
  }
  return low;
}
/** Where the sorted texts that start with `head` stand. */
function startingWith(sorted: readonly string[], head: string): [number, number] {
  const from = firstWhere(0, sorted.length, index => (sorted[index] ?? '') >= head);
  return [from, firstWhere(from, sorted.length, index => !sorted[index]?.startsWith(head))];
}
/** Sorts names once, so that each question whether a start and an end fit one of them, `except` some, reads a few and not all. */
export function nameIndex(names: Iterable<string>): (head: string, tail: string, except: (name: string) => boolean) => boolean {
  const forward = [...new Set(names)].sort();
  const backward = forward.map(reversed).sort();
  return (head, tail, except) => {
    const [from, to] = startingWith(forward, head);
    const [start, end] = startingWith(backward, reversed(tail));
    if (to - from <= end - start) {
      for (let i = from; i < to; i += 1) { const name = forward[i] ?? ''; if (name.endsWith(tail) && !except(name)) return true; }
    } else {
      for (let i = start; i < end; i += 1) { const name = reversed(backward[i] ?? ''); if (name.startsWith(head) && !except(name)) return true; }
    }
    return false;
  };
}

/** What `othersIn` answers for names that have no short form: each is written whole or not at all, like a value. */
export const ONLY_WHOLE: OtherNames = () => true;
/** The names a short one of `names` must not fit, sorted once. A part of a date reads as another date, so dates that are listed alone have no short form. */
export function othersIn(names: readonly string[]): OtherNames {
  if (dateForm(names)) return ONLY_WHOLE;
  const index = nameIndex(names);
  return (head, tail, name) => index(head, tail, other => other === name);
}

/** What is left of a name of which the start, or the start and the end, are kept. */
const startOf = (letters: readonly string[], count: number) => letters.slice(0, count).join('').trimEnd();
const endsOf = (letters: readonly string[], count: number) => [startOf(letters, Math.ceil(count / 2)), letters.slice(letters.length - Math.floor(count / 2)).join('').trimStart()] as const;

/**
 * A name in `width`: whole, else its start, else, where that start fits another of `others`, its start and end. Empty when each of those
 * fits another name too, or has no room. `keepEnd` keeps the end always, for names whose start says only what kind of thing they are.
 */
export function fitName(name: string, width: number, others: OtherNames, font: ChartTextFont, { keepEnd = false } = {}): string {
  if (fitsLine(name, width, font)) return name;
  if (!keepEnd) {
    const start = fitStart(name, width, font);
    if (!start || !ambiguous(name, others, start.slice(0, -ELLIPSIS.length))) return start;
  }
  const letters = [...name];
  const count = longestFit(LEAST_LETTERS, letters.length - 1, kept => endsOf(letters, kept).join(ELLIPSIS), width, font);
  if (!count) return '';
  const [head, tail] = endsOf(letters, count);
  return namesNothing(head + tail) || ambiguous(name, others, head, tail) ? '' : `${head}${ELLIPSIS}${tail}`;
}

/** Free px between a centred axis name and each side of the canvas. */
export const CANVAS_INSET = 4;
/** Least free px between a horizontal axis's unit and its first number: closer, the two read as one phrase. */
export const TICK_CLEARANCE = 8;
/** What the name of an axis is made of: a label, a unit or both. */
export type FitTitle = { name: string; unit: string };
/** Such a name in `width`: whole, else the label loses letters, else the unit alone, else the unit cut to what fits; empty when not one letter does. */
export function fitTitle({ name, unit }: FitTitle, width: number, font: ChartTextFont): string {
  const whole = name ? withUnit(name, unit) : unit;
  if (fitsLine(whole, width, font)) return whole;
  const head = name && fitName(name, width - (widthOf(whole, font) - widthOf(name, font)), [], font);
  if (head) return withUnit(head, unit);
  if (!unit || fitsLine(unit, width, font)) return unit;
  // One letter still tells which unit it is. The mark alone would name nothing.
  const letters = [...unit];
  const words = (count: number) => startOf(letters, count) + ELLIPSIS;
  const count = longestFit(1, letters.length - 1, words, width, font);
  return count ? words(count) : '';
}

/** The first three letters of a name with an ellipsis, or the whole of one that has no more: the least there is of it, whatever else is called so. */
export function leastName(name: string): string {
  const start = new RegExp(`^(?:\\s*\\S){0,${LEAST_LETTERS}}`, 'u').exec(name)?.[0] ?? '';
  return start === name ? name : start + ELLIPSIS;
}

/** The least width in which `fitName` writes the name at all: more letters fit no more names, so the shortest clear form tells it. */
export function leastNameWidth(name: string, others: OtherNames, font: ChartTextFont, { keepEnd = false } = {}): number {
  const letters = [...name];
  const shortest = (clear: (count: number) => boolean) => firstWhere(LEAST_LETTERS, letters.length, clear);
  const start = (clear: (head: string) => boolean) => {
    const count = shortest(kept => { const head = startOf(letters, kept); return !namesNothing(head) && clear(head); });
    return count < letters.length ? widthOf(startOf(letters, count) + ELLIPSIS, font) : Infinity;
  };
  const both = shortest(kept => { const [head, tail] = endsOf(letters, kept); return !namesNothing(head + tail) && !ambiguous(name, others, head, tail); });
  const ends = both < letters.length ? widthOf(endsOf(letters, both).join(ELLIPSIS), font) : Infinity;
  // The start and end are tried only where a start has room.
  return Math.min(widthOf(name, font), keepEnd ? ends : Math.min(start(head => !ambiguous(name, others, head)), Math.max(ends, start(() => true))));
}

export type ChartTextParts = {
  name: string;
  /** Tells repeats of one name apart, so it is cut last: the number of a visit. */
  note?: string;
  /** The name and note of each such repeat: a cut note must not fit another one. */
  repeats?: readonly string[];
  value: string;
  /** Leave it out where the marks beside this one have no room for theirs. */
  share?: string;
  /** Between the name and the value; `VALUE_GAP` where it is not given. */
  gap?: string;
};
/** `value` holds the share too when that is shown, and is empty when the value is dropped. */
export type FittedParts = { name: string; value: string };

/** Everything a mark has to say. */
export const wholeParts = ({ name, note, value, share }: ChartTextParts): FittedParts => ({ name: note ? name + PART_GAP + note : name, value: share ? value + PART_GAP + share : value });
const joined = ({ name, value }: FittedParts, gap = VALUE_GAP) => value ? name + gap + value : name;
const plainParts = (parts: ChartTextParts) => wholeParts({ ...parts, share: undefined });
/** A cut note must not fit that of another repeat either. */
const othersOfNoted = (others: OtherNames, repeats: readonly string[] = []): OtherNames => (head, tail, name) => ambiguous(name, others, head, tail) || ambiguous(name, repeats, head, tail);

/** The width of what is written of a mark, and whether all of its words fit on one line. */
export const fittedWidth = (words: FittedParts, font: ChartTextFont, gap?: string) => widthOf(joined(words, gap), font);
export const partsFit = (parts: ChartTextParts, width: number, font: ChartTextFont) => fittedWidth(wholeParts(parts), font, parts.gap) <= width;

/** The words of one mark on one line. */
export function fitParts(parts: ChartTextParts, width: number, others: OtherNames, font: ChartTextFont, options?: { keepEnd?: boolean }): FittedParts {
  const { name, value, gap = VALUE_GAP } = parts;
  if (parts.share && partsFit(parts, width, font)) return wholeParts(parts);
  const plain = plainParts(parts);
  if (fittedWidth(plain, font, gap) <= width) return plain;
  const note = plain.name.slice(name.length);
  const beside = value && fitName(name, width - widthOf(note + gap + value, font), others, font, options);
  if (beside) return { name: beside + note, value };
  const alone = fitName(name, width - widthOf(note, font), others, font, options);
  if (alone) return { name: alone + note, value: '' };
  // The note takes the room even of three letters, so it is cut too. The name without it would name the first of the repeats.
  return { name: note && fitName(plain.name, width, othersOfNoted(others, parts.repeats), font), value: '' };
}

/** The least widths in which `fitParts` writes a name, and writes the value beside it. */
export function leastParts(parts: ChartTextParts, others: OtherNames, font: ChartTextFont, options?: { keepEnd?: boolean }): { name: number; value: number } {
  const plain = plainParts(parts);
  const note = plain.name.slice(parts.name.length);
  const short = leastNameWidth(parts.name, others, font, options);
  const name = Math.min(short + widthOf(note, font), note ? leastNameWidth(plain.name, othersOfNoted(others, parts.repeats), font) : Infinity);
  return { name, value: parts.value ? Math.min(fittedWidth(plain, font, parts.gap), short + widthOf(note + (parts.gap ?? VALUE_GAP) + parts.value, font)) : name };
}

/** A name may go on to the next line after a space, `-`, `_` or `/`, and between two letters of a script that is written without spaces. */
const breaksAtMark = (before: string, after: string) => /[-_/\s]/u.test(before) || /\s/u.test(after);
const breaksBetween = (before: string, after: string) => breaksAtMark(before, after) || (/[\u1100-\uffff]/u.test(before) && /[\u1100-\uffff]/u.test(after));

const breakable = (name: string) => { const letters = [...name]; return letters.some((letter, i) => i > 0 && breaksBetween(letters[i - 1] ?? '', letter)); };

/** The whole name on two lines, broken at a space or a mark where that fits, else between two letters; empty when it does not fit them. */
function wrapName(name: string, width: number, font: ChartTextFont): string {
  const letters = [...name];
  const most = longestFit(1, letters.length - 1, kept => letters.slice(0, kept).join('').trimEnd(), width, font);
  for (const breaks of [breaksAtMark, breaksBetween]) {
    let count = most;
    while (count > 0 && !breaks(letters[count - 1] ?? '', letters[count] ?? '')) count -= 1;
    const rest = letters.slice(count).join('').trimStart();
    if (count && widthOf(rest, font) <= width) return `${letters.slice(0, count).join('').trimEnd()}\n${rest}`;
  }
  return '';
}

/** A text on as many lines as it takes, broken at a space or a mark, else between two letters. None is lost: a letter wider than `width` has a line of its own. */
export function wrapText(text: string, width: number, font: ChartTextFont): string[] {
  const lines: string[] = [];
  let letters = [...text.trim()];
  while (letters.length && !fitsLine(letters.join(''), width, font)) {
    const most = Math.max(1, longestFit(1, letters.length - 1, kept => letters.slice(0, kept).join('').trimEnd(), width, font));
    let count = most;
    while (count > 0 && !breaksBetween(letters[count - 1] ?? '', letters[count] ?? '')) count -= 1;
    lines.push(letters.slice(0, count || most).join('').trimEnd());
    letters = [...letters.slice(count || most).join('').trimStart()];
  }
  return letters.length ? [...lines, letters.join('')] : lines;
}

/** A value as it would stand in its cell, px the cell keeps free on each side, and px that marks on its edges cover, both sides together. */
export type CellValue = Size & { padding: number; covered?: Size };
/** Whether a cell holds each of these values: the widest and the highest decide. */
export function cellValuesFit(values: Iterable<CellValue>, cell: Size): boolean {
  let [width, height] = [0, 0];
  for (const { padding, covered, ...value } of values) {
    width = Math.max(width, value.width + 2 * padding + (covered?.width ?? 0));
    height = Math.max(height, value.height + 2 * padding + (covered?.height ?? 0));
  }
  return width <= cell.width && height <= cell.height;
}

const [MONTH, DAY, CLOCK] = ['(?:0[1-9]|1[0-2])', '(?:0[1-9]|[12]\\d|3[01])', '(?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d)?'];
const DATE = new RegExp(`^(?:(?:\\d{4}([-/.])${MONTH}\\1${DAY}|${MONTH}[-/]${DAY})(?:[ T]${CLOCK})?|\\d{4}[-/]${MONTH}|${CLOCK})$`, 'u');
/** A date and its time, which may stand on two lines. */
const datePartsOf = (date: string) => date.split(/[ T]/u);
/** The form of the dates of an axis that names nothing else, all in this one form. A part of a date reads as another date, so such an axis writes each whole or not at all. */
function dateForm(names: OtherNames): string | undefined {
  if (typeof names === 'function') return undefined;
  const formOf = (date: string) => date.replace(/\d/gu, '0');
  const first = names.find(Boolean) ?? '';
  return DATE.test(first) && names.every(name => !name || (DATE.test(name) && formOf(name) === formOf(first))) ? formOf(first) : undefined;
}
/** The px that holds a date of a form on so many lines, whatever its digits. */
function dateRoom(form: string, lines: number, font: ChartTextFont): number {
  const [widest = '0'] = [...'0123456789'].sort((a, b) => widthOf(b, font) - widthOf(a, font));
  return Math.max(...(lines > 1 ? datePartsOf(form) : [form]).map(line => widthOf(line.replaceAll('0', widest), font)));
}

/** The place of one name on an axis. `column`: names stand side by side, `width` apart, in a strip of `height`. `row`: one above the other, `height` apart, in a gutter of `width`. */
export type AxisCell = { axis: 'column' | 'row'; width: number; height: number };

type AxisNameOptions = {
  /** The names a short one must not fit, where a zoomed axis draws only some of them. */
  others?: OtherNames;
  /** Thins no name while each row holds a line: the owner of the chart has declared the height of a row. */
  all?: boolean;
  /** Px of a line, where the names of one axis are drawn in two weights. */
  lineHeight?: number;
  /** Free px before and after an axis of columns, up to the edges of the canvas. */
  margin?: readonly [number, number];
};

/**
 * The px that half of the names under columns need for a form that tells them apart. It asks the same few names at any width of the axis, so a
 * wider axis never thins its names further.
 */
function columnRoom(names: readonly string[], others: OtherNames, font: ChartTextFont): number {
  const step = Math.ceil(names.length / SAMPLED_NAMES);
  const needed = names.filter((name, index) => name && index % step === 0).map(name => leastNameWidth(name, others, font)).sort((a, b) => a - b);
  return Math.max(LEAST_PITCH.column - NAME_GAP, needed[Math.ceil(needed.length / 2) - 1] ?? 0);
}

/**
 * The names of an axis, one for each place. Which are shown is arithmetic: only those and the sample of `columnRoom` are measured, so the cost
 * follows the room and not the number of names. A dot stands only where it touches no name and no other dot; between rows half a line is free
 * to each name as well, or the dot reads as the full stop of the name above. Neither is wider or taller than the strip or the gutter.
 * On an axis of dates no name is shortened, and under columns a dot also stands `NAME_GAP` clear of them.
 */
export function fitAxisNames(names: readonly string[], { axis, width, height }: AxisCell, font: ChartTextFont, { others = names, all = false, margin = [Infinity, Infinity], lineHeight: declared }: AxisNameOptions = {}): string[] {
  const pitch = axis === 'column' ? width : height;
  if (!names.length || !(width > 0 && height > 0)) return names.map(() => '');
  const lineHeight = declared ?? chartTextLineHeight(font);
  const dot = widthOf(HIDDEN_NAME, font);
  /** The height there is for a line: that of the strip, or of all rows together. */
  const tall = axis === 'row' ? height * names.length : height;
  const written = lineHeight <= tall;
  const dated = dateForm(others);
  const dates = dated && axis === 'column' && written ? dateRoom(dated, Math.floor(height / lineHeight), font) : 0;
  const least = axis === 'row' ? width : dates || (written ? columnRoom(names, others, font) : LEAST_PITCH.column - NAME_GAP);
  const thinned = dates && pitch < dates + NAME_GAP ? dot + NAME_GAP : 0;
  const every = all && height >= lineHeight - SLACK ? 1 : Math.ceil((axis === 'row' ? Math.max(LEAST_PITCH.row, lineHeight) : least + thinned + NAME_GAP) / pitch);
  // Beside a hidden name, the room that leaves its dot free, where that is enough for a name.
  const room = axis === 'row' ? width : every === 1 ? width - NAME_GAP : Math.max(least, 2 * width - dot - 2 * NAME_GAP);
  const lines = axis === 'row' && every > 1 ? 1 : Math.min(MAX_LINES, Math.floor((axis === 'row' ? height - NAME_GAP : height) / lineHeight));
  /** A name under the first or the last columns stays on the canvas. */
  const roomAt = (index: number) => axis === 'row' ? room : Math.min(room, 2 * Math.min(margin[0] + (index + 0.5) * width, margin[1] + (names.length - index - 0.5) * width));
  const fittedDate = (date: string, own: number) => {
    const parts = lines > 1 ? datePartsOf(date) : [];
    return parts.length > 1 && parts.every(part => fitsLine(part, own, font)) ? parts.join('\n') : lines > 1 && axis === 'row' ? wrapName(date, own, font) : '';
  };
  const fitted = (name: string, own: number) => fitsLine(name, own, font) ? name : dated ? fittedDate(name, own) : (lines > 1 && wrapName(name, own, font)) || fitName(name, own, others, font);
  const shown = names.flatMap((name, index) => index % every ? [] : (written && fitted(name, roomAt(index))) || '');
  /** How far from the middle of a chosen place a dot stands clear of what is written there. */
  const covers = shown.map(name => axis === 'row' ? (name ? lineHeight + DOT_HEIGHT / 2 : (lineHeight + DOT_HEIGHT) / 2) : (Math.max(dot, ...name.split('\n').map(line => widthOf(line, font))) + dot) / 2);
  const hidden = dot <= room && DOT_HEIGHT <= tall ? HIDDEN_NAME : '';
  /** Every how many places a dot has room beside the next one, counted from the middle between two names. */
  const apart = Math.ceil(((axis === 'row' ? DOT_HEIGHT : dot) + NAME_GAP) / pitch);
  const middle = Math.floor(every / 2);
  const clears = (place: number, px: number) => px >= (covers[place] ?? 0) + (dates ? NAME_GAP : 0) - SLACK;
  return names.map((_, index) => {
    const after = index % every;
    const before = (index - after) / every;
    // M4 (#4560): hidden row names get a 4px axis tick instead of a `·` placeholder; column names keep `·`.
    if (axis === 'row') return !after ? (shown[before] || (every === 1 ? hidden : '')) : '';
    if (!after) return shown[before] || hidden;
    return (after - middle) % apart === 0 && clears(before, after * pitch) && clears(before + 1, (every - after) * pitch) ? hidden : '';
  });
}

/** The names of rows `height` apart that are all written, in a gutter of `width`: each on its own row, with a dot where no short form is clear. */
export function fitRowNames(names: readonly string[], { width, height }: Size, font: ChartTextFont): string[] {
  return fitAxisNames(names, { axis: 'row', width, height }, font, { all: true, others: othersIn(names) });
}

/** How far a list of names has been measured, and the widest so far. Kept beside the names, it measures none of them twice. */
export type WidthScan = { width: number; next: number };
/** The widest of the names, or `limit` once one reaches it: the names after that one need no measuring. */
function widestUpTo(scan: WidthScan, names: readonly string[], limit: number, font: ChartTextFont, counts: (name: string) => boolean = () => true): number {
  for (; scan.next < names.length && scan.width < limit; scan.next += 1) {
    const name = names[scan.next] ?? '';
    if (counts(name)) scan.width = Math.max(scan.width, widthOf(name, font));
  }
  return Math.min(scan.width, limit);
}

/**
 * The width of the gutter of row names: that of the widest, up to `most`. It asks all the names and not only those that are drawn, because a
 * higher panel draws more of them; were the gutter to grow then, the plot would shrink and a bar could lose its value.
 */
export const nameGutter = (scan: WidthScan, names: readonly string[], most: number, font: ChartTextFont) => widestUpTo(scan, names, most, font);

/** The height of the strip of column names `pitch` apart: two lines where a name would break onto the second, and at most `most` or one line. */
export function nameStrip(scan: WidthScan, names: readonly string[], pitch: number, most: number, font: ChartTextFont): number {
  const lineHeight = chartTextLineHeight(font);
  const room = Math.max(pitch, LEAST_PITCH.column) - NAME_GAP;
  // Without steps in `most`: a strip that took its second line at once would shrink the plot of a panel that grows by 1px.
  return widestUpTo(scan, names, room + 1, font, breakable) > room ? Math.min(MAX_LINES * lineHeight, Math.max(lineHeight, most)) : lineHeight;
}

/** The part of the height under the toolbar that the plot of a filled panel keeps while a text around it can still give way. */
const PLOT_SHARE = 0.6;
/** Px of the lines of two axes: the unit above the plot and the numbers or names below it. */
export const AXIS_LINES = 48;
/** Least px of the drawing box (48px of axis text and 24px of drawing) before the panel scrolls the rest. */
export const LEAST_PLOT = 72;
/** The same in a chart with axes while something is chosen: the 64px of drawing that a 170px panel with one legend line has before the choice, so a choice does not flatten the bars it is about. */
export const LEAST_CHOSEN_PLOT = AXIS_LINES + 64;
/** Px of a table under the plot that still show some rows below its header. With less it takes the place of the plot. */
const LEAST_TABLE = 224;

/** The heights a panel has to divide, each as high as the part is by itself at the present width: none of them depends on what is shown. */
export type PanelParts = {
  /** Under the toolbar. */
  room: number;
  /** What always stays: a selection with its values, notes, the footer. */
  kept: number;
  /** The lines of the axes, which the height of the plot includes: they are texts too, so the drawing has its part without them. */
  axes?: number;
  /** Something is chosen: its line and actions stay, and may not take the drawing with them. */
  chosen?: boolean;
  /** The lines that say how to use the chart, in reading order. The last goes first. */
  hints: readonly number[];
  /** The line that says that nothing is selected. */
  quiet: number;
  /** The legend: its height with one line, with two, and so on, and the height at which it caps. */
  legend: { lines: readonly number[]; most: number };
  /** Extra lines of a selection (limits, extremes, range stats, notes) that move to the info tip last. */
  extra?: number;
  /** The line that stands in for the extra lines while they are gone (the button of the notes). It never decides what is shown, so the answer is the same with and without it. */
  instead?: number;
  /** Natural height of a legend at the side: if it would be cut beside the plot, «선택 없음» gives way too (#4560 B2-2). */
  side?: number;
  /** Least height a side legend needs for protected entries (unit, colour ramp) and one line for «+N» (#4560 FIX7 F3). */
  sideMin?: number;
  /** Padding of the plot box, which the height of the plot includes: the least height is that of the drawing inside it. */
  plotPadding?: number;
  /** An open table, its margins included. */
  table?: number;
  tableMargin?: number;
};
/** What is shown. `hints`: how many, from the first. `lines` of the legend, where all of them is the whole legend, `extra`: extra selection lines, and the height the plot takes. */
export type PanelFit = { hints: number; quiet: boolean; lines: number; extra: boolean; plot: number; table?: 'under' | 'instead'; tableHeight?: number };

/** Nothing around the plot can give way any more. */
const bare = (fit: Omit<PanelFit, 'plot'>) => fit.hints === 0 && !fit.quiet && fit.lines <= 1 && !fit.extra;

/**
 * What a filled panel shows. The texts around the plot give way in one order, only as far as the plot needs it: how to use the chart, that
 * nothing is selected, the legend down to one line, then extra lines of a selection. A table under the plot counts as a text that stays; where the
 * plot cannot have its part beside it, the table takes the place of the legend and the plot, and the plot keeps the height it has without the table.
 * Once nothing is left to give way the plot keeps a least height, and the panel scrolls the rest.
 */
export function panelFit({ table, axes = 0, chosen = false, ...parts }: PanelParts): PanelFit {
  const leastPlot = chosen && axes > 0 ? LEAST_CHOSEN_PLOT : LEAST_PLOT;
  const least = Math.max(PLOT_SHARE * parts.room + axes, parts.sideMin ?? 0);
  const floor = Math.max(leastPlot + (parts.plotPadding ?? 0), parts.sideMin ?? 0);
  const { plot, ...texts } = textsFit(parts, least);
  const alone = { ...texts, plot: bare(texts) ? Math.max(floor, plot) : Math.max(0, plot) };
  if (table === undefined) return alone;
  const under = Math.min(table, LEAST_TABLE);
  const beside = textsFit({ ...parts, kept: parts.kept + under }, least);
  const spare = beside.plot - least;
  if (spare + (beside.extra ? 0 : parts.instead ?? 0) < -SLACK) {
    const tableHeight = Math.max(leastPlot + (parts.tableMargin ?? 0), parts.room - parts.kept - sum(parts.hints.slice(0, alone.hints)) - (alone.quiet ? parts.quiet : 0) - ((alone.extra ? parts.extra : parts.instead) ?? 0));
    return { ...alone, table: 'instead', tableHeight };
  }
  const more = Math.min(table - under, Math.max(0, spare));
  return { ...beside, plot: bare(beside) ? Math.max(floor, beside.plot - more) : Math.max(0, beside.plot - more), table: 'under', tableHeight: under + more };
}

const sum = (heights: readonly number[]) => heights.reduce((all, height) => all + height, 0);

function textsFit({ room, kept, hints, quiet, legend: { lines, most }, extra = 0, instead = 0, side }: Omit<PanelParts, 'table' | 'axes' | 'chosen'>, least: number): PanelFit {
  const need = side !== undefined ? Math.max(least, side) : least;
  // A fitted legend never scrolls at its height cap: it shows whole lines up to `most` (at least one) and puts the rest behind «+N».
  const maxLines = lines.length === 0 ? 0 : Math.max(1, lines.filter(height => height <= most + SLACK).length);
  const legendHeight = (count: number) => lines[count - 1] ?? 0;
  const plotWith = (shown: Omit<PanelFit, 'plot'>) => room - kept - sum(hints.slice(0, shown.hints)) - (shown.quiet ? quiet : 0) - legendHeight(shown.lines) - (shown.extra ? extra : instead);
  const shown = { hints: hints.length, quiet: quiet > 0, lines: maxLines, extra: extra > 0 };
  const short = () => plotWith(shown) < need - SLACK;
  while (shown.hints > 0 && short()) shown.hints -= 1;
  if (short()) shown.quiet = false;
  while (shown.lines > 1 && short()) shown.lines -= 1;
  if (short()) shown.extra = false;
  return { ...shown, plot: plotWith(shown) };
}

/** Px of a drawing area in which the names of the columns have one line. A higher one lends them the half of what it has more. */
export const LOW_PANEL = 160;
/** The room under a plot in a filled panel, from the least its texts need to what a higher panel gives. */
export type PlotFoot = readonly [least: number, most: number];
export const plotFoot = ([least, most]: PlotFoot, canvas: number) => Math.min(most, least + Math.max(0, (canvas - LOW_PANEL) / 2));
/** The hole and the edge of a ring, in percent of the shorter side of its plot. In a low panel the ring takes the room around it, and keeps its size until that is back. */
export const DONUT_RING = [55, 80] as const;
export function donutRing(side: number, low: boolean): readonly [hole: number, edge: number] {
  const [hole, edge] = DONUT_RING;
  const grown = low && side > 0 ? Math.min(1.2, Math.max(1, 1.2 * LOW_PANEL / side)) : 1;
  return [hole * grown, edge * grown];
}

/** Free px on each side of a value that stands at the end of its bar, in it or past it: the distance ECharts gives a label. */
export const VALUE_DISTANCE = 5;
type Size = { width: number; height: number };
/** Whether a piece of a bar holds a label with `free` px left along it. */
export const labelFitsSegment = (label: Size & { x?: number; y?: number }, segment: Size, free = 4) => label.width + free <= Math.abs(segment.width) && label.height <= Math.abs(segment.height);

/**
 * A bar and its value. `from` and `to` run along the value axis, in px that grow with the value, from the foot of the bar to its end; `center`
 * and `thickness` lie across it.
 */
export type ValueBar = {
  from: number; to: number; center: number; thickness: number;
  /** The size of the value along and across the bar. `ink`: the part of `across` that must lie on the bar. `first`: the place to try first. `bleed`: px of a selection ring past the end. */
  text?: { along: number; across: number; ink: number; first: 'inside' | 'outside'; outside: boolean; bleed: number };
};
/** The place of what is drawn. */
export type ValueObstacle = {
  from: number; to: number; center: number; thickness: number;
  /** A stroke, which may touch the free part of a line of text. */
  stroke?: boolean;
  /** Of a text: the part of `thickness` that holds its letters. */
  ink?: number;
};
export type ValuePlace = 'inside' | 'outside' | undefined;

const meetAcross = (a: { center: number; thickness: number }, b: { center: number; thickness: number }) => Math.abs(a.center - b.center) < (a.thickness + b.thickness) / 2 - SLACK;
const [below, above] = [(a: ValueObstacle, b: ValueObstacle) => a.to <= b.from + SLACK, (a: ValueObstacle, b: ValueObstacle) => a.from >= b.to - SLACK];
/** The one answer to whether a text stands clear of what is drawn: at this size, their boxes do not meet. */
export const clears = (text: ValueObstacle, drawn: readonly ValueObstacle[]) => drawn.every(other =>
  !meetAcross(other.stroke && text.ink !== undefined ? { center: text.center, thickness: text.ink } : text, other) || below(text, other) || above(text, other));
/** The place of the value of a bar, and `at`, the end of that bar, which it moves with when the plot grows. */
type ValueSpot = ValueObstacle & { at: number };
/** Whether the values of two bars stand clear, each on the side of its own end: as the plot grows these move apart, so the values stay clear. */
const staysClear = (text: ValueSpot, other: ValueSpot) => clears(text, [other])
  && (!meetAcross(text, other) || Math.abs(other.at - text.at) <= SLACK || (other.at > text.at ? below : above)(text, other));

/** The first place past `start`, `VALUE_DISTANCE` clear of what is drawn, for a text of `length` px before `limit`. All run the way of `direction`. */
export function firstGap(length: number, across: { center: number; thickness: number }, { start, limit, direction }: { start: number; limit: number; direction: number }, drawn: readonly ValueObstacle[]): number | undefined {
  const taken = drawn.filter(other => meetAcross(across, other)).map(({ from, to }) => direction > 0 ? { from, to } : { from: -to, to: -from }).sort((a, b) => a.from - b.from);
  let cursor = start;
  for (const { from, to } of taken) {
    if (length <= Math.min(limit, from - VALUE_DISTANCE) - cursor) return cursor;
    cursor = Math.max(cursor, to + VALUE_DISTANCE);
  }
  return length <= limit - cursor ? cursor : undefined;
}

/**
 * Where the value of each bar is written whole: inside the bar at its end, else past its end, else nowhere. `first: 'outside'` asks the other
 * way round. Every comparison between bars is of two places that move apart as the plot grows, so a larger plot loses no value to another bar,
 * only to an obstacle that then crosses its place. A value past the end of its bar yields to each longer bar beside it, and any value to an
 * earlier bar's, in the place where that one is tried first and, unless it is written there, in the other one too.
 */
export function placeValues(bars: readonly ValueBar[], obstacles: readonly ValueObstacle[], room: { along: readonly [number, number]; across: readonly [number, number] }): ValuePlace[] {
  const places: ValuePlace[] = bars.map(() => undefined);
  const order = bars.map((_, i) => i).sort((a, b) => (bars[a]?.center ?? 0) - (bars[b]?.center ?? 0));
  const rank = new Map(order.map((bar, i) => [bar, i]));
  const widest = bars.reduce((most, bar) => Math.max(most, bar.thickness, bar.text?.across ?? 0), 0);
  const signOf = (bar: ValueBar) => bar.to < bar.from ? -1 : 1;
  type Text = NonNullable<ValueBar['text']>;
  const spotOf = (bar: ValueBar, { along, across, ink, bleed }: Text, place: 'inside' | 'outside'): ValueSpot => {
    const sign = signOf(bar);
    const near = bar.to + sign * (place === 'inside' ? -VALUE_DISTANCE : VALUE_DISTANCE + bleed);
    const far = near + (place === 'inside' ? -sign : sign) * along;
    return { from: Math.min(near, far), to: Math.max(near, far), center: bar.center, thickness: across, at: bar.to, ink };
  };
  bars.forEach((bar, index) => {
    const { text } = bar;
    if (!text) return;
    const [low, high] = [bar.center - text.across / 2, bar.center + text.across / 2];
    if (low < room.across[0] - SLACK || high > room.across[1] + SLACK) return;
    const sign = signOf(bar);
    const across = { center: bar.center, thickness: text.across };
    const marks = obstacles.filter(mark => meetAcross(across, mark));
    const besideFree = (spot: ValueSpot, place: 'inside' | 'outside', step: 1 | -1) => {
      for (let i = (rank.get(index) ?? 0) + step; i >= 0 && i < order.length; i += step) {
        const other = order[i] ?? 0;
        const beside = bars[other];
        if (!beside || Math.abs(beside.center - bar.center) >= (text.across + widest) / 2) return true;
        if (signOf(beside) !== sign) continue;
        if (place === 'outside' && sign * beside.to > sign * bar.to + SLACK && meetAcross(across, beside)) return false;
        const words = beside.text;
        if (!words || other > index) continue;
        const tried = places[other] === words.first ? [words.first] : words.outside ? ['inside', 'outside'] as const : ['inside'] as const;
        if (!tried.every(each => staysClear(spot, spotOf(beside, words, each)))) return false;
      }
      return true;
    };
    const free = (place: 'inside' | 'outside') => {
      const spot = spotOf(bar, text, place);
      const held = place === 'inside' ? labelFitsSegment({ width: text.along, height: text.ink }, { width: bar.to - bar.from, height: bar.thickness }, 2 * VALUE_DISTANCE)
        : text.outside && spot.from >= room.along[0] - SLACK && spot.to <= room.along[1] + SLACK;
      return held && clears(spot, marks) && besideFree(spot, place, 1) && besideFree(spot, place, -1);
    };
    places[index] = ([text.first, text.first === 'inside' ? 'outside' : 'inside'] as const).find(free);
  });
  return places;
}
