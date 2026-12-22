// PLAN-22 C9 — shared per-surface rich-content allowlist.
//
// Feature-owned TipTap allowlists for the feature surfaces only. The generic
// `comment` surface (rules and capabilities) lives in `@ap/contracts`; the server
// composes both. The UI keeps its render-time mirror under the SDK boundary.

// ── Surface enum ─────────────────────────────────────────────────────────────

export const FEATURE_SURFACES = [
  'voc-description',
  'reporter-reply',
  'public-update',
  'internal-comment',
] as const;
export type FeatureSurface = (typeof FEATURE_SURFACES)[number];

// ── AttrSchema ───────────────────────────────────────────────────────────────

export type AttrSchema =
  | { kind: 'uuid'; required: boolean }
  | { kind: 'url'; schemes: ReadonlySet<string>; maxLen: number; required: boolean }
  | { kind: 'string'; maxLen: number; nullable: boolean; required: boolean }
  | { kind: 'int'; min: number; max: number; required: boolean }
  | { kind: 'boolean'; required: boolean }
  | { kind: 'enum'; values: readonly string[]; nullable?: boolean; required: boolean }
  | { kind: 'intArray'; min: number; max: number; maxLen: number; required: boolean };

// ── SurfaceAllowlist ─────────────────────────────────────────────────────────

// DoS caps — see surface-allowlists.ts header for rationale.
export interface SharedSurfaceAllowlist {
  nodes: ReadonlySet<string>;
  leafNodes: ReadonlySet<string>;
  marks: ReadonlySet<string>;
  nodeAttrs: Readonly<Record<string, Readonly<Record<string, AttrSchema>>>>;
  markAttrs: Readonly<Record<string, Readonly<Record<string, AttrSchema>>>>;
  allowedLinkSchemes: ReadonlySet<string>;
  maxTextBytes: number;
  maxDepth: number;
  maxNodes: number;
  maxMarks: number;
}

export type FeatureAllowlists = Readonly<Record<FeatureSurface, SharedSurfaceAllowlist>>;

// ── Surface extension capabilities ──────────────────────────────────────────

export const SHARED_RICH_CONTENT_EXTENSION_CAPABILITIES = [
  'bold',
  'italic',
  'underline',
  'code',
  'list',
  'link',
  'mention',
  'attachmentRef',
  'heading', 'strike', 'highlight', 'color', 'blockquote', 'horizontalRule',
  'codeBlock', 'taskList', 'table', 'details', 'tableOfContents', 'image',
] as const;

export type SharedRichContentExtensionCapability =
  (typeof SHARED_RICH_CONTENT_EXTENSION_CAPABILITIES)[number];

export type FeatureSurfaceExtensionCapabilities = Readonly<
  Record<FeatureSurface, readonly SharedRichContentExtensionCapability[]>
>;

// Storage keys, never CSS values. The SDK mirror supplies the token mapping.
export const RICH_CONTENT_PALETTE = ['default', 'info', 'success', 'warning', 'danger'] as const;
export const RICH_CONTENT_LANGUAGES = ['javascript', 'typescript', 'json', 'sql', 'python', 'bash', 'java'] as const;
export const RICH_CONTENT_IMAGE_WIDTH = { min: 80, max: 4096 } as const;

// ── Shared scheme sets ───────────────────────────────────────────────────────

const HTTP_ONLY = new Set(['http:', 'https:']);

// ── Shared attr schemas ──────────────────────────────────────────────────────

const uuidRequired: AttrSchema = { kind: 'uuid', required: true };

const attachmentRefAttrs: Readonly<Record<string, AttrSchema>> = {
  id: uuidRequired,
};

const linkMarkAttrs: Readonly<Record<string, AttrSchema>> = {
  href: { kind: 'url', schemes: HTTP_ONLY, maxLen: 2048, required: true },
};

const cellAttrs: Readonly<Record<string, AttrSchema>> = {
  colspan: { kind: 'int', min: 1, max: 20, required: false },
  rowspan: { kind: 'int', min: 1, max: 20, required: false },
  colwidth: { kind: 'intArray', min: 25, max: 4096, maxLen: 20, required: false },
};
const paletteAttr: AttrSchema = { kind: 'enum', values: RICH_CONTENT_PALETTE, required: false };

// Code language is a label for highlighting, not a closed set: any string up to 32 characters (#3764).
const codeBlockAttrs: Readonly<Record<string, AttrSchema>> = {
  language: { kind: 'string', maxLen: 32, nullable: true, required: false },
};

// The structural part of the one `document` format. Internal reader surfaces carry all of it; external surfaces
// carry the tables only. Provider-dependent nodes (mention, attachmentRef, image) are listed per surface.
const TABLE_NODES = ['table', 'tableRow', 'tableHeader', 'tableCell'] as const;
const tableNodeAttrs: Readonly<Record<string, Readonly<Record<string, AttrSchema>>>> = {
  tableCell: cellAttrs,
  tableHeader: cellAttrs,
};
const STRUCTURAL_NODES = [
  'heading', 'blockquote', 'horizontalRule', 'taskList', 'taskItem',
  ...TABLE_NODES, 'details', 'detailsSummary', 'detailsContent', 'tableOfContents',
] as const;
const STRUCTURAL_LEAF_NODES = ['horizontalRule', 'tableOfContents'] as const;
const STRUCTURAL_MARKS = ['underline', 'strike', 'highlight', 'textStyle'] as const;
const structuralNodeAttrs: Readonly<Record<string, Readonly<Record<string, AttrSchema>>>> = {
  heading: { level: { kind: 'int', min: 1, max: 3, required: false } },
  taskItem: { checked: { kind: 'boolean', required: false } },
  details: { open: { kind: 'boolean', required: false } },
  ...tableNodeAttrs,
};
const structuralMarkAttrs: Readonly<Record<string, Readonly<Record<string, AttrSchema>>>> = {
  highlight: { color: paletteAttr },
  textStyle: { color: paletteAttr },
};

