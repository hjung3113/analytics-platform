// One `document` format (#3764 WP-5a): the allowlist is the security boundary and surfaces resolve to it.
// Internal reader surfaces carry the structural set; the provider-dependent nodes (mention, attachmentRef, image) stay
// with the surfaces whose write path validates them; external surfaces add tables and code blocks only.
import { describe, expect, it } from 'vitest';
import { sanitizeTipTap } from '../sanitize.js';
import { SURFACE_EXTENSION_CAPABILITIES } from '../surface-allowlists.js';

const ID = '11111111-1111-4111-8111-111111111111';
const text = (value: string, marks?: unknown[]) => ({ type: 'text', text: value, ...(marks ? { marks } : {}) });
const p = (value: string, marks?: unknown[]) => ({ type: 'paragraph', content: [text(value, marks)] });
const doc = (...content: unknown[]) => ({ type: 'doc', content });

const table = doc({
  type: 'table',
  content: [
    { type: 'tableRow', content: [
      { type: 'tableHeader', attrs: { colspan: 1, rowspan: 1, colwidth: [120] }, content: [p('장비')] },
      { type: 'tableHeader', content: [p('상태')] },
    ] },
    { type: 'tableRow', content: [
      { type: 'tableCell', attrs: { colspan: 2 }, content: [p('정상')] },
    ] },
  ],
});
const codeBlock = doc({ type: 'codeBlock', attrs: { language: 'kotlin' }, content: [text('val x = 1')] });

// Every structural node and mark of the document set that carries no provider dependency.
const structural = doc(
  { type: 'heading', attrs: { level: 3 }, content: [text('개요')] },
  { type: 'blockquote', content: [p('인용')] },
  { type: 'horizontalRule' },
  { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: true }, content: [p('확인')] }] },
  { type: 'details', attrs: { open: true }, content: [
    { type: 'detailsSummary', content: [text('요약')] },
    { type: 'detailsContent', content: [p('내용')] },
  ] },
  { type: 'tableOfContents' },
  ...table.content,
  p('표시', [{ type: 'underline' }, { type: 'strike' }, { type: 'highlight', attrs: { color: 'warning' } }, { type: 'textStyle', attrs: { color: 'info' } }]),
);

const INTERNAL = ['comment', 'internal-comment'] as const;
const EXTERNAL = ['public-update', 'reporter-reply'] as const;

describe('document format: internal reader surfaces', () => {
  it.each(INTERNAL)('%s accepts the structural document set unchanged', (surface) => {
    expect(sanitizeTipTap({ surface, doc: structural })).toEqual({ ok: true, doc: structural });
  });

  it.each(INTERNAL)('%s keeps the attribute bounds of the structural set', (surface) => {
    const bad = (node: unknown) => sanitizeTipTap({ surface, doc: doc(node) });
    expect(bad({ type: 'heading', attrs: { level: 4 } })).toMatchObject({ ok: false, error: { code: 'rich_content.invalid_attr_value' } });
    expect(bad({ type: 'taskItem', attrs: { checked: 'true' } })).toMatchObject({ ok: false, error: { code: 'rich_content.invalid_attr_value' } });
    expect(bad({ type: 'tableCell', attrs: { colspan: 21 } })).toMatchObject({ ok: false, error: { code: 'rich_content.invalid_attr_value' } });
    expect(bad(p('x', [{ type: 'highlight', attrs: { color: '#fff' } }]))).toMatchObject({ ok: false, error: { code: 'rich_content.invalid_attr_value' } });
    expect(bad(p('x', [{ type: 'textStyle', attrs: { color: 'red' } }]))).toMatchObject({ ok: false, error: { code: 'rich_content.invalid_attr_value' } });
    expect(bad({ type: 'horizontalRule', content: [text('x')] })).toMatchObject({ ok: false, error: { code: 'rich_content.disallowed_node' } });
  });

  it.each(INTERNAL)('%s accepts a code language that is any string up to 32 characters', (surface) => {
    expect(sanitizeTipTap({ surface, doc: codeBlock })).toEqual({ ok: true, doc: codeBlock });
    expect(sanitizeTipTap({ surface, doc: doc({ type: 'codeBlock', attrs: { language: 'x'.repeat(33) } }) }))
      .toMatchObject({ ok: false, error: { code: 'rich_content.invalid_attr_value' } });
  });

  it('comment still refuses what needs a validating write path: mention, attachmentRef, image', () => {
    expect(sanitizeTipTap({ surface: 'comment', doc: doc({ type: 'mention', attrs: { actor_id: ID } }) }))
      .toMatchObject({ ok: false, error: { code: 'rich_content.disallowed_node' } });
    expect(sanitizeTipTap({ surface: 'comment', doc: doc({ type: 'attachmentRef', attrs: { id: ID } }) }))
      .toMatchObject({ ok: false, error: { code: 'rich_content.disallowed_node' } });
    expect(sanitizeTipTap({ surface: 'comment', doc: doc({ type: 'image', attrs: { id: ID } }) }))
      .toMatchObject({ ok: false, error: { code: 'rich_content.external_image_forbidden' } });
  });

  it('internal-comment keeps its mention and attachmentRef, and still refuses images', () => {
    const kept = doc({ type: 'mention', attrs: { actor_id: ID } }, { type: 'attachmentRef', attrs: { id: ID } });
    expect(sanitizeTipTap({ surface: 'internal-comment', doc: kept })).toEqual({ ok: true, doc: kept });
    expect(sanitizeTipTap({ surface: 'internal-comment', doc: doc({ type: 'image', attrs: { id: ID } }) }))
      .toMatchObject({ ok: false, error: { code: 'rich_content.external_image_forbidden' } });
  });

  it('voc-description takes any code language up to 32 characters, a superset of the old list', () => {
    const legacy = doc({ type: 'codeBlock', attrs: { language: 'sql' }, content: [text('select 1')] });
    expect(sanitizeTipTap({ surface: 'voc-description', doc: legacy })).toEqual({ ok: true, doc: legacy });
    expect(sanitizeTipTap({ surface: 'voc-description', doc: codeBlock })).toEqual({ ok: true, doc: codeBlock });
    expect(sanitizeTipTap({ surface: 'voc-description', doc: doc({ type: 'codeBlock', attrs: { language: 'x'.repeat(33) } }) }))
      .toMatchObject({ ok: false, error: { code: 'rich_content.invalid_attr_value' } });
  });
});

