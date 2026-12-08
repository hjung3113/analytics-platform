import { isRecord } from '../guards.js';
import { isWellFormedText } from '../well-formed-text.js';
import { COMMENT_ALLOWLIST } from './comment-allowlist.js';
import { COMMENT_BODY_MAX } from './comment-limit.js';
import { richContentPlainText } from './plain-text.js';
import { richContentFieldCode, sanitizeTipTap, type RichContentDocument } from './sanitize.js';

export { COMMENT_BODY_MAX };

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

// C0 and C1 control characters other than TAB and LF (NUL never reaches here: it is refused as malformed first).
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

// Drop control characters from text nodes, and text nodes left empty, so the stored document and its plain text agree.
function withoutControls(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(withoutControls).filter((child) => !(isRecord(child) && child.type === 'text' && child.text === ''));
  if (!isRecord(node)) return node;
  const copy: Record<string, unknown> = { ...node };
  if (copy.type === 'text' && typeof copy.text === 'string') copy.text = copy.text.replace(CONTROL, '');
  if (Array.isArray(copy.content)) copy.content = withoutControls(copy.content);
  return copy;
}

/**
 * Validate and normalize a comment-surface document and derive its stored plain text. Text that the wire or the
 * database cannot carry (NUL, a lone surrogate) is refused; other control characters except TAB and LF are dropped.
 */
export function normalizeCommentDocument(raw: unknown): CommentDocumentResult {
  if (raw === undefined) return { ok: false, field: 'bodyRichContent', code: 'required' };
  const result = sanitizeTipTap(raw, COMMENT_ALLOWLIST);
  if (!result.ok) return { ok: false, field: 'bodyRichContent', code: richContentFieldCode(result.error) };
  if (hasUnsafeText(result.doc)) return { ok: false, field: 'bodyRichContent', code: 'malformed' };
  const doc = withoutControls(result.doc) as RichContentDocument;
  const body = richContentPlainText(doc);
  if (body.length === 0) return { ok: false, field: 'body', code: 'required' };
  if ([...body].length > COMMENT_BODY_MAX) return { ok: false, field: 'body', code: 'too_long' };
  return { ok: true, body, bodyRichContent: doc };
}
