import { readFileSync } from 'node:fs';
import type { Plugin } from 'vite';

const TOKENS = new URL('../../../packages/sdk/ui/src/styles/tokens.css', import.meta.url);

/** A token's value. One that names another token (`--text-link: var(--accent-primary)`) is followed to its end. */
function tokenValue(name: string, css: string): string {
  const value = new RegExp(`--${name}:\\s*([^;]+);`).exec(css)?.[1]?.trim();
  if (!value) throw new Error(`index.html needs the token ${name}, which tokens.css does not define`);
  const next = /^var\(--([\w-]+)\)$/.exec(value)?.[1];
  return next ? tokenValue(next, css) : value;
}

/** `token(name)` becomes the value in `tokens.css` and the stylesheet links move behind the frame. Anything missing fails the build. */
export function inlineFirstPaint(html: string, css: string): string {
  const links: string[] = [];
  const painted = html
    .replace(/token\(([\w-]+)\)/g, (_, name: string) => {
      const value = tokenValue(name, css);
      return /^\d+ \d+ \d+$/.test(value) ? `rgb(${value})` : value;
    })
    .replace(/\s*<link rel="stylesheet"[^>]*>/g, link => { links.push(link.trim()); return ''; });
  if (!painted.includes('</body>')) throw new Error('index.html has no </body> to put the stylesheet links before');
  return painted.replace('</body>', () => `${links.join('')}</body>`);
}

/**
 * Lets the frame in `index.html` paint before the app's stylesheet arrives. The entry module still waits for that stylesheet, so
 * React never renders unstyled.
 */
export function firstPaint(): Plugin {
  return {
    name: 'ap-first-paint',
    transformIndexHtml: { order: 'post', handler: html => inlineFirstPaint(html, readFileSync(TOKENS, 'utf8')) },
  };
}
