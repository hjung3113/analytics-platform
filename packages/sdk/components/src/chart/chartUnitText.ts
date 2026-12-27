/** How a unit is written beside a word or a value (chart contract §16 (15)). Kept apart from `chartUnit`, so a text builder loads without the chart's geometry. */

/** The one place that trims a unit and puts it on one line: a blank unit is no unit. */
export const bareUnit = (unit: string | undefined) => unit?.trim().replace(/\s+/gu, ' ') ?? '';

/** Where `said` begins at the end of a text, or -1. Any white space of the text stands for a space of `said`: a menu may keep the letters of a unit together with another one. */
const startOfEnding = (text: string, said: string) => text.search(new RegExp(`${said.replace(/[\\^$.*+?()[\]{}|/]/gu, '\\$&').replaceAll(' ', '\\s+')}$`, 'u'));

/** A label without the unit that a menu has written at its end in the way of `withUnit`. */
export function bareLabel(label: string, unit: string | undefined): string {
  const [text, bare] = [label.trimEnd(), bareUnit(unit)];
  const at = bare ? startOfEnding(text, `(${bare})`) : -1;
  return at < 0 ? label : text.slice(0, at).trimEnd();
}
/** An axis name or a column header with its unit, once. */
export const withUnit = (label: string, unit: string | undefined) => bareUnit(unit) && bareLabel(label, unit) === label ? `${label} (${bareUnit(unit)})` : label;

const LATIN_LETTER = /\p{Script=Latin}/u;
/** Whether a menu's format has written the unit already. `5 ms` ends in the letter `s` and not in the unit `s`. */
function saysUnit(value: string, unit: string): boolean {
  const text = value.trimEnd();
  const at = startOfEnding(text, unit);
  return at >= 0 && !(LATIN_LETTER.test(unit.charAt(0)) && LATIN_LETTER.test(text.charAt(at - 1)));
}

/** A value in a reading, with its unit once. Nothing else appends a unit. `gap` stands between the two. */
export function valueWithUnit(value: string, unit: string | undefined, gap = ' '): string {
  const bare = bareUnit(unit);
  return !bare || saysUnit(value, bare) ? value : `${value}${gap}${bare}`;
}

/** A formatted value without the declared unit that a menu's format appended at its end. */
export function bareValue(value: string, unit: string | undefined): string {
  const bare = bareUnit(unit);
  if (!bare) return value;
  const text = value.trimEnd();
  const at = startOfEnding(text, bare);
  if (at < 0 || (LATIN_LETTER.test(bare.charAt(0)) && LATIN_LETTER.test(text.charAt(at - 1)))) return value;
  return text.slice(0, at).trimEnd() || value;
}

/** A column of a table: its header says the unit, a reading that names the column does not. */
export type UnitColumn = { name: string; unit?: string };
export const columnHeader = ({ name, unit }: UnitColumn) => withUnit(name, unit);

/** The unit a series says for itself in the picture: only one its axis does not say. */
export const ownUnit = (seriesUnit: string | undefined, axisUnit: string | undefined) => bareUnit(seriesUnit) === bareUnit(axisUnit) ? '' : bareUnit(seriesUnit);

/** Px of an axis name, whose size is fixed. */
const NAME_SIZE = 12;
const THIN = new Set("ijltfrI.,:;/|'()[] -°·");
const BROAD = new Set('mwMW%@&‰…');
/** Hangul Jamo and up: letters as wide as they are high, and the units that Unicode writes as one square. */
const [WIDE_FROM, SQUARE_FROM, SQUARE_TO] = [0x1100, 0x3300, 0x33FF];
type Bounds = { /** No common font draws the letter wider, in em. */ most: number; /** None draws it narrower. */ least: number };
function boundsOf(letter: string): Bounds {
  const code = letter.codePointAt(0) ?? 0;
  if (code >= SQUARE_FROM && code <= SQUARE_TO) return { most: 1.45, least: 0.8 };
  if (THIN.has(letter)) return { most: 0.45, least: 0.2 };
  if (code >= WIDE_FROM || BROAD.has(letter)) return { most: 1, least: 0.8 };
  if (/\d/u.test(letter)) return { most: 0.65, least: 0.4 };
  return { most: /\p{Lu}/u.test(letter) ? 0.8 : 0.6, least: 0.4 };
}
const widthBy = (text: string, bound: keyof Bounds) => [...text].reduce((sum, letter) => sum + boundsOf(letter)[bound], 0) * NAME_SIZE;
/**
 * Px that a text takes at most as an axis name. It asks no font, so the place of a unit is the same before and after a web font arrives. A font
 * that is wider still is the business of `placeAxisNames`, which keeps the drawn name on the canvas.
 */
export const unitWidth = (text: string) => widthBy(text, 'most');
/** Px that a text takes at least. */
export const leastUnitWidth = (text: string) => widthBy(text, 'least');
