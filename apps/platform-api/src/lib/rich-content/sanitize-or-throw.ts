import { richContentFieldCode, type RichContentDocument } from '@ap/contract-schemas/rich-content';

import { HttpError } from '../errors.js';
import { sanitizeTipTap, type SurfaceAllowlist } from './sanitize.js';

export function sanitizeRichContentOrThrow(args: {
  allowlist: SurfaceAllowlist;
  doc: unknown;
  fieldPath: ReadonlyArray<string | number>;
}): RichContentDocument {
  const result = sanitizeTipTap({
    allowlist: args.allowlist,
    doc: args.doc,
  });
  if (!result.ok) {
    throw new HttpError(result.error.code, result.error.reason, {
      fields: [{ path: args.fieldPath, code: richContentFieldCode(result.error) }],
      hint: result.error.path,
    });
  }
  return result.doc;
}
