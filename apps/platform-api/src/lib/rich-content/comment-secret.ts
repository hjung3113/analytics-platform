import { COMMENT_ALLOWLIST, richContentPlainText, type RichContentDocument } from '@ap/contract-schemas/rich-content';
import { looksSecret } from '../secret-text.js';
import { sanitizeTipTap } from './sanitize.js';

function documentHasSecret(value: unknown): boolean {
  if (typeof value === 'string') return looksSecret(value);
  if (!value || typeof value !== 'object') return false;
  return (Object.values(value) as unknown[]).some(documentHasSecret);
}

/**
 * The field of a comment that holds a secret, or null; `normalized` is what `normalizeCommentDocument` returned for
 * `raw`. A secret split across formatted text nodes shows only in the joined plain text, checked before and after the
 * normalizer drops control characters (`Bearer\r<token>` matches only before). The text before comes from the
 * sanitized document, never the raw input: the sanitizer drops shapes (a nested non-array `content`) that an unbounded
 * walk of the raw value would follow. Every string of the stored document (marks, attribute values) is checked too.
 */
export function commentSecretField(
  raw: unknown,
  normalized: { body: string; bodyRichContent: RichContentDocument },
): 'body' | 'bodyRichContent' | null {
  const sanitized = sanitizeTipTap({ allowlist: COMMENT_ALLOWLIST, doc: raw });
  const before = sanitized.ok ? richContentPlainText(sanitized.doc) : '';
  if (looksSecret(before) || looksSecret(normalized.body)) return 'body';
  if (documentHasSecret(normalized.bodyRichContent)) return 'bodyRichContent';
  return null;
}
