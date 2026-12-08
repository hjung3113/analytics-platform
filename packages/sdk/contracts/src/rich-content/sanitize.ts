// Rebuild a canonical TipTap document under the caller's surface allowlist
// (FO ADR-0011). Validate attributes and keep only the recognized node keys.

import { isRecord } from '../guards.js';
import type { AttrSchema, SharedSurfaceAllowlist } from './comment-allowlist.js';

export type RichContentErrorCode =
  | 'rich_content.disallowed_node'
  | 'rich_content.disallowed_attr'
  | 'rich_content.invalid_attr_value'
  | 'rich_content.missing_required_attr'
  | 'rich_content.external_image_forbidden';

export interface RichContentDocument {
  type: 'doc';
  content?: unknown[] | undefined;
}

// fields_code preserves field-level detail while the top-level code stays stable
// for telemetry and client handling. Undefined means the general node-level case.
export type RichContentFieldsCode =
  | 'disallowed_node'
  | 'disallowed_attr_key'
  | 'invalid_attr_value'
  | 'missing_required_attr';

export interface RichContentError {
  code: RichContentErrorCode;
  reason: string;
  path?: string;
  fields_code?: RichContentFieldsCode;
}

export type SanitizeResult = { ok: true; doc: RichContentDocument } | { ok: false; error: RichContentError };

// ── Internal types ────────────────────────────────────────────────────────────

interface RawNode {
  type: string;
  content?: unknown[];
  marks?: unknown[];
  text?: unknown;
  attrs?: unknown;
  [key: string]: unknown;
}

interface CleanMark {
  type: string;
  attrs?: Record<string, unknown>;
}

interface CleanNode {
  type: string;
  attrs?: Record<string, unknown>;
  text?: string;
  marks?: CleanMark[];
  content?: CleanNode[];
}

type VisitResult = { node: CleanNode } | { error: RichContentError };

// ── UUID regex ────────────────────────────────────────────────────────────────

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ── Attr schema validators ────────────────────────────────────────────────────

function validateAttrValue(
  schema: AttrSchema,
  value: unknown,
): string | null /* null = ok, string = error reason */ {
  if (schema.kind === 'uuid') {
    if (typeof value !== 'string' || !UUID_RE.test(value)) {
      return 'must be a valid UUID string';
    }
    return null;
  }
  if (schema.kind === 'url') {
    if (typeof value !== 'string') {
      return 'must be a string';
    }
    if (value.length > schema.maxLen) {
      return `exceeds max length ${schema.maxLen}`;
    }
    let parsed: URL;
    try {
      parsed = new URL(value);
    } catch {
      return 'not a valid URL';
    }
    if (!schema.schemes.has(parsed.protocol)) {
      return `URL scheme ${parsed.protocol} not allowed`;
    }
    // Phishing guard (cycle-1 M1): reject embedded credentials. `https://a@evil`
    // renders as evil but reads as a — the deception vector even when XSS is closed.
    if (parsed.username !== '' || parsed.password !== '') {
      return 'URL must not contain credentials';
    }
    return null;
  }
  if (schema.kind === 'string') {
    if (schema.nullable && value === null) {
      return null;
    }
    if (typeof value !== 'string') {
      return schema.nullable ? 'must be a string or null' : 'must be a string';
    }
    if (value.length > schema.maxLen) {
      return `exceeds max length ${schema.maxLen}`;
    }
    return null;
  }
  if (schema.kind === 'int') {
    return typeof value === 'number' && Number.isInteger(value) && value >= schema.min && value <= schema.max ? null : `must be an integer between ${schema.min} and ${schema.max}`;
  }
  if (schema.kind === 'boolean') return typeof value === 'boolean' ? null : 'must be a boolean';
  if (schema.kind === 'enum') {
    return value === null && schema.nullable || typeof value === 'string' && schema.values.includes(value) ? null : 'must be an allowed palette key or language';
  }
  if (schema.kind === 'intArray') {
    return Array.isArray(value) && value.length <= schema.maxLen && value.every(v => typeof v === 'number' && Number.isInteger(v) && v >= schema.min && v <= schema.max) ? null : 'must be a bounded integer array';
  }
  return 'unknown schema kind';
}

// ── Attrs validation ──────────────────────────────────────────────────────────

