import { ROUND_WORKSPACE_ID } from '@ap/contracts';
import { expect, it } from 'vitest';

import { ENVELOPE, json, ready } from './test-support.js';

it.each(['ok', 'error'] as const)('carries a workspace %s answer through menu-query', async outcome => {
  const params = { projectId: '8d619fa9-39f6-4088-89b6-d8ba44851228' };
  const body = { ...ENVELOPE, outcome, data: null, ...(outcome === 'error' ? { message: 'projectId must be UUID' } : {}) };
  const query = { endpoint: ROUND_WORKSPACE_ID, context: {}, params };
  const { adapter, sent } = await ready(() => json(body));
  expect(await adapter.menuQuery(query)).toEqual(body);
  expect(sent()).toMatchObject([{ method: 'POST', path: '/api/v1/menu-query', body: query }]);
});
