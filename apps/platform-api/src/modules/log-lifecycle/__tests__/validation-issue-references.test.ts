// #3807 d: the input shape of a comment's row citations and the SQL copies of its bounds. The file judgment (active
// file of this issue, stored hash) and the transaction are covered by validation-issue-references.integration.test.ts.
import { ATTACHMENT_PREVIEW_DELIMITERS, ATTACHMENT_PREVIEW_SHEET_NAME_MAX } from '@ap/contract-schemas';
import { type RowReference, VALIDATION_ISSUE_ROW_REFERENCE_LIMITS } from '@ap/feature-shared';
import { describe, expect, it } from 'vitest';

import { COMMENT_REFERENCE_SQL } from '../../../db/schema/log-lifecycle.js';
import { parseValidationIssueInput } from '../domain/validation-issue-input.js';

const ID = '00000000-0000-4000-8000-000000000001';
const FILE = '00000000-0000-4000-8000-0000000000aa';
const text: RowReference = { attachmentId: FILE, sha256: 'c'.repeat(64), sheet: null, rowFrom: 2, rowTo: 4, delimiter: 'tab' };
const sheet: RowReference = { ...text, sheet: 'Sheet 1', delimiter: null };
const { perComment, rowSpan } = VALIDATION_ISSUE_ROW_REFERENCE_LIMITS;

function codes(references: unknown): string[] {
  const parsed = parseValidationIssueInput('commentIssue', { issueId: ID, body: 'Synthetic', references });
  return parsed.success ? [] : parsed.error.issues.map(e => `${e.path.join('.')}:${e.code === 'custom' ? e.message : 'malformed'}`);
}

describe('comment row references: input', () => {
  it('keeps the references in the order given, lowercasing the file id', () => {
    const parsed = parseValidationIssueInput('commentIssue', { issueId: ID, body: 'Synthetic', references: [sheet, { ...text, attachmentId: FILE.toUpperCase() }] });
    expect(parsed.success && parsed.data.references).toEqual([sheet, text]);
  });

  it('stores none when the key is absent', () => {
    const parsed = parseValidationIssueInput('commentIssue', { issueId: ID, body: 'Synthetic' });
    expect(parsed.success && parsed.data.references).toBeUndefined();
  });

  it.each(ATTACHMENT_PREVIEW_DELIMITERS)('accepts the preview delimiter %s', delimiter => {
    expect(codes([{ ...text, delimiter }])).toEqual([]);
  });

  it('accepts the bounds themselves', () => {
    expect(codes([{ ...sheet, sheet: 'S'.repeat(ATTACHMENT_PREVIEW_SHEET_NAME_MAX), rowFrom: 1, rowTo: rowSpan }])).toEqual([]);
    expect(codes(Array.from({ length: perComment }, () => text))).toEqual([]);
    expect(codes([{ ...sheet, sheet: 'Sheet \u{1F4C8} 한글' }])).toEqual([]); // a surrogate pair is not a lone surrogate
  });

  it.each<[string, unknown, string[]]>([
    ['a sheet over the preview bound', [{ ...sheet, sheet: 'S'.repeat(ATTACHMENT_PREVIEW_SHEET_NAME_MAX + 1) }], ['0.sheet:too_long']],
    ['an empty sheet', [{ ...sheet, sheet: '' }], ['0.sheet:malformed']],
    ['a sheet with a NUL', [{ ...sheet, sheet: 'Sheet\u00001' }], ['0.sheet:malformed']],
    ['a sheet with another control character', [{ ...sheet, sheet: 'Sheet\u001b1' }], ['0.sheet:malformed']],
    ['a sheet with a lone surrogate', [{ ...sheet, sheet: 'Sheet \uD800' }], ['0.sheet:malformed']],
    ['a delimiter outside the preview contract', [{ ...text, delimiter: 'semicolon' }], ['0.delimiter:malformed']],
    ['a sheet with a delimiter', [{ ...sheet, delimiter: 'tab' }], ['0.delimiter:forbidden']],
    ['neither sheet nor delimiter', [{ ...text, delimiter: null }], ['0.delimiter:required']],
    ['rowFrom 0', [{ ...text, rowFrom: 0 }], ['0.rowFrom:malformed']],
    ['a fractional row', [{ ...text, rowTo: 2.5 }], ['0.rowTo:malformed']],
    ['a row past the stored integer', [{ ...text, rowTo: 2 ** 31 }], ['0.rowTo:malformed']],
    ['rowFrom > rowTo', [{ ...text, rowFrom: 5, rowTo: 4 }], ['0.rowTo:before_row_from']],
    ['a span over the limit', [{ ...text, rowFrom: 1, rowTo: rowSpan + 1 }], ['0.rowTo:too_many_rows']],
    ['too many references', Array.from({ length: perComment + 1 }, () => text), [':too_many']],
    ['an upper-case hash', [{ ...text, sha256: 'C'.repeat(64) }], ['0.sha256:malformed']],
    ['a file id that is not a uuid', [{ ...text, attachmentId: 'file-1' }], ['0.attachmentId:malformed']],
    ['a missing field', [{ attachmentId: FILE, sha256: text.sha256, rowFrom: 1, rowTo: 1, delimiter: 'tab' }], ['0.sheet:malformed']],
    ['an unknown field', [{ ...text, fileName: 'x.tsv' }], ['0:malformed']],
    ['a non-list', { ...text }, [':malformed']],
  ])('refuses %s', (_label, references, expected) => {
    expect(codes(references)).toEqual(expected.map(code => `references${code.startsWith(':') ? '' : '.'}${code}`));
  });
});

describe('comment row references: SQL bounds', () => {
  it('copies the shared limits and the preview contract into the table CHECKs', () => {
    expect(COMMENT_REFERENCE_SQL).toEqual({
      ...VALIDATION_ISSUE_ROW_REFERENCE_LIMITS,
      sheetMax: ATTACHMENT_PREVIEW_SHEET_NAME_MAX,
      delimiters: `(${ATTACHMENT_PREVIEW_DELIMITERS.map(d => `'${d}'`).join(',')})`,
    });
  });
});
