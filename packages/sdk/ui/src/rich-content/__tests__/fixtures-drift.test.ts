import { describe, expect, it } from 'vitest';

import {
  UI_INVALID_RICH_CONTENT_FIXTURES,
  UI_RICH_CONTENT_ERROR_CODES,
  UI_VALID_RICH_CONTENT_FIXTURES,
} from '../fixtures-local';
import type { TipTapDoc } from '../RichEditor';
import { UI_SURFACES, type UISurface } from '../allowlist-local';
import { normalizeClient, sanitizeClient } from '../sanitizeClient';

describe('UI rich-content fixture mirror', () => {
  it('pins the canonical corpus shape without importing @ap/feature-shared', () => {
    const expectedSurfaces = new Set<UISurface>([
      'voc-description',
      'reporter-reply',
      'public-update',
      'internal-comment',
      'comment',
    ]);

    expect(new Set(UI_SURFACES)).toEqual(expectedSurfaces);
    expect(new Set(Object.keys(UI_VALID_RICH_CONTENT_FIXTURES))).toEqual(expectedSurfaces);
    expect(new Set(Object.keys(UI_INVALID_RICH_CONTENT_FIXTURES))).toEqual(expectedSurfaces);
    expect(new Set(UI_RICH_CONTENT_ERROR_CODES)).toEqual(new Set([
      'rich_content.disallowed_node',
      'rich_content.disallowed_attr',
      'rich_content.invalid_attr_value',
      'rich_content.missing_required_attr',
      'rich_content.external_image_forbidden',
    ]));

    const mirroredCodes = new Set(
      UI_SURFACES.flatMap((surface) => (
        UI_INVALID_RICH_CONTENT_FIXTURES[surface].map((fixture) => fixture.expectedCode)
      )),
    );
    expect(mirroredCodes).toEqual(new Set(UI_RICH_CONTENT_ERROR_CODES));
  });

  it.each(UI_SURFACES)('%s valid fixtures survive client sanitize-on-render', (surface) => {
    for (const doc of UI_VALID_RICH_CONTENT_FIXTURES[surface]) {
      expect(sanitizeClient(doc, surface)).toEqual(doc);
    }
  });

  it.each(UI_SURFACES)('%s invalid fixtures are cleaned by client sanitize-on-render', (surface) => {
    for (const { doc } of UI_INVALID_RICH_CONTENT_FIXTURES[surface]) {
      expect(sanitizeClient(doc, surface)).not.toEqual(doc);
    }
  });
});

// Node-refusal fixtures (the fixture declares the refusal by its error code). The
// The refused node types are those the mixed input has and its sanitized result
// lacks. An allowed paragraph and the fixture's nodes go in together; the whole
// result must be that paragraph plus the sanitized fixture, with every refused
// type absent from it, on both client walkers (`sanitizeClient`, `normalizeClient`).
const NODE_REFUSAL_CODES: readonly string[] = [
  'rich_content.disallowed_node',
  'rich_content.external_image_forbidden',
];
const ALLOWED_PARAGRAPH: TipTapDoc = { type: 'paragraph', content: [{ type: 'text', text: '허용된 문단' }] } as unknown as TipTapDoc;

function nodeTypes(value: unknown, into: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const child of value) nodeTypes(child, into);
    return into;
  }
  if (typeof value !== 'object' || value === null) return into;
  const { type, content } = value as { type?: unknown; content?: unknown };
  if (typeof type === 'string') into.push(type);
  return nodeTypes(content, into);
}

function docWith(content: unknown[]): TipTapDoc {
  return { type: 'doc', content } as unknown as TipTapDoc;
}

function childrenOf(doc: TipTapDoc): unknown[] {
  return (doc as { content?: unknown[] }).content ?? [];
}

describe('UI rich-content refused nodes are removed by client sanitize', () => {
  const cases = UI_SURFACES.flatMap((surface) => (
    UI_INVALID_RICH_CONTENT_FIXTURES[surface]
      .filter((fixture) => NODE_REFUSAL_CODES.includes(fixture.expectedCode))
      .map((fixture) => [surface, fixture.doc] as const)
  ));

  it.each(cases)('%s removes the refused node from %j', (surface, doc) => {
    const sanitizedFixture = sanitizeClient(doc, surface);
    const mixed = docWith([ALLOWED_PARAGRAPH, ...childrenOf(doc)]);
    const sanitized = sanitizeClient(mixed, surface);
    const keptTypes = nodeTypes(sanitized);
    const refused = [...new Set(nodeTypes(mixed))].filter((type) => !keptTypes.includes(type));
    expect(refused.length).toBeGreaterThan(0);

    const expected = docWith([ALLOWED_PARAGRAPH, ...childrenOf(sanitizedFixture)]);
    expect(sanitized).toEqual(expected);
    for (const nodeType of refused) expect(nodeTypes(sanitizedFixture)).not.toContain(nodeType);
    expect(normalizeClient(mixed, surface).doc).toEqual(expected);
   });
});
