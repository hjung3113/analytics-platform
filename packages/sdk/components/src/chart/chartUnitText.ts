/** How a unit is written beside a word or a value (chart contract §16 (15)). Kept apart from `chartUnit`, which measures, so a text builder loads without a browser. */

/** The one place that trims: a blank unit is no unit. */
export const bareUnit = (unit: string | undefined) => unit?.trim() ?? '';

/** An axis name or a column header with its unit. */
export const withUnit = (label: string, unit: string | undefined) => bareUnit(unit) ? `${label} (${bareUnit(unit)})` : label;

const LATIN_LETTER = /\p{Script=Latin}/u;
/** Whether a menu's format has written the unit already. `5 ms` ends in the letter `s` and not in the unit `s`. */
function saysUnit(value: string, unit: string): boolean {
  const text = value.trimEnd();
  if (!text.endsWith(unit)) return false;
  return !(LATIN_LETTER.test(unit.charAt(0)) && LATIN_LETTER.test(text.charAt(text.length - unit.length - 1)));
}

/** A value in a reading, with its unit once. */
export function valueWithUnit(value: string, unit: string | undefined): string {
  const bare = bareUnit(unit);
  return !bare || saysUnit(value, bare) ? value : `${value} ${bare}`;
}

/** The unit a series says for itself in the picture: only one its axis does not say. */
export const ownUnit = (seriesUnit: string | undefined, axisUnit: string | undefined) => bareUnit(seriesUnit) === bareUnit(axisUnit) ? '' : bareUnit(seriesUnit);
