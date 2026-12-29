import { sanitizeTipTap as sanitize, type SanitizeResult } from '@ap/contract-schemas/rich-content';

export type { RichContentError, RichContentErrorCode, RichContentFieldsCode, SanitizeResult } from '@ap/contract-schemas/rich-content';

/**
 * The rules of one rich-content surface: nodes, marks, attribute shapes and size limits. The owner of the surface
 * defines them and its caller passes them in; this folder names no product surface.
 */
export type SurfaceAllowlist = Parameters<typeof sanitize>[1];

export function sanitizeTipTap(args: { allowlist: SurfaceAllowlist; doc: unknown }): SanitizeResult {
  return sanitize(args.doc, args.allowlist);
}
