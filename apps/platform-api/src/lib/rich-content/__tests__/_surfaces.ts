// The surfaces the tests of this folder run the engine with: the products' own rules and the SDK's `comment` rule, read
// from their owners. Server code passes one surface's allowlist from its owner and never composes this map.
import { COMMENT_ALLOWLIST, COMMENT_EXTENSION_CAPABILITIES } from '@ap/contract-schemas/rich-content';
import {
  FEATURE_SURFACES,
  SHARED_ALLOWLISTS,
  SHARED_SURFACE_EXTENSION_CAPABILITIES,
  type SharedRichContentExtensionCapability,
} from '@ap/feature-shared';

import { sanitizeTipTap as sanitize, type SurfaceAllowlist } from '../sanitize.js';

export { SHARED_RICH_CONTENT_EXTENSION_CAPABILITIES as RICH_CONTENT_EXTENSION_CAPABILITIES } from '@ap/feature-shared';

export const SURFACES = [...FEATURE_SURFACES, 'comment'] as const;
export type Surface = (typeof SURFACES)[number];
export type SurfaceAllowlists = Readonly<Record<Surface, SurfaceAllowlist>>;

export const SURFACE_ALLOWLISTS: SurfaceAllowlists = { ...SHARED_ALLOWLISTS, comment: COMMENT_ALLOWLIST };
// Typing the SDK list against the feature vocabulary makes a comment capability it does not know a compile error here.
export const SURFACE_EXTENSION_CAPABILITIES: Readonly<Record<Surface, readonly SharedRichContentExtensionCapability[]>> = {
  ...SHARED_SURFACE_EXTENSION_CAPABILITIES,
  comment: COMMENT_EXTENSION_CAPABILITIES,
};

export const getExtensionsForSurface = (surface: Surface) => SURFACE_EXTENSION_CAPABILITIES[surface];

export const sanitizeTipTap = ({ surface, doc }: { surface: Surface; doc: unknown }) =>
  sanitize({ allowlist: SURFACE_ALLOWLISTS[surface], doc });
