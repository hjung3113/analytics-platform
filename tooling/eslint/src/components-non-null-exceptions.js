import { relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

// #4032 L1b: remove each entry when its last production assertion is fixed. A trailing slash marks a directory.
export const componentsNonNullExceptions = {
  'packages/sdk/components/src/chart/': 'The motion lane owns the chart tree.',
};

/** @param {string} file */
export function isComponentsNonNullException(file) {
  const path = relative(repoRoot, file).split(sep).join('/');
  return Object.keys(componentsNonNullExceptions).some(entry => entry.endsWith('/') ? path.startsWith(entry) : path === entry);
}
