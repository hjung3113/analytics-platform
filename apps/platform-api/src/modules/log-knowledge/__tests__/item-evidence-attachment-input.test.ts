// #3808 f (ADR-0109 개정): the value rules of an `attachment` evidence pointer, DB-free. Whether the file is the Item's own
// active file with that hash is the publish transaction's check (item-evidence-attachment.integration.test.ts).

import { describe, expect, it } from 'vitest';

import { ROW_SPAN_MAX_ROWS, ROW_SPAN_SHEET_MAX, parseItemInput, parseRowSpan, validateItemInput } from '../domain/item-input.js';
import { parseProposal } from '../domain/draft-input.js';

const ITEM = '11111111-1111-4111-8111-111111111111';
const FILE = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const HASH = 'c'.repeat(64);
const content = { typeCode: 'anomaly', title: 'Chamber drift', observation: 'seen', changeNote: 'cite rows' };
const pointer = { sourceKind: 'attachment', sourceOwner: 'platform', sourceRef: FILE, contentHash: HASH };
const revise = (evidence: Record<string, unknown>) => ({ id: ITEM, ...content, evidence: [evidence] });
const codes = (evidence: Record<string, unknown>) =>
  validateItemInput('revise', revise(evidence)).map((e) => `${e.path.join('.')}:${e.code}`);

describe('parseRowSpan', () => {
  it.each([
    ['5', { sheet: null, from: 5, to: 5 }],
    ['1-1000', { sheet: null, from: 1, to: ROW_SPAN_MAX_ROWS }],
    ['Sheet 1!42-44', { sheet: 'Sheet 1', from: 42, to: 44 }],
    [`${'s'.repeat(ROW_SPAN_SHEET_MAX)}!7`, { sheet: 's'.repeat(ROW_SPAN_SHEET_MAX), from: 7, to: 7 }],
    ['측정!3-3', { sheet: '측정', from: 3, to: 3 }],
  ])('reads %s', (locator, span) => {
    expect(parseRowSpan(locator)).toEqual(span);
  });

  it.each([
    ['row 0', '0'],
    ['a range starting at 0', '0-4'],
    ['from after to', '9-3'],
    ['a span over the row cap', `1-${ROW_SPAN_MAX_ROWS + 1}`],
    ['a sheet name with !', 'a!b!4'],
    ['an empty sheet name', '!4'],
    ['a sheet name over the cap', `${'s'.repeat(ROW_SPAN_SHEET_MAX + 1)}!7`],
    ['a leading zero', '04'],
    ['a negative row', '-4'],
    ['an open range', '4-'],
    ['a time range', '10:00-11:00'],
    ['an unsafe integer', `${Number.MAX_SAFE_INTEGER}0`],
    ['no rows', 'Sheet1!'],
  ])('refuses %s', (_label, locator) => {
    expect(parseRowSpan(locator)).toBeNull();
  });
});

describe('an attachment pointer in an Item write', () => {
  it.each([
    ['without rows', pointer],
    ['with one row', { ...pointer, locator: '42' }],
    ['with a sheet and rows', { ...pointer, locator: 'Sheet1!42-44', note: '원본 행' }],
  ])('is accepted %s', (_label, evidence) => {
    expect(codes(evidence)).toEqual([]);
  });

  it('is stored with its id and hash in lowercase, as the file row stores them', () => {
    const parsed = parseItemInput('revise', revise({ ...pointer, sourceRef: FILE.toUpperCase(), contentHash: HASH.toUpperCase() }));
    expect(parsed.ok && parsed.value.evidence).toEqual([
      { ...pointer, sourceVersion: null, locator: null, note: null },
    ]);
  });

  it.each([
    ['another owner', { ...pointer, sourceOwner: 'ops' }, ['evidence.0.sourceOwner:invalid']],
    ['a reference that is not an attachment id', { ...pointer, sourceRef: 'run-1' }, ['evidence.0.sourceRef:malformed']],
    ['no hash', { ...pointer, contentHash: null }, ['evidence.0.contentHash:required']],
    ['a hash that is not SHA-256', { ...pointer, contentHash: 'sha1:abc' }, ['evidence.0.contentHash:malformed']],
    ['a version', { ...pointer, sourceVersion: 'v2' }, ['evidence.0.sourceVersion:invalid']],
    ['rows from after to', { ...pointer, locator: '44-42' }, ['evidence.0.locator:invalid']],
    ['a span over the cap', { ...pointer, locator: `1-${ROW_SPAN_MAX_ROWS + 1}` }, ['evidence.0.locator:invalid']],
    ['a sheet with !', { ...pointer, locator: 'a!b!3' }, ['evidence.0.locator:invalid']],
    ['row 0', { ...pointer, locator: '0' }, ['evidence.0.locator:invalid']],
  ])('refuses %s', (_label, evidence, expected) => {
    expect(codes(evidence)).toEqual(expected);
  });

  it('leaves the other kinds as they were: a free-text locator, any owner, no hash', () => {
    expect(codes({ sourceKind: 'log_file', sourceOwner: 'ops', sourceRef: 'run-1', locator: '10:00-11:00', sourceVersion: 'v2' })).toEqual([]);
  });

  it('applies the same rules to a draft proposal, under its prefix', () => {
    const parsed = parseProposal('revise', { ...content, evidence: [{ ...pointer, sourceOwner: 'ops' }] });
    expect(parsed.ok ? [] : parsed.errors).toEqual([{ path: ['proposal', 'evidence', '0', 'sourceOwner'], code: 'invalid' }]);
  });
});
