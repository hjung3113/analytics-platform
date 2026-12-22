import { describe, expect, it } from 'vitest';

import { LOG_KNOWLEDGE_ITEM_AUDIT_EVENT_DETAIL_SCHEMAS } from '../log-knowledge-item.js';
import { KNOWLEDGE_ITEM_FILES_PER_ATTACH } from '../../knowledge-item-activity.js';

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
    expect(LOG_KNOWLEDGE_ITEM_AUDIT_EVENT_DETAIL_SCHEMAS[type].safeParse(detail).success).toBe(true);
  });

  it.each([
    ['body text', { itemNo: 1, title: 'T', observation: 'x' }],
    ['a missing title', { itemNo: 1 }],
    ['an item number below 1', { itemNo: 0, title: 'T' }],
    ['an unknown dimension', { itemNo: 1, title: 'T', dimension: 'publication' }],
  ])('rejects %s', (_label, detail) => {
    expect(LOG_KNOWLEDGE_ITEM_AUDIT_EVENT_DETAIL_SCHEMAS['knowledge.item.created'].safeParse(detail).success).toBe(false);
  });

  it.each([
    ['plain body', { commentId: SOURCE, correctsCommentId: null, body: 'Evidence' }],
    ['rich body', { commentId: SOURCE, correctsCommentId: null, bodyRichContent: { type: 'doc' } }],
    ['missing correction pointer', { commentId: SOURCE }],
    ['invalid comment id', { commentId: 'invalid', correctsCommentId: null }],
    ['invalid correction id', { commentId: SOURCE, correctsCommentId: 'invalid' }],
  ])('rejects comment detail with %s', (_label, detail) => {
    expect(LOG_KNOWLEDGE_ITEM_AUDIT_EVENT_DETAIL_SCHEMAS['knowledge.item.commented'].safeParse(detail).success).toBe(false);
  });
});

// #3808 f: an Item file attach names the linked uploads by id only, at most one call's worth, never a file name.
describe('knowledge.item.files_attached', () => {
  const schema = LOG_KNOWLEDGE_ITEM_AUDIT_EVENT_DETAIL_SCHEMAS['knowledge.item.files_attached'];
  const ids = (n: number) => Array.from({ length: n }, () => SOURCE);

  it('accepts 1 to KNOWLEDGE_ITEM_FILES_PER_ATTACH ids and nothing else', () => {
    expect(schema.safeParse({ attachmentIds: ids(1) }).success).toBe(true);
    expect(schema.safeParse({ attachmentIds: ids(KNOWLEDGE_ITEM_FILES_PER_ATTACH) }).success).toBe(true);
    expect(schema.safeParse({ attachmentIds: [] }).success).toBe(false);
    expect(schema.safeParse({ attachmentIds: ids(KNOWLEDGE_ITEM_FILES_PER_ATTACH + 1) }).success).toBe(false);
    expect(schema.safeParse({ attachmentIds: ids(1), fileNames: ['rows.tsv'] }).success).toBe(false);
  });
});
