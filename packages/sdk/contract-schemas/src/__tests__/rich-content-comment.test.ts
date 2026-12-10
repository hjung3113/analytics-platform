import { describe, expect, it } from 'vitest';
// The canonical contracts sources the `./rich-content` leaf compiles (#3808): the suite needs no built `dist`. The
// compiled subpath runs where the build goes first, in the `@ap/platform-api` suite.
import {
  COMMENT_BODY_MAX,
  normalizeCommentDocument,
  // eslint-disable-next-line ap/no-relative-package-escape -- the leaf compiles these canonical sources; the test must not need the built dist
} from '../../../contracts/src/rich-content/comment-document.ts';
import * as contracts from '@ap/contracts';

function rich(text: string, mark: Record<string, unknown> = { type: 'bold' }) {
  return { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text, marks: [mark] }] }] };
}

describe('normalizeCommentDocument', () => {
  it('is the function the SDK entry exports', () => {
    expect(contracts.normalizeCommentDocument).toBe(normalizeCommentDocument);
    expect(contracts.COMMENT_BODY_MAX).toBe(COMMENT_BODY_MAX);
  });

  it('keeps the document and stores its trimmed plain text', () => {
    const doc = rich('  Evidence  ');
    expect(normalizeCommentDocument(doc)).toEqual({ ok: true, body: 'Evidence', bodyRichContent: doc });
  });

  it('drops keys the comment surface does not know', () => {
    const doc = rich('Evidence');
    const withExtra = { ...doc, content: doc.content.map((node) => ({ ...node, extra: true })) };
    expect(normalizeCommentDocument(withExtra)).toEqual({ ok: true, body: 'Evidence', bodyRichContent: doc });
  });

  it('names the document field when a mark misses a required attribute', () => {
    expect(normalizeCommentDocument(rich('Evidence', { type: 'link' }))).toEqual({
      ok: false,
      field: 'bodyRichContent',
      code: 'missing_required_attr',
    });
  });

  // Decided change (#3764 WP-5a): `heading` is part of the one document format, so this test now pins nodes that still
  // need a validating write path (mention, attachmentRef, image) instead of `heading`.
  it.each([
    { type: 'mention', attrs: { actor_id: '22222222-2222-4222-8222-222222222222' } },
    { type: 'attachmentRef', attrs: { id: '00000000-0000-4000-8000-000000000001' } },
    { type: 'image', attrs: { id: '00000000-0000-4000-8000-000000000001' } },
    { type: 'unknownBlock' },
  ])('rejects nodes outside the comment surface: %j', (node) => {
    expect(normalizeCommentDocument({ type: 'doc', content: [node] })).toMatchObject({ ok: false, field: 'bodyRichContent' });
  });

  it('accepts the structural document set and stores its plain text, a table as TSV', () => {
    const cell = (type: string, value: string) => ({ type, content: [{ type: 'paragraph', content: [{ type: 'text', text: value }] }] });
    const doc = { type: 'doc', content: [
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '제목' }] },
      { type: 'blockquote', content: [{ type: 'paragraph', content: [{ type: 'text', text: '인용' }] }] },
      { type: 'table', content: [
        { type: 'tableRow', content: [cell('tableHeader', '장비'), cell('tableHeader', '상태')] },
        { type: 'tableRow', content: [cell('tableCell', 'EQ-A'), cell('tableCell', '정상')] },
      ] },
      { type: 'paragraph', content: [{ type: 'text', text: '끝', marks: [{ type: 'underline' }, { type: 'highlight', attrs: { color: 'info' } }] }] },
    ] };
    expect(normalizeCommentDocument(doc)).toEqual({ ok: true, body: '제목\n인용\n장비\t상태\nEQ-A\t정상\n끝', bodyRichContent: doc });
  });

  it('counts a table by its plain text, the TAB between cells included, against the body limit', () => {
    const cell = (value: string) => ({ type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: value }] }] });
    const table = (first: string, second: string) => ({ type: 'doc', content: [{ type: 'table', content: [{ type: 'tableRow', content: [cell(first), cell(second)] }] }] });
    expect(normalizeCommentDocument(table('a'.repeat(2000), 'b'.repeat(1999)))).toMatchObject({ ok: true });
    expect(normalizeCommentDocument(table('a'.repeat(2000), 'b'.repeat(2000)))).toEqual({ ok: false, field: 'body', code: 'too_long' });
  });

  it('requires a document and some text', () => {
    expect(normalizeCommentDocument(undefined)).toEqual({ ok: false, field: 'bodyRichContent', code: 'required' });
    expect(normalizeCommentDocument({ type: 'doc', content: [{ type: 'paragraph' }] })).toEqual({
      ok: false,
      field: 'body',
      code: 'required',
    });
  });

  it('rejects text that is not well-formed Unicode', () => {
    expect(normalizeCommentDocument(rich('a\uD800b'))).toEqual({ ok: false, field: 'bodyRichContent', code: 'malformed' });
  });

  it('drops control characters other than TAB and LF from the stored document and its text (#3808 Q22)', () => {
    expect(normalizeCommentDocument(rich(' A\u0007B\u001b[0m\u0085 '))).toEqual({
      ok: true,
      body: 'AB[0m',
      bodyRichContent: rich(' AB[0m '),
    });
    expect(normalizeCommentDocument(rich('A\tB'))).toMatchObject({ ok: true, body: 'A\tB' });
  });

  it('removes a text node left empty by that rule', () => {
    const doc = { type: 'doc', content: [{ type: 'paragraph', content: [
      { type: 'text', text: '\u0007' },
      { type: 'text', text: 'x', marks: [{ type: 'bold' }] },
    ] }] };
    expect(normalizeCommentDocument(doc)).toEqual({
      ok: true,
      body: 'x',
      bodyRichContent: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x', marks: [{ type: 'bold' }] }] }] },
    });
  });

  it('requires text other than control characters', () => {
    expect(normalizeCommentDocument(rich(' \u0007\u001b '))).toEqual({ ok: false, field: 'body', code: 'required' });
  });

  it('refuses NUL rather than dropping it', () => {
    expect(normalizeCommentDocument(rich('A\u0000B'))).toEqual({ ok: false, field: 'bodyRichContent', code: 'malformed' });
  });

  it('counts the limit in Unicode code points', () => {
    const limit = '🧪'.repeat(COMMENT_BODY_MAX);
    expect(normalizeCommentDocument(rich(limit))).toMatchObject({ ok: true, body: limit });
    expect(normalizeCommentDocument(rich(limit + 'x'))).toEqual({ ok: false, field: 'body', code: 'too_long' });
  });
});
