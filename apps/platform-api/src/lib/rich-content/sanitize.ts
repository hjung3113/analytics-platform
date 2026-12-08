import { sanitizeTipTap as sanitize, type SanitizeResult } from '@ap/contract-schemas/rich-content';

import { SURFACE_ALLOWLISTS, type Surface } from './surface-allowlists.js';

export type { RichContentError, RichContentErrorCode, RichContentFieldsCode, SanitizeResult } from '@ap/contract-schemas/rich-content';

export function sanitizeTipTap(args: { surface: Surface; doc: unknown }): SanitizeResult {
  return sanitize(args.doc, SURFACE_ALLOWLISTS[args.surface]);
}
