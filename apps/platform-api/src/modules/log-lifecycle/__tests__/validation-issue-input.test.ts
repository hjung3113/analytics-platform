import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseValidationIssueInput } from '../domain/validation-issue-input.js';
import { COMMENT_BODY_MAX } from '@ap/contract-schemas/rich-content';
import { VALIDATION_ISSUE_FILES_PER_ATTACH, VALIDATION_ISSUE_LIMITS as L } from '@ap/feature-shared';

const ID = '00000000-0000-4000-8000-000000000001';
const issue = { projectId: ID, firstRoundId: ID, title: 'Synthetic observation', body: 'Expected sequence absent' };

describe('validation issue comment intake', () => {
  const rich = (text: string, href?: string) => ({
    type: 'doc',
    content: [{
      type: 'paragraph',
      content: [{ type: 'text', text, marks: href ? [{ type: 'link', attrs: { href } }] : [{ type: 'bold' }] }],
    }],
  });

  it('normalizes a plain comment and supplies a null rich body', () => {
    expect(parseValidationIssueInput('commentIssue', { issueId: ID, body: ' A\u0007B ' })).toEqual({
      success: true, data: { issueId: ID, body: 'AB', bodyRichContent: null, correctsCommentId: null },
    });
  });

  it('derives normalized prose from a rich comment', () => {
    const doc = rich(' A\u0007B ', 'https://example.test/reference');
    // #3808 Q22: the stored document drops the same control characters as its plain text.
    expect(parseValidationIssueInput('commentIssue', { issueId: ID, bodyRichContent: doc })).toEqual({
      success: true, data: { issueId: ID, body: 'AB', bodyRichContent: rich(' AB ', 'https://example.test/reference'), correctsCommentId: null },
    });
  });

  it('drops the escapes of an ANSI-coloured log line from a rich comment', () => {
    expect(parseValidationIssueInput('commentIssue', { issueId: ID, bodyRichContent: rich('\u001b[31mFAIL\u001b[0m step 3') })).toEqual({
      success: true, data: { issueId: ID, body: '[31mFAIL[0m step 3', bodyRichContent: rich('[31mFAIL[0m step 3'), correctsCommentId: null },
    });
  });

  it.each([
    ['both bodies', { body: '', bodyRichContent: null }, 'bodyRichContent', 'mutually_exclusive'],
    ['neither body', {}, 'body', 'required'],
    ['blank rich prose', { bodyRichContent: rich(' \u0007 ') }, 'body', 'required'],
    ['oversized rich prose', { bodyRichContent: rich('😀'.repeat(COMMENT_BODY_MAX + 1)) }, 'body', 'too_long'],
    ['secret in rich prose', { bodyRichContent: rich('Bearer abcdefghijklmnopqrstuvwxyz123456') }, 'body', 'secret_detected'],
    ['secret joined by a carriage return the normalizer drops', { bodyRichContent: rich('Bearer\rabcdefghijklmnopqrstuvwxyz123456') }, 'body', 'secret_detected'],
    ['secret joined by a vertical tab the normalizer drops', { bodyRichContent: rich('Bearer\u000babcdefghijklmnopqrstuvwxyz123456') }, 'body', 'secret_detected'],
    ['secret joined by a carriage return in a heading', { bodyRichContent: {
      type: 'doc', content: [{ type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Bearer\rabcdefghijklmnopqrstuvwxyz123456' }] }],
    } }, 'body', 'secret_detected'],
    ['secret in a link href', { bodyRichContent: rich('Reference', 'https://example.test/?api_key=synthetic123456') }, 'bodyRichContent', 'secret_detected'],
    ['secret in a code block language', { bodyRichContent: {
      type: 'doc', content: [{
        type: 'codeBlock', attrs: { language: 'password=synthetic123456' }, content: [{ type: 'text', text: 'Example' }],
      }],
    } }, 'bodyRichContent', 'secret_detected'],
    ['secret in a paragraph text property', { bodyRichContent: {
      type: 'doc', content: [{
        type: 'paragraph', text: 'password=synthetic123456', content: [{ type: 'text', text: 'Example' }],
      }],
    } }, 'bodyRichContent', 'secret_detected'],
    ['secret split across formatted text nodes', { bodyRichContent: {
      type: 'doc', content: [{ type: 'paragraph', content: [
        { type: 'text', text: 'pass', marks: [{ type: 'bold' }] },
        { type: 'text', text: 'word=synthetic123456', marks: [{ type: 'italic' }] },
      ] }],
    } }, 'body', 'secret_detected'],
    ['NUL in stored rich text', { bodyRichContent: rich('A\u0000B') }, 'bodyRichContent', 'malformed'],
    ['lone high surrogate in stored rich text', { bodyRichContent: rich('A\ud800B') }, 'bodyRichContent', 'malformed'],
    ['lone low surrogate in stored rich text', { bodyRichContent: rich('A\udc00B') }, 'bodyRichContent', 'malformed'],
  ] as const)('refuses %s with a field error', (_label, input, field, message) => {
    const parsed = parseValidationIssueInput('commentIssue', { issueId: ID, ...input });
    expect(parsed.success ? [] : parsed.error.issues).toEqual([
      { code: 'custom', path: [field], message },
    ]);
  });

  it('ignores a deeply nested non-array content object the sanitizer drops, without a crash', () => {
    // `{"content":…}` is 12 bytes a level: 80,000 levels stay under the 1 MiB request body limit.
    let nested: Record<string, unknown> = { type: 'text', text: 'x' };
    for (let i = 0; i < 80_000; i += 1) nested = { content: nested };
    expect(JSON.stringify(nested).length).toBeLessThan(1024 * 1024);
    const doc = { type: 'doc', content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'Kept' }] },
      { type: 'paragraph', content: nested },
    ] };
    expect(parseValidationIssueInput('commentIssue', { issueId: ID, bodyRichContent: doc })).toMatchObject({
      success: true, data: { body: 'Kept' },
    });
  });

  it('accepts paired surrogates within the rich comment limit', () => {
    const body = '😀'.repeat(COMMENT_BODY_MAX);
    const doc = rich(body);
    expect(parseValidationIssueInput('commentIssue', { issueId: ID, bodyRichContent: doc })).toEqual({
      success: true, data: { issueId: ID, body, bodyRichContent: doc, correctsCommentId: null },
    });
  });

  it('refuses a rich field on the strict Round discussion input', () => {
    const parsed = parseValidationIssueInput('commentRound', { roundId: ID, body: 'Plain', bodyRichContent: rich('Rich') });
    expect(parsed.success ? [] : parsed.error.issues).toEqual([
      expect.objectContaining({ code: 'unrecognized_keys', keys: ['bodyRichContent'] }),
    ]);
  });
});