function validateAttrs(
  attrSchemas: Readonly<Record<string, AttrSchema>> | undefined,
  rawAttrs: unknown,
  basePath: string,
): { error: RichContentError } | { cleanAttrs: Record<string, unknown> } {
  // If rawAttrs is present but not a plain object → shape error.
  if (rawAttrs !== undefined && !isRecord(rawAttrs)) {
    return {
      error: {
        code: 'rich_content.disallowed_node',
        reason: 'attrs must be a plain object',
        path: `${basePath}.attrs`,
        // no fields_code — shape failure maps to default disallowed_node
      },
    };
  }

  const attrsObj: Record<string, unknown> = (rawAttrs as Record<string, unknown> | undefined) ?? {};

  // No schema entry → attrs must be absent or empty.
  if (!attrSchemas) {
    const keys = Object.keys(attrsObj);
    if (keys.length > 0) {
      return {
        error: {
          code: 'rich_content.disallowed_attr',
          reason: `no attrs are allowed on this node/mark; found key '${keys[0]}'`,
          path: `${basePath}.attrs.${keys[0]}`,
          fields_code: 'disallowed_attr_key',
        },
      };
    }
    return { cleanAttrs: {} };
  }

  // Schema entry exists — check required keys, unknown keys, value shape.
  // Check required first so missing-required surfaces before unknown-key.
  for (const [key, schema] of Object.entries(attrSchemas)) {
    if (schema.required && !Object.hasOwn(attrsObj, key)) {
      return {
        error: {
          code: 'rich_content.missing_required_attr',
          reason: `required attr '${key}' is missing`,
          path: `${basePath}.attrs.${key}`,
          fields_code: 'missing_required_attr',
        },
      };
    }
  }

  // Reject unknown keys.
  for (const key of Object.keys(attrsObj)) {
    if (!Object.hasOwn(attrSchemas, key)) {
      return {
        error: {
          code: 'rich_content.disallowed_attr',
          reason: `attr key '${key}' is not allowed`,
          path: `${basePath}.attrs.${key}`,
          fields_code: 'disallowed_attr_key',
        },
      };
    }
  }

  // Validate present values.
  const cleanAttrs: Record<string, unknown> = {};
  for (const [key, schema] of Object.entries(attrSchemas)) {
    if (!Object.hasOwn(attrsObj, key)) {
      // Optional key absent — omit from clean output.
      continue;
    }
    const value = attrsObj[key];
    const reason = validateAttrValue(schema, value);
    if (reason !== null) {
      return {
        error: {
          code: 'rich_content.invalid_attr_value',
          reason: `attr '${key}' ${reason}`,
          path: `${basePath}.attrs.${key}`,
          fields_code: 'invalid_attr_value',
        },
      };
    }
    cleanAttrs[key] = value;
  }

  return { cleanAttrs };
}

// ── Main sanitizer ────────────────────────────────────────────────────────────

