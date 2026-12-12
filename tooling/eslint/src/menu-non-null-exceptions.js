import { relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

// #4032: repository-relative paths held by concurrent cleanup lanes.
export const menuNonNullExceptions = {
  'menus/log-dev': 'The log-dev cleanup lane owns changes under this menu family.',
  'menus/mars/hw-time': 'The HW Time cleanup lane owns changes in this menu.',
};

/** @param {string} file */
export function isMenuNonNullException(file) {
  const path = relative(repoRoot, file).split(sep).join('/');
  return Object.keys(menuNonNullExceptions).some(directory => path.startsWith(`${directory}/`));
}
