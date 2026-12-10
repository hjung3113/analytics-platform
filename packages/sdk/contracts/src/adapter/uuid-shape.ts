export const UUID_SHAPE_SOURCE = '[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}';
export const UUID_IN_TEXT = new RegExp(UUID_SHAPE_SOURCE, 'g');
const UUID_SHAPE = new RegExp(`^${UUID_SHAPE_SOURCE}$`);

/**
 * Whether `value` has the UUID shape (any version, either case): the id check menus run on route ids, link targets and mock
 * inputs. It checks the shape only; the server still decides whether the id exists and is readable.
 */
export function isUuid(value: string): boolean {
  return UUID_SHAPE.test(value);
}
