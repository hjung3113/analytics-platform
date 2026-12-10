export const UUID_IN_TEXT = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi;
const UUID_SHAPE = new RegExp(`^${UUID_IN_TEXT.source}$`, 'i');

/**
 * Whether `value` has the UUID shape (any version, either case): the id check menus run on route ids, link targets and mock
 * inputs. It checks the shape only; the server still decides whether the id exists and is readable.
 */
export function isUuid(value: string): boolean {
  return UUID_SHAPE.test(value);
}

