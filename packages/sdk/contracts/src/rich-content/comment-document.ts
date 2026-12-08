import { isWellFormedText } from '../well-formed-text.js';
import { COMMENT_ALLOWLIST } from './comment-allowlist.js';
import { richContentPlainText } from './plain-text.js';
import { richContentFieldCode, sanitizeTipTap, type RichContentDocument } from './sanitize.js';

/** Maximum number of Unicode code points in the trimmed comment body. */
export const COMMENT_BODY_MAX = 4000;

export type CommentDocumentResult =
  | { ok: true; body: string; bodyRichContent: RichContentDocument }
  | {
    ok: false;
    field: 'body' | 'bodyRichContent';
    code: ReturnType<typeof richContentFieldCode> | 'required' | 'malformed' | 'too_long';
  };

function hasUnsafeText(value: unknown): boolean {
  if (typeof value === 'string') return !isWellFormedText(value);
  return value !== null && typeof value === 'object' && Object.values(value).some(hasUnsafeText);
}

/** Validate and normalize a comment-surface document and derive its stored plain text. */
export function normalizeCommentDocument(raw: unknown): CommentDocumentResult {
  if (raw === undefined) return { ok: false, field: 'bodyRichContent', code: 'required' };
  const result = sanitizeTipTap(raw, COMMENT_ALLOWLIST);
  if (!result.ok) return { ok: false, field: 'bodyRichContent', code: richContentFieldCode(result.error) };
  if (hasUnsafeText(result.doc)) return { ok: false, field: 'bodyRichContent', code: 'malformed' };
  const body = richContentPlainText(result.doc);
  if (body.length === 0) return { ok: false, field: 'body', code: 'required' };
  if ([...body].length > COMMENT_BODY_MAX) return { ok: false, field: 'body', code: 'too_long' };
  return { ok: true, body, bodyRichContent: result.doc };
}