export function sanitizeTipTap(doc: unknown, allow: SharedSurfaceAllowlist): SanitizeResult {
  if (!isRecord(doc) || doc.type !== 'doc') {
    return err('rich_content.disallowed_node', 'root must be a doc node', '$');
  }

  const utf8 = new TextEncoder();
  let totalText = 0;
  let nodeCount = 0;
  let markCount = 0;

  const visitMark = (
    raw: unknown,
    path: string,
  ): { mark: CleanMark } | { error: RichContentError } => {
    markCount++;
    if (markCount > allow.maxMarks) {
      return {
        error: {
          code: 'rich_content.disallowed_node',
          reason: `max mark count exceeded (cap: ${allow.maxMarks})`,
          path,
        },
      };
    }
    if (!isRecord(raw) || typeof raw.type !== 'string') {
      return {
        error: {
          code: 'rich_content.disallowed_node',
          reason: 'mark must be a plain object with a type string',
          path,
        },
      };
    }
    const markType = raw.type;
    if (!allow.marks.has(markType)) {
      return {
        error: {
          code: 'rich_content.disallowed_node',
          reason: `mark ${markType} not allowed`,
          path,
        },
      };
    }
    const markAttrSchemas = allow.markAttrs[markType];
    const attrsResult = validateAttrs(markAttrSchemas, raw.attrs, path);
    if ('error' in attrsResult) return attrsResult;

    const cleanMark: CleanMark = { type: markType };
    if (Object.keys(attrsResult.cleanAttrs).length > 0) {
      cleanMark.attrs = attrsResult.cleanAttrs;
    }
    return { mark: cleanMark };
  };

  const visit = (raw: unknown, path: string, depth: number): VisitResult => {
    nodeCount++;
    if (nodeCount > allow.maxNodes) {
      return {
        error: {
          code: 'rich_content.disallowed_node',
          reason: `max node count exceeded (cap: ${allow.maxNodes})`,
          path,
        },
      };
    }
    if (depth > allow.maxDepth) {
      return {
        error: {
          code: 'rich_content.disallowed_node',
          reason: `max depth exceeded (cap: ${allow.maxDepth})`,
          path,
        },
      };
    }
    if (!isRecord(raw) || typeof raw.type !== 'string') {
      return {
        error: {
          code: 'rich_content.disallowed_node',
          reason: 'node must be a plain object with a type string',
          path,
        },
      };
    }

    const node = raw as RawNode;

    // 1. Image check (specific code).
    if (node.type === 'image' && (!allow.nodes.has('image') || isRecord(node.attrs) && Object.hasOwn(node.attrs, 'src'))) {
      return {
        error: {
          code: 'rich_content.external_image_forbidden',
          reason: 'image node not permitted',
          path,
        },
      };
    }

    // 2. Node type allowlist.
    if (!allow.nodes.has(node.type)) {
      return {
        error: {
          code: 'rich_content.disallowed_node',
          reason: `node ${node.type} not allowed`,
          path,
        },
      };
    }

    // 3. Atomic TipTap nodes must remain true leaves.
    if (allow.leafNodes.has(node.type) && Array.isArray(node.content) && node.content.length > 0) {
      return {
        error: {
          code: 'rich_content.disallowed_node',
          reason: `leaf node ${node.type} must not have content`,
          path: `${path}.content`,
        },
      };
    }

    // 4. Text byte cap.
    if (typeof node.text === 'string') {
      // UTF-8 uses at least as many bytes as UTF-16 code units. Check the cheaper
      // bound first so the encoder never allocates for an oversized text node.
      const remaining = allow.maxTextBytes - totalText;
      const bytes = node.text.length > remaining ? node.text.length : utf8.encode(node.text).length;
      if (bytes > remaining) {
        return {
          error: {
            code: 'rich_content.disallowed_node',
            reason: `text content exceeds max bytes (cap: ${allow.maxTextBytes})`,
            path,
          },
        };
      }
      totalText += bytes;
    }

    // 5. Attrs validation.
    const nodeAttrSchemas = allow.nodeAttrs[node.type];
    const attrsResult = validateAttrs(nodeAttrSchemas, node.attrs, path);
    if ('error' in attrsResult) return attrsResult;

    // 6. Marks validation (rebuild canonical mark list).
    const cleanMarks: CleanMark[] = [];
    if (Array.isArray(node.marks)) {
      for (let i = 0; i < node.marks.length; i++) {
        const markResult = visitMark(node.marks[i], `${path}.marks[${i}]`);
        if ('error' in markResult) return markResult;
        cleanMarks.push(markResult.mark);
      }
    }

    // 7. Recurse content.
    const cleanContent: CleanNode[] = [];
    if (Array.isArray(node.content)) {
      for (let i = 0; i < node.content.length; i++) {
        const childResult = visit(node.content[i], `${path}.content[${i}]`, depth + 1);
        if ('error' in childResult) return childResult;
        cleanContent.push(childResult.node);
      }
    }

    // 8. Build canonical clean node (omit empty attrs, empty marks, empty content).
    const cleanNode: CleanNode = { type: node.type };
    if (Object.keys(attrsResult.cleanAttrs).length > 0) {
      cleanNode.attrs = attrsResult.cleanAttrs;
    }
    if (typeof node.text === 'string') {
      cleanNode.text = node.text;
    }
    if (cleanMarks.length > 0) {
      cleanNode.marks = cleanMarks;
    }
    if (cleanContent.length > 0) {
      cleanNode.content = cleanContent;
    }

    return { node: cleanNode };
  };

  const rootResult = visit(doc, '$', 0);
  if ('error' in rootResult) return { ok: false, error: rootResult.error };
  return { ok: true, doc: rootResult.node as unknown as RichContentDocument };
}

// ── Helper ────────────────────────────────────────────────────────────────────

function err(code: RichContentErrorCode, reason: string, path: string): SanitizeResult {
  return { ok: false, error: { code, reason, path } };
}

export function richContentFieldCode(error: RichContentError): RichContentFieldsCode | 'external_image_forbidden' {
  if (error.code === 'rich_content.external_image_forbidden') return 'external_image_forbidden';
  return error.fields_code ?? 'disallowed_node';
}
