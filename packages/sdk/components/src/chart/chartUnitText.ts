/** How a unit is written beside a word or a value (chart contract §16 (15)). Kept apart from `chartUnit`, which measures, so a text builder loads without a browser. */

export const bareUnit = (unit: string | undefined) => unit?.trim() ?? '';

/** An axis name or a column header with its unit. */
export const withUnit = (label: string, unit: string | undefined) => bareUnit(unit) ? `${label} (${bareUnit(unit)})` : label;

/** A value in a reading, with its unit. */
export const valueWithUnit = (value: string, unit: string | undefined) => bareUnit(unit) ? `${value} ${bareUnit(unit)}` : value;

/** The unit a series says for itself in the picture: only one its axis does not say. */
export const ownUnit = (seriesUnit: string | undefined, axisUnit: string | undefined) => bareUnit(seriesUnit) === bareUnit(axisUnit) ? '' : bareUnit(seriesUnit);