describe('validation issue intake', () => {
  it('accepts a rule-free issue and strips controls like opinion intake', () => {
    const parsed = parseValidationIssueInput('create', { ...issue, title: ' A\u0000B ', body: ' A\u0007B\nC\tD ' });
    expect(parsed.success && parsed.data).toMatchObject({ title: 'AB', body: 'AB\nC\tD' });
  });
  it.each([
    ['title', L.title], ['body', L.body], ['expected', L.body], ['actual', L.body], ['repro', L.body],
  ] as const)('rejects oversized %s without truncation, counting Unicode characters', (field, max) => {
    expect(parseValidationIssueInput('create', { ...issue, [field]: '😀'.repeat(max) }).success).toBe(true);
    expect(parseValidationIssueInput('create', { ...issue, [field]: '😀'.repeat(max + 1) }).success).toBe(false);
  });
  it.each(['title', 'body', 'expected', 'actual', 'repro'])('rejects secrets in %s', (field) => {
    expect(parseValidationIssueInput('create', { ...issue, [field]: 'Bearer abcdefghijklmnopqrstuvwxyz123456' }).success).toBe(false);
  });
  // #3827: dropping the carriage return splits the pattern, so only the text as sent matches.
  it.each(['title', 'body', 'expected', 'actual', 'repro'])('rejects a secret in %s that only matches before control characters are dropped', (field) => {
    expect(parseValidationIssueInput('create', { ...issue, [field]: 'Bearer\rabcdefghijklmnopqrstuvwxyz123456' }).success).toBe(false);
  });
  it('rejects a plain comment secret that only matches before control characters are dropped', () => {
    expect(parseValidationIssueInput('commentIssue', { issueId: ID, body: 'Bearer\rabcdefghijklmnopqrstuvwxyz123456' })).toMatchObject({ success: false });
  });
  it('rejects unknown state fields and empty required prose', () => {
    expect(parseValidationIssueInput('create', { ...issue, status: 'resolved' }).success).toBe(false);
    expect(parseValidationIssueInput('create', { ...issue, body: '\u0000 ' }).success).toBe(false);
  });
  it('bounds comments and requires an attempt for a rule result', () => {
    expect(parseValidationIssueInput('commentIssue', { issueId: ID, body: 'x'.repeat(COMMENT_BODY_MAX) }).success).toBe(true);
    expect(parseValidationIssueInput('commentRound', { roundId: ID, body: 'x'.repeat(COMMENT_BODY_MAX + 1) }).success).toBe(false);
    expect(parseValidationIssueInput('linkOccurrence', { issueId: ID, roundId: ID, ruleResultId: ID }).success).toBe(false);
  });
  it('reuses evidence intake, lowercases hashes and caps pointers', () => {
    const ref = { fileRef: 'synthetic.log', line: 1, fileSha256: 'A'.repeat(64) };
    const parsed = parseValidationIssueInput('linkEvidence', { occurrenceId: ID, refs: [ref] });
    expect(parsed.success && parsed.data).toMatchObject({ refs: [{ ...ref, fileSha256: 'a'.repeat(64) }] });
    expect(parseValidationIssueInput('linkEvidence', { occurrenceId: ID, refs: [{ ...ref, line: 0 }] }).success).toBe(false);
    expect(parseValidationIssueInput('linkEvidence', { occurrenceId: ID, refs: Array.from({ length: 21 }, (_, i) => ({ ...ref, line: i + 1 })) }).success).toBe(false);
  });
  it('bounds field corrections by the corrected field and refuses state fields', () => {
    expect(parseValidationIssueInput('correctField', { issueId: ID, field: 'title', body: 'x'.repeat(201) }).success).toBe(false);
    expect(parseValidationIssueInput('correctField', { issueId: ID, field: 'body', body: '' }).success).toBe(false);
    expect(parseValidationIssueInput('correctField', { issueId: ID, field: 'expected', body: '' }).success).toBe(true);
    expect(parseValidationIssueInput('correctField', { issueId: ID, field: 'status', body: 'resolved' }).success).toBe(false);
  });
  it('mirrors the SQL length bounds and keeps page limits explicit', () => {
    const sql = readFileSync(new URL('../../../../migrations/0128_validation_issues.sql', import.meta.url), 'utf8');
    expect(sql).toContain(`between 1 and ${L.title}`);
    expect(sql).toContain(`between 1 and ${L.body}`);
    expect(sql).toContain(`between 1 and ${COMMENT_BODY_MAX}`);
    const states = readFileSync(new URL('../../../../migrations/0130_validation_issue_states.sql', import.meta.url), 'utf8');
    expect(states).toContain(`char_length("log_lifecycle"."validation_issue_transition"."reason") between 1 and ${L.reason}`);
    for (const field of ['expected', 'actual', 'repro']) {
      expect(sql).toContain(`"${field}"), 0) <= ${L.body}`);
    }
    // Existing-parent uniqueness must precede the FK that uses it (drizzle emits the reverse order).
    expect(sql.indexOf('ADD CONSTRAINT "validation_round_ownership_uq"')).toBeLessThan(sql.indexOf('ADD CONSTRAINT "validation_issue_first_round_fk"'));
    expect(sql.indexOf('ADD CONSTRAINT "execution_request_ownership_uq"')).toBeLessThan(sql.indexOf('ADD CONSTRAINT "validation_issue_occurrence_request_fk"'));
    expect(L).toMatchObject({ evidencePerOccurrence: 20, pageDefault: 50, pageMax: 100 });
  });
});

