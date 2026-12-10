import { expect, it } from 'vitest';
import { MODEL_HEADER_ALIASES as serverAliases } from '../modules/log-knowledge/domain/import-headers.js';
import { MODEL_HEADER_ALIASES, MODEL_TEMPLATE_COLUMNS, MODEL_UNSUPPORTED_GRID_HEADERS } from '../../../../menus/log-dev/log-knowledge/src/importTemplate.js';

it('uses exactly the server’s model header aliases in the catalog menu', () => {
  expect(MODEL_HEADER_ALIASES).toEqual(serverAliases);
});

it('classifies every server header alias as a grid column or an unsupported header', () => {
  const gridColumns = new Map<string, readonly string[]>(MODEL_TEMPLATE_COLUMNS.map(column => [column.field, column.headerAliases]));
  const unsupported = Object.entries(serverAliases).flatMap(([field, aliases]) => {
    const gridAliases = gridColumns.get(field);
    if (!gridAliases) return aliases;
    expect(gridAliases).toEqual(expect.arrayContaining([...aliases]));
    return [];
  });
  expect(MODEL_UNSUPPORTED_GRID_HEADERS).toEqual(unsupported);
});
