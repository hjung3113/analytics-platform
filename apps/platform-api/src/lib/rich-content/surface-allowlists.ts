// apps/platform-api/src/lib/rich-content/surface-allowlists.ts
//
// Per-surface node + mark allowlists with per-attr value schemas.
// Spec: packages/feature/screens/docs/specs/voc.md §5.7. FO ADR-0011 names this layer authoritative.
//
// Feature-owned rules come from feature-shared. The generic comment rule comes
// from the same SDK source used by the menu mock.

// Layering note unchanged: the sanitizer enforces attr *shape* here (type,
// format, length). Service-layer business rules (e.g. rejecting non-empty
// attachments[] until the storage slice ships) are enforced separately in
// conversation-service.ts.

import { COMMENT_ALLOWLIST } from '@ap/contract-schemas/rich-content';
import {
  SHARED_ALLOWLISTS,
  SHARED_RICH_CONTENT_EXTENSION_CAPABILITIES,
  SHARED_SURFACES,
  SHARED_SURFACE_EXTENSION_CAPABILITIES,
  type SharedAllowlists,
  type AttrSchema as SharedAttrSchema,
  type SharedRichContentExtensionCapability,
  type SharedSurface,
  type SharedSurfaceAllowlist,
  type SharedSurfaceExtensionCapabilities,
  getExtensionsForSurface,
} from '@ap/feature-shared';

// ── Re-exported public surface ───────────────────────────────────────────────

export const SURFACES = SHARED_SURFACES;
export type Surface = SharedSurface;

export type AttrSchema = SharedAttrSchema;
export type SurfaceAllowlist = SharedSurfaceAllowlist;
export type RichContentExtensionCapability = SharedRichContentExtensionCapability;
export type SurfaceExtensionCapabilities = SharedSurfaceExtensionCapabilities;

export const SURFACE_ALLOWLISTS: SharedAllowlists = { ...SHARED_ALLOWLISTS, comment: COMMENT_ALLOWLIST };
export const RICH_CONTENT_EXTENSION_CAPABILITIES = SHARED_RICH_CONTENT_EXTENSION_CAPABILITIES;
export const SURFACE_EXTENSION_CAPABILITIES: SharedSurfaceExtensionCapabilities =
  SHARED_SURFACE_EXTENSION_CAPABILITIES;
export { getExtensionsForSurface };