// #3807 b: the issue file attach input refuses with the field codes of `roundEvidenceAttach`.
describe('validation issue file attach intake', () => {
  const ids = (n: number) => Array.from({ length: n }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
  const codes = (input: unknown) => {
    const p = parseValidationIssueInput('attachFiles', input);
    return p.success ? [] : p.error.issues.map(e => `${e.path.join('.')}:${e.code === 'custom' ? e.message : 'malformed'}`);
  };

  it('accepts 1 to VALIDATION_ISSUE_FILES_PER_ATTACH distinct ids', () => {
    expect(codes({ issueId: ID, attachmentIds: ids(1) })).toEqual([]);
    expect(codes({ issueId: ID, attachmentIds: ids(VALIDATION_ISSUE_FILES_PER_ATTACH) })).toEqual([]);
  });

  it.each([
    ['no id', { issueId: ID, attachmentIds: [] }, 'attachmentIds:required'],
    ['one id too many', { issueId: ID, attachmentIds: ids(VALIDATION_ISSUE_FILES_PER_ATTACH + 1) }, 'attachmentIds:too_many'],
    ['the same id twice in two spellings', { issueId: ID, attachmentIds: [ID, ID.toUpperCase()] }, 'attachmentIds:duplicate'],
    ['a malformed id', { issueId: ID, attachmentIds: ['nope'] }, 'attachmentIds.0:malformed'],
    ['an unknown key', { issueId: ID, attachmentIds: ids(1), fileName: 'synthetic.log' }, ':malformed'],
  ])('refuses %s', (_label, input, code) => {
    expect(codes(input)).toEqual([code]);
  });
});
