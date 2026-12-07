import { describe, expect, it } from 'vitest';

import { AUDIT_EVENT_DETAIL_SCHEMAS } from '../../enums/audit-events.js';

const SOURCE = '0f2c1c0e-8a53-4c43-9d0b-6a7f3a1d2e10';

describe('log knowledge item audit detail schemas (ADR-0109)', () => {
  it.each([
    ['knowledge.item.created', { itemNo: 1, title: 'Chamber drift', revisionNo: 1 }],
    ['knowledge.item.revised', { itemNo: 1, title: 'Chamber drift', revisionNo: 2 }],
    [
      'knowledge.item.assessed',
      { itemNo: 1, title: 'T', dimension: 'verification', priorState: 'not_checked', newState: 'verified' },
    ],
    [
      'knowledge.item.derived',
      { itemNo: 2, title: 'T', revisionNo: 1, sourceItemId: SOURCE, sourceRevisionNo: 3 },
    ],
    ['knowledge.item.archived', { itemNo: 1, title: 'T' }],
    ['knowledge.item.restored', { itemNo: 1, title: 'T' }],
    ['knowledge.item.commented', { commentId: SOURCE, correctsCommentId: null }],
    ['knowledge.item.commented', { commentId: 'ae3c4fe2-672e-43b3-b7d9-5b553994b364', correctsCommentId: SOURCE }],
  ] as const)('%s accepts its detail', (type, detail) => {
    expect(AUDIT_EVENT_DETAIL_SCHEMAS[type].safeParse(detail).success).toBe(true);
  });

  it.each([
    ['body text', { itemNo: 1, title: 'T', observation: 'x' }],
    ['a missing title', { itemNo: 1 }],
    ['an item number below 1', { itemNo: 0, title: 'T' }],
    ['an unknown dimension', { itemNo: 1, title: 'T', dimension: 'publication' }],
  ])('rejects %s', (_label, detail) => {
    expect(AUDIT_EVENT_DETAIL_SCHEMAS['knowledge.item.created'].safeParse(detail).success).toBe(false);
  });

  it.each([
    ['plain body', { commentId: SOURCE, correctsCommentId: null, body: 'Evidence' }],
    ['rich body', { commentId: SOURCE, correctsCommentId: null, bodyRichContent: { type: 'doc' } }],
    ['missing correction pointer', { commentId: SOURCE }],
    ['invalid comment id', { commentId: 'invalid', correctsCommentId: null }],
    ['invalid correction id', { commentId: SOURCE, correctsCommentId: 'invalid' }],
  ])('rejects comment detail with %s', (_label, detail) => {
    expect(AUDIT_EVENT_DETAIL_SCHEMAS['knowledge.item.commented'].safeParse(detail).success).toBe(false);
  });
});
