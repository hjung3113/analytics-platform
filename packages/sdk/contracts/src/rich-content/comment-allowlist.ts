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

const linkMarkAttrs: Readonly<Record<string, AttrSchema>> = {
  href: { kind: 'url', schemes: HTTP_ONLY, maxLen: 2048, required: true },
};

export const COMMENT_ALLOWLIST: SharedSurfaceAllowlist = {
  nodes: new Set([
    'doc', 'paragraph', 'text',
    'codeBlock',
    'bulletList', 'orderedList', 'listItem',
  ]),
  leafNodes: new Set<string>(),
  marks: new Set(['bold', 'italic', 'code', 'link']),
  nodeAttrs: {
    codeBlock: {
      language: { kind: 'string', maxLen: 32, nullable: true, required: false },
    },
  },
  markAttrs: { link: linkMarkAttrs },
  allowedLinkSchemes: HTTP_ONLY,
  maxTextBytes: 50 * 1024,
  maxDepth: 32,
  maxNodes: 5000,
  maxMarks: 1000,
};

// Editor capabilities of the comment surface. `@ap/ui` keeps a render-time copy
// that an assembly parity test compares with this list.
export const COMMENT_EXTENSION_CAPABILITIES = ['bold', 'italic', 'code', 'list', 'link'] as const;
