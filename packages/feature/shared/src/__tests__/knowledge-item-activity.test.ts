import { describe, expect, it } from 'vitest';

import { KNOWLEDGE_ITEM_ACTIVITY_KINDS_BY_CATEGORY } from '../knowledge-item-activity.js';

describe('knowledge Item activity categories', () => {
  it('exposes comments, history and the Item file attach entries (#3808 f)', () => {
    expect(KNOWLEDGE_ITEM_ACTIVITY_KINDS_BY_CATEGORY).toEqual({
      comment: ['comment'],
      history: ['assessment', 'revision'],
      attachment: ['attachment'],
    });
  });
});
