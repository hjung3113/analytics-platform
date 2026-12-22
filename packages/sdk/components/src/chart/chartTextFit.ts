import { chartTextLineHeight, measureChartText, type ChartTextFont } from './chartTextMeasure';

/**
 * The one rule for chart text that has less room than it needs (chart contract §16 (15)). A value is whole or absent. In order: name, value
 * and share; no share; the name on two lines, where there is height; a shorter name that still names one thing; no value; no name. On an
 * axis names are thinned evenly, with a dot where each hidden one was; a mark says by itself that something stands there.
 */

/** What stands in the place of an axis name that is not drawn, so the reader sees that there is one. */
const HIDDEN_NAME = '·';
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
/** Free px between the names of neighbouring columns, and between two dots. */
const NAME_GAP = 4;

const widthOf = measureChartText;

/** The least a name is shortened to, without its ellipsis: what a layout keeps free beside a value. */
export const leastName = (name: string) => new RegExp(`^(?:\\s*\\S){0,${LEAST_LETTERS}}`, 'u').exec(name)?.[0] ?? '';
const namesNothing = (kept: string) => [...kept.replace(/\s/gu, '')].length < LEAST_LETTERS;
export const ellipsisWidth = (font: ChartTextFont) => widthOf(ELLIPSIS, font);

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
  const words = (count: number) => `${letters.slice(0, count).join('').trimEnd()}${ELLIPSIS}`;
  const count = longestFit(LEAST_LETTERS, letters.length - 1, words, width, font);
  return count && !namesNothing(letters.slice(0, count).join('')) ? words(count) : '';
}

/** Whether what is kept of a name fits another name too. */
const ambiguous = (name: string, others: readonly string[], head: string, tail = '') => others.some(other => other !== name && other.startsWith(head) && other.endsWith(tail));

/**
 * A name in `width`: whole, else its start, else, where that start fits another of `others`, its start and end. Empty when each of those
 * fits another name too, or has no room. `keepEnd` keeps the end always, for names whose start says only what kind of thing they are.
 */
export function fitName(name: string, width: number, others: readonly string[], font: ChartTextFont, { keepEnd = false } = {}): string {
  if (widthOf(name, font) <= width) return name;
  if (!keepEnd) {
    const start = fitStart(name, width, font);
    if (!start || !ambiguous(name, others, start.slice(0, -ELLIPSIS.length))) return start;
  }
  const letters = [...name];
  const ends = (count: number) => [letters.slice(0, Math.ceil(count / 2)).join('').trimEnd(), letters.slice(letters.length - Math.floor(count / 2)).join('').trimStart()] as const;
  const count = longestFit(LEAST_LETTERS, letters.length - 1, kept => ends(kept).join(ELLIPSIS), width, font);
  if (!count) return '';
  const [head, tail] = ends(count);
  return namesNothing(head + tail) || ambiguous(name, others, head, tail) ? '' : `${head}${ELLIPSIS}${tail}`;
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
};
/** `value` holds the share too when that is shown, and is empty when the value is dropped. */
export type FittedParts = { name: string; value: string };

/** Everything a mark has to say. */
export const wholeParts = ({ name, note, value, share }: ChartTextParts): FittedParts => ({ name: note ? name + PART_GAP + note : name, value: share ? value + PART_GAP + share : value });
const joined = ({ name, value }: FittedParts) => value ? name + VALUE_GAP + value : name;

/** The width of a mark's words on one line with nothing dropped, and whether they fit. */
export const partsWidth = (parts: ChartTextParts, font: ChartTextFont) => widthOf(joined(wholeParts(parts)), font);
export const partsFit = (parts: ChartTextParts, width: number, font: ChartTextFont) => partsWidth(parts, font) <= width;

