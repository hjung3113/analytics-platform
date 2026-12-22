// apps/platform-api/src/lib/rich-content/surface-allowlists.ts
//
// Per-surface node + mark allowlists with per-attr value schemas.
// Spec: packages/feature/screens/docs/specs/voc.md §5.7. FO ADR-0011 names this layer authoritative.
//
// Feature-owned rules and capabilities come from feature-shared. The generic
// comment surface (rule and capabilities) comes from the same SDK source the
// menu mock uses.

// Layering note unchanged: the sanitizer enforces attr *shape* here (type,
// format, length). Service-layer business rules (e.g. rejecting non-empty
// attachments[] until the storage slice ships) are enforced separately in
// conversation-service.ts.

import { COMMENT_ALLOWLIST, COMMENT_EXTENSION_CAPABILITIES } from '@ap/contract-schemas/rich-content';
import {
  FEATURE_SURFACES,
  SHARED_ALLOWLISTS,
  SHARED_RICH_CONTENT_EXTENSION_CAPABILITIES,
  SHARED_SURFACE_EXTENSION_CAPABILITIES,
  type AttrSchema as SharedAttrSchema,
  type SharedRichContentExtensionCapability,
  type SharedSurfaceAllowlist,
} from '@ap/feature-shared/core';

// ── Composed public surface: feature surfaces + the SDK comment surface ──────

export const SURFACES = [...FEATURE_SURFACES, 'comment'] as const;
export type Surface = (typeof SURFACES)[number];

export type AttrSchema = SharedAttrSchema;
export type SurfaceAllowlist = SharedSurfaceAllowlist;
export type SurfaceAllowlists = Readonly<Record<Surface, SurfaceAllowlist>>;
export type RichContentExtensionCapability = SharedRichContentExtensionCapability;
export type SurfaceExtensionCapabilities = Readonly<Record<Surface, readonly RichContentExtensionCapability[]>>;

export const SURFACE_ALLOWLISTS: SurfaceAllowlists = { ...SHARED_ALLOWLISTS, comment: COMMENT_ALLOWLIST };
export const RICH_CONTENT_EXTENSION_CAPABILITIES = SHARED_RICH_CONTENT_EXTENSION_CAPABILITIES;
// Typing the SDK list against the feature capability vocabulary makes a comment
// capability the vocabulary does not know a compile error here.
export const SURFACE_EXTENSION_CAPABILITIES: SurfaceExtensionCapabilities = {
  ...SHARED_SURFACE_EXTENSION_CAPABILITIES,
  comment: COMMENT_EXTENSION_CAPABILITIES,
};

export function getExtensionsForSurface(surface: Surface): readonly RichContentExtensionCapability[] {
  return SURFACE_EXTENSION_CAPABILITIES[surface];
}
