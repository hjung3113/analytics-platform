import { richContentFieldCode, type RichContentDocument } from '@ap/contract-schemas/rich-content';

import { HttpError } from '../errors.js';
import { sanitizeTipTap } from './sanitize.js';

export function sanitizeRichContentOrThrow(args: {
  surface: Parameters<typeof sanitizeTipTap>[0]['surface'];
  doc: unknown;
  fieldPath: ReadonlyArray<string | number>;
}): RichContentDocument {
  const result = sanitizeTipTap({
    surface: args.surface,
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
