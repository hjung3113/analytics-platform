import { readFileSync } from 'node:fs';
import postcss from 'postcss';
import type { Plugin } from 'vite';

const TOKENS = new URL('../../../packages/sdk/ui/src/styles/tokens.css', import.meta.url);

const bare = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').trim();

/** The default theme's declarations: a `:root` without a theme or a condition, and the last one wins as in the browser. */
function defaultTokens(css: string): Map<string, string> {
  const tokens = new Map<string, string>();
  for (const rule of postcss.parse(css).nodes) {
    if (rule.type !== 'rule' || !rule.selectors.some(selector => bare(selector) === ':root')) continue;
    for (const node of rule.nodes) {
      // PostCSS drops the `_` of `_--name`, which is no token, into `raws.before`.
      if (node.type === 'decl' && node.prop.startsWith('--') && !node.raws.before?.trim()) tokens.set(node.prop.slice(2), node.value.trim());
    }
  }
  return tokens;
}

/** A token's value. One that only names another token (`--text-link: var(--accent-primary)`) is followed to its end. */
function tokenValue(name: string, tokens: Map<string, string>, path: string[] = []): string {
  if (path.includes(name)) throw new Error(`tokens.css defines a token through itself: ${[...path, name].join(' → ')}`);
  const value = tokens.get(name);
  if (!value) throw new Error(`index.html needs the token ${name}, which tokens.css does not define for the default theme`);
  const next = /^var\(\s*--([\w-]+)\s*\)$/.exec(bare(value))?.[1];
  if (next) return tokenValue(next, tokens, [...path, name]);
  // An escape can spell `var` too.
  if (/var\(|\\/i.test(value)) throw new Error(`index.html cannot use the token ${name}: its value ${value} needs the app's stylesheet`);
  return value;
}

/** `token(name)` becomes the value in `tokens.css` and the stylesheet links move behind the frame. Anything missing fails the build. */
export function inlineFirstPaint(html: string, css: string): string {
  const links: string[] = [];
  const tokens = defaultTokens(css);
  const painted = html
    .replace(/token\(([\w-]+)\)/g, (_, name: string) => {
      const value = tokenValue(name, tokens);
      const channels = bare(value);
      return /^\d+ \d+ \d+$/.test(channels) ? `rgb(${channels})` : value;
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
