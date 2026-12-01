import { describe, expect, it } from 'vitest';

import { parseVfReviewSnapshot, vfSnapshotPayloadDigest } from '../domain/vf-review-snapshot.js';

const hash = 'a'.repeat(64);
const ref = { artifactId: 'artifact-1', sha256: hash, mediaType: 'application/json', locator: 'artifact:artifact-1', contentClass: 'synthetic' };
const item = {
  itemId: 'item:1', itemKind: 'single', reviewKind: 'defect_candidate', reviewState: 'decidable',
  checkIds: ['R1', 'R2'], memberCount: 1, claimDigest: hash, membershipDigest: hash,
  evidenceDigest: hash, ruleDigest: hash, contentRef: ref, membersRef: ref, evidenceRefs: [ref],
};
const body = { schemaVersion: 1, verdictRevision: 'rev:1', snapshotDigest: hash, items: [item] };

describe('VF snapshot input', () => {
  it('accepts empty snapshots and round-trips a held group with reference and rule mapping', () => {
    expect(parseVfReviewSnapshot({ ...body, items: [] })).toMatchObject({ success: true });
    const held = { ...item, itemKind: 'group', memberCount: 2, reviewKind: 'review_candidate', reviewState: 'hold', holdReasonCode: 'waiting', candidateReasonCode: 'other', contentRef: { ...ref, lineRange: { start: 2, end: 2 } }, ruleResultIds: ['5f56a27f-3f14-44e1-9a2a-7839445a4728'] };
    const input = { ...body, items: [held] };
    expect(parseVfReviewSnapshot(input)).toEqual({ success: true, data: input });
  });

  it.each([
    ['review kind is required', [{ ...item, reviewKind: undefined }], ['items', 0, 'reviewKind'], 'required'],
    ['review kind is closed', [{ ...item, reviewKind: 'other' }], ['items', 0, 'reviewKind'], 'malformed'],
    ['hold needs a reason', [{ ...item, reviewState: 'hold' }], ['items', 0, 'holdReasonCode'], 'required'],
    ['decidable forbids a hold reason', [{ ...item, holdReasonCode: 'waiting' }], ['items', 0, 'holdReasonCode'], 'unexpected_field'],
    ['single cardinality', [{ ...item, memberCount: 2 }], ['items', 0, 'memberCount'], 'malformed'],
    ['group cardinality', [{ ...item, itemKind: 'group' }], ['items', 0, 'memberCount'], 'malformed'],
    ['safe member count', [{ ...item, itemKind: 'group', memberCount: Number.MAX_SAFE_INTEGER + 1 }], ['items', 0, 'memberCount'], 'malformed'],
    ['item IDs are unique', [item, item], ['items', 1, 'itemId'], 'duplicate'],
    ['check IDs are unique', [{ ...item, checkIds: ['R1', 'R1'] }], ['items', 0, 'checkIds', 1], 'duplicate'],
    ['UUID spelling does not evade rule link uniqueness', [{ ...item, ruleResultIds: ['5f56a27f-3f14-44e1-9a2a-7839445a4728', '5F56A27F-3F14-44E1-9A2A-7839445A4728'] }], ['items', 0, 'ruleResultIds', 1], 'duplicate'],
    ['raw excerpt is forbidden', [{ ...item, excerpt: 'sample text' }], ['items', 0, 'excerpt'], 'unexpected_field'],
    ['only artifact identifiers are locators', [{ ...item, contentRef: { ...ref, locator: '/sample/log' } }], ['items', 0, 'contentRef', 'locator'], 'malformed'],
    ['MIME parameters are forbidden', [{ ...item, membersRef: { ...ref, mediaType: 'text/plain;charset=utf-8' } }], ['items', 0, 'membersRef', 'mediaType'], 'malformed'],
    ['line range cannot be reversed', [{ ...item, contentRef: { ...ref, lineRange: { start: 3, end: 2 } } }], ['items', 0, 'contentRef', 'lineRange', 'end'], 'malformed'],
    ['line breaks are rejected', [{ ...item, itemId: 'item\n' }], ['items', 0, 'itemId'], 'malformed'],
    ['lone surrogates are rejected', [{ ...item, itemId: 'item\uD800' }], ['items', 0, 'itemId'], 'malformed'],
    ['worker secret patterns are rejected', [{ ...item, itemId: 'secret:synthetic' }], ['items', 0, 'itemId'], 'secret_detected'],
    ['identifier length', [{ ...item, itemId: 'a'.repeat(201) }], ['items', 0, 'itemId'], 'too_long'],
    ['check count minimum', [{ ...item, checkIds: [] }], ['items', 0, 'checkIds'], 'required'],
    ['check count maximum', [{ ...item, checkIds: Array.from({ length: 101 }, (_, i) => `c${i}`) }], ['items', 0, 'checkIds'], 'too_many'],
    ['evidence count minimum', [{ ...item, evidenceRefs: [] }], ['items', 0, 'evidenceRefs'], 'required'],
    ['evidence count maximum', [{ ...item, evidenceRefs: Array(21).fill(ref) }], ['items', 0, 'evidenceRefs'], 'too_many'],
    ['rule link count maximum', [{ ...item, ruleResultIds: Array.from({ length: 21 }, (_, i) => `5f56a27f-3f14-44e1-9a2a-7839445a${String(i).padStart(4, '0')}`) }], ['items', 0, 'ruleResultIds'], 'too_many'],
    ['item count maximum', Array.from({ length: 501 }, (_, i) => ({ ...item, itemId: `i${i}` })), ['items'], 'too_many'],
    ['normalized byte limit', Array.from({ length: 500 }, (_, i) => ({ ...item, itemId: `i${i}`, evidenceRefs: [ref, ref, ref] })), [], 'too_long'],
  ])('rejects %s', (_name, items, path, code) => {
    expect(parseVfReviewSnapshot({ ...body, items })).toMatchObject({ success: false, fields: expect.arrayContaining([{ path, code }]) });
  });

  it.each([
    [{ ...body, items: Array.from({ length: 501 }, () => ({})) }, ['items']],
    [{ ...body, items: [{ ...item, evidenceRefs: Array.from({ length: 21 }, () => ({})) }] }, ['items', 0, 'evidenceRefs']],
  ])('refuses oversized arrays before validating their entries', (input, path) => {
    expect(parseVfReviewSnapshot(input)).toEqual({ success: false, fields: [{ path, code: 'too_many' }] });
  });

  it('hashes canonical UTF-8 JSON over the request, attempt and ordered body', () => {
    const requestId = '5f56a27f-3f14-44e1-9a2a-7839445a4728';
    const empty = { ...body, schemaVersion: 1 as const, items: [] };
    expect(vfSnapshotPayloadDigest(requestId, 1, empty)).toBe('cfc06e74da47b29ed28477e223657c6533e40ee16a510eb26cc2df81044cbcaa');
    expect(vfSnapshotPayloadDigest(requestId, 2, empty)).not.toBe(vfSnapshotPayloadDigest(requestId, 1, empty));
    const first = parseVfReviewSnapshot(body);
    const reversed = parseVfReviewSnapshot({ ...body, items: [{ ...item, checkIds: ['R2', 'R1'] }] });
    if (!first.success || !reversed.success) throw new Error('expected valid snapshots');
    expect(vfSnapshotPayloadDigest(requestId, 1, first.data)).not.toBe(vfSnapshotPayloadDigest(requestId, 1, reversed.data));
  });
});
