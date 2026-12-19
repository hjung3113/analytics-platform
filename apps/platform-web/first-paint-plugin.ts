import { readFileSync } from 'node:fs';
import type { Plugin } from 'vite';

const TOKENS = new URL('../../packages/sdk/ui/src/styles/tokens.css', import.meta.url);

/**
 * Lets the frame in `index.html` paint before the app's stylesheet arrives: `token(name)` there becomes the value in `tokens.css`,
 * and the stylesheet link moves behind the frame. The entry module still waits for that stylesheet, so React never renders unstyled.
 */
export function firstPaint(): Plugin {
  return {
    name: 'ap-first-paint',
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        const css = readFileSync(TOKENS, 'utf8');
        const links: string[] = [];
        return html
          .replace(/token\(([\w-]+)\)/g, (_, name: string) => {
            const value = new RegExp(`--${name}:\\s*([\\d ]+);`).exec(css)?.[1];
            if (!value) throw new Error(`index.html names the token ${name}, which tokens.css does not define`);
            return `rgb(${value})`;
          })
          .replace(/\s*<link rel="stylesheet"[^>]*>/g, link => { links.push(link.trim()); return ''; })
          .replace('</body>', `${links.join('')}</body>`);
      },
    },
  };
}
