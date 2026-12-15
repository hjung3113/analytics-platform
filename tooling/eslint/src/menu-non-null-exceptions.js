import { relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

// #4032: repository-relative paths held by concurrent cleanup lanes.
export const menuNonNullExceptions = {};

/** @param {string} file */
export function isMenuNonNullException(file) {
  const path = relative(repoRoot, file).split(sep).join('/');
  return Object.keys(menuNonNullExceptions).some(directory => path.startsWith(`${directory}/`));
}
