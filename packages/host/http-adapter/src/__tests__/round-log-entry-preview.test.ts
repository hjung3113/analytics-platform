import { ROUND_LOG_ENTRY_PREVIEW_ID, ROUND_LOG_PREVIEW_REFUSALS, type RoundLogPreviewRefusal } from '@ap/contracts';
import { expect, it } from 'vitest';

import { ENVELOPE, json, ready } from './test-support.js';

it('carries each Round log preview refusal code across the menu-query transport', async () => {
  const roundId = '8d619fa9-39f6-4088-89b6-d8ba44851228';
  const params = { roundId, fileRef: '8000fd55-9380-43fb-8072-23d42247487e#path/one#2.log', line: 1, limit: 2 };
  for (const message of Object.keys(ROUND_LOG_PREVIEW_REFUSALS) as RoundLogPreviewRefusal[]) {
    const body = { ...ENVELOPE, outcome: ROUND_LOG_PREVIEW_REFUSALS[message], data: null, message };
    const { adapter } = await ready(() => json(body));
    expect(await adapter.menuQuery({ endpoint: ROUND_LOG_ENTRY_PREVIEW_ID, context: {}, params })).toEqual(body);
  }
});