// ── Surface definitions ──────────────────────────────────────────────────────

export const SHARED_ALLOWLISTS: FeatureAllowlists = {
  'voc-description': {
    nodes: new Set([
      'doc', 'paragraph', 'text', 'bulletList', 'orderedList', 'listItem', 'attachmentRef',
      'heading', 'blockquote', 'horizontalRule', 'codeBlock', 'taskList', 'taskItem',
      'table', 'tableRow', 'tableHeader', 'tableCell', 'details', 'detailsSummary', 'detailsContent',
      'tableOfContents', 'image',
    ]),
    leafNodes: new Set(['attachmentRef', 'image', 'horizontalRule', 'tableOfContents']),
    marks: new Set(['bold', 'italic', 'underline', 'code', 'link', 'strike', 'highlight', 'textStyle']),
    nodeAttrs: {
      attachmentRef: attachmentRefAttrs,
      image: { id: uuidRequired, width: { kind: 'int', ...RICH_CONTENT_IMAGE_WIDTH, required: false } },
      heading: { level: { kind: 'int', min: 1, max: 3, required: false } },
      codeBlock: codeBlockAttrs,
      taskItem: { checked: { kind: 'boolean', required: false } },
      tableCell: cellAttrs,
      tableHeader: cellAttrs,
      details: { open: { kind: 'boolean', required: false } },
    },
    markAttrs: { link: linkMarkAttrs, highlight: { color: paletteAttr }, textStyle: { color: paletteAttr } },
    allowedLinkSchemes: HTTP_ONLY,
    maxTextBytes: 50 * 1024,
    maxDepth: 32,
    maxNodes: 5000,
    maxMarks: 1000,
  },

  'public-update': {
    nodes: new Set(['doc', 'paragraph', 'text', 'bulletList', 'orderedList', 'listItem', 'codeBlock', ...TABLE_NODES]),
    leafNodes: new Set<string>(),
    marks: new Set(['bold', 'italic']),
    nodeAttrs: { codeBlock: codeBlockAttrs, ...tableNodeAttrs },
    markAttrs: {},
    allowedLinkSchemes: new Set<string>(),
    maxTextBytes: 50 * 1024,
    maxDepth: 32,
    maxNodes: 5000,
    maxMarks: 1000,
  },

  'reporter-reply': {
    nodes: new Set([
      'doc', 'paragraph', 'text',
      'bulletList', 'orderedList', 'listItem',
      'attachmentRef', 'codeBlock', ...TABLE_NODES,
    ]),
    leafNodes: new Set(['attachmentRef']),
    marks: new Set(['bold', 'italic', 'link']),
    nodeAttrs: { attachmentRef: attachmentRefAttrs, codeBlock: codeBlockAttrs, ...tableNodeAttrs },
    markAttrs: { link: linkMarkAttrs },
    allowedLinkSchemes: HTTP_ONLY,
    maxTextBytes: 50 * 1024,
    maxDepth: 32,
    maxNodes: 5000,
    maxMarks: 1000,
  },

  'internal-comment': {
    nodes: new Set([
      'doc', 'paragraph', 'text',
      'codeBlock',
      'bulletList', 'orderedList', 'listItem',
      'mention', 'attachmentRef',
      ...STRUCTURAL_NODES,
    ]),
    leafNodes: new Set(['mention', 'attachmentRef', ...STRUCTURAL_LEAF_NODES]),
    marks: new Set(['bold', 'italic', 'code', 'link', ...STRUCTURAL_MARKS]),
    nodeAttrs: {
      attachmentRef: attachmentRefAttrs,
      mention: { actor_id: uuidRequired },
      codeBlock: codeBlockAttrs,
      ...structuralNodeAttrs,
    },
    markAttrs: { link: linkMarkAttrs, ...structuralMarkAttrs },
    allowedLinkSchemes: HTTP_ONLY,
    maxTextBytes: 50 * 1024,
    maxDepth: 32,
    maxNodes: 5000,
    maxMarks: 1000,
  },
};

export const SHARED_SURFACE_EXTENSION_CAPABILITIES: FeatureSurfaceExtensionCapabilities = {
  'voc-description': ['bold', 'italic', 'underline', 'code', 'list', 'link', 'attachmentRef',
    'heading', 'strike', 'highlight', 'color', 'blockquote', 'horizontalRule',
  'codeBlock', 'taskList', 'table', 'details', 'tableOfContents', 'image'],
  'reporter-reply': ['bold', 'italic', 'link', 'attachmentRef', 'codeBlock', 'table'],
  'public-update': ['bold', 'italic', 'list', 'codeBlock', 'table'],
  'internal-comment': [
    'bold', 'italic', 'underline', 'code', 'list', 'link', 'mention', 'attachmentRef',
    'heading', 'strike', 'highlight', 'color',
    'blockquote', 'horizontalRule', 'codeBlock', 'taskList', 'table', 'details', 'tableOfContents',
  ],
};
