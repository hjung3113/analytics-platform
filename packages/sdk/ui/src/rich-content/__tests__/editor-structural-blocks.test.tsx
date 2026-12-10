// The editor draws structural blocks (table borders and padding, headings, quotes) on every surface that carries them,
// as the reader does: `data-rich-extended` on the editor host is what compat.css scopes those rules to. A pasted table
// in a comment editor was drawn without borders while the VOC description editor drew it (#3764 WP-5b-1 capture).
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from '@tailwindcss/node';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { RichEditor } from '../../index';

describe('editor structural blocks follow the surface capabilities', () => {
  it.each(['comment', 'internal-comment', 'voc-description', 'public-update', 'reporter-reply'] as const)(
    'marks the editor host of %s as extended',
    async surface => {
      render(<RichEditor surface={surface} ariaLabel="본문" />);
      const box = await screen.findByRole('textbox', { name: '본문' });
      expect(box.closest('.rich-editor')).toHaveAttribute('data-rich-extended');
    },
  );

  it('scopes the editor table rules to the extended host, not to one surface', async () => {
    const compiler = await compile([
      "@import 'tailwindcss';",
      "@import './src/styles/tokens.css' layer(base);",
      "@import './src/styles/semantic.css' layer(base);",
      "@import './src/styles/theme.css';",
      "@import './src/styles/compat.css';",
    ].join('\n'), { base: resolve(dirname(fileURLToPath(import.meta.url)), '../../..'), onDependency: () => {} });
    const css = compiler.build([]).replace(/\s+/g, ' ');
    expect(css).toMatch(/\.rich-editor\[data-rich-extended\] \.ProseMirror[^{}]* \{[^}]*border-collapse: collapse;/);
    expect(css).not.toMatch(/\.rich-editor\[data-surface="voc-description"\] \.ProseMirror[^{}]*\{[^}]*border-collapse: collapse;/);
  });
});
