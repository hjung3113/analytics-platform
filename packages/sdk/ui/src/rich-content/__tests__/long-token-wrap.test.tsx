// A long token with no break opportunity (log path, URL, hash) wraps inside rich content and the rich editor instead of
// widening their container: overflow-wrap: anywhere also lowers the min-content width, so a flex or grid parent can
// shrink them. jsdom has no layout, so this pins the renderer class, the editor's `.rich-editor` host and the compiled CSS.
// The editor rule must stay unlayered: Tiptap's injected unlayered `.ProseMirror { word-wrap: break-word }` beats any
// layered utility. A code block wraps too, in the renderer as in the editor (Tiptap's `.ProseMirror pre` is pre-wrap).
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from '@tailwindcss/node';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { RichContentRenderer, RichEditor } from '../../index';
import type { TipTapDoc } from '../RichEditor.js';
import { tableDocFromRows } from '../tsv';

const LONG = `s3://synthetic/very/long/path/${'segment_without_breaks_'.repeat(6)}sample-01.log:184`;
const doc: TipTapDoc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: LONG }] }] };
const tableDoc = { type: 'doc', content: [tableDocFromRows([[LONG, 'short']])] } as TipTapDoc;
const codeDoc: TipTapDoc = { type: 'doc', content: [{ type: 'codeBlock', content: [{ type: 'text', text: LONG }] }] };

describe('long unbroken tokens wrap on every rich surface', () => {
  it.each(['comment', 'voc-description', 'internal-comment'] as const)('renderer root wraps anywhere on %s', surface => {
    const { container } = render(<RichContentRenderer doc={doc} mode="internal" surface={surface} />);
    const root = container.querySelector('.rich-content');
    expect(root).toHaveClass('wrap-anywhere');
    expect(root).toHaveTextContent(LONG);
  });

  it.each(['comment', 'internal-comment'] as const)('renders a code block inside the wrapping root on %s', surface => {
    const { container } = render(<RichContentRenderer doc={codeDoc} mode="internal" surface={surface} />);
    expect(container.querySelector('.rich-content pre')).toHaveTextContent(LONG);
  });

  it.each(['public-update', 'reporter-reply'] as const)('renderer root wraps a long token in a paragraph, a table cell and a code block on %s', surface => {
    for (const long of [doc, tableDoc, codeDoc]) {
      const { container, unmount } = render(<RichContentRenderer doc={long} mode={surface === 'public-update' ? 'reporter_visible' : 'internal'} surface={surface} />);
      const root = container.querySelector('.rich-content');
      expect(root).toHaveClass('wrap-anywhere');
      expect(root).toHaveTextContent(LONG);
      unmount();
    }
  });

  it.each(['comment', 'voc-description', 'internal-comment'] as const)('editor content wraps anywhere on %s', async surface => {
    render(<RichEditor surface={surface} ariaLabel="본문" value={doc} />);
    const box = await screen.findByRole('textbox', { name: '본문' });
    expect(box).toHaveClass('ProseMirror');
    expect(box.closest('.rich-editor')).not.toBeNull();
  });

  it('ships the code block and editor rules through the SDK stylesheet recipe, the editor one outside every layer', async () => {
    const compiler = await compile([
      "@import 'tailwindcss';",
      "@import './src/styles/tokens.css' layer(base);",
      "@import './src/styles/semantic.css' layer(base);",
      "@import './src/styles/theme.css';",
      "@import './src/styles/compat.css';",
    ].join('\n'), { base: resolve(dirname(fileURLToPath(import.meta.url)), '../../..'), onDependency: () => {} });
    const css = compiler.build([]).replace(/\s+/g, ' ');
    // A renderer code block keeps its line breaks but wraps a long line, like the editor's.
    expect(css).toMatch(/\.rich-content pre \{ white-space: pre-wrap; \}/);
    const rule = css.indexOf('.rich-editor .ProseMirror { overflow-wrap: anywhere; }');
    expect(rule).toBeGreaterThan(-1);
    // Unlayered: every `@layer` block opened before the rule is closed again before it.
    const before = css.slice(0, rule);
    expect((before.match(/\{/g) ?? []).length).toBe((before.match(/\}/g) ?? []).length);
  });
});
