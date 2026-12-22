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

/** What is left of a name of which the start, or the start and the end, are kept. */
const startOf = (letters: readonly string[], count: number) => letters.slice(0, count).join('').trimEnd();
const endsOf = (letters: readonly string[], count: number) => [startOf(letters, Math.ceil(count / 2)), letters.slice(letters.length - Math.floor(count / 2)).join('').trimStart()] as const;

/**
 * A name in `width`: whole, else its start, else, where that start fits another of `others`, its start and end. Empty when each of those
 * fits another name too, or has no room. `keepEnd` keeps the end always, for names whose start says only what kind of thing they are.
 */
export function fitName(name: string, width: number, others: OtherNames, font: ChartTextFont, { keepEnd = false } = {}): string {
  if (widthOf(name, font) <= width) return name;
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
};
/** `value` holds the share too when that is shown, and is empty when the value is dropped. */
export type FittedParts = { name: string; value: string };

/** Everything a mark has to say. */
export const wholeParts = ({ name, note, value, share }: ChartTextParts): FittedParts => ({ name: note ? name + PART_GAP + note : name, value: share ? value + PART_GAP + share : value });
const joined = ({ name, value }: FittedParts) => value ? name + VALUE_GAP + value : name;
const plainParts = (parts: ChartTextParts) => wholeParts({ ...parts, share: undefined });
/** A cut note must not fit that of another repeat either. */
const othersOfNoted = (others: OtherNames, repeats: readonly string[] = []): OtherNames => (head, tail, name) => ambiguous(name, others, head, tail) || ambiguous(name, repeats, head, tail);

/** The width of what is written of a mark, and whether all of its words fit on one line. */
export const fittedWidth = (words: FittedParts, font: ChartTextFont) => widthOf(joined(words), font);
export const partsFit = (parts: ChartTextParts, width: number, font: ChartTextFont) => fittedWidth(wholeParts(parts), font) <= width;

/** The words of one mark on one line. */
export function fitParts(parts: ChartTextParts, width: number, others: OtherNames, font: ChartTextFont, options?: { keepEnd?: boolean }): FittedParts {
  const { name, value } = parts;
  if (parts.share && partsFit(parts, width, font)) return wholeParts(parts);
  const plain = plainParts(parts);
  if (widthOf(joined(plain), font) <= width) return plain;
  const note = plain.name.slice(name.length);
  const beside = value && fitName(name, width - widthOf(note + VALUE_GAP + value, font), others, font, options);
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
  return { name, value: parts.value ? Math.min(fittedWidth(plain, font), short + widthOf(note + VALUE_GAP + parts.value, font)) : name };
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
