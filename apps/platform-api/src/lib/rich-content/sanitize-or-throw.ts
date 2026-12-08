import { richContentFieldCode } from '@ap/contract-schemas/rich-content';
import type { TipTapDoc } from '@ap/feature-shared';

import { HttpError } from '../errors.js';
import { sanitizeTipTap } from './sanitize.js';

export function sanitizeRichContentOrThrow(args: {
  surface: Parameters<typeof sanitizeTipTap>[0]['surface'];
  doc: unknown;
  fieldPath: ReadonlyArray<string | number>;
}): TipTapDoc {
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
