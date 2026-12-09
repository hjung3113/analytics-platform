import { expect, it } from 'vitest';
import { MODEL_HEADER_ALIASES as serverAliases } from '../modules/log-knowledge/domain/import-headers.js';
import { MODEL_HEADER_ALIASES } from '../../../../menus/log-dev/log-knowledge/src/importTemplate.js';

it('uses exactly the server’s model header aliases in the catalog menu', () => {
  expect(MODEL_HEADER_ALIASES).toEqual(serverAliases);
});
