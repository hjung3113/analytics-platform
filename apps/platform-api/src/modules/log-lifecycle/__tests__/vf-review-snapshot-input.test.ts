import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { canonicalJson } from '../../platform-port/index.js';
import { parseVfReviewSnapshot, vfSnapshotPayloadDigest, VF_SNAPSHOT_BODY_LIMIT } from '../domain/vf-review-snapshot.js';

const hash = 'a'.repeat(64);
const ref = { artifactId: 'artifact-1', sha256: hash, mediaType: 'application/json', locator: 'artifact:artifact-1', contentClass: 'synthetic' };
const item = {
  itemId: 'item:1', itemKind: 'single', reviewKind: 'defect_candidate', reviewState: 'decidable',
  checkIds: ['R1', 'R2'], memberCount: 1, claimDigest: hash, membershipDigest: hash,
  evidenceDigest: hash, ruleDigest: hash, contentRef: ref, membersRef: ref, evidenceRefs: [ref],
};
// Copied from VF's contracts/test-vectors/ap-review-item-title-payload-digest.json.
const { vectors } = JSON.parse(readFileSync(new URL('./fixtures/ap-review-item-title-payload-digest.json', import.meta.url), 'utf8')) as {
  vectors: { name: string; input: { requestId: string; attemptNo: number; body: unknown }; payloadDigest: string }[];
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
  ])('rejects %s', (_name, items, path, code) => {
    expect(parseVfReviewSnapshot({ ...body, items })).toMatchObject({ success: false, fields: expect.arrayContaining([{ path, code }]) });
  });

  it.each([
    [{ ...body, items: Array.from({ length: 501 }, () => ({})) }, ['items']],
    [{ ...body, items: [{ ...item, evidenceRefs: Array.from({ length: 21 }, () => ({})) }] }, ['items', 0, 'evidenceRefs']],
  ])('refuses oversized arrays before validating their entries', (input, path) => {
    expect(parseVfReviewSnapshot(input)).toEqual({ success: false, fields: [{ path, code: 'too_many' }] });
  });

  it('keeps the exact title in the payload hash and keeps the untitled legacy hash', () => {
    const requestId = '5f56a27f-3f14-44e1-9a2a-7839445a4728';
    const title = '검수 항목  Cafe\u0301 😀';
    const named = { ...body, items: [{ ...item, title }] };
    const legacy = parseVfReviewSnapshot(body);
    const parsed = parseVfReviewSnapshot(named);
    const renamed = parseVfReviewSnapshot({ ...body, items: [{ ...item, title: title.normalize() }] });
    if (!legacy.success || !parsed.success || !renamed.success) throw new Error('expected valid snapshots');
    expect(parsed.data).toEqual(named);
    expect(legacy.data.items[0]).not.toHaveProperty('title');
    expect(vfSnapshotPayloadDigest(requestId, 1, legacy.data)).toBe('fca26eaeb1c0b23a9041f7498a910ffa01ab56640e96cb80213819b2c3940aa4');
    expect(vfSnapshotPayloadDigest(requestId, 1, parsed.data)).not.toBe(vfSnapshotPayloadDigest(requestId, 1, legacy.data));
    expect(vfSnapshotPayloadDigest(requestId, 1, parsed.data)).not.toBe(vfSnapshotPayloadDigest(requestId, 1, renamed.data));
  });

  it.each(vectors)('matches the VF title payload hash for $name', ({ input, payloadDigest }) => {
    const parsed = parseVfReviewSnapshot(input.body);
    if (!parsed.success) throw new Error('expected a valid VF fixture');
    expect(vfSnapshotPayloadDigest(input.requestId, input.attemptNo, parsed.data)).toBe(payloadDigest);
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

describe('VF snapshot item additions (#3933)', () => {
  const stableKey = { checkId: 'R1', target: ' Module/03 ' };
  const recommendation = {
    recommendedClass: 'practice',
    rationale: 'Observed at lot change',
    checks: [{ checkId: 'R1', expected: 'No warning', observed: 'Warning' }],
    similarCases: [{ kind: 'knowledge_item', itemId: '5f56a27f-3f14-44e1-9a2a-7839445a4728' }],
  };

  it('accepts optional metadata without rewriting the stable key or worker digests', () => {
    const input = { ...body, items: [{ ...item, reviewKind: undefined, stableKey, recommendation,
      logRefs: [{ fileRef: 'synthetic/a.log', lineRange: { start: 10, end: 12 }, role: 'related' }],
    }] };
    expect(parseVfReviewSnapshot(input)).toEqual({ success: true, data: input });
  });

  it('refuses a duplicate stable key even when item IDs differ', () => {
    expect(parseVfReviewSnapshot({ ...body, items: [
      { ...item, stableKey }, { ...item, itemId: 'item:2', stableKey },
    ] })).toEqual({ success: false, fields: [{ path: ['items', 1, 'stableKey'], code: 'duplicate' }] });
  });

  it('refuses secrets in recommendation excerpts using the VF reason patterns', () => {
    expect(parseVfReviewSnapshot({ ...body, items: [
      { ...item, recommendation: { ...recommendation, rationale: 'éap_x' } },
    ] })).toEqual({ success: false, fields: [{ path: ['items', 0, 'recommendation', 'rationale'], code: 'secret_detected' }] });
  });
});

it('refuses a snapshot whose normalized size is over the limit, whole and without truncation', () => {
  const accepted = parseVfReviewSnapshot(body);
  if (!accepted.success) throw new Error('the base body must parse');
  const normalizedBytes = Buffer.byteLength(canonicalJson(accepted.data), 'utf8');
  expect(parseVfReviewSnapshot(body, normalizedBytes)).toMatchObject({ success: true });
  expect(parseVfReviewSnapshot(body, normalizedBytes - 1)).toEqual({ success: false, fields: [{ path: [], code: 'too_long' }] });
});

it('fits 500 items at the field maxima including four-byte UTF-8 text', () => {
  const wide = (length: number) => '𐐀'.repeat(length);
  const id = 'a'.repeat(200);
  const range = { start: Number.MAX_SAFE_INTEGER, end: Number.MAX_SAFE_INTEGER };
  const artifact = {
    ...ref, artifactId: id, locator: `artifact:${id}`, mediaType: `a/${'a'.repeat(98)}`, lineRange: range,
  };
  const uuid = (index: number) => `5f56a27f-3f14-44e1-9a2a-7839445a${String(index).padStart(4, '0')}`;
  const items = Array.from({ length: 500 }, (_, index) => ({
    ...item, itemId: String(index).padStart(200, 'i'), itemKind: 'group', memberCount: Number.MAX_SAFE_INTEGER,
    title: wide(160), reviewKind: 'review_candidate', reviewState: 'hold', candidateReasonCode: id, holdReasonCode: id,
    checkIds: Array.from({ length: 100 }, (_, i) => String(i).padStart(200, 'c')),
    ruleResultIds: Array.from({ length: 20 }, (_, i) => uuid(i)),
    contentRef: artifact, membersRef: artifact, evidenceRefs: Array(20).fill(artifact),
    recommendation: {
      recommendedClass: 'false_positive', rationale: wide(600),
      similarCases: Array.from({ length: 3 }, (_, i) => ({ kind: 'vf_item', requestId: uuid(i), itemId: id })),
      checks: Array.from({ length: 10 }, () => ({ checkId: id, expected: wide(120), observed: wide(120) })),
    },
    stableKey: { checkId: id, target: String(index).padStart(3, '0') + wide(197) },
    logRefs: Array.from({ length: 10 }, () => ({ fileRef: wide(1024), lineRange: range, role: 'related' })),
  }));
  const input = { ...body, verdictRevision: id, items, remerge: { followupId: uuid(42), attemptNo: Number.MAX_SAFE_INTEGER, baseVerdictRevision: id } };
  const bytes = Buffer.byteLength(JSON.stringify(input));
  expect(bytes).toBe(48_527_652);
  expect(bytes).toBeLessThan(VF_SNAPSHOT_BODY_LIMIT);
  const parsed = parseVfReviewSnapshot(input);
  expect(parsed.success, JSON.stringify({ bytes, fields: parsed.success ? [] : parsed.fields.slice(0, 3) })).toBe(true);
}, 20_000);
