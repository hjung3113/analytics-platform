import { GenMenuError } from './errors.ts';

export const CODEOWNERS = '.github/CODEOWNERS';

function entry(line: string): { path: string; owners: string } | undefined {
  const match = /^(\/?(?:menus|platform)\/\S*)(?:[ \t]+(.*))?$/.exec(line.trim());
  if (!match) return undefined;
  const [, rawPath, owners = ''] = match;
  return { path: rawPath.startsWith('/') ? rawPath : `/${rawPath}`, owners };
}

type CodeownersLine = {
  text: string;
  eol: string;
  start: number;
  end: number;
  entry: ReturnType<typeof entry>;
};

/** Read physical lines and keep the span of each line including its own terminator. */
export function readCodeownersLines(text: string): CodeownersLine[] {
  const lines: CodeownersLine[] = [];
  for (const match of text.matchAll(/([^\n]*?)(\r?\n|$)/g)) {
    if (match[0] === '') break;
    const [, body, eol] = match;
    lines.push({ text: body, eol, start: match.index, end: match.index + match[0].length, entry: entry(body) });
  }
  return lines;
}

/** Use the existing parent owner and insert among its alphabetized direct children. */
export function insertCodeowner(text: string, folder: string): { line: string; after: string } | undefined {
  const path = `/${folder}/`;
  const parent = path.slice(0, path.lastIndexOf('/', path.length - 2) + 1);
  const lines = readCodeownersLines(text);
  if (codeownerRow(lines, folder) !== undefined) return undefined;
  const rows = lines.flatMap(({ entry }, index) => entry === undefined ? [] : [{ ...entry, index }]);

  const parentRow = rows.filter(row => row.path === parent).at(-1);
  const isSibling = (path: string): boolean => path.startsWith(parent) && /^[^/]+\/$/.test(path.slice(parent.length));
  const firstSibling = rows.find(row => isSibling(row.path));
  const menuRows = rows.filter(row => row.path.startsWith('/menus/'));
  const defaultRow = rows.filter(row => row.path === '/platform/').at(-1);
  const owner = parentRow ?? firstSibling ?? defaultRow;
  if (!owner?.owners) throw new GenMenuError(`${CODEOWNERS}: no owner to inherit for ${path}`);

  let insertAt = (parentRow?.index ?? menuRows.at(-1)?.index ?? owner.index) + 1;
  if (parentRow === undefined && firstSibling !== undefined) insertAt = firstSibling.index;
  for (let index = insertAt; index < lines.length; index++) {
    const row = lines[index];
    if (row.text.trimStart().startsWith('#')) continue;
    // Later overrides (such as the second platform section) stay in their own block.
    if (row.entry === undefined || !isSibling(row.entry.path) || row.entry.path > path) break;
    insertAt = index + 1;
  }
  const line = `${path} ${owner.owners}`;
  const next = lines[insertAt];
  const prev = lines[insertAt - 1];
  const eol = next?.eol || prev?.eol || lines[insertAt - 2]?.eol || '\n';
  const at = next?.start ?? text.length;
  // Appending after an unterminated line needs a separator and keeps EOF unterminated.
  const inserted = prev?.eol === '' ? `${eol}${line}` : `${line}${eol}`;
  return { line, after: text.slice(0, at) + inserted + text.slice(at) };
}

/** A group path identifies its row independent of formatting and owner changes. */
export function codeownerRow(lines: CodeownersLine[], folder: string): CodeownersLine | undefined {
  const path = `/${folder}/`;
  const matches = lines.flatMap((line, index) => line.entry?.path === path ? [{ line, number: index + 1 }] : []);
  if (matches.length > 1) {
    const rows = matches.map(match => match.number).join(', ');
    throw new GenMenuError(`${CODEOWNERS} has multiple entries for ${path} (rows ${rows})`);
  }
  return matches[0]?.line;
}
