import { VALIDATION_ISSUE_FILE_DELETE_REASON_MAX } from '@ap/feature-shared';
import { describe, expect, it } from 'vitest';

import { FILE_NAME_MATCH_MIN_CHARS, reasonHasEmail, reasonNamesFile } from '../domain/file-delete-reason.js';
import { parseValidationIssueInput } from '../domain/validation-issue-input.js';

// #3807 h: every reader of the issue sees the deletion reason, so it must not carry the deleted file's name or an e-mail
// address. These are the only two checks (plus the shared secret rule); other personal data is the admin's care.
describe('the file deletion reason rule', () => {
  it.each([
    ['the full name', 'Run7-Trace.log', 'removed Run7-Trace.log', true],
    ['the name in another case', 'Run7-Trace.log', 'removed RUN7-TRACE.LOG', true],
    ['the name without its extension', 'Run7-Trace.log', 'run7-trace was the wrong unit', true],
    ['only the last extension dropped', 'trace.tar.gz', 'the trace.tar bundle', true],
    ['a name with no extension', 'README', 'readme was wrong', true],
    ['the name in another Unicode form (NFD vs NFC)', '\u1100\u1161\u11A8\u1100\u1161\u11A8.log', 'wrong file \uAC01\uAC01 uploaded', true],
    ['a stem shorter than the match minimum', 'a.log', 'a wrong file', false],
    ['the full name of a short stem', 'a.log', 'removed a.log', true],
    ['a reason that does not name the file', 'Run7-Trace.log', 'uploaded to the wrong issue', false],
  ])('%s', (_label, fileName, reason, named) => {
    expect(reasonNamesFile(reason, fileName)).toBe(named);
  });

  it('matches a stem from the minimum length', () => {
    const stem = 'x'.repeat(FILE_NAME_MATCH_MIN_CHARS);
    expect(reasonNamesFile(`see ${stem} here`, `${stem}.csv`)).toBe(true);
    expect(reasonNamesFile(`see ${stem.slice(1)} here`, `${stem.slice(1)}.csv`)).toBe(false);
  });

  it.each([
    ['a plain address', 'asked by someone@example.com', true],
    ['an address with a plus tag', 'from first.last+tag@sub.example.org.', true],
    ['an address with non-ASCII parts', '요청: 담당@예시.한국', true],
    ['an intranet name without a dot (not caught)', 'asked by someone@host', false],
    ['an at-sign mention', 'see @review thread', false],
  ])('e-mail: %s', (_label, reason, hit) => {
    expect(reasonHasEmail(reason)).toBe(hit);
  });

  it.each([
    ['blank', ' \t ', 'required'],
    ['over the bound', 'r'.repeat(VALIDATION_ISSUE_FILE_DELETE_REASON_MAX + 1), 'too_long'],
    ['an e-mail address', 'asked by someone@example.com', 'contains_email'],
  ])('the input refuses a reason that is %s', (_label, reason, code) => {
    const p = parseValidationIssueInput('deleteFile', { issueId: '00000000-0000-4000-8000-000000000001', attachmentId: '00000000-0000-4000-8000-000000000002', reason });
    expect(p.success ? [] : p.error.issues.map(e => `${e.path.join('.')}:${e.message}`)).toEqual([`reason:${code}`]);
  });

  it('keeps a trimmed reason at the bound', () => {
    const reason = 'r'.repeat(VALIDATION_ISSUE_FILE_DELETE_REASON_MAX);
    const p = parseValidationIssueInput('deleteFile', { issueId: '00000000-0000-4000-8000-000000000001', attachmentId: '00000000-0000-4000-8000-000000000002', reason: `  ${reason}\n` });
    expect(p.success && p.data.reason).toBe(reason);
  });
});
