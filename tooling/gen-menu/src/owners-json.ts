import { GenMenuError } from './errors.ts';

export const OWNERS_JSON = 'tooling/architecture/owners.json';

const OWNERS_BLOCK = /(^ {2}"owners": \{\r?\n)([\s\S]*?)(?=\r?\n {2}\})/m;

/** The rows of the "owners" object, one per line; every byte outside that object stays as it is. */
function ownersBlock(text: string): { rows: string[]; write: (rows: string[]) => string } {
  const match = OWNERS_BLOCK.exec(text);
  if (match === null) throw new GenMenuError(`${OWNERS_JSON}: no "owners" rows to edit`);
  const [whole, head = '', body = ''] = match;
  const eol = head.endsWith('\r\n') ? '\r\n' : '\n';
  return {
    rows: body.split(/,\r?\n/),
    write: rows => `${text.slice(0, match.index)}${head}${rows.join(`,${eol}`)}${text.slice(match.index + whole.length)}`,
  };
}

/** The row of one package folder, without indent or comma. */
export function ownerRow(text: string, folder: string): string | undefined {
  const key = `${JSON.stringify(folder)}:`;
  return ownersBlock(text).rows.map(row => row.trim()).find(row => row.startsWith(key));
}

/** Insert among the path-sorted rows; a folder that already has a row keeps it. */
export function insertOwnerRow(text: string, folder: string, role: string): { line: string; after: string } | undefined {
  if (ownerRow(text, folder) !== undefined) return undefined;
  const { rows, write } = ownersBlock(text);
  const line = `${JSON.stringify(folder)}: ${JSON.stringify(role)}`;
  const next = rows.findIndex(row => row.trim() > line);
  rows.splice(next === -1 ? rows.length : next, 0, `    ${line}`);
  return { line, after: write(rows) };
}

export function removeOwnerRow(text: string, line: string): string | undefined {
  const { rows, write } = ownersBlock(text);
  const kept = rows.filter(row => row.trim() !== line);
  return kept.length === rows.length - 1 ? write(kept) : undefined;
}
