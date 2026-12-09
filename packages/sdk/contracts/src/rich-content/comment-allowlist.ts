export type AttrSchema =
  | { kind: 'uuid'; required: boolean }
  | { kind: 'url'; schemes: ReadonlySet<string>; maxLen: number; required: boolean }
  | { kind: 'string'; maxLen: number; nullable: boolean; required: boolean }
  | { kind: 'int'; min: number; max: number; required: boolean }
  | { kind: 'boolean'; required: boolean }
  | { kind: 'enum'; values: readonly string[]; nullable?: boolean; required: boolean }
  | { kind: 'intArray'; min: number; max: number; maxLen: number; required: boolean };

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

const HTTP_ONLY = new Set(['http:', 'https:']);

// Storage keys, never CSS values (the same palette as the feature and UI copies).
const RICH_CONTENT_PALETTE = ['default', 'info', 'success', 'warning', 'danger'] as const;

const linkMarkAttrs: Readonly<Record<string, AttrSchema>> = {
  href: { kind: 'url', schemes: HTTP_ONLY, maxLen: 2048, required: true },
};

const cellAttrs: Readonly<Record<string, AttrSchema>> = {
  colspan: { kind: 'int', min: 1, max: 20, required: false },
  rowspan: { kind: 'int', min: 1, max: 20, required: false },
  colwidth: { kind: 'intArray', min: 25, max: 4096, maxLen: 20, required: false },
};
const paletteAttr: AttrSchema = { kind: 'enum', values: RICH_CONTENT_PALETTE, required: false };

// The `comment` surface carries the structural part of the one `document` format. `mention`, `attachmentRef` and
// `image` are left out: they need a consumer write path that validates them (mentions[] check, attachment linking).
export const COMMENT_ALLOWLIST: SharedSurfaceAllowlist = {
  nodes: new Set([
    'doc', 'paragraph', 'text',
    'codeBlock',
    'bulletList', 'orderedList', 'listItem',
    'heading', 'blockquote', 'horizontalRule', 'taskList', 'taskItem',
    'table', 'tableRow', 'tableHeader', 'tableCell',
    'details', 'detailsSummary', 'detailsContent', 'tableOfContents',
  ]),
  leafNodes: new Set(['horizontalRule', 'tableOfContents']),
  marks: new Set(['bold', 'italic', 'code', 'link', 'underline', 'strike', 'highlight', 'textStyle']),
  nodeAttrs: {
    codeBlock: {
      language: { kind: 'string', maxLen: 32, nullable: true, required: false },
    },
    heading: { level: { kind: 'int', min: 1, max: 3, required: false } },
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
};

// Editor capabilities of the comment surface. `@ap/ui` keeps a render-time copy
// that an assembly parity test compares with this list.
export const COMMENT_EXTENSION_CAPABILITIES = [
  'bold', 'italic', 'underline', 'code', 'list', 'link',
  'heading', 'strike', 'highlight', 'color',
  'blockquote', 'horizontalRule', 'codeBlock', 'taskList', 'table', 'details', 'tableOfContents',
] as const;
