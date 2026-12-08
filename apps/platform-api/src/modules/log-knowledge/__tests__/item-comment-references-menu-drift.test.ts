import { ATTACHMENT_PREVIEW_DELIMITERS, ATTACHMENT_PREVIEW_SHEET_NAME_MAX } from '@ap/contract-schemas';
import { type RowReference, type RowReferenceRead, ROW_REFERENCE_LIMITS } from '@ap/feature-shared';
import { describe, expect, it } from 'vitest';

import type { RowReference as MenuRowReference, RowReferenceRead as MenuRowReferenceRead } from '../../../../../../menus/log-dev/log-knowledge/src/row-reference.js';
import { ROW_REFERENCE_RULES, rowReferenceShapeErrors } from '../../../../../../menus/log-dev/log-knowledge/src/mock/row-references.js';
import { itemCommentAction } from '../item-comment-actions.js';

// #3808 f: the log-knowledge menu keeps hand copies of the row citation types and of the mock's citation rules (menus
// cannot import the server, feature packages, contract-schemas or another menu). The types are held by a compile-time
// identity (typechecked by tsconfig.platform-tests.json), the rule constants by value, and the mock's shape check by
// running it beside the server's `itemComment` validation over one table. This file is outside tsconfig.json for the
// same reason as catalog-menu-drift.test.ts (it imports a menu).

type Identical<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const assertIdentical = <A, B>(_ok: Identical<A, B>) => undefined;
assertIdentical<MenuRowReference, RowReference>(true);
assertIdentical<MenuRowReferenceRead, RowReferenceRead>(true);

const ID = '00000000-0000-4000-8000-000000000001';
const BODY = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Synthetic' }] }] };
const text: RowReference = { attachmentId: ID, sha256: 'c'.repeat(64), sheet: null, rowFrom: 2, rowTo: 4, delimiter: 'tab' };
const { perComment, rowSpan } = ROW_REFERENCE_LIMITS;
// `validate` judges the input only; the dependency is used by `authorize`.
const { validate } = itemCommentAction({ checkService: undefined as never });

describe('the log-knowledge copy of the comment row reference rules', () => {
  it('has the shared limits and the preview contract’s sheet bound and delimiters', () => {
    expect(ROW_REFERENCE_RULES).toEqual({ perComment, rowSpan, sheetMax: ATTACHMENT_PREVIEW_SHEET_NAME_MAX, delimiters: [...ATTACHMENT_PREVIEW_DELIMITERS] });
  });

  // Single-fault citations: on a citation with several faults the mock may list fewer codes (see row-references.ts).
  it.each<[string, unknown]>([
    ['no references', undefined],
    ['a text citation', [text]],
    ['a sheet citation', [{ ...text, sheet: 'Sheet 1', delimiter: null }]],
    ['each delimiter', ATTACHMENT_PREVIEW_DELIMITERS.map(delimiter => ({ ...text, delimiter }))],
    ['the bounds themselves', [{ ...text, sheet: 'S'.repeat(ATTACHMENT_PREVIEW_SHEET_NAME_MAX), delimiter: null, rowFrom: 1, rowTo: rowSpan }]],
    ['the most citations', Array.from({ length: perComment }, () => text)],
    ['a sheet over the bound', [{ ...text, sheet: 'S'.repeat(ATTACHMENT_PREVIEW_SHEET_NAME_MAX + 1), delimiter: null }]],
    ['an empty sheet', [{ ...text, sheet: '', delimiter: null }]],
    ['a sheet with a NUL', [{ ...text, sheet: 'Sheet\u00001', delimiter: null }]],
    ['a sheet with a lone surrogate', [{ ...text, sheet: 'Sheet \uD800', delimiter: null }]],
    ['an unknown delimiter', [{ ...text, delimiter: 'semicolon' }]],
    ['a sheet with a delimiter', [{ ...text, sheet: 'Sheet 1' }]],
    ['neither sheet nor delimiter', [{ ...text, delimiter: null }]],
    ['rowFrom 0', [{ ...text, rowFrom: 0 }]],
    ['a fractional row', [{ ...text, rowTo: 2.5 }]],
    ['a row past the stored integer', [{ ...text, rowTo: 2 ** 31 }]],
    ['rowFrom > rowTo', [{ ...text, rowFrom: 5, rowTo: 4 }]],
    ['a span over the limit', [{ ...text, rowFrom: 1, rowTo: rowSpan + 1 }]],
    ['too many citations', Array.from({ length: perComment + 1 }, () => text)],
    ['an upper-case hash', [{ ...text, sha256: 'C'.repeat(64) }]],
    ['a file id that is not a uuid', [{ ...text, attachmentId: 'file-1' }]],
    ['a missing field', [{ attachmentId: ID, sha256: text.sha256, rowFrom: 1, rowTo: 1, delimiter: 'tab' }]],
    ['an unknown field', [{ ...text, fileName: 'x.tsv' }]],
    ['a non-list', { ...text }],
  ])('judges %s as the server does', (_label, references) => {
    const server = validate({ id: ID, bodyRichContent: BODY, ...(references === undefined ? {} : { references }) });
    expect(rowReferenceShapeErrors(references)).toEqual(server);
  });
});