/** The words of one mark on one line. */
export function fitParts(parts: ChartTextParts, width: number, others: readonly string[], font: ChartTextFont, options?: { keepEnd?: boolean }): FittedParts {
  const { name, value } = parts;
  if (parts.share && partsFit(parts, width, font)) return wholeParts(parts);
  const plain = wholeParts({ ...parts, share: undefined });
  if (widthOf(joined(plain), font) <= width) return plain;
  const note = plain.name.slice(name.length);
  const beside = value && fitName(name, width - widthOf(note + VALUE_GAP + value, font), others, font, options);
  if (beside) return { name: beside + note, value };
  const alone = fitName(name, width - widthOf(note, font), others, font, options);
  if (alone) return { name: alone + note, value: '' };
  // The note takes the room even of three letters, so it is cut too. The name without it would name the first of the repeats.
  return { name: note && fitName(plain.name, width, [...others, ...parts.repeats ?? []], font), value: '' };
}

/** A name may go on to the next line after a space, `-`, `_` or `/`, and between two letters of a script that is written without spaces. */
const breaksBetween = (before: string, after: string) => /[-_/\s]/u.test(before) || /\s/u.test(after) || (/[\u1100-\uffff]/u.test(before) && /[\u1100-\uffff]/u.test(after));

/** The whole name on two lines; empty when it does not fit them. */
function wrapName(name: string, width: number, font: ChartTextFont): string {
  const letters = [...name];
  let count = longestFit(1, letters.length - 1, kept => letters.slice(0, kept).join('').trimEnd(), width, font);
  while (count > 0 && !breaksBetween(letters[count - 1] ?? '', letters[count] ?? '')) count -= 1;
  const rest = letters.slice(count).join('').trimStart();
  return count && widthOf(rest, font) <= width ? `${letters.slice(0, count).join('').trimEnd()}\n${rest}` : '';
}

/** The place of one name on an axis. `column`: names stand side by side, `width` apart, in a strip of `height`. `row`: one above the other, `height` apart, in a gutter of `width`. */
export type AxisCell = { axis: 'column' | 'row'; width: number; height: number };

/**
 * The names of an axis, one for each place. Which are shown is arithmetic: only those are measured, so the cost follows the room and not the
 * number of names. A dot stands only where it touches no name and no other dot. Neither is wider or taller than the strip or the gutter.
 */
export function fitAxisNames(names: readonly string[], { axis, width, height }: AxisCell, font: ChartTextFont): string[] {
  const pitch = axis === 'column' ? width : height;
  if (!names.length || !(width > 0 && height > 0)) return names.map(() => '');
  const every = Math.ceil(LEAST_PITCH[axis] / pitch);
  const dot = widthOf(HIDDEN_NAME, font);
  // Between the dots on its two sides, or, where they stand too close for a name, up to the next name.
  const between = every > 1 ? 2 * width - dot - 2 * NAME_GAP : width - NAME_GAP;
  const room = axis === 'row' ? width : between >= LEAST_PITCH.column - NAME_GAP || every === 1 ? between : every * width - NAME_GAP;
  /** The height there is for a line: that of the strip, or of all rows together. */
  const tall = axis === 'row' ? height * names.length : height;
  const lineHeight = chartTextLineHeight(font);
  const covers = axis === 'row' ? (lineHeight + DOT_HEIGHT) / 2 : (room + dot) / 2;
  const hidden = dot <= room && DOT_HEIGHT <= tall ? HIDDEN_NAME : '';
  /** Every how many places a dot has room beside the next one, counted from the middle between two names. */
  const apart = Math.ceil(((axis === 'row' ? DOT_HEIGHT : dot) + NAME_GAP) / pitch);
  const middle = Math.floor(every / 2);
  const lines = axis === 'row' && every > 1 ? 1 : Math.min(MAX_LINES, Math.floor(height / lineHeight));
  return names.map((name, index) => {
    const after = index % every;
    if (after) {
      const next = index - after + every;
      const nearest = next < names.length ? Math.min(after, next - index) : after;
      return nearest * pitch < covers || (after - middle) % apart ? '' : hidden;
    }
    if (lineHeight > tall) return hidden;
    if (widthOf(name, font) <= room) return name;
    return (lines > 1 && wrapName(name, room, font)) || fitName(name, room, names, font) || hidden;
  });
}
