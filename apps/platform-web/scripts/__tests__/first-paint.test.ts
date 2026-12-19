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

  const color = (tokens: string) => inlineFirstPaint('<style>a{color:token(link)}</style></body>', tokens);

  it('follows a token that names another token down to its value', () => {
    expect(color(':root { --ink: 1 2 3; --accent: var( --ink ); --link: var(--accent); }')).toContain('color:rgb(1 2 3)');
    expect(inlineFirstPaint(page, css)).not.toContain('var(');
  });

  it('reads only the default theme and whole token names', () => {
    const theme = ':root[data-theme="violet"] { --ink: 9 9 9; --link: 8 8 8; }';
    expect(color(`${theme} :root { --old--ink: 7 7 7; --ink: 1 2 3; --link: var(--ink); } ${theme}`)).toContain('color:rgb(1 2 3)');
    expect(() => color(`${theme} :root { --old--link: 7 7 7; }`)).toThrow('token link');
  });

  it('fails the build, naming the token, when a value cannot stand without the stylesheet', () => {
    expect(() => color(':root { --link: var(--gone); }')).toThrow('token gone');
    expect(() => color(':root { --ink: 1 2 3; --link: var(--ink, red); }')).toThrow('token link');
    expect(() => color(':root { --link: var(--ink); --ink: var(--link); }')).toThrow('link → ink → link');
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
