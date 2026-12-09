// Text a person wrote breaks Korean between words (DESIGN.md, #1167) and still wraps a long unbroken token inside its box
// (UI-01). Plain text reads through the `user-text` utility, which also keeps its line breaks; rich content gets the same
// word breaking on its renderer root. jsdom has no layout, so this pins the class and the compiled CSS.
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from '@tailwindcss/node';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { RichContentRenderer, RichEditor } from '../../index';
import { UI_SURFACES } from '../allowlist-local';
import type { TipTapDoc } from '../RichEditor.js';

const doc: TipTapDoc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '합성 댓글 본문입니다' }] }] };

/** The SDK stylesheet recipe compiled with the given candidate classes, whitespace collapsed. */
async function compiledCss(candidates: string[] = []): Promise<string> {
  const compiler = await compile([
    "@import 'tailwindcss';",
    "@import './src/styles/tokens.css' layer(base);",
    "@import './src/styles/semantic.css' layer(base);",
    "@import './src/styles/theme.css';",
    "@import './src/styles/compat.css';",
  ].join('\n'), { base: resolve(dirname(fileURLToPath(import.meta.url)), '../../..'), onDependency: () => {} });
  return compiler.build(candidates).replace(/\s+/g, ' ');
}

describe('Korean user text breaks between words', () => {
  it.each(['comment', 'voc-description', 'internal-comment'] as const)('renderer root keeps Korean words whole on %s', surface => {
    const { container } = render(<RichContentRenderer doc={doc} mode="internal" surface={surface} />);
    expect(container.querySelector('.rich-content')).toHaveClass('break-keep', 'wrap-anywhere');
  });

  it('ships `user-text`: line breaks kept, Korean words whole, a long token wrapped anywhere', async () => {
    const css = await compiledCss(['user-text', '[&>dd]:user-text']);
    expect(css).toMatch(/\.user-text \{ white-space: pre-wrap; word-break: keep-all; overflow-wrap: anywhere; \}/);
    // A variant reaches it too, for text the menu does not render itself (a `FieldRow`'s `dd`).
    expect(css).toContain(String.raw`.\[\&\>dd\]\:user-text > dd { white-space: pre-wrap; word-break: keep-all; overflow-wrap: anywhere; }`);
  });

  it.each(UI_SURFACES)('the %s editor writes inside the host the editor rules select', async surface => {
    render(<RichEditor surface={surface} ariaLabel="본문" value={doc} />);
    const box = await screen.findByRole('textbox', { name: '본문' });
    expect(box).toHaveClass('ProseMirror');
    expect(box.closest('.rich-editor')).not.toBeNull();
    expect(box).toHaveAttribute('contenteditable');
  });

  it('ships Korean word breaking for writing on every editor surface, outside every layer like the wrap rule', async () => {
    const css = await compiledCss();
    const rule = css.indexOf('.rich-editor .ProseMirror[contenteditable] { word-break: keep-all; }');
    expect(rule).toBeGreaterThan(-1);
    // Unlayered, as UI-01's editor rule: Tiptap's injected `.ProseMirror` style is unlayered too.
    const before = css.slice(0, rule);
    expect((before.match(/\{/g) ?? []).length).toBe((before.match(/\}/g) ?? []).length);
  });
});
