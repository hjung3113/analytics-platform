import { GenMenuError } from './errors.ts';

export const CODEOWNERS = '.github/CODEOWNERS';

function entry(line: string): { path: string; owners: string } | undefined {
  const match = /^(\/?(?:menus|platform)\/\S*)(?:[ \t]+(.*))?$/.exec(line.trim());
  if (!match) return undefined;
  const [, rawPath, owners = ''] = match;
  return { path: rawPath.startsWith('/') ? rawPath : `/${rawPath}`, owners };
}

export function codeownersPaths(lines: string[]): string[] {
  return lines.flatMap(line => entry(line)?.path ?? []);
}

/** Use the existing parent owner and insert among its alphabetized direct children. */
export function insertCodeowner(lines: string[], folder: string): string | undefined {
  const path = `/${folder}/`;
  const parent = path.slice(0, path.lastIndexOf('/', path.length - 2) + 1);
  const rows = lines.flatMap((line, index) => {
    const parsed = entry(line);
    return parsed === undefined ? [] : [{ ...parsed, index }];
  });
  if (rows.some(row => row.path === path)) return undefined;

  const parentRow = rows.filter(row => row.path === parent).at(-1);
  const siblings = rows.filter(row => row.path.startsWith(parent) && /^[^/]+\/$/.test(row.path.slice(parent.length)));
  const menuRows = rows.filter(row => row.path.startsWith('/menus/'));
  const defaultRow = rows.filter(row => row.path === '/platform/').at(-1);
  const owner = parentRow ?? siblings[0] ?? defaultRow;
  if (!owner?.owners) throw new GenMenuError(`${CODEOWNERS}: no owner to inherit for ${path}`);

  let insertAt = (parentRow?.index ?? menuRows.at(-1)?.index ?? owner.index) + 1;
  if (parentRow === undefined && siblings[0] !== undefined) insertAt = siblings[0].index;
  for (const row of siblings) {
    // Later overrides (such as the second platform section) stay in their own block.
    if (row.index !== insertAt || row.path > path) break;
    insertAt++;
  }
  const line = `${path} ${owner.owners}`;
  lines.splice(insertAt, 0, line);
  return line;
}

/** A group path identifies its row independent of formatting and owner changes. */
export function codeownerRow(lines: string[], folder: string): string | undefined {
  const path = `/${folder}/`;
  const matches = lines.filter(line => entry(line)?.path === path);
  if (matches.length > 1) throw new GenMenuError(`--remove: ${CODEOWNERS} has multiple entries for ${path}`);
  return matches[0];
}