describe('document format: external reader surfaces', () => {
  it.each(EXTERNAL)('%s accepts tables and code blocks', (surface) => {
    expect(sanitizeTipTap({ surface, doc: table })).toEqual({ ok: true, doc: table });
    expect(sanitizeTipTap({ surface, doc: codeBlock })).toEqual({ ok: true, doc: codeBlock });
  });

  it.each(EXTERNAL)('%s bounds table cell attrs and the code language', (surface) => {
    expect(sanitizeTipTap({ surface, doc: doc({ type: 'tableCell', attrs: { colspan: 21 } }) }))
      .toMatchObject({ ok: false, error: { code: 'rich_content.invalid_attr_value' } });
    expect(sanitizeTipTap({ surface, doc: doc({ type: 'codeBlock', attrs: { language: 'x'.repeat(33) } }) }))
      .toMatchObject({ ok: false, error: { code: 'rich_content.invalid_attr_value' } });
  });

  it.each(EXTERNAL)('%s still refuses mentions and the other structural nodes', (surface) => {
    expect(sanitizeTipTap({ surface, doc: doc({ type: 'mention', attrs: { actor_id: ID } }) }))
      .toMatchObject({ ok: false, error: { code: 'rich_content.disallowed_node' } });
    for (const type of ['heading', 'blockquote', 'taskList', 'details', 'tableOfContents'] as const) {
      expect(sanitizeTipTap({ surface, doc: doc({ type }) }), type)
        .toMatchObject({ ok: false, error: { code: 'rich_content.disallowed_node' } });
    }
  });

  it('keeps the link and attachment policy of each external surface', () => {
    expect(sanitizeTipTap({ surface: 'public-update', doc: doc(p('x', [{ type: 'link', attrs: { href: 'https://a.example' } }])) }))
      .toMatchObject({ ok: false });
    expect(sanitizeTipTap({ surface: 'public-update', doc: doc({ type: 'attachmentRef', attrs: { id: ID } }) }))
      .toMatchObject({ ok: false });
    const reply = doc(p('x', [{ type: 'link', attrs: { href: 'https://a.example' } }]), { type: 'attachmentRef', attrs: { id: ID } });
    expect(sanitizeTipTap({ surface: 'reporter-reply', doc: reply })).toEqual({ ok: true, doc: reply });
  });
});

describe('document format: capabilities', () => {
  const structuralCapabilities = ['heading', 'underline', 'strike', 'highlight', 'color', 'blockquote', 'horizontalRule', 'codeBlock', 'taskList', 'table', 'details', 'tableOfContents'] as const;

  it.each(INTERNAL)('%s lists every structural capability and none it cannot back', (surface) => {
    expect(SURFACE_EXTENSION_CAPABILITIES[surface]).toEqual(expect.arrayContaining([...structuralCapabilities]));
    expect(SURFACE_EXTENSION_CAPABILITIES[surface]).not.toContain('image');
  });

  it('comment lists no provider capability; internal-comment keeps mention and attachmentRef', () => {
    expect(SURFACE_EXTENSION_CAPABILITIES.comment).not.toContain('mention');
    expect(SURFACE_EXTENSION_CAPABILITIES.comment).not.toContain('attachmentRef');
    expect(SURFACE_EXTENSION_CAPABILITIES['internal-comment']).toEqual(expect.arrayContaining(['mention', 'attachmentRef']));
  });

  it.each(EXTERNAL)('%s adds table and codeBlock only', (surface) => {
    expect(SURFACE_EXTENSION_CAPABILITIES[surface]).toEqual(expect.arrayContaining(['table', 'codeBlock']));
    expect(SURFACE_EXTENSION_CAPABILITIES[surface]).not.toContain('mention');
    expect(SURFACE_EXTENSION_CAPABILITIES[surface]).not.toContain('heading');
  });
});
