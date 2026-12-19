// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { inlineFirstPaint } from '../first-paint';

const css = readFileSync(new URL('../../../../packages/sdk/ui/src/styles/tokens.css', import.meta.url), 'utf8');
const page = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');

describe('inlineFirstPaint', () => {
  it('fills every token of the real page', () => {
    const html = inlineFirstPaint(page, css);
    expect(html).not.toContain('token(');
    expect(html).toContain('width: 52px');
    expect(html).toContain('height: 50px');
  });

  it('follows a token that names another token down to its value', () => {
    const tokens = '--ink: 1 2 3; --accent: var(--ink); --link: var(--accent); --lost: var(--gone);';
    expect(inlineFirstPaint('<style>a{color:token(link)}</style></body>', tokens)).toContain('color:rgb(1 2 3)');
    expect(() => inlineFirstPaint('<style>a{color:token(lost)}</style></body>', tokens)).toThrow('gone');
    expect(inlineFirstPaint(page, css)).not.toContain('var(');
  });

  it('moves the stylesheets behind the frame and keeps their order', () => {
    const html = inlineFirstPaint('<head>\n<link rel="stylesheet" href="/a.css">\n<link rel="stylesheet" href="/b.css"></head><body><p>frame</p></body>', css);
    expect(html).toBe('<head></head><body><p>frame</p><link rel="stylesheet" href="/a.css"><link rel="stylesheet" href="/b.css"></body>');
  });

  it('fails the build when a token or the place for the stylesheets is missing', () => {
    expect(() => inlineFirstPaint('<style>a{color:token(no-such-token)}</style></body>', css)).toThrow('no-such-token');
    expect(() => inlineFirstPaint('<link rel="stylesheet" href="/a.css">', css)).toThrow('</body>');
  });
});
