/**
 * Platform-wide equipment ID rule (#3448): ASCII letters (either case) and digits, 1–10 characters.
 * Disallows `.`, `/`, `-`, `_`, whitespace, and non-ASCII characters so composite IDs (e.g. `<equipmentId>.H1`) stay unambiguous.
 */
export const EQUIPMENT_ID_MAX = 10;
export const EQUIPMENT_ID_PATTERN = /^[A-Za-z0-9]{1,10}$/;

export function isEquipmentId(value: unknown): value is string {
  return typeof value === 'string' && EQUIPMENT_ID_PATTERN.test(value);
}
