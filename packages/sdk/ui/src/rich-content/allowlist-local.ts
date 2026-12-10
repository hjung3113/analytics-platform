// Render-time copy of the feature allowlists and the SDK comment allowlist.
// The assembly parity test at
// `apps/platform-web/src/__tests__/assembly/rich-content-allowlist-parity.test.ts`
// compares the surfaces, attribute rules and extension capabilities.

// ── Surface enum ─────────────────────────────────────────────────────────────

export const UI_SURFACES = [
  'voc-description',
  'reporter-reply',
  'public-update',
  'internal-comment',
  'comment',
] as const;
export type UISurface = (typeof UI_SURFACES)[number];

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
export interface UISurfaceAllowlist {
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

export type UIAllowlists = Readonly<Record<UISurface, UISurfaceAllowlist>>;

// ── Surface extension capabilities ──────────────────────────────────────────

export const UI_RICH_CONTENT_EXTENSION_CAPABILITIES = [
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

export type UIRichContentExtensionCapability =
  (typeof UI_RICH_CONTENT_EXTENSION_CAPABILITIES)[number];

export type UISurfaceExtensionCapabilities = Readonly<
  Record<UISurface, readonly UIRichContentExtensionCapability[]>
>;

// Storage keys, never CSS values. The SDK mirror supplies the token mapping.
export const RICH_CONTENT_PALETTE = ['default', 'info', 'success', 'warning', 'danger'] as const;
export const RICH_CONTENT_LANGUAGES = ['javascript', 'typescript', 'json', 'sql', 'python', 'bash', 'java'] as const;
export const RICH_CONTENT_IMAGE_WIDTH = { min: 80, max: 4096 } as const;

// ── UI scheme sets ───────────────────────────────────────────────────────

const HTTP_ONLY = new Set(['http:', 'https:']);

// ── UI attr schemas ──────────────────────────────────────────────────────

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

export const UI_ALLOWLISTS: UIAllowlists = {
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

  // The `internal-comment` document without `mention` and `attachmentRef`: those need a write path that validates them (#3763, #3764).
  'comment': {
    nodes: new Set([
      'doc', 'paragraph', 'text',
      'codeBlock',
      'bulletList', 'orderedList', 'listItem',
      ...STRUCTURAL_NODES,
    ]),
    leafNodes: new Set<string>(STRUCTURAL_LEAF_NODES),
    marks: new Set(['bold', 'italic', 'code', 'link', ...STRUCTURAL_MARKS]),
    nodeAttrs: {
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

export const UI_SURFACE_EXTENSION_CAPABILITIES: UISurfaceExtensionCapabilities = {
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
  'comment': [
    'bold', 'italic', 'underline', 'code', 'list', 'link', 'heading', 'strike', 'highlight', 'color',
    'blockquote', 'horizontalRule', 'codeBlock', 'taskList', 'table', 'details', 'tableOfContents',
  ],
};

// Capabilities whose nodes the reader draws with the structural block schemas rather than the base set. A surface
// that carries any of them renders extended, whichever reader it is (comment, document or external).
const STRUCTURAL_READER_CAPABILITIES: readonly UIRichContentExtensionCapability[] = [
  'heading', 'table', 'taskList', 'details', 'tableOfContents', 'image', 'highlight', 'color',
];

export function rendersStructuralBlocks(surface: UISurface): boolean {
  const capabilities = UI_SURFACE_EXTENSION_CAPABILITIES[surface];
  return STRUCTURAL_READER_CAPABILITIES.some(capability => capabilities.includes(capability));
}

// Surfaces whose editor carries the full chrome: the full toolbar, the `/` menu, the block drag handle and the
// selection bar. The other surfaces keep the compact toolbar until they adopt it (#3764 WP-5b); the capability list
// no longer says which, because comment surfaces now carry the structural capabilities without the chrome.
const FULL_EDITOR_CHROME_SURFACES: ReadonlySet<UISurface> = new Set<UISurface>(['voc-description']);

export function hasFullEditorChrome(surface: UISurface): boolean {
  return FULL_EDITOR_CHROME_SURFACES.has(surface);
}

export function getExtensionsForSurface(
  surface: UISurface,
): readonly UIRichContentExtensionCapability[] {
  return UI_SURFACE_EXTENSION_CAPABILITIES[surface];
}
